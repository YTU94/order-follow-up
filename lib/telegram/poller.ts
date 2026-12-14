import { db } from "../db.ts";
import { profiles, type Profile } from "../catalog.ts";
import { telegramRecentMs } from "../liuyuan-telegram.ts";
import { traderSlug } from "../topics.ts";
import { positionFeed } from "../upstream.ts";
import { observationEvents, quantities, type Observation } from "./events.ts";
import { flushAlerts } from "./notifier.ts";
import { wakePoll } from "./schedule.ts";
import { subscriptionTargetIds, targetById } from "./targets.ts";

async function observe(profile: Profile, webhooks: boolean) {
  const reading = await positionFeed(profile, "current");
  if (!reading.snapshot || reading.state === "stale") return;
  const { updatedAt, source } = reading.snapshot;
  const maxAge = profile.source === "telegram" ? telegramRecentMs : 10 * 60_000;
  if (Date.now() - Date.parse(updatedAt) > maxAge) return;
  const holdings = quantities(reading.snapshot);
  if (!holdings) return;
  const [prior] = await db()`SELECT observed_at,source,holdings FROM telegram_observations WHERE account=${profile.key}`;
  const prev: Observation | undefined = prior && { at: new Date(prior.observed_at).toISOString(), source: prior.source, holdings: prior.holdings };
  if (prev && Date.parse(prev.at)>=Date.parse(updatedAt)) return;
  const events = JSON.stringify(observationEvents(profile,prev,{at:updatedAt,source,holdings}));
  // Advance the baseline and enqueue deliveries together. A competing worker must match the same prior snapshot.
  await db()`WITH advanced AS (
    INSERT INTO telegram_observations(account,observed_at,source,holdings) VALUES(${profile.key},${updatedAt},${source},${JSON.stringify(holdings)}::jsonb)
    ON CONFLICT(account) DO UPDATE SET observed_at=excluded.observed_at,source=excluded.source,holdings=excluded.holdings
    WHERE telegram_observations.observed_at=${prev?.at ?? null}::timestamptz AND telegram_observations.observed_at<excluded.observed_at RETURNING account
  ) SELECT telegram_enqueue(${events}::jsonb),
    CASE WHEN ${webhooks} THEN notification_enqueue(${events}::jsonb) END FROM advanced`;
}

export async function pollSubscribers(batchId: string) {
  let rows;
  try {
    rows = await db()`SELECT DISTINCT s.target_id, true AS telegram FROM trader_subscriptions s JOIN telegram_subscribers u USING(chat_id)
      WHERE u.is_active AND s.target_id=ANY(${subscriptionTargetIds}::text[])
      UNION ALL SELECT DISTINCT target_id, false AS telegram FROM notification_channels
      WHERE target_id=ANY(${subscriptionTargetIds}::text[])`;
  } finally {
    // Keep the next tick queued when subscription status is temporarily unknown.
    if (!rows || rows.length > 0) await wakePoll();
  }
  if (!rows.length) return { active: false, sent: 0 };
  const telegram = rows.some(row => row.telegram === true);
  const webhooks = rows.some(row => row.telegram === false);
  const ids = new Set(rows.map(row => String(row.target_id)));
  const all = [...ids].some(id => targetById(id)?.kind === "watch");
  const results = await Promise.allSettled(profiles.filter(p => all || ids.has(traderSlug(p))).map(p => observe(p, webhooks)));
  const { sent } = await flushAlerts(batchId, telegram, webhooks);
  if (results.some(r => r.status === "rejected")) throw new Error("A subscribed feed could not be processed");
  return { active: telegram, sent };
}
