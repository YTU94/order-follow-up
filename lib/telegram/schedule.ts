import { QueueClient } from "@vercel/queue";
import { delegatedJobs } from "../job-owner.ts";
import { db } from "../db.ts";
import { d1, statement as st } from "../d1.ts";

const queue = new QueueClient({ region: "iad1" });
const topic = "telegram-position-poll";
export const pollIntervalMs = 120_000;
const traderPollKey = "job/trader-archive-schedule";
const traderPoll = { pollTraders: true } as const;

async function schedulePoll(
  message: { poll: true } | { pollX: true }, key: string, updateId?: number,
) {
  if (process.env.CF_PRIVATE_SERVICE === "1") return; // Workers Cron polls the database independently.
  if ((await delegatedJobs()).has("pollX" in message ? "x" : "telegram")) return;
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

export async function wakeTraderPoll() {
  const sqlite = d1();
  const [row] = await (sqlite ? sqlite.query(st`SELECT refresh_after>strftime('%Y-%m-%dT%H:%M:%f000Z','now','-15 seconds') AS scheduled
    FROM watch_feed WHERE feed_key='job/trader-archive-schedule'`) : db()`SELECT refresh_after > now() - interval '15 seconds' AS scheduled
    FROM watch_feed WHERE feed_key = ${traderPollKey}`);
  if (row?.scheduled) return false;
  await queue.send(topic, traderPoll, {
    idempotencyKey: "trader-archive-recovery-" + Math.floor(Date.now() / pollIntervalMs),
    retentionSeconds: 3600,
  });
  return true;
}

export async function scheduleNextTraderPoll() {
  const delaySeconds = 57 + Math.floor(Math.random() * 7);
  const lease = crypto.randomUUID();
  const sqlite = d1(), sql = sqlite ? null : db();
  // Queue retries and recovery messages share one due time.
  const [claimed] = await (sqlite ? sqlite.query(st`INSERT INTO watch_feed(feed_key,lease_id,refresh_after)
    VALUES ('job/trader-archive-schedule',${lease},strftime('%Y-%m-%dT%H:%M:%f000Z','now',${`+${delaySeconds} seconds`}))
    ON CONFLICT(feed_key) DO UPDATE SET lease_id=excluded.lease_id,refresh_after=excluded.refresh_after
    WHERE watch_feed.refresh_after<=strftime('%Y-%m-%dT%H:%M:%f000Z') RETURNING lease_id`) : sql!`
    INSERT INTO watch_feed (feed_key, lease_id, refresh_after)
    VALUES (${traderPollKey}, ${lease}, now() + make_interval(secs => ${delaySeconds}::int))
    ON CONFLICT (feed_key) DO UPDATE SET lease_id = EXCLUDED.lease_id, refresh_after = EXCLUDED.refresh_after
    WHERE watch_feed.refresh_after <= now()
    RETURNING lease_id`);
  if (!claimed) return null;
  try {
    await queue.send(topic, traderPoll, {
      idempotencyKey: "trader-archive-tick-" + lease, delaySeconds, retentionSeconds: 3600,
    });
  } catch (error) {
    await (sqlite ? sqlite.query(st`UPDATE watch_feed SET refresh_after='-infinity',lease_id=NULL
      WHERE feed_key='job/trader-archive-schedule' AND lease_id=${lease}`) : sql!`UPDATE watch_feed SET refresh_after = '-infinity', lease_id = NULL
      WHERE feed_key = ${traderPollKey} AND lease_id = ${lease}`).catch(() => console.warn("Trader archive schedule release failed"));
    throw error;
  }
  return delaySeconds;
}

export async function wakeDeliveries(batchId: string) {
  await queue.send(topic, { drain: true }, {
    idempotencyKey: "deliver-" + batchId, delaySeconds: 2, retentionSeconds: 3600,
  });
}
