import { AsyncLocalStorage } from "node:async_hooks";
import { publicStatement } from "./d1-public.ts";
import { marketJson } from "./market-storage.ts";
import { setTimeout } from "node:timers/promises";
import { databaseAvailable, db } from "./db.ts";
import { d1, d1Json, statement as st } from "./d1.ts";

export const collectorLease = new AsyncLocalStorage<{ job: string; slot: number }>();

type Packet = { state: string; snapshot: unknown; refreshFailed?: boolean; retrySeconds?: number };
const unavailable = { state: "unavailable", snapshot: null } as const;

function stale<T extends Packet>(packet: T): T {
  return packet.snapshot ? { ...packet, state: "stale" } : packet;
}

export async function readStored<T extends Packet>(key: string, withinAge?: (packet: T) => boolean): Promise<T | typeof unavailable> {
  try {
    const sqlite = d1();
    const [row] = await (sqlite ? sqlite.query(publicStatement("feedPacket", key)) : db()`SELECT packet, refresh_after > now() AS valid FROM watch_feed WHERE feed_key = ${key}`);
    const packet = (sqlite ? d1Json(row?.packet) : row?.packet) as T | undefined;
    // Some supplements have a shorter refresh lease than their usable observation age.
    if (packet) return (withinAge ? withinAge(packet) : row.valid) ? packet : stale(packet);
  } catch {
    console.warn("Feed archive read unavailable", key);
  }
  return unavailable;
}

// Only fixed first-page feeds enter the archive. Arbitrary pagination cursors never become keys.
export async function storedFeed<T extends Packet>(
  key: string, seconds: number, load: (last?: T) => Promise<T>,
  { onSaved }: { onSaved?: (packet: T, previous?:T) => Promise<void> } = {},
): Promise<T | typeof unavailable> {
  // The rendering Worker has no lease or write privileges.
  if (process.env.CF_ARCHIVE_READER === "1") return load();
  if (!databaseAvailable()) return load();
  const sqlite = d1();
  const parent = collectorLease.getStore();
  let lease: string | null = crypto.randomUUID();
  let row;
  try {
    if (sqlite) {
      // Only the account's minute job refreshes these feeds. Cold starts and other callers take the feed lease.
      if (parent && (key === `copy-trades/${parent.job}` || key === `positions/${parent.job}/binance-public`)) {
        [row] = await sqlite.query(st`SELECT packet,refresh_after,
          refresh_after>strftime('%Y-%m-%dT%H:%M:%f000Z') AS valid,
          refresh_after<=strftime('%Y-%m-%dT%H:%M:%f000Z') AS owner
          FROM watch_feed WHERE feed_key=${key} AND lease_id IS NULL AND lease_until<=strftime('%Y-%m-%dT%H:%M:%f000Z')`);
        if (row) lease = null;
      }
      if (!row) {
        const [claimed, stored] = await sqlite.batch([
          st`INSERT INTO watch_feed(feed_key,lease_id,lease_until)
            VALUES (${key},${lease},strftime('%Y-%m-%dT%H:%M:%f000Z','now','+45 seconds'))
            ON CONFLICT(feed_key) DO UPDATE SET lease_id=excluded.lease_id,lease_until=excluded.lease_until
            WHERE watch_feed.refresh_after<=strftime('%Y-%m-%dT%H:%M:%f000Z') AND watch_feed.lease_until<=strftime('%Y-%m-%dT%H:%M:%f000Z')
            RETURNING packet,1 AS owner,0 AS valid`,
          st`SELECT packet,0 AS owner,refresh_after>strftime('%Y-%m-%dT%H:%M:%f000Z') AS valid FROM watch_feed WHERE feed_key=${key}`,
        ]);
        row = claimed.results[0] ?? stored.results[0];
      }
    } else [row] = await db()`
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
  const last = (sqlite ? d1Json(row?.packet) : row?.packet ?? undefined) as T | undefined;
  if (!row?.owner) {
    if (last) return row?.valid ? last : stale(last);
    await setTimeout(750);
    return readStored<T>(key);
  }
  const incoming = await load(last);
  // A partial response can still show another feed while its primary read failed.
  const failed = incoming.state === "unavailable" || incoming.refreshFailed === true;
  const ttl = failed ? incoming.retrySeconds ?? 15 : seconds;
  const result = failed && !incoming.snapshot && last?.snapshot ? stale(last) : incoming;
  try {
    const packet = marketJson(result);
    let saved;
    if (sqlite) {
      const [updated] = await sqlite.batch([
        st`UPDATE watch_feed SET packet=${packet},lease_id=NULL,lease_until='-infinity',
          refresh_after=strftime('%Y-%m-%dT%H:%M:%f000Z','now',${`+${ttl} seconds`}),
          collected_at=CASE WHEN ${failed} THEN collected_at ELSE strftime('%Y-%m-%dT%H:%M:%f000Z') END
          WHERE feed_key=${key} AND lease_id IS ${lease}
            AND (lease_id IS NOT NULL OR (refresh_after=${row.refresh_after ?? null} AND EXISTS (
              SELECT 1 FROM cf_jobs WHERE job=${parent?.job ?? null} AND slot=${parent?.slot ?? null}
                AND watch_feed.feed_key IN ('copy-trades/'||job,'positions/'||job||'/binance-public')
                AND owner='cloudflare' AND leased_until>strftime('%Y-%m-%dT%H:%M:%f000Z')
            ))) RETURNING feed_key`,
        st`INSERT INTO watch_daily(day,feed_key,packet)
          SELECT date('now'),feed_key,packet FROM watch_feed WHERE feed_key=${key} AND changes()=1
            AND ${!failed && Boolean(incoming.snapshot)}
          ON CONFLICT(day,feed_key) DO UPDATE SET packet=excluded.packet,collected_at=excluded.collected_at
          WHERE watch_daily.packet->>'state'='stale' AND excluded.packet->>'state'='fresh'`,
      ]);
      saved = updated.results[0];
    } else [saved] = await db()`
      WITH saved AS (
        UPDATE watch_feed SET packet = ${packet}::jsonb, lease_id = NULL, lease_until = '-infinity',
          refresh_after = now() + make_interval(secs => ${ttl}::int),
          collected_at = CASE WHEN ${failed} THEN collected_at ELSE now() END
        WHERE feed_key = ${key} AND lease_id = ${lease} RETURNING feed_key, packet
      ), archived AS (
        INSERT INTO watch_daily (day, feed_key, packet)
        SELECT (now() AT TIME ZONE 'UTC')::date, feed_key, packet FROM saved WHERE ${!failed && Boolean(incoming.snapshot)}
        ON CONFLICT (day, feed_key) DO UPDATE SET packet = EXCLUDED.packet, collected_at = EXCLUDED.collected_at
        WHERE watch_daily.packet->>'state' = 'stale' AND EXCLUDED.packet->>'state' = 'fresh'
      )
      SELECT 1 FROM saved`;
    if (!saved) return readStored<T>(key);
    await onSaved?.(result,last);
  } catch { console.warn("Feed archive write unavailable", key); }
  return result;
}

export async function trimArchive() {
  const sqlite = d1();
  if (sqlite) await sqlite.query(st`DELETE FROM watch_daily WHERE day<date('now','-89 days')`);
  else await db()`DELETE FROM watch_daily WHERE day < (now() AT TIME ZONE 'UTC')::date - 89`;
}
