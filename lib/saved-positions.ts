import { publicStatement } from "./d1-public.ts";
import { getCache } from "@vercel/functions";
import { getCache as workerCache } from "../cloudflare/site/cache.mjs";
import { restoreMarketData, storeMarketData } from "./market-storage.ts";
import type { Position, Reading, Snapshot } from "./model.ts";
import { closeKey, readTraderArchiveProgress, type TraderArchiveProgress } from "./trader-archive.ts";
import { profiles } from "./catalog.ts";
import { databaseAvailable, db } from "./db.ts";
import { d1, d1Json } from "./d1.ts";
import { beijingDate, beijingMidnight, dayMs } from "./beijing-day.ts";

type PublicPosition = Pick<Position, "instrument" | "side" | "quantity" | "unit" | "leverage" | "entry" | "price" |
  "currency" | "margin" | "marginEstimated" | "pnl" | "openedAt" | "closedAt" | "source">;
type SavedPosition = {
  state: Reading["state"];
  checkedAt: string | null;
  updatedAt?: string;
  source?: Snapshot["source"];
  account?: Snapshot["account"];
  positions?: PublicPosition[];
};
export type SavedPositions = Record<string, SavedPosition | undefined>;
export type SnapshotCache = Pick<ReturnType<typeof getCache>, "get" | "set">;

// The dashboard, simulations and Telegram inline queries share this saved snapshot.
const cacheKey = "positions/public-snapshots/v5";
export const savedPositionCacheSeconds = 45;

// OpenNext bundles the SSR module before Wrangler applies its entry-point aliases.
const snapshotCache = () => process.env.CF_ARCHIVE_READER === "1" ? workerCache() : getCache();

function savedSnapshot({ state, snapshot }: Reading, checkedAt: string | null): SavedPosition {
  return {
    state, checkedAt, updatedAt: snapshot?.updatedAt, source: snapshot?.source,
    account: snapshot?.account,
    positions: Array.isArray(snapshot?.positions) ? snapshot.positions.map(({
      instrument, side, quantity, unit, leverage, entry, price, currency, margin, marginEstimated, pnl, openedAt, closedAt, source,
    }) => ({ instrument, side, quantity, unit, leverage, entry, price, currency, margin, marginEstimated, pnl, openedAt, closedAt, source })) : undefined,
  };
}

async function readSavedPositions(): Promise<SavedPositions> {
  if (!databaseAvailable()) return {};
  const exchange = await readTraderArchiveProgress().catch(() => null);
  const positions: SavedPositions = {};
  if (!exchange) return positions;
  for (const [key, progress] of exchange) {
    if (progress?.current) positions[key] = savedSnapshot(progress.current, progress.checkedAt);
  }
  return positions;
}

export async function savedPositions(cache?: SnapshotCache) {
  try {
    cache ??= snapshotCache();
    const saved = await cache.get(cacheKey);
    if (saved) return restoreMarketData(saved) as SavedPositions;
  } catch {
    // A cache failure falls back to a read of saved snapshots.
  }
  const saved = await readSavedPositions();
  if (Object.keys(saved).length) await cache?.set(cacheKey, storeMarketData(saved), { ttl: savedPositionCacheSeconds }).catch(() => undefined);
  return saved;
}

export async function savedCloses(now: number, cache?: SnapshotCache) {
  const midnight = beijingMidnight(now);
  const days = [beijingDate(midnight - dayMs), beijingDate(midnight - 2 * dayMs)];
  const key = "positions/consensus-close/v2/" + days[0];
  const closes = { yesterday: {} as SavedPositions, previous: {} as SavedPositions };
  if (!databaseAvailable()) return closes;
  try {
    cache ??= snapshotCache();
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
  const ttl = now - midnight < 120_000 ? 30 : 3600;
  await cache?.set(key, storeMarketData(closes), { ttl }).catch(() => undefined);
  return closes;
}
