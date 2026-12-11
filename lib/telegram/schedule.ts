import { QueueClient } from "@vercel/queue";

const queue = new QueueClient({ region: "iad1" });
const topic = "telegram-position-poll";
export const pollIntervalMs = 120_000;

async function schedulePoll(
  message: { poll: true } | { pollX: true } | { pollLiuyuan: true } | { pollTraders: true }, key: string, updateId?: number,
) {
  const now = Date.now();
  const slot = Math.floor(now / pollIntervalMs) + 1;
  await queue.send(topic, message, {
    idempotencyKey: updateId === undefined ? key + slot : "start-" + updateId,
    delaySeconds: updateId === undefined ? Math.ceil((slot * pollIntervalMs - now) / 1000) : 0,
    retentionSeconds: 3600,
  });
}

export const wakePoll = (updateId?: number) => schedulePoll({ poll: true }, "tick-", updateId);
export const wakeXPoll = () => schedulePoll({ pollX: true }, "x-tick-");
export const wakeLiuyuanPoll = () => schedulePoll({ pollLiuyuan: true }, "liuyuan-tick-");
export const wakeTraderPoll = () => schedulePoll({ pollTraders: true }, "trader-archive-tick-");

export async function wakeDeliveries(batchId: string) {
  await queue.send(topic, { drain: true }, {
    idempotencyKey: "deliver-" + batchId, delaySeconds: 2, retentionSeconds: 3600,
  });
}
