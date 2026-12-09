import { QueueClient } from "@vercel/queue";

const queue = new QueueClient({ region: "iad1" });
const topic = "telegram-position-poll";

async function schedulePoll(message: { poll: true } | { pollX: true }, key: string, updateId?: number) {
  const now = Date.now();
  const slot = Math.floor(now / 120_000) + 1;
  await queue.send(topic, message, {
    idempotencyKey: updateId === undefined ? key + slot : "start-" + updateId,
    delaySeconds: updateId === undefined ? Math.ceil((slot * 120_000 - now) / 1000) : 0,
    retentionSeconds: 3600,
  });
}

export const wakePoll = (updateId?: number) => schedulePoll({ poll: true }, "tick-", updateId);
export const wakeXPoll = () => schedulePoll({ pollX: true }, "x-tick-");

export async function wakeDeliveries(batchId: string) {
  await queue.send(topic, { drain: true }, {
    idempotencyKey: "deliver-" + batchId, delaySeconds: 2, retentionSeconds: 3600,
  });
}
