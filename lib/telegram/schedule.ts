import { QueueClient } from "@vercel/queue";

const queue = new QueueClient({ region: "iad1", deploymentId: null });
export async function wakePoll(updateId?: number) {
  const now = Date.now(), slot = Math.floor(now/120000)+1;
  await queue.send("telegram-position-poll", { poll: true }, {
    idempotencyKey: updateId === undefined ? "tick-"+slot : "start-"+updateId,
    delaySeconds: updateId === undefined ? Math.max(1,Math.ceil((slot*120000-now)/1000)) : 0,
    retentionSeconds: 3600,
  });
}

export async function wakeDeliveries(batchId: string) {
  await queue.send("telegram-position-poll", { drain: true }, {
    idempotencyKey: "deliver-" + batchId, delaySeconds: 2, retentionSeconds: 3600,
  });
}
