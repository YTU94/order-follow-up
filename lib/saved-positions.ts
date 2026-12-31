import { publicStatement } from "./d1-public.ts";
import { getCache } from "../cloudflare/site/cache.mjs";
import { restoreMarketData, storeMarketData } from "./market-storage.ts";
import type { Position, Reading, Snapshot } from "./model.ts";
import { closeKey, readTraderArchiveProgress, traderCheckMaxAge, type TraderArchiveProgress } from "./trader-archive.ts";
import { profiles, usesBinanceHistory, type Profile } from "./catalog.ts";
import { readStored } from "./archive.ts";
import { tradeBookKey, type BookReading } from "./copy-trades.ts";
import { traderStatsDays } from "./trader-stats.ts";
import type { Settlement } from "./consensus-recommendation.ts";
import { databaseAvailable, db } from "./db.ts";
import { d1, d1Json, d1Timestamp } from "./d1.ts";
import { beijingDate, beijingMidnight, dayMs } from "./beijing-day.ts";

type PublicPosition = Pick<Position, "instrument" | "side" | "quantity" | "unit" | "leverage" | "entry" | "price" |
  "sizeEvidence" | "takeProfitPrice" | "stopLossPrice" | "currency" | "margin" | "marginEstimated" | "pnl" | "openedAt" | "closedAt" | "source">;
type SavedPosition = {
  state: Reading["state"];
  checkedAt: string | null;
  updatedAt?: string;
  source?: Snapshot["source"];
  account?: Snapshot["account"];
  closed30d?: Snapshot["closed30d"];
  settled?: boolean;
  positions?: PublicPosition[];
};
export type SavedPositions = Record<string, SavedPosition | undefined>;
export type SnapshotCache = Pick<ReturnType<typeof getCache>, "get" | "set">;

// The dashboard, simulations and Telegram inline queries share this saved snapshot.
const cacheKey = "positions/public-snapshots/v5";
export const savedPositionCacheSeconds = 45;

function savedSnapshot({ state, snapshot }: Reading, checkedAt: string | null): SavedPosition {
  return {
    state, checkedAt, updatedAt: snapshot?.updatedAt, source: snapshot?.source,
    account: snapshot?.account, closed30d: snapshot?.closed30d, settled: !!snapshot?.lastSettlement,
    positions: Array.isArray(snapshot?.positions) ? snapshot.positions.map(({
      instrument, side, quantity, unit, leverage, entry, price, currency, margin, marginEstimated, pnl, openedAt, closedAt, source,
      sizeEvidence, takeProfitPrice, stopLossPrice,
    }) => ({ instrument, side, quantity, unit, leverage, entry, price, currency, margin, marginEstimated, pnl, openedAt, closedAt, source,
      sizeEvidence, takeProfitPrice, stopLossPrice })) : undefined,
  };
}

export async function readSavedPositions(): Promise<SavedPositions> {
  if (!databaseAvailable()) return {};
  const exchange = await readTraderArchiveProgress().catch(() => null);
  const positions: SavedPositions = {};
  if (!exchange) return positions;
  for (const [key, progress] of exchange) {
    if (progress?.current) positions[key] = savedSnapshot(progress.current, progress.checkedAt);
  }
  return positions;
}

let pendingPositions: Promise<SavedPositions> | undefined;

export function savedPositions(cache?: SnapshotCache) {
  return pendingPositions ??= loadPositions(cache).finally(() => { pendingPositions = undefined; });
}

async function loadPositions(cache?: SnapshotCache) {
  try {
    cache ??= getCache();
    const saved = await cache.get(cacheKey);
    if (saved) return restoreMarketData(saved) as SavedPositions;
  } catch {
    // A cache failure falls back to a read of saved snapshots.
  }
  const saved = await readSavedPositions();
  if (Object.keys(saved).length) await cache?.set(cacheKey, storeMarketData(saved), { ttl: savedPositionCacheSeconds }).catch(() => undefined);
  return saved;
}

export async function savedTraderCloses(accounts: Profile[], now: number, live = false): Promise<Settlement[]> {
  if (!databaseAvailable()) return [];
  const keys = accounts.map(p => p.key);
  const from = beijingMidnight(now) - 1 - traderStatsDays * dayMs;
  const key = `positions/trader-samples/consensus-v2/${from}/${keys.join(",")}`;
  const cache = getCache();
  const saved = !live && await cache.get(key);
  if (saved && saved.at <= now) return saved.rows;
  const [profile] = accounts;
  if (profile.platform === "币安" && profile.source === "leader" && !usesBinanceHistory(profile)) {
    const { snapshot } = await readStored<BookReading>(tradeBookKey(profile.key));
    if (snapshot && snapshot.checkedAt <= now && now - snapshot.checkedAt < traderCheckMaxAge &&
        (snapshot.completePeriods || snapshot.periods.some(p => p.closedAt && p.closedAt <= from))) {
      const closed = snapshot.periods.filter(p => p.closedAt && p.closedAt >= from);
      if (closed.every(p => p.id) && new Set(closed.map(p => p.id)).size === closed.length) {
        const rows = closed.map(p => ({ ...p, seenAt: snapshot.checkedAt, source: "币安仓位历史" as const }));
        if (!live) await cache.set(key, { at: now, rows }, { ttl: 120 });
        return rows;
      }
    }
  }
  // A late settlement cannot enter an earlier decision, even if it closed inside the window.
  const start = new Date(from).toISOString(), end = new Date(now).toISOString();
  const sqlite = d1();
  const events = await (sqlite ? sqlite.query(publicStatement("consensusEvents",
    JSON.stringify(keys), d1Timestamp(start), d1Timestamp(end), d1Timestamp(end))) : db()`
    SELECT source, recorded_at, event->'close' AS closed FROM position_events
    WHERE account_key = ANY(${keys}::text[]) AND source_event_id IS NOT NULL AND kind = 'close'
      AND event_at BETWEEN ${start}::timestamptz AND ${end}::timestamptz AND recorded_at<=${end}::timestamptz AND event ? 'close'`);
  const rows = events.map(row => ({ ...d1Json(row.closed), source: row.source, seenAt: Date.parse(row.recorded_at) }));
  if (!live) await cache.set(key, { at: now, rows }, { ttl: 120 });
  return rows;
}

const pendingCloses = new Map<string, ReturnType<typeof loadCloses>>();

export function savedCloses(now: number, cache?: SnapshotCache) {
  const midnight = beijingMidnight(now);
  const days = [beijingDate(midnight - dayMs), beijingDate(midnight - 2 * dayMs)];
  const key = "positions/consensus-close/v2/" + days[0];
  let pending = pendingCloses.get(key);
  if (!pending) {
    pending = loadCloses(key, days, now - midnight, cache).finally(() => pendingCloses.delete(key));
    pendingCloses.set(key, pending);
  }
  return pending;
}

async function loadCloses(key: string, days: string[], sinceMidnight: number, cache?: SnapshotCache) {
  const closes = { yesterday: {} as SavedPositions, previous: {} as SavedPositions };
  if (!databaseAvailable()) return closes;
  try {
    cache ??= getCache();
    const saved = await cache.get(key);
    if (saved) return restoreMarketData(saved) as typeof closes;
  } catch { /* Read both days from the archive on cache failure. */ }
  const keys = new Map(profiles.map(profile => [closeKey(profile.key), profile.key]));
  const sqlite = d1();
  const rows = await (sqlite ? sqlite.query(publicStatement("consensusCloses", days[0], days[1], JSON.stringify([...keys.keys()]))) : db()`
    SELECT day::text AS day, feed_key, packet FROM watch_daily
    WHERE day = ANY(${days}::date[]) AND feed_key = ANY(${[...keys.keys()]}::text[])`);
  for (const row of rows) {
    const account = keys.get(row.feed_key);
    const progress = (sqlite ? d1Json(row.packet) : row.packet) as TraderArchiveProgress;
    if (!account || !progress?.current) continue;
    const saved = row.day === days[0] ? closes.yesterday : closes.previous;
    saved[account] = savedSnapshot(progress.current, progress.checkedAt);
  }
  // Let writes already in flight at midnight settle before caching for longer.
  const ttl = sinceMidnight < 120_000 ? 30 : 3600;
  await cache?.set(key, storeMarketData(closes), { ttl }).catch(() => undefined);
  return closes;
}
