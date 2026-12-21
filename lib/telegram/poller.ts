import { marketJson } from "../market-storage.ts";
import { db } from "../db.ts";
import { profiles, type Profile } from "../catalog.ts";
import { traderSlug } from "../topics.ts";
import { readTraderPositions } from "../trader-archive.ts";
import { positionFeed } from "../upstream.ts";
import { followExitEvents, observationEvents, quantities, telegramEvents, type Observation } from "./events.ts";
import { prepareTelegramNotifications } from "./notification-mode.ts";
import { flushAlerts } from "./notifier.ts";
import { wakePoll } from "./schedule.ts";
import { allTradersTarget, subscriptionTargetIds, targetById, telegramTargetIds } from "./targets.ts";

async function observe(profile: Profile, webhooks: boolean, follows: boolean) {
  // A failed Neon query must fail the Worker tick instead of looking like an idle feed.
  const read = process.env.CF_PRIVATE_SERVICE === "1" ? readTraderPositions : positionFeed;
  const reading = await read(profile, "current");
  if (!reading.snapshot || reading.state === "stale") return;
  const { updatedAt, source } = reading.snapshot;
  const maxAge = 10 * 60_000;
  if (Date.now() - Date.parse(updatedAt) > maxAge) return;
  const holdings = quantities(reading.snapshot);
  if (!holdings) return;
  const [prior] = await db()`SELECT observed_at,source,holdings FROM telegram_observations WHERE account=${profile.key}`;
  const prev: Observation | undefined = prior && { at: new Date(prior.observed_at).toISOString(), source: prior.source, holdings: prior.holdings };
  if (prev && Date.parse(prev.at)>=Date.parse(updatedAt)) return;
  const events = observationEvents(profile,prev,{at:updatedAt,source,holdings});
  const exits = follows ? followExitEvents(events) : [];
  // Advance the baseline and enqueue deliveries together. A competing worker must match the same prior snapshot.
  const [updated] = await db()`WITH advanced AS (
    INSERT INTO telegram_observations(account,observed_at,source,holdings) VALUES(${profile.key},${updatedAt},${source},${marketJson(holdings)}::jsonb)
    ON CONFLICT(account) DO UPDATE SET observed_at=excluded.observed_at,source=excluded.source,holdings=excluded.holdings
    WHERE telegram_observations.observed_at=${prev?.at ?? null}::timestamptz AND telegram_observations.observed_at<excluded.observed_at RETURNING account
  ) SELECT telegram_enqueue(${JSON.stringify(telegramEvents(events))}::jsonb),
    CASE WHEN ${webhooks} THEN notification_enqueue(${JSON.stringify(events)}::jsonb) END,
    CASE WHEN ${exits.length > 0} THEN follow_exit_enqueue(${JSON.stringify(exits)}::jsonb) END AS exits FROM advanced`;
  return Number(updated?.exits) > 0;
}

export async function pollSubscribers(batchId: string, deliver: (
  id: string, telegram: boolean, webhooks: boolean, exits: boolean,
) => Promise<{ sent: number }> = flushAlerts) {
  let rows;
  try {
    await prepareTelegramNotifications();
    rows = await db()`SELECT DISTINCT s.target_id, true AS telegram, false AS follow_exit, false AS exit_due
      FROM trader_subscriptions s JOIN telegram_subscribers u USING(chat_id)
      WHERE u.is_active AND s.target_id=ANY(${telegramTargetIds}::text[])
        AND u.notification_mode=CASE WHEN s.target_id=${allTradersTarget} THEN 'all' ELSE 'selected' END
      UNION ALL SELECT DISTINCT target_id, false, false, false FROM notification_channels
      WHERE target_id=ANY(${subscriptionTargetIds}::text[])
      UNION ALL SELECT DISTINCT f.trader_id, NULL::boolean, true, EXISTS (
        SELECT 1 FROM follow_exit_deliveries d JOIN user_follows pending ON pending.id=d.follow_id
        JOIN users recipient ON recipient.id=pending.user_id
        LEFT JOIN telegram_subscribers mode ON mode.chat_id=recipient.tg_chat_id
        WHERE d.status='pending' AND d.due_at<=now() AND d.occurred_at>=now()-interval '30 minutes'
          AND pending.status='OPEN' AND pending.notify_on_exit AND recipient.tg_chat_id IS NOT NULL AND recipient.is_tg_active
          AND mode.notification_mode IS DISTINCT FROM 'off'
          AND d.occurred_at>=COALESCE(mode.notifications_since,'-infinity')
      ) FROM user_follows f JOIN users u ON u.id=f.user_id
      LEFT JOIN telegram_subscribers mode ON mode.chat_id=u.tg_chat_id
      WHERE f.status='OPEN' AND f.notify_on_exit AND u.tg_chat_id IS NOT NULL AND u.is_tg_active
        AND mode.notification_mode IS DISTINCT FROM 'off'
        AND f.trader_id=ANY(${profiles.map(profile => profile.key)}::text[])`;
  } finally {
    // Keep the next tick queued when subscription status is temporarily unknown.
    if (!rows || rows.length > 0) await wakePoll();
  }
  if (!rows.length) return { active: false, sent: 0 };
  const telegram = rows.some(row => row.telegram === true);
  const webhooks = rows.some(row => row.telegram === false);
  const ids = new Set(rows.filter(row => !row.follow_exit).map(row => String(row.target_id)));
  const followIds = new Set(rows.filter(row => row.follow_exit).map(row => String(row.target_id)));
  const all = ids.has(allTradersTarget) || [...ids].some(id => targetById(id)?.kind === "watch");
  const results = await Promise.allSettled(profiles.filter(p => all || ids.has(traderSlug(p)) || followIds.has(p.key))
    .map(p => observe(p, webhooks, followIds.has(p.key))));
  const exitsDue = rows.some(row => row.exit_due) || results.some(result => result.status === "fulfilled" && result.value);
  const { sent } = await deliver(batchId, telegram, webhooks, exitsDue);
  if (results.some(r => r.status === "rejected")) throw new Error("A subscribed feed could not be processed");
  return { active: telegram || followIds.size > 0, sent };
}
