import { neon } from "@neondatabase/serverless";

type Packet = { state: string; snapshot: unknown };
function db() {
  return neon(process.env.DATABASE_URL!, { fetchOptions: { cache: "no-store", signal: AbortSignal.timeout(4500) } });
}

function stale<T extends Packet>(packet: T): T {
  return packet.snapshot ? { ...packet, state: "stale" } : packet;
}

// Only fixed first-page feeds enter the archive. Arbitrary pagination cursors never become keys.
export async function storedFeed<T extends Packet>(key: string, seconds: number, load: () => Promise<T>): Promise<T> {
  if (!process.env.DATABASE_URL) return load();
  const lease = crypto.randomUUID();
  let last: T | undefined;
  try {
    const [row] = await db()`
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
    last = row?.packet ?? undefined;
    if (!row?.owner) {
      if (last) return row.valid ? last : stale(last);
      return load();
    }
  } catch {
    console.warn("Feed archive read unavailable", key);
    return load();
  }
  const incoming = await load();
  const failed = incoming.state === "unavailable";
  const result = failed && last?.snapshot ? stale(last) : incoming;
  try {
    await db()`
      WITH saved AS (
        UPDATE watch_feed SET packet = ${JSON.stringify(result)}::jsonb, lease_id = NULL, lease_until = '-infinity',
          refresh_after = now() + make_interval(secs => ${failed ? 15 : seconds}::int),
          collected_at = CASE WHEN ${failed} THEN collected_at ELSE now() END
        WHERE feed_key = ${key} AND lease_id = ${lease} RETURNING feed_key, packet
      )
      INSERT INTO watch_daily (day, feed_key, packet)
      SELECT (now() AT TIME ZONE 'UTC')::date, feed_key, packet FROM saved WHERE ${Boolean(incoming.snapshot)}
      ON CONFLICT DO NOTHING`;
  } catch { console.warn("Feed archive write unavailable", key); }
  return result;
}

export async function trimArchive() {
  await db()`DELETE FROM watch_daily WHERE day < (now() AT TIME ZONE 'UTC')::date - 89`;
}
