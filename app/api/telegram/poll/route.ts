import { delegatedJobs } from "../../../../lib/job-owner";
import { QueueClient } from "@vercel/queue";
import { flushAlerts } from "../../../../lib/telegram/notifier";

export const maxDuration = 60;
const consumer = new QueueClient({ region: "iad1" });

export const POST = consumer.handleCallback<{ drain?: boolean; pollX?: boolean; pollTraders?: boolean }>(async (message, meta) => {
  if (message.drain) {
    if ((await delegatedJobs()).has("telegram")) return;
    await flushAlerts(meta.messageId);
    return;
  }
  // The production alias hands each tick to the current release, including across deployments.
  const callback = new URL("/api/cron/collect", process.env.NEXT_PUBLIC_APP_URL);
  if (callback.protocol !== "https:") throw new Error("Invalid polling URL");
  const result = await fetch(callback, {
    method: "POST", headers: { Authorization: "Bearer " + process.env.CRON_SECRET, "Content-Type": "application/json" },
    body: JSON.stringify({ batchId: meta.messageId, pollX: message.pollX, pollTraders: message.pollTraders }),
    signal: AbortSignal.timeout(50000), cache: "no-store", redirect: "error",
  });
  if (!result.ok) throw new Error("Background polling failed: HTTP " + result.status);

}, { retry: (_error, meta) => ({ afterSeconds: Math.min(300, 15 * meta.deliveryCount) }) });
