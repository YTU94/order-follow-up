import { createHash } from "node:crypto";
import { db } from "../db.ts";
import { d1, d1Json, d1Timestamp, parameterized, statement as st, type Row } from "../d1.ts";
import type { Alert } from "../telegram/events.ts";
import { allTradersTarget, telegramTargetIds } from "../telegram/targets.ts";
import { decryptCredentials, notificationKey } from "./credentials.ts";
import { assess, cooldownSeconds, lifecycle, notified, positionKey, type Anchors } from "./policy.ts";
import { sendPositionWebhook, type NotificationCredentials, type WebhookResult } from "./providers.ts";

export const webhookBatchSize = 12;
type Outcome = WebhookResult & { blocked?: boolean; acceptedAt?: string };
type Attempt = { row: Row; event: Alert; credentials?: NotificationCredentials; result?: Outcome; due?: number };
type Send = (attempt: Attempt, more: Attempt[]) => Promise<Outcome>;

async function claim(telegram: boolean, lease: string) {
  const sqlite = d1();
  const now = d1Timestamp(new Date().toISOString());
  if (!sqlite) {
    const sql = db();
    return telegram ? sql`WITH candidates AS (
      SELECT s.id FROM trader_subscriptions s JOIN telegram_subscribers u USING(chat_id)
      WHERE u.is_active AND s.target_id=ANY(${telegramTargetIds}::text[]) AND (s.lease_until IS NULL OR s.lease_until<now())
        AND u.notification_mode=CASE WHEN s.target_id=${allTradersTarget} THEN 'all' ELSE 'selected' END
        AND EXISTS (SELECT 1 FROM telegram_deliveries d WHERE d.subscription_id=s.id AND NOT d.finished
          AND d.due_at<=now() AND d.occurred_at>=greatest(u.notifications_since,now()-interval '30 minutes'))
      ORDER BY s.id LIMIT ${webhookBatchSize} FOR UPDATE OF s SKIP LOCKED
    ), reserved AS (
      UPDATE trader_subscriptions s SET lease=${lease},lease_until=now()+interval '90 seconds'
      FROM candidates c WHERE s.id=c.id RETURNING s.*
    ) SELECT s.id,s.chat_id,s.target_id,s.min_change_pct,d.id AS delivery,d.event,o.holdings
      FROM reserved s JOIN telegram_subscribers u USING(chat_id) JOIN telegram_deliveries d ON d.subscription_id=s.id
      LEFT JOIN telegram_observations o ON o.account='bot/'||s.id
      WHERE NOT d.finished AND d.due_at<=now() AND d.occurred_at>=greatest(u.notifications_since,now()-interval '30 minutes')
      ORDER BY d.occurred_at,d.id` :
    sql`WITH candidates AS (
      SELECT c.id FROM notification_channels c WHERE (c.lease_until IS NULL OR c.lease_until<now())
        AND EXISTS (SELECT 1 FROM notification_deliveries d WHERE d.channel_id=c.id AND d.revision=c.revision AND NOT d.finished
          AND d.due_at<=now() AND d.occurred_at>=now()-interval '30 minutes')
      ORDER BY c.id LIMIT ${webhookBatchSize} FOR UPDATE OF c SKIP LOCKED
    ), reserved AS (
      UPDATE notification_channels c SET lease=${lease},lease_until=now()+interval '90 seconds'
      FROM candidates x WHERE c.id=x.id RETURNING c.*
    ) SELECT c.id,c.chat_id,c.provider,c.credentials,c.revision,c.min_change_pct,d.id AS delivery,d.event,o.holdings
      FROM reserved c JOIN notification_deliveries d ON d.channel_id=c.id AND d.revision=c.revision
      LEFT JOIN telegram_observations o ON o.account='hook/'||c.id||'/'||c.revision
      WHERE NOT d.finished AND d.due_at<=now() AND d.occurred_at>=now()-interval '30 minutes' ORDER BY d.occurred_at,d.id`;
  }
  const table = telegram ? "trader_subscriptions" : "notification_channels";
  const join = telegram ? "trader_subscriptions s JOIN telegram_subscribers u USING(chat_id)" : "notification_channels s";
  const pending = telegram ? "telegram_deliveries d ON d.subscription_id=s.id AND d.occurred_at>=u.notifications_since" :
    "notification_deliveries d ON d.channel_id=s.id AND d.revision=s.revision";
  const fields = telegram ? "s.target_id" : "s.provider,s.credentials,s.revision";
  const key = telegram ? "'bot/'||s.id" : "'hook/'||s.id||'/'||s.revision";
  const eligible = telegram ? st`AND u.is_active AND s.target_id IN (SELECT value FROM json_each(${JSON.stringify(telegramTargetIds)}))
    AND u.notification_mode=CASE WHEN s.target_id=${allTradersTarget} THEN 'all' ELSE 'selected' END` : st``;
  const from = `FROM ${join} JOIN ${pending} AND NOT d.finished AND d.due_at<=?
    AND d.occurred_at>=strftime('%Y-%m-%dT%H:%M:%f000Z',?,'-30 minutes')`;
  const [, claimed] = await sqlite.batch([
    parameterized(`WITH candidates AS MATERIALIZED (SELECT s.id ${from}
        WHERE (s.lease_until IS NULL OR s.lease_until<?) ${eligible.text} GROUP BY s.id ORDER BY min(d.id) LIMIT ?)
      UPDATE ${table} SET lease=?,lease_until=strftime('%Y-%m-%dT%H:%M:%f000Z',?,'+90 seconds')
      WHERE id IN (SELECT id FROM candidates)`,now,now,now,...eligible.params,webhookBatchSize,lease,now),
    parameterized(`SELECT CAST(s.id AS TEXT) AS id,s.chat_id,s.min_change_pct,${fields},CAST(d.id AS TEXT) AS delivery,d.event,
      (SELECT holdings FROM telegram_observations WHERE account=${key}) AS holdings ${from}
      WHERE s.lease=? ORDER BY d.occurred_at,d.id`,now,now,lease),
  ]);
  return claimed.results;
}

// Reserve a rolling minute per robot across Worker instances, without persisting its URL.
async function reserveRobot(url: string) {
  const key = "ding/" + createHash("sha256").update(url).digest("hex");
  const sqlite = d1();
  const [row] = await (sqlite ? sqlite.query(st`INSERT INTO telegram_observations(account,observed_at,source,holdings)
    VALUES(${key},strftime('%Y-%m-%dT%H:%M:%f000Z'),'rate',json_array(unixepoch('now','subsec')))
    ON CONFLICT(account) DO UPDATE SET observed_at=excluded.observed_at,
      holdings=json_insert((SELECT json_group_array(value) FROM json_each(holdings) WHERE value>unixepoch('now','subsec')-60),
        '$[#]',unixepoch('now','subsec'))
    WHERE (SELECT count(*) FROM json_each(holdings) WHERE value>unixepoch('now','subsec')-60)<20 RETURNING 1`) :
    db()`INSERT INTO telegram_observations AS o(account,observed_at,source,holdings)
      VALUES(${key},now(),'rate',jsonb_build_array(now())) ON CONFLICT(account) DO UPDATE SET observed_at=now(),
      holdings=coalesce((SELECT jsonb_agg(value) FROM jsonb_array_elements_text(o.holdings) WHERE value::timestamptz>now()-interval '1 minute'),'[]')||excluded.holdings
      WHERE (SELECT count(*) FROM jsonb_array_elements_text(o.holdings) WHERE value::timestamptz>now()-interval '1 minute')<20 RETURNING 1`);
  return !!row;
}

async function park(telegram: boolean, lease: string, ids: string[]) {
  const sqlite = d1();
  if (!ids.length) return [];
  if (sqlite) {
    const table = telegram ? "telegram_deliveries" : "notification_deliveries";
    const owner = telegram ? `trader_subscriptions s JOIN telegram_subscribers u USING(chat_id)
      WHERE s.id=d.subscription_id AND u.is_active AND d.occurred_at>=u.notifications_since
        AND u.notification_mode=CASE WHEN s.target_id='all_traders' THEN 'all' ELSE 'selected' END` :
      "notification_channels s WHERE s.id=d.channel_id AND s.revision=d.revision";
    return sqlite.query(parameterized(`UPDATE ${table} AS d SET due_at='infinity'
      WHERE id IN (SELECT CAST(value AS INTEGER) FROM json_each(?)) AND NOT finished AND due_at<=strftime('%Y-%m-%dT%H:%M:%f000Z')
      AND EXISTS (SELECT 1 FROM ${owner} AND s.lease=? AND s.lease_until>strftime('%Y-%m-%dT%H:%M:%f000Z'))
      RETURNING CAST(id AS TEXT) AS id`, JSON.stringify(ids),lease));
  }
  return telegram ? db()`UPDATE telegram_deliveries d SET due_at='infinity'
    FROM trader_subscriptions s JOIN telegram_subscribers u USING(chat_id)
    WHERE d.subscription_id=s.id AND d.id=ANY(${ids}::bigint[]) AND s.lease=${lease} AND s.lease_until>now()
      AND NOT d.finished AND d.due_at<=now() AND u.is_active AND d.occurred_at>=u.notifications_since
      AND u.notification_mode=CASE WHEN s.target_id=${allTradersTarget} THEN 'all' ELSE 'selected' END RETURNING d.id` :
    db()`UPDATE notification_deliveries d SET due_at='infinity' FROM notification_channels s
    WHERE d.channel_id=s.id AND d.revision=s.revision AND d.id=ANY(${ids}::bigint[])
      AND s.lease=${lease} AND s.lease_until>now() AND NOT d.finished AND d.due_at<=now() RETURNING d.id`;
}

async function settle(telegram: boolean, lease: string, attempts: Attempt[], anchors: Anchors) {
  const { row } = attempts[0];
  const key = telegram ? "bot/" + row.id : "hook/" + row.id + "/" + row.revision;
  const results = attempts.flatMap(({ result }) => result ? [result] : []);
  const sent = results.filter(r => r.status === "sent").length;
  const blocked = results.some(r => r.blocked);
  const status = results.find(r => r.status !== "sent")?.status ?? results[0]?.status ?? null;
  const updates = JSON.stringify(attempts.map(({ row, result, due }) => ({
    id: row.delivery, acceptedAt: result?.acceptedAt, deferred: !!due, finished: !due && !result?.retryAfter && result?.status !== "unknown",
    due: result?.status === "unknown" ? "infinity" : due || result?.retryAfter ? d1Timestamp(new Date(due ?? Date.now() + result!.retryAfter! * 1000).toISOString()) : null,
  })));
  const sqlite = d1();
  if (sqlite) {
    const table = telegram ? "trader_subscriptions" : "notification_channels";
    const deliveries = telegram ? "telegram_deliveries" : "notification_deliveries";
    const owned = `EXISTS (SELECT 1 FROM ${table} WHERE id=CAST(? AS INTEGER) AND lease=?)`;
    await sqlite.batch([
      parameterized(`UPDATE ${deliveries} SET finished=item.value->>'finished',
        event=CASE WHEN item.value->>'acceptedAt' IS NOT NULL THEN json_set(event,'$.acceptedAt',item.value->>'acceptedAt')
          WHEN item.value->>'deferred' THEN json_set(event,'$.deferred',1) ELSE event END,due_at=coalesce(item.value->>'due',due_at)
        FROM json_each(?) item WHERE ${deliveries}.id=CAST(item.value->>'id' AS INTEGER) AND ${owned}`,updates,row.id,lease),
      parameterized(`INSERT INTO telegram_observations(account,source,observed_at,holdings)
        SELECT ?,'notification',strftime('%Y-%m-%dT%H:%M:%f000Z'),? WHERE ${owned}
        ON CONFLICT(account) DO UPDATE SET observed_at=excluded.observed_at,holdings=excluded.holdings
        WHERE holdings<>excluded.holdings`,key,JSON.stringify(anchors),row.id,lease),
      ...(blocked ? [st`UPDATE telegram_subscribers SET is_active=0,updated_at=strftime('%Y-%m-%dT%H:%M:%f000Z') WHERE chat_id=${row.chat_id}`] : []),
      telegram ? st`UPDATE trader_subscriptions SET lease=NULL,lease_until=NULL,
        last_notified_at=CASE WHEN ${sent} THEN strftime('%Y-%m-%dT%H:%M:%f000Z') ELSE last_notified_at END
        WHERE id=CAST(${row.id} AS INTEGER) AND lease=${lease}` :
        st`UPDATE notification_channels SET lease=NULL,lease_until=NULL,last_status=coalesce(${status},last_status),
          last_status_at=CASE WHEN ${status} IS NULL THEN last_status_at ELSE strftime('%Y-%m-%dT%H:%M:%f000Z') END,
          last_notified_at=CASE WHEN ${sent} THEN strftime('%Y-%m-%dT%H:%M:%f000Z') ELSE last_notified_at END
          WHERE id=CAST(${row.id} AS INTEGER) AND lease=${lease}`,
    ]);
  } else {
    const sql = db();
    await sql.transaction([
      telegram ? sql`UPDATE telegram_deliveries SET finished=o.finished,
        event=CASE WHEN o.deferred THEN event||'{"deferred":1}'::jsonb ELSE event END,due_at=coalesce(o.due,due_at)
        FROM jsonb_to_recordset(${updates}::jsonb) o(id bigint,finished boolean,due timestamptz,deferred boolean)
        WHERE telegram_deliveries.id=o.id AND EXISTS(SELECT 1 FROM trader_subscriptions WHERE id=${row.id} AND lease=${lease})` :
        sql`UPDATE notification_deliveries SET finished=o.finished,
        event=CASE WHEN o.deferred THEN event||'{"deferred":1}'::jsonb ELSE event END,due_at=coalesce(o.due,due_at)
        FROM jsonb_to_recordset(${updates}::jsonb) o(id bigint,finished boolean,due timestamptz,deferred boolean)
        WHERE notification_deliveries.id=o.id AND EXISTS(SELECT 1 FROM notification_channels WHERE id=${row.id} AND lease=${lease})`,
      sql`INSERT INTO telegram_observations(account,source,observed_at,holdings)
        SELECT ${key},'notification',now(),${JSON.stringify(anchors)}::jsonb
        WHERE CASE WHEN ${telegram} THEN EXISTS(SELECT 1 FROM trader_subscriptions WHERE id=${row.id} AND lease=${lease})
          ELSE EXISTS(SELECT 1 FROM notification_channels WHERE id=${row.id} AND lease=${lease}) END
        ON CONFLICT(account) DO UPDATE SET observed_at=now(),holdings=excluded.holdings`,
      ...(blocked ? [sql`UPDATE telegram_subscribers SET is_active=false,updated_at=now() WHERE chat_id=${row.chat_id}`] : []),
      telegram ? sql`UPDATE trader_subscriptions SET lease=NULL,lease_until=NULL,
        last_notified_at=CASE WHEN ${!!sent} THEN now() ELSE last_notified_at END WHERE id=${row.id} AND lease=${lease}` :
        sql`UPDATE notification_channels SET lease=NULL,lease_until=NULL,last_status=coalesce(${status},last_status),
          last_status_at=CASE WHEN ${status}::text IS NULL THEN last_status_at ELSE now() END,
          last_notified_at=CASE WHEN ${!!sent} THEN now() ELSE last_notified_at END WHERE id=${row.id} AND lease=${lease}`,
    ]);
  }
  return sent;
}

export async function deliverPositions(telegram: boolean, send: Send) {
  const lease = crypto.randomUUID();
  const rows = await claim(telegram, lease);
  const subscriptions = new Map<string, { attempts: Attempt[]; anchors: Anchors }>();
  const batches = new Map<string, Attempt[]>();
  for (const row of rows) {
    let subscription = subscriptions.get(row.id);
    if (!subscription) {
      subscription = { attempts: [], anchors: d1Json(row.holdings) ?? {} };
      subscriptions.set(row.id, subscription);
    }
    subscription.attempts.push({ row, event: d1Json(row.event) });
  }
  for (const { attempts, anchors } of subscriptions.values()) {
    const { row } = attempts[0];
    let settings;
    try {
      if (!telegram) settings = decryptCredentials(row.credentials, String(row.chat_id), row.provider);
    } catch {
      for (const item of attempts) item.result = { status: "unknown" };
      continue;
    }
    const all = row.target_id === allTradersTarget;
    const cooldown = all ? 0 : cooldownSeconds() * 1000;
    const latest = new Map(attempts.map(item => [positionKey(item.event),item]));
    for (const item of attempts) {
      const { event } = item;
      const key = positionKey(event);
      if (event.deferred && anchors[key]?.pending !== event.eventKey) continue;
      const superseded = !all && !lifecycle(event) && latest.get(key) !== item;
      if (anchors[key]) delete anchors[key].pending;
      const { alert, due } = assess(event, anchors, Number(row.min_change_pct), cooldown, settings,
        event.deferred ? Date.now() : Date.parse(event.at));
      if (superseded) continue;
      if (due) anchors[key].pending = event.eventKey;
      if (!alert) {
        item.due = due;
        continue;
      }
      item.credentials = settings;
      item.event = alert;
      const group = row.provider === "dingtalk" ? JSON.stringify([settings!.url,settings!.secret]) : item.row.delivery;
      if (!batches.has(group)) batches.set(group, []);
      batches.get(group)!.push(item);
    }
  }
  const ids = [...batches.values()].flat().map(item => item.row.delivery);
  const started = new Set((await park(telegram,lease,ids)).map(r => r.id));
  await Promise.allSettled([...batches.values()].map(async batch => {
    const active = batch.filter(item => started.has(item.row.delivery));
    if (!active.length) return;
    const [first, ...more] = active;
    let result: Outcome;
    try {
      const limited = first.row.provider === "dingtalk" && !await reserveRobot(first.credentials!.url).catch(() => false);
      result = limited ? { status: "rejected", retryAfter: 60 } : await send(first, more);
      if (first.row.provider === "dingtalk" && result.status === "sent") {
        result = { ...result, acceptedAt: new Date().toISOString() };
      }
    } catch {
      result = { status: "unknown" };
    }
    for (const item of active) item.result = result;
  }));
  const saved = await Promise.allSettled([...subscriptions.values()].map(({ attempts, anchors }) => {
    for (const { event, result } of attempts) {
      if (result?.status === "sent") notified(anchors,event,event.deferred ? Date.now() : Date.parse(event.at));
    }
    return settle(telegram,lease,attempts,anchors);
  }));
  let sent = 0;
  for (const result of saved) {
    if (result.status === "rejected") throw result.reason;
    sent += result.value;
  }
  return { claimed: subscriptions.size, sent };
}

export async function deliverWebhooks(send = sendPositionWebhook) {
  if (!notificationKey()) return { claimed: 0, sent: 0 };
  return deliverPositions(false, ({ row, credentials, event }, more) => send(row.provider, credentials!, event,
    more.map(item => ({ event: item.event, keyword: item.credentials?.keyword }))));
}
