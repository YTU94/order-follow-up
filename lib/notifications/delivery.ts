import { db } from "../db.ts";
import { d1, d1Json, d1Timestamp, statement as st, type D1 } from "../d1.ts";
import type { Alert } from "../telegram/events.ts";
import { decryptCredentials, notificationKey } from "./credentials.ts";
import { sendPositionWebhook, type NotificationProvider, type WebhookResult } from "./providers.ts";

export const webhookBatchSize = 12;

async function claimD1(sqlite: D1, lease: string) {
  const now = d1Timestamp(new Date().toISOString());
  const selection = st`FROM notification_channels c JOIN notification_deliveries d ON d.id=(
    SELECT id FROM notification_deliveries WHERE channel_id=c.id AND revision=c.revision AND NOT finished
      AND due_at<=${now} AND occurred_at>=strftime('%Y-%m-%dT%H:%M:%f000Z',${now},'-30 minutes')
      AND (c.last_notified_at IS NULL OR unixepoch(occurred_at,'subsec')>=unixepoch(c.last_notified_at,'subsec')+60*c.cooldown_minutes)
    ORDER BY occurred_at DESC,id LIMIT 1)`;
  const [, claimed] = await sqlite.batch([
    { text: `WITH candidates AS MATERIALIZED (SELECT c.id ${selection.text} WHERE c.lease_until IS NULL OR c.lease_until<?
          ORDER BY d.id LIMIT ?) UPDATE notification_channels SET lease=?,lease_until=strftime('%Y-%m-%dT%H:%M:%f000Z',?,'+90 seconds')
          WHERE id IN (SELECT id FROM candidates)`, params: [...selection.params,now,webhookBatchSize,lease,now] },
    { text: `SELECT CAST(c.id AS TEXT) AS id,c.chat_id,c.provider,c.credentials,c.revision,CAST(d.id AS TEXT) AS delivery,d.event
        ${selection.text} WHERE c.lease=? ORDER BY d.id`, params: [...selection.params,lease] },
  ]);
  return claimed.results;
}

export async function deliverWebhooks(send = sendPositionWebhook) {
  if (!notificationKey()) return { claimed: 0, sent: 0 };
  const lease = crypto.randomUUID();
  const sqlite = d1();
  const claimed = sqlite ? await claimD1(sqlite,lease) : await db()`
    WITH candidates AS (
      SELECT c.id, d.id AS delivery FROM notification_channels c
      CROSS JOIN LATERAL (
        SELECT d.id FROM notification_deliveries d
        WHERE d.channel_id=c.id AND d.revision=c.revision AND NOT d.finished
          AND d.due_at<=now() AND d.occurred_at>=now()-interval '30 minutes'
          AND (c.last_notified_at IS NULL OR d.occurred_at>=c.last_notified_at+make_interval(mins=>c.cooldown_minutes))
        ORDER BY d.occurred_at DESC,d.id LIMIT 1
      ) d WHERE c.lease_until IS NULL OR c.lease_until<now()
      ORDER BY d.id LIMIT ${webhookBatchSize} FOR UPDATE OF c SKIP LOCKED
    ), reserved AS (
      UPDATE notification_channels c SET lease=${lease},lease_until=now()+interval '90 seconds'
      FROM candidates x WHERE c.id=x.id
      RETURNING c.id,c.chat_id,c.provider,c.credentials,c.revision,x.delivery
    ) SELECT r.*,d.event FROM reserved r JOIN notification_deliveries d ON d.id=r.delivery`;

  let sent = 0;
  for (let i = 0; i < claimed.length; i += 4) {
    const batch = claimed.slice(i, i + 4);
    // Park only the attempts about to send. One failed batch leaves later attempts available after the lease expires.
    const started = sqlite ? await sqlite.query(st`UPDATE notification_deliveries AS d SET due_at='infinity'
      WHERE NOT d.finished AND d.due_at<=strftime('%Y-%m-%dT%H:%M:%f000Z') AND d.id IN (
        SELECT CAST(value AS INTEGER) FROM json_each(${JSON.stringify(batch.map(row=>row.delivery))})) AND EXISTS (
        SELECT 1 FROM notification_channels c WHERE c.id=d.channel_id AND c.revision=d.revision AND c.lease=${lease}
          AND c.lease_until>strftime('%Y-%m-%dT%H:%M:%f000Z')) RETURNING CAST(id AS TEXT) AS id`) :
      await db()`UPDATE notification_deliveries d SET due_at='infinity'
      FROM notification_channels c WHERE c.id=d.channel_id AND c.revision=d.revision
        AND c.lease=${lease} AND c.lease_until>now() AND NOT d.finished AND d.due_at<=now()
        AND d.id=ANY(${batch.map(row => row.delivery)}::bigint[])
      RETURNING d.id`;
    if (!started.length) continue;
    const startedIds = new Set(started.map(row => row.id));
    const outcomes = await Promise.all(batch.filter(row => startedIds.has(row.delivery)).map(async row => {
      let result: WebhookResult;
      try {
        const provider = row.provider as NotificationProvider;
        const credentials = decryptCredentials(row.credentials, String(row.chat_id), provider);
        result = await send(provider, credentials, (sqlite ? d1Json(row.event) : row.event) as Alert);
      } catch {
        result = { status: "unknown" };
      }
      return { delivery: String(row.delivery), channel: String(row.id), ...result };
    }));
    // Only definite rejections can be retried.
    if (sqlite) {
      const results = await sqlite.batch(outcomes.flatMap(result => [
        st`UPDATE notification_deliveries AS d SET finished=${result.retryAfter == null && result.status!=='unknown'},
          due_at=CASE WHEN ${result.retryAfter ?? null} IS NULL THEN due_at
            ELSE strftime('%Y-%m-%dT%H:%M:%f000Z','now',${`+${result.retryAfter ?? 0} seconds`}) END
          WHERE id=CAST(${result.delivery} AS INTEGER) AND EXISTS (SELECT 1 FROM notification_channels c
            WHERE c.id=d.channel_id AND c.revision=d.revision AND c.lease=${lease})`,
        st`UPDATE notification_channels SET last_status=${result.status},last_status_at=strftime('%Y-%m-%dT%H:%M:%f000Z'),
          last_notified_at=CASE WHEN ${result.status}='sent' THEN strftime('%Y-%m-%dT%H:%M:%f000Z') ELSE last_notified_at END,
          lease=NULL,lease_until=NULL WHERE id=CAST(${result.channel} AS INTEGER) AND lease=${lease} AND changes()>0 RETURNING last_status`,
      ]));
      sent += results.filter(result => result.results[0]?.last_status === "sent").length;
      continue;
    }
    const [settled] = await db()`WITH results AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(outcomes)}::jsonb)
        AS o(delivery bigint,channel bigint,status text,"retryAfter" int)
    ), eligible AS (
      SELECT o.*,c.revision FROM results o JOIN notification_channels c ON c.id=o.channel
      WHERE c.lease=${lease} FOR UPDATE OF c
    ), deliveries AS (
      UPDATE notification_deliveries d
      SET finished=o."retryAfter" IS NULL AND o.status<>'unknown',
        due_at=CASE WHEN o."retryAfter" IS NULL THEN d.due_at ELSE now()+make_interval(secs=>o."retryAfter") END
      FROM eligible o WHERE d.id=o.delivery AND d.revision=o.revision
      RETURNING o.channel,o.status
    ), saved AS (
      UPDATE notification_channels c SET last_status=d.status,last_status_at=now(),
        last_notified_at=CASE WHEN d.status='sent' THEN now() ELSE c.last_notified_at END,
        lease=NULL,lease_until=NULL FROM deliveries d WHERE c.id=d.channel AND c.lease=${lease}
      RETURNING d.status
    ) SELECT count(*) FILTER (WHERE status='sent')::int AS sent FROM saved`;
    sent += settled.sent;
  }
  return { claimed: claimed.length, sent };
}
