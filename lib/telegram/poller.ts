import { marketJson } from "../market-storage.ts";
import { db } from "../db.ts";
import { d1, d1Json, d1Timestamp, statement as st } from "../d1.ts";
import { enqueueD1 } from "./d1-enqueue.ts";
import { profiles, type Profile } from "../catalog.ts";
import { traderSlug } from "../topics.ts";
import { readTraderPositions } from "../trader-archive.ts";
import { samplePositions, type Diff, type Sample } from "./observations.ts";
import { followExitEvents, telegramEvents } from "./events.ts";
import { prepareTelegramNotifications } from "./notification-mode.ts";
import { allTradersTarget, subscriptionTargetIds, targetById, telegramTargetIds } from "./targets.ts";

export async function observe(profile: Profile, webhooks: boolean, follows: boolean, diff?: Diff) {
  const reading = diff ? { snapshot: diff.after, state: "fresh" } : await readTraderPositions(profile, "current");
  if (!reading.snapshot || reading.state !== "fresh") return;
  const { updatedAt, source } = reading.snapshot;
  if (Date.now() - Date.parse(updatedAt) > (diff ? 30 : 10) * 60_000) return;
  const sqlite = d1();
  const [prior] = await (sqlite ? sqlite.query(st`SELECT observed_at,source,holdings FROM telegram_observations WHERE account=${profile.key}`) :
    db()`SELECT observed_at,source,holdings FROM telegram_observations WHERE account=${profile.key}`);
  const saved = prior && d1Json(prior.holdings);
  let prev: Sample | undefined = prior && { at: new Date(prior.observed_at).toISOString(), source: prior.source,
    ...(Array.isArray(saved) ? { holdings: saved, unknown: [] } : saved) };
  if (prev && Date.parse(prev.at) >= Date.parse(updatedAt)) return;
  if (diff && (!prev || Date.parse(prev.at) < Date.parse(diff.before.updatedAt))) {
    prev = samplePositions(profile, diff.before, prev)?.next;
  }
  const sample = samplePositions(profile, reading.snapshot, prev);
  if (!sample) return;
  const { events, next } = sample;
  if (sqlite && !diff && prev && prev.source === source && !events.length &&
      !next.unknown.length && !prev.unknown.length && Date.parse(updatedAt) - Date.parse(prev.at) < 180000) return;
  const holdings = next.unknown.length || next.waiting ? next : next.holdings;
  const exits = follows ? followExitEvents(events) : [];
  if (sqlite) {
    const at = d1Timestamp(updatedAt), expected = prior?.observed_at ?? null;
    const hooks = !webhooks ? [] : diff?.detectedAt ? events.map(e => ({ ...e, detectedAt: diff.detectedAt })) : events;
    const results = await sqlite.batch([
      ...(events.length ? enqueueD1(telegramEvents(events),hooks,exits,{account:profile.key,at:expected}) : []),
      st`INSERT INTO telegram_observations(account,observed_at,source,holdings)
        SELECT ${profile.key},${at},${source},${marketJson(holdings)}
        WHERE (SELECT observed_at FROM telegram_observations WHERE account=${profile.key}) IS ${expected}
        ON CONFLICT(account) DO UPDATE SET observed_at=excluded.observed_at,source=excluded.source,holdings=excluded.holdings
        WHERE telegram_observations.observed_at<excluded.observed_at`,
    ]);
    if (diff && !results.at(-1)!.meta.changes) throw Error("Concurrent observation");
    return !!results[2]?.meta.changes;
  }
  // Advance the baseline and enqueue deliveries together. A competing worker must match the same prior snapshot.
  const [updated] = await db()`WITH advanced AS (
    INSERT INTO telegram_observations(account,observed_at,source,holdings) VALUES(${profile.key},${updatedAt},${source},${marketJson(holdings)}::jsonb)
    ON CONFLICT(account) DO UPDATE SET observed_at=excluded.observed_at,source=excluded.source,holdings=excluded.holdings
    WHERE telegram_observations.observed_at=${prev?.at ?? null}::timestamptz AND telegram_observations.observed_at<excluded.observed_at RETURNING account
  ) SELECT telegram_enqueue(${JSON.stringify(telegramEvents(events))}::jsonb),
    CASE WHEN ${webhooks} THEN notification_enqueue(${JSON.stringify(events)}::jsonb) END,
    CASE WHEN ${exits.length > 0} THEN follow_exit_enqueue(${JSON.stringify(exits)}::jsonb) END AS exits FROM advanced`;
  return Number(updated?.exits) > 0;
}

export async function pollSubscribers(deliver: (
  telegram: boolean, webhooks: boolean, exits: boolean,
) => Promise<{ sent: number }>) {
  await prepareTelegramNotifications();
  const sqlite = d1();
  const rows = sqlite ? (await sqlite.query(st`SELECT DISTINCT s.target_id,1 AS telegram,0 AS follow_exit,0 AS exit_due
    FROM trader_subscriptions s JOIN telegram_subscribers u USING(chat_id)
    WHERE u.is_active AND s.target_id IN (SELECT value FROM json_each(${JSON.stringify(telegramTargetIds)}))
      AND u.notification_mode=CASE WHEN s.target_id=${allTradersTarget} THEN 'all' ELSE 'selected' END
    UNION ALL SELECT DISTINCT target_id,0,0,0 FROM notification_channels
    WHERE target_id IN (SELECT value FROM json_each(${JSON.stringify(subscriptionTargetIds)}))
    UNION ALL SELECT DISTINCT f.trader_id,NULL,1,EXISTS (
      SELECT 1 FROM follow_exit_deliveries d JOIN user_follows pending ON pending.id=d.follow_id
      JOIN users recipient ON recipient.id=pending.user_id LEFT JOIN telegram_subscribers mode ON mode.chat_id=recipient.tg_chat_id
      WHERE d.status='pending' AND d.due_at<=strftime('%Y-%m-%dT%H:%M:%f000Z')
        AND d.occurred_at>=strftime('%Y-%m-%dT%H:%M:%f000Z','now','-30 minutes')
        AND pending.status='OPEN' AND pending.notify_on_exit AND recipient.tg_chat_id IS NOT NULL AND recipient.is_tg_active
        AND mode.notification_mode IS DISTINCT FROM 'off' AND d.occurred_at>=COALESCE(mode.notifications_since,'-infinity')
    ) FROM user_follows f JOIN users u ON u.id=f.user_id LEFT JOIN telegram_subscribers mode ON mode.chat_id=u.tg_chat_id
    WHERE f.status='OPEN' AND f.notify_on_exit AND u.tg_chat_id IS NOT NULL AND u.is_tg_active
      AND mode.notification_mode IS DISTINCT FROM 'off' AND f.trader_id IN (SELECT value FROM json_each(${JSON.stringify(profiles.map(p=>p.key))}))`
  )).map(row=>({ target_id:row.target_id,telegram:row.telegram===null?null:Boolean(row.telegram),follow_exit:Boolean(row.follow_exit),exit_due:Boolean(row.exit_due) })) :
    await db()`SELECT DISTINCT s.target_id, true AS telegram, false AS follow_exit, false AS exit_due
    FROM trader_subscriptions s JOIN telegram_subscribers u USING(chat_id)
    WHERE u.is_active AND s.target_id=ANY(${telegramTargetIds}::text[])
      AND u.notification_mode=CASE WHEN s.target_id=${allTradersTarget} THEN 'all' ELSE 'selected' END
    UNION ALL SELECT DISTINCT target_id, false, false, false FROM notification_channels
    WHERE target_id=ANY(${subscriptionTargetIds}::text[])
    UNION ALL SELECT DISTINCT f.trader_id, NULL::boolean, true, EXISTS (
      SELECT 1 FROM follow_exit_deliveries d JOIN user_follows pending ON pending.id=d.follow_id
      JOIN users recipient ON recipient.id=pending.user_id
      LEFT JOIN telegram_subscribers mode ON mode.chat_id=recipient.tg_chat_id
      WHERE d.status='pending' AND d.due_at<=now() AND d.occurred_at>=now()-interval '30 minutes'
        AND pending.status='OPEN' AND pending.notify_on_exit AND recipient.tg_chat_id IS NOT NULL AND recipient.is_tg_active
        AND mode.notification_mode IS DISTINCT FROM 'off'
        AND d.occurred_at>=COALESCE(mode.notifications_since,'-infinity')
    ) FROM user_follows f JOIN users u ON u.id=f.user_id
    LEFT JOIN telegram_subscribers mode ON mode.chat_id=u.tg_chat_id
    WHERE f.status='OPEN' AND f.notify_on_exit AND u.tg_chat_id IS NOT NULL AND u.is_tg_active
      AND mode.notification_mode IS DISTINCT FROM 'off'
      AND f.trader_id=ANY(${profiles.map(profile => profile.key)}::text[])`;
  if (!rows.length) return { active: false, sent: 0 };
  const telegram = rows.some(row => row.telegram === true);
  const webhooks = rows.some(row => row.telegram === false);
  const ids = new Set(rows.filter(row => !row.follow_exit).map(row => String(row.target_id)));
  const followIds = new Set(rows.filter(row => row.follow_exit).map(row => String(row.target_id)));
  const all = ids.has(allTradersTarget) || [...ids].some(id => targetById(id)?.kind === "watch");
  const results = await Promise.allSettled(profiles.filter(p => all || ids.has(traderSlug(p)) || followIds.has(p.key))
    .map(p => observe(p, webhooks, followIds.has(p.key))));
  const exitsDue = rows.some(row => row.exit_due) || results.some(result => result.status === "fulfilled" && result.value);
  const { sent } = await deliver(telegram, webhooks, exitsDue);
  if (results.some(r => r.status === "rejected")) throw new Error("A subscribed feed could not be processed");
  return { active: telegram || followIds.size > 0, sent };
}
