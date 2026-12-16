import { getCache } from "@vercel/functions";
import { restoreMarketData, storeMarketData } from "./market-storage.ts";
import { db } from "./db.ts";
import type { Position, Reading, Snapshot } from "./model.ts";
import { readTraderArchiveProgress } from "./trader-archive.ts";

type PublicPosition = Pick<Position, "instrument" | "side" | "quantity" | "unit" | "leverage" | "entry" | "price" | "openedAt" | "closedAt">;
type SavedPosition = {
  state: Reading["state"];
  checkedAt: string | null;
  updatedAt?: string;
  source?: Snapshot["source"];
  positions?: PublicPosition[];
};
export type SavedPositions = Record<string, SavedPosition | undefined>;
export type SnapshotCache = Pick<ReturnType<typeof getCache>, "get" | "set">;

// The dashboard, simulations and Telegram inline queries share this saved snapshot.
const cacheKey = "positions/public-snapshots/v3";
export const savedPositionCacheSeconds = 45;

function savedSnapshot({ state, snapshot }: Reading, checkedAt: string | null): SavedPosition {
  return {
    state, checkedAt, updatedAt: snapshot?.updatedAt, source: snapshot?.source,
    positions: Array.isArray(snapshot?.positions) ? snapshot.positions.map(({ instrument, side, quantity, unit, leverage, entry, price, openedAt, closedAt }) =>
      ({ instrument, side, quantity, unit, leverage, entry, price, openedAt, closedAt })) : undefined,
  };
}

async function savedLiuyuanPosition() {
  const [row] = await db()`SELECT packet, collected_at FROM watch_feed WHERE feed_key = 'positions/liuyuan/current/telegram'`;
  if (!row?.packet) return;
  return savedSnapshot(row.packet as Reading, row.collected_at ? new Date(row.collected_at).toISOString() : null);
}

async function readSavedPositions(): Promise<SavedPositions> {
  if (!process.env.DATABASE_URL) return {};
  const [exchange, liuyuan] = await Promise.allSettled([readTraderArchiveProgress(), savedLiuyuanPosition()]);
  const positions: SavedPositions = {};
  if (exchange.status === "fulfilled") {
    for (const [key, progress] of exchange.value) {
      if (progress?.current) positions[key] = savedSnapshot(progress.current, progress.checkedAt);
    }
  }
  if (liuyuan.status === "fulfilled" && liuyuan.value) positions.liuyuan = liuyuan.value;
  return positions;
}

export async function savedPositions(cache?: SnapshotCache) {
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
