import { getCache } from "@vercel/functions";
import { fromTicks } from "../market-storage.ts";
import { db } from "../db.ts";
import type { FollowCount, FollowOverview, FollowSide, SimulatedFollow } from "./types.ts";

const pageSize = 60;
export const emptyFollowOverview: FollowOverview = { signedIn: false, telegramBound: false, telegramActive: false, follows: [] };
export const followCountsTtl = 60;
type CountsBatch = { counts: FollowCount[]; expiresAt: number };

type StoredFollow = { entry_ticks?: [string, number] | null; exit_ticks?: [string, number] | null; id: string; trader_id: string; symbol: string; side: FollowSide; entry_price: number; virtual_margin: number;
  notify_on_exit: boolean; status: SimulatedFollow["status"]; created_at: string; closed_at: string | null; exit_price: number | null };

export function followId(input: unknown): input is string {
  return typeof input === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(input);
}

export async function followOverview(userId: string, cursor?: string): Promise<FollowOverview> {
  const [row] = await db()`SELECT u.tg_chat_id IS NOT NULL AS telegram_bound, u.is_tg_active AS telegram_active,
    coalesce((SELECT jsonb_agg(page ORDER BY status DESC,created_at DESC,id DESC) FROM (
      SELECT id,trader_id,symbol,side,entry_price,entry_ticks,exit_ticks,virtual_margin,notify_on_exit,status,created_at,closed_at,exit_price
      FROM user_follows f WHERE f.user_id=u.id AND (${cursor ?? null}::uuid IS NULL OR (f.status,f.created_at,f.id) < (
        SELECT status,created_at,id FROM user_follows WHERE user_id=u.id AND id=${cursor ?? null}::uuid
      )) ORDER BY status DESC,created_at DESC,id DESC LIMIT ${pageSize + 1}
    ) page), '[]'::jsonb) AS follows FROM users u WHERE u.id=${userId}::uuid AND u.merged_into IS NULL`;
  if (!row) return emptyFollowOverview;
  const rows = row.follows as StoredFollow[];
  const follows = rows.slice(0, pageSize).map(row => ({
    id: row.id, traderId: row.trader_id, symbol: row.symbol, side: row.side, entryPrice: row.entry_ticks ? fromTicks(row.entry_ticks) : row.entry_price,
    virtualMargin: row.virtual_margin, notifyOnExit: row.notify_on_exit, status: row.status,
    createdAt: new Date(row.created_at).toISOString(), closedAt: row.closed_at ? new Date(row.closed_at).toISOString() : null,
    exitPrice: row.exit_ticks ? fromTicks(row.exit_ticks) : row.exit_price,
  }));
  return { signedIn: true, telegramBound: row.telegram_bound, telegramActive: row.telegram_bound && row.telegram_active, follows,
    ...(rows.length > pageSize ? { nextCursor: follows.at(-1)?.id } : {}) };
}

export async function createSimulatedFollow(userId: string, data: {
  traderId: string; ref: string; symbol: string; side: FollowSide; price: number; margin: number; notify: boolean;
}) {
  const [row] = await db()`WITH owner AS (
    SELECT id,tg_chat_id IS NOT NULL AND is_tg_active AS can_notify
    FROM users WHERE id=${userId}::uuid AND merged_into IS NULL FOR UPDATE
  ), saved AS (
    INSERT INTO user_follows(user_id,trader_id,position_ref,symbol,side,entry_price,virtual_margin,notify_on_exit)
    SELECT id,${data.traderId},${data.ref},${data.symbol},${data.side},${data.price},${data.margin},${data.notify} FROM owner
    ON CONFLICT (user_id,trader_id,symbol,side) WHERE status='OPEN' DO NOTHING RETURNING notify_on_exit,id
  ) SELECT (SELECT id FROM saved) AS created_id, can_notify AND (EXISTS (SELECT 1 FROM saved WHERE notify_on_exit) OR EXISTS (
    SELECT 1 FROM user_follows WHERE user_id=owner.id AND trader_id=${data.traderId} AND symbol=${data.symbol}
      AND side=${data.side} AND status='OPEN' AND notify_on_exit
  )) AS wake FROM owner`;
  return row ? { wake: Boolean(row.wake), createdId: row.created_id } : null;
}

export async function simulatedFollowForClose(userId: string, follow: string) {
  const [row] = await db()`SELECT f.trader_id,f.symbol,f.side,f.status FROM user_follows f
    JOIN users u ON u.id=f.user_id AND u.merged_into IS NULL
    WHERE f.user_id=${userId}::uuid AND f.id=${follow}::uuid`;
  return row;
}

export async function closeSimulatedFollow(userId: string, follow: string, price: number | null) {
  await db()`WITH owner AS (
    SELECT id FROM users WHERE id=${userId}::uuid AND merged_into IS NULL FOR UPDATE
  ) UPDATE user_follows f SET status='CLOSED',closed_at=now(),exit_price=${price}
    FROM owner WHERE f.id=${follow}::uuid AND f.user_id=owner.id AND f.status='OPEN'`;
}

export async function publicFollowCounts() {
  const key = "simulated-follows/open-counts/v1";
  let cache;
  try {
    cache = getCache();
    const cached = await cache.get(key) as CountsBatch | null;
    if (Array.isArray(cached?.counts) && cached.expiresAt > Date.now()) return cached;
  } catch {
    // The indexed aggregate still serves requests if the runtime cache is unavailable.
  }
  const rows = await db()`SELECT trader_id,symbol,side,count(*)::int AS count
    FROM user_follows WHERE status='OPEN' GROUP BY trader_id,symbol,side`;
  const counts: FollowCount[] = rows.map(row => ({ traderId: row.trader_id, symbol: row.symbol, side: row.side, count: row.count }));
  const batch = { counts, expiresAt: Date.now() + followCountsTtl * 1000 };
  await cache?.set(key, batch, { ttl: followCountsTtl }).catch(() => undefined);
  return batch;
}
