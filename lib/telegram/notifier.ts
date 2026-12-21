import { wakeDeliveries } from "./schedule.ts";
import { db } from "../db.ts";
import { deliverWebhooks, webhookBatchSize } from "../notifications/delivery.ts";
import { followExitEvents, messageFor, prepareEvent, telegramEvents, type Alert, type PositionEvent } from "./events.ts";
import { prepareTelegramNotifications } from "./notification-mode.ts";
import { allTradersTarget, telegramTargetIds } from "./targets.ts";

type Result = { ok: boolean; error_code?: number; parameters?: { retry_after?: number } };
type Sender = (chat: string, event: Alert) => Promise<Result>;
async function sendMessage(chat: string, event: Alert, followExit: boolean): Promise<Result> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("Telegram token not configured");
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: chat, ...messageFor(event, followExit) }),
    signal: AbortSignal.timeout(8000), cache: "no-store", redirect: "error" });
  return response.json();
}
const sendAlert: Sender = (chat, event) => sendMessage(chat, event, false);
const sendFollowExit: Sender = (chat, event) => sendMessage(chat, event, true);
const alertBatchSize = 12;

export async function deliverAlerts(send: Sender = sendAlert) {
  await prepareTelegramNotifications();
  const lease = crypto.randomUUID();
  const claimed = await db()`
    WITH candidates AS (
      SELECT s.id, d.id AS delivery FROM trader_subscriptions s
      JOIN telegram_subscribers u ON u.chat_id=s.chat_id AND u.is_active
      CROSS JOIN LATERAL (
        SELECT d.id FROM telegram_deliveries d WHERE d.subscription_id=s.id AND NOT d.finished
          AND d.due_at<=now() AND d.occurred_at >= now()-interval '30 minutes'
          AND d.occurred_at>=u.notifications_since
          AND abs((d.event->>'changePct')::numeric)>=s.min_change_pct
          AND (s.cooldown_minutes=0 OR s.last_notified_at IS NULL OR
            d.occurred_at>=s.last_notified_at+make_interval(mins=>s.cooldown_minutes))
        ORDER BY CASE WHEN s.target_id=${allTradersTarget} THEN d.occurred_at END,d.occurred_at DESC,d.id LIMIT 1
      ) d WHERE s.target_id=ANY(${telegramTargetIds}::text[]) AND (s.lease_until IS NULL OR s.lease_until<now())
        AND u.notification_mode=CASE WHEN s.target_id=${allTradersTarget} THEN 'all' ELSE 'selected' END
        AND (s.target_id<>${allTradersTarget} OR s.last_notified_at IS NULL OR s.last_notified_at<=now()-interval '1 second')
      ORDER BY d.id LIMIT ${alertBatchSize} FOR UPDATE OF s SKIP LOCKED
    ), reserved AS (
      UPDATE trader_subscriptions s SET lease=${lease},lease_until=now()+interval '90 seconds'
      FROM candidates c WHERE s.id=c.id RETURNING s.id,s.chat_id,s.target_id,c.delivery
    ) SELECT r.*,d.event FROM reserved r JOIN telegram_deliveries d ON d.id=r.delivery`;
  if (claimed.length && send === sendAlert && !process.env.TELEGRAM_BOT_TOKEN) {
    throw new Error("Telegram token not configured");
  }
  let sent = 0;
  // Keep a batch below Telegram's broadcast rate; a failed chat never blocks another subscriber.
  for (let i = 0; i < claimed.length; i += 4) {
    const batch = claimed.slice(i, i + 4);
    // Park the attempt before sending. Only a confirmed rejection can make it eligible again.
    const started = await db()`UPDATE telegram_deliveries d SET due_at='infinity'
      FROM trader_subscriptions s JOIN telegram_subscribers u USING(chat_id)
      WHERE d.subscription_id=s.id AND d.id=ANY(${batch.map(row => row.delivery)}::bigint[])
        AND s.lease=${lease} AND s.lease_until>now() AND NOT d.finished AND d.due_at<=now()
        AND u.is_active AND d.occurred_at>=u.notifications_since
        AND u.notification_mode=CASE WHEN s.target_id=${allTradersTarget} THEN 'all' ELSE 'selected' END
      RETURNING d.id`;
    const startedIds = new Set(started.map(row => row.id));
    const outcomes = await Promise.allSettled(batch.filter(row => startedIds.has(row.delivery)).map(async row => {
      const result = await send(String(row.chat_id), row.event as Alert).catch(() => undefined);
      const delivered = result?.ok === true;
      const rejected = result?.ok === false && Number.isInteger(result.error_code);
      const blocked = rejected && result.error_code === 403;
      const terminal = delivered || blocked || (rejected && result.error_code === 400);
      const retry = Math.max(15, Math.min(86400, Number(result?.parameters?.retry_after) || 60));
      if (!delivered && !rejected) console.warn("Telegram delivery outcome unknown", { delivery: row.delivery });
      const sql = db();
      try {
        await sql.transaction([
          sql`UPDATE telegram_subscribers SET is_active=false, updated_at=now() WHERE chat_id=${row.chat_id} AND ${blocked}`,
          sql`UPDATE telegram_deliveries SET finished=${terminal},
              due_at=CASE WHEN ${rejected && !terminal} THEN now()+make_interval(secs=>${retry}::int) ELSE due_at END
              WHERE id=${row.delivery} AND EXISTS (SELECT 1 FROM trader_subscriptions WHERE id=${row.id} AND lease=${lease})`,
          sql`UPDATE trader_subscriptions SET last_notified_at=CASE WHEN ${delivered} THEN now() ELSE last_notified_at END,
              lease=NULL,lease_until=NULL WHERE id=${row.id} AND lease=${lease}`,
        ]);
      } catch (error) {
        console.warn("Could not save Telegram delivery result", { delivery: row.delivery });
        throw error;
      }
      if (delivered) sent++;
    }));
    const failed = outcomes.find(outcome => outcome.status === "rejected");
    if (failed) throw failed.reason;
  }
  return { claimed: claimed.length, sent, drain: claimed.length === alertBatchSize || claimed.some(row => row.target_id === allTradersTarget) };
}

const exitBatchSize = 12;

export async function deliverFollowExits(send: Sender = sendFollowExit) {
  if (send === sendFollowExit && !process.env.TELEGRAM_BOT_TOKEN) return { claimed: 0, sent: 0 };
  await prepareTelegramNotifications();
  let claimed = 0;
  let sent = 0;
  for (let offset = 0; offset < exitBatchSize; offset += 4) {
    // Park only attempts about to send. A retry cannot deliver a request with an unknown outcome.
    const batch = await db()`WITH candidates AS (
      SELECT d.id,u.id AS account_id,u.tg_chat_id FROM follow_exit_deliveries d
      JOIN user_follows f ON f.id=d.follow_id AND f.status='OPEN' AND f.notify_on_exit
      JOIN users u ON u.id=f.user_id AND u.tg_chat_id IS NOT NULL AND u.is_tg_active
      LEFT JOIN telegram_subscribers mode ON mode.chat_id=u.tg_chat_id
      WHERE d.status='pending' AND d.due_at<=now() AND d.occurred_at>=now()-interval '30 minutes'
        AND mode.notification_mode IS DISTINCT FROM 'off'
        AND d.occurred_at>=COALESCE(mode.notifications_since,'-infinity')
      ORDER BY d.due_at,d.id LIMIT 4 FOR UPDATE OF d SKIP LOCKED
    ) UPDATE follow_exit_deliveries d SET due_at='infinity',status='unknown'
      FROM candidates c WHERE d.id=c.id RETURNING d.id,d.event,c.account_id,c.tg_chat_id`;
    if (!batch.length) break;
    claimed += batch.length;
    const outcomes = await Promise.all(batch.map(async row => {
      const result = await send(String(row.tg_chat_id), row.event as Alert).catch(() => undefined);
      const rejected = result?.ok === false && Number.isInteger(result.error_code);
      const blocked = rejected && result.error_code === 403;
      const retry = rejected && result.error_code === 429 ?
        Math.max(15, Math.min(86400, Math.ceil(Number(result.parameters?.retry_after)) || 60)) : null;
      const status = result?.ok === true ? "sent" : retry !== null ? "pending" :
        rejected && (result.error_code === 400 || blocked) ? "rejected" : "unknown";
      return { id: String(row.id), account: row.account_id, chat: String(row.tg_chat_id), status, retry, blocked };
    }));
    const [saved] = await db()`WITH outcomes AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(outcomes)}::jsonb)
        AS o(id bigint,account uuid,chat bigint,status text,retry int,blocked boolean)
    ), deactivated AS (
      UPDATE users u SET is_tg_active=false FROM outcomes o
      WHERE o.blocked AND u.id=o.account AND u.tg_chat_id=o.chat
    ), updated AS (
      UPDATE follow_exit_deliveries d SET status=o.status,
        due_at=CASE WHEN o.retry IS NULL THEN d.due_at ELSE now()+make_interval(secs=>o.retry) END
      FROM outcomes o WHERE d.id=o.id RETURNING d.status
    ) SELECT count(*) FILTER (WHERE status='sent')::int AS sent FROM updated`;
    sent += saved.sent;
    if (batch.length < 4) break;
  }
  return { claimed, sent };
}

export async function notifyPositionChange(event: PositionEvent) {
  const data = prepareEvent(event);
  await prepareTelegramNotifications();
  const exits = followExitEvents([data]);
  await db()`SELECT telegram_enqueue(${JSON.stringify(telegramEvents([data]))}::jsonb), notification_enqueue(${JSON.stringify([data])}::jsonb),
    CASE WHEN ${exits.length > 0} THEN follow_exit_enqueue(${JSON.stringify(exits)}::jsonb) END`;
  return flushAlerts(data.eventKey);
}

export async function flushAlerts(batchId: string, telegram = true, webhooks = true, exits = true) {
  const empty = { claimed: 0, sent: 0, drain: false };
  const [telegramResult, webhookResult, exitResult] = await Promise.allSettled([
    telegram ? deliverAlerts() : empty,
    webhooks ? deliverWebhooks() : empty,
    exits ? deliverFollowExits() : empty,
  ]);
  if (webhookResult.status === "rejected") console.warn("Notification webhook delivery could not be completed");
  if ((telegramResult.status === "fulfilled" && telegramResult.value.drain) ||
      (webhookResult.status === "fulfilled" && webhookResult.value.claimed === webhookBatchSize) ||
      (exitResult.status === "fulfilled" && exitResult.value.claimed === exitBatchSize)) await wakeDeliveries(batchId);
  if (telegramResult.status === "rejected") throw telegramResult.reason;
  if (exitResult.status === "rejected") throw exitResult.reason;
  return { claimed: telegramResult.value.claimed + exitResult.value.claimed, sent: telegramResult.value.sent + exitResult.value.sent };
}
