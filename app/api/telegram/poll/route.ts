import { QueueClient } from "@vercel/queue";
import { flushAlerts } from "../../../../lib/telegram/notifier";
import { pollSubscribers } from "../../../../lib/telegram/poller";
import { wakePoll } from "../../../../lib/telegram/schedule";

export const maxDuration = 60;
const consumer = new QueueClient({ region: "iad1" });

export const POST = consumer.handleCallback<{ drain?: boolean }>(async (message, meta) => {
  if (message.drain) {
    await flushAlerts(meta.messageId);
    return;
  }
  const result = await pollSubscribers(meta.messageId);
  if (result.active) await wakePoll();
  console.info("Telegram polling completed", result);
}, { retry: (_error, meta) => ({ afterSeconds: Math.min(300, 15 * meta.deliveryCount) }) });
