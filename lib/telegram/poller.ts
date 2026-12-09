import { db } from "../db";
import { profiles, type Profile } from "../catalog";
import { traderSlug } from "../topics";
import { positionFeed } from "../upstream";
import { observationEvents, quantities, type Observation } from "./events";
import { flushAlerts } from "./notifier";
import { subscriptionTargetIds, targetById } from "./targets";

async function observe(profile: Profile) {
  const reading = await positionFeed(profile, "current");
  if (reading.state !== "fresh" || !reading.snapshot) return;
  const { updatedAt, source } = reading.snapshot;
  if (Date.now()-Date.parse(updatedAt)>10*60000) return;
  const holdings = quantities(reading.snapshot);
  if (!holdings) return;
  const [prior] = await db()`SELECT observed_at,source,holdings FROM telegram_observations WHERE account=${profile.key}`;
  const prev: Observation | undefined = prior && { at: new Date(prior.observed_at).toISOString(), source: prior.source, holdings: prior.holdings };
  if (prev && Date.parse(prev.at)>=Date.parse(updatedAt)) return;
  const events = observationEvents(profile,prev,{at:updatedAt,source,holdings});
  // Advance the baseline and enqueue deliveries together. A competing worker must match the same prior snapshot.
  await db()`WITH advanced AS (
    INSERT INTO telegram_observations(account,observed_at,source,holdings) VALUES(${profile.key},${updatedAt},${source},${JSON.stringify(holdings)}::jsonb)
    ON CONFLICT(account) DO UPDATE SET observed_at=excluded.observed_at,source=excluded.source,holdings=excluded.holdings
    WHERE telegram_observations.observed_at=${prev?.at ?? null}::timestamptz AND telegram_observations.observed_at<excluded.observed_at RETURNING account
  ) SELECT telegram_enqueue(${JSON.stringify(events)}::jsonb) FROM advanced`;
}

export async function pollSubscribers(batchId: string) {
  const rows = await db()`SELECT DISTINCT s.target_id FROM trader_subscriptions s JOIN telegram_subscribers u USING(chat_id)
    WHERE u.is_active AND s.target_id=ANY(${subscriptionTargetIds}::text[])`;
  if (!rows.length) return { active: false, sent: 0 };
  const ids = new Set(rows.map(row => String(row.target_id)));
  const all = [...ids].some(id => targetById(id)?.kind === "watch");
  const results = await Promise.allSettled(profiles.filter(p => all || ids.has(traderSlug(p))).map(observe));
  const { sent } = await flushAlerts(batchId);
  if (results.some(r => r.status === "rejected")) throw new Error("A subscribed feed could not be processed");
  return { active: true, sent };
}
