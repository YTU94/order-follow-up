import { db } from "../db.ts";
import type { Alert } from "../telegram/events.ts";
import { decryptCredentials, notificationKey } from "./credentials.ts";
import { sendPositionWebhook, type NotificationProvider, type WebhookResult } from "./providers.ts";

export const webhookBatchSize = 12;

export async function deliverWebhooks(send = sendPositionWebhook) {
  if (!notificationKey()) return { claimed: 0, sent: 0 };
  const lease = crypto.randomUUID();
  const claimed = await db()`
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
    const started = await db()`UPDATE notification_deliveries d SET due_at='infinity'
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
        result = await send(provider, credentials, row.event as Alert);
      } catch {
        result = { status: "unknown" };
      }
      return { delivery: String(row.delivery), channel: String(row.id), ...result };
    }));
    // Only definite rejections can be retried.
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
