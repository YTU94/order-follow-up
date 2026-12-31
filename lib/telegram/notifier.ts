import { requireD1, d1Json, statement as st } from "../d1.ts";
import { deliverPositions, deliverWebhooks, webhookBatchSize } from "../notifications/delivery.ts";
import { enqueueD1 } from "./d1-enqueue.ts";
import { followExitEvents, messageFor, prepareEvent, telegramEvents, type Alert, type PositionEvent } from "./events.ts";
import { telegramPost, type TelegramResult as Result } from "./api.ts";

type Sender = (chat: string, event: Alert) => Promise<Result>;
async function sendMessage(chat: string, event: Alert, followExit: boolean): Promise<Result> {
  return telegramPost(process.env.TELEGRAM_BOT_TOKEN ?? "", "sendMessage", { chat_id: chat, ...messageFor(event, followExit) });
}
const sendAlert: Sender = (chat, event) => sendMessage(chat, event, false);
const sendFollowExit: Sender = (chat, event) => sendMessage(chat, event, true);

export async function deliverAlerts(send: Sender = sendAlert) {
  if (send === sendAlert && !process.env.TELEGRAM_BOT_TOKEN) throw Error("Telegram token not configured");
  const result = await deliverPositions(true, async ({ row, event }) => {
    const response = await send(String(row.chat_id),event);
    if (response.ok) return { status: "sent" };
    if (!Number.isInteger(response.error_code)) return { status: "unknown" };
    if (response.error_code === 403 || response.error_code === 400) return { status: "rejected", blocked: response.error_code === 403 };
    return { status: "rejected", retryAfter: Math.max(15, Math.min(86400, Number(response.parameters?.retry_after) || 60)) };
  });
  return { ...result, drain: result.claimed === webhookBatchSize };
}

const exitBatchSize = 12;

export async function deliverFollowExits(send: Sender = sendFollowExit) {
  if (send === sendFollowExit && !process.env.TELEGRAM_BOT_TOKEN) return { claimed: 0, sent: 0 };
  let claimed = 0;
  let sent = 0;
  const sqlite = requireD1();
  for (let offset = 0; offset < exitBatchSize; offset += 4) {
    // Park only attempts about to send. A retry cannot deliver a request with an unknown outcome.
    const batch = await sqlite.query(st`WITH candidates AS MATERIALIZED (
      SELECT d.id FROM follow_exit_deliveries d JOIN user_follows f ON f.id=d.follow_id AND f.status='OPEN' AND f.notify_on_exit
      JOIN users u ON u.id=f.user_id AND u.tg_chat_id IS NOT NULL AND u.is_tg_active
      LEFT JOIN telegram_subscribers mode ON mode.chat_id=u.tg_chat_id
      WHERE d.status='pending' AND d.due_at<=strftime('%Y-%m-%dT%H:%M:%f000Z')
        AND d.occurred_at>=strftime('%Y-%m-%dT%H:%M:%f000Z','now','-30 minutes') AND mode.notification_mode IS DISTINCT FROM 'off'
        AND d.occurred_at>=COALESCE(mode.notifications_since,'-infinity') ORDER BY d.due_at,d.id LIMIT 4
      ) UPDATE follow_exit_deliveries SET due_at='infinity',status='unknown' WHERE id IN (SELECT id FROM candidates)
      RETURNING CAST(id AS TEXT) AS id,event,(SELECT user_id FROM user_follows WHERE id=follow_exit_deliveries.follow_id) AS account_id,
        (SELECT u.tg_chat_id FROM user_follows f JOIN users u ON u.id=f.user_id WHERE f.id=follow_exit_deliveries.follow_id) AS tg_chat_id`);
    if (!batch.length) break;
    claimed += batch.length;
    const outcomes = await Promise.all(batch.map(async row => {
      const result = await send(String(row.tg_chat_id), d1Json(row.event) as Alert).catch(() => undefined);
      const rejected = result?.ok === false && Number.isInteger(result.error_code);
      const blocked = rejected && result.error_code === 403;
      const retry = rejected && result.error_code === 429 ?
        Math.max(15, Math.min(86400, Math.ceil(Number(result.parameters?.retry_after)) || 60)) : null;
      const status = result?.ok === true ? "sent" : retry !== null ? "pending" :
        rejected && (result.error_code === 400 || blocked) ? "rejected" : "unknown";
      return { id: String(row.id), account: row.account_id, chat: String(row.tg_chat_id), status, retry, blocked };
    }));
    const updates = await sqlite.batch(outcomes.flatMap(row=>[
      st`UPDATE users SET is_tg_active=0 WHERE ${row.blocked} AND id=${row.account} AND tg_chat_id=${row.chat}`,
      st`UPDATE follow_exit_deliveries SET status=${row.status},due_at=CASE WHEN ${row.retry} IS NULL THEN due_at
          ELSE strftime('%Y-%m-%dT%H:%M:%f000Z','now',${`+${row.retry ?? 0} seconds`}) END
          WHERE id=CAST(${row.id} AS INTEGER) AND status='unknown' RETURNING status`,
    ]));
    sent += updates.filter(result=>result.results[0]?.status === "sent").length;
    if (batch.length < 4) break;
  }
  return { claimed, sent };
}

export async function notifyPositionChange(event: PositionEvent) {
  const data = prepareEvent(event);
  const exits = followExitEvents([data]);
  const sqlite = requireD1();
  await sqlite.batch(enqueueD1(telegramEvents([data]),[data],exits));
  // Overflow stays in the durable outbox for the next Private Worker poll.
  const [telegramResult, webhookResult, exitResult] = await Promise.allSettled([
    deliverAlerts(), deliverWebhooks(), deliverFollowExits(),
  ]);
  if (webhookResult.status === "rejected") console.warn("Notification webhook delivery could not be completed");
  if (telegramResult.status === "rejected") throw telegramResult.reason;
  if (exitResult.status === "rejected") throw exitResult.reason;
  return { claimed: telegramResult.value.claimed + exitResult.value.claimed, sent: telegramResult.value.sent + exitResult.value.sent };
}
