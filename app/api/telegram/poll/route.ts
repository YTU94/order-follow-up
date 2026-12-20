import { delegatedJobs } from "../../../../lib/job-owner";
import { QueueClient } from "@vercel/queue";
import { flushAlerts } from "../../../../lib/telegram/notifier";
import { appLink } from "../../../../lib/telegram/targets";

export const maxDuration = 60;
const consumer = new QueueClient({ region: "iad1" });

export const POST = consumer.handleCallback<{ drain?: boolean; pollX?: boolean; pollTraders?: boolean }>(async (message, meta) => {
  if (message.drain) {
    if ((await delegatedJobs()).has("telegram")) return;
    await flushAlerts(meta.messageId);
    return;
  }
  // The production alias hands each tick to the current release, including across deployments.
  const result = await fetch(appLink("/api/cron/collect"), {
    method: "POST", headers: { Authorization: "Bearer " + process.env.CRON_SECRET, "Content-Type": "application/json" },
    body: JSON.stringify({ batchId: meta.messageId, pollX: message.pollX, pollTraders: message.pollTraders }),
    signal: AbortSignal.timeout(50000), cache: "no-store",
  });
  if (!result.ok) throw new Error("Background polling failed: HTTP " + result.status);

}, { retry: (_error, meta) => ({ afterSeconds: Math.min(300, 15 * meta.deliveryCount) }) });
