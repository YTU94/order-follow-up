import { marketJson } from "./market-storage.ts";
import { setTimeout } from "node:timers/promises";
import { db } from "./db.ts";

type Packet = { state: string; snapshot: unknown };
const unavailable = { state: "unavailable", snapshot: null } as const;

function stale<T extends Packet>(packet: T): T {
  return packet.snapshot ? { ...packet, state: "stale" } : packet;
}

async function readStored<T extends Packet>(key: string, keepStatusWhileRefreshing: boolean): Promise<T | typeof unavailable> {
  try {
    const [row] = await db()`SELECT packet, refresh_after > now() AS valid FROM watch_feed WHERE feed_key = ${key}`;
    const packet = row?.packet as T | undefined;
    if (packet) return row.valid || keepStatusWhileRefreshing ? packet : stale(packet);
  } catch {
    console.warn("Feed archive read unavailable", key);
  }
  return unavailable;
}

// Only fixed first-page feeds enter the archive. Arbitrary pagination cursors never become keys.
export async function storedFeed<T extends Packet>(
  key: string, seconds: number, load: (last?: T) => Promise<T>,
  { onSaved, keepStatusWhileRefreshing = false }: { onSaved?: (packet: T, previous?:T) => Promise<void>; keepStatusWhileRefreshing?: boolean } = {},
): Promise<T | typeof unavailable> {
  if (!process.env.DATABASE_URL) return load();
  const lease = crypto.randomUUID();
  let row;
  try {
    [row] = await db()`
      WITH claim AS (
        INSERT INTO watch_feed (feed_key, lease_id, lease_until)
        VALUES (${key}, ${lease}, now() + interval '45 seconds')
        ON CONFLICT (feed_key) DO UPDATE SET lease_id = EXCLUDED.lease_id, lease_until = EXCLUDED.lease_until
        WHERE watch_feed.refresh_after <= now() AND watch_feed.lease_until <= now()
        RETURNING packet
      )
      SELECT packet, true AS owner, false AS valid FROM claim UNION ALL
      SELECT packet, false, refresh_after > now() FROM watch_feed
      WHERE feed_key = ${key} AND NOT EXISTS (SELECT 1 FROM claim)`;
  } catch {
    console.warn("Feed archive read unavailable", key);
    return load();
  }
  const last = (row?.packet ?? undefined) as T | undefined;
  if (!row?.owner) {
    if (last) return row?.valid || keepStatusWhileRefreshing ? last : stale(last);
    await setTimeout(750);
    return readStored<T>(key, keepStatusWhileRefreshing);
  }
  const incoming = await load(last);
  const failed = incoming.state === "unavailable";
  const result = failed && last?.snapshot ? stale(last) : incoming;
  try {
    const [saved] = await db()`
      WITH saved AS (
        UPDATE watch_feed SET packet = ${marketJson(result)}::jsonb, lease_id = NULL, lease_until = '-infinity',
          refresh_after = now() + make_interval(secs => ${failed ? 15 : seconds}::int),
          collected_at = CASE WHEN ${failed} THEN collected_at ELSE now() END
        WHERE feed_key = ${key} AND lease_id = ${lease} RETURNING feed_key, packet
      ), archived AS (
        INSERT INTO watch_daily (day, feed_key, packet)
        SELECT (now() AT TIME ZONE 'UTC')::date, feed_key, packet FROM saved WHERE ${Boolean(incoming.snapshot)}
        ON CONFLICT (day, feed_key) DO UPDATE SET packet = EXCLUDED.packet, collected_at = EXCLUDED.collected_at
        WHERE watch_daily.packet->>'state' = 'stale' AND EXCLUDED.packet->>'state' IN ('fresh', 'quiet')
      )
      SELECT 1 FROM saved`;
    if (!saved) return readStored<T>(key, keepStatusWhileRefreshing);
    await onSaved?.(result,last);
  } catch { console.warn("Feed archive write unavailable", key); }
  return result;
}

export async function trimArchive() {
  await db()`DELETE FROM watch_daily WHERE day < (now() AT TIME ZONE 'UTC')::date - 89`;
}
