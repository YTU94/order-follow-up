import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Profile } from "./catalog.ts";
import { round2 } from "./numbers.ts";
import { db } from "./db.ts";
import type { Reading } from "./model.ts";
import { followTarget, followUnit, type FollowTarget } from "./position-follow.ts";
import { readTraderPositions } from "./trader-archive.ts";

let schema: Promise<void> | undefined;

function prepare(sql: ReturnType<typeof db>) {
  return schema ??= (async () => {
    const [row] = await sql`SELECT to_regclass('position_follow_verifications') IS NOT NULL AND EXISTS (
      SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('position_follow_verifications')
        AND attname='quantity_ticks' AND NOT attisdropped
    ) AS ready`;
    if (!row.ready) {
      await sql.query(await readFile(join(process.cwd(), "db/008-position-follows.sql"), "utf8"));
      await sql.query(await readFile(join(process.cwd(), "db/013-market-precision.sql"), "utf8"));
    }
  })().catch(error => { schema = undefined; throw error; });
}

export async function currentFollowTarget(profile: Profile, ref: string) {
  let reading: Reading | undefined;
  if (profile.source === "telegram") {
    const [row] = await db()`SELECT packet FROM watch_feed WHERE feed_key = ${`positions/${profile.key}/current/telegram`}`;
    reading = row?.packet as Reading | undefined;
  } else {
    reading = await readTraderPositions(profile, "current");
  }
  if (reading?.state !== "fresh" && reading?.state !== "quiet") return null;
  for (const position of reading.snapshot.positions) {
    const target = followTarget(profile.platform, position);
    if (target?.ref === ref) return target;
  }
  return null;
}

export async function savePositionFollow(profile: Profile, target: FollowTarget, uid: string,
  amounts: { quantity: string; entry: string }[], verifiedAt: Date) {
  const digest = createHmac("sha256", process.env.CRON_SECRET!).update(`position-follow/${target.platform}/${uid}`).digest("hex");
  const unit = followUnit(target);
  const sql = db();
  await prepare(sql);
  const [saved] = await sql`INSERT INTO position_follow_verifications AS previous
    (platform, uid_digest, trader_key, position_ref, instrument, side, quantity, quantity_unit, entry_price, verified_at)
    SELECT ${target.platform}, ${digest}, ${profile.key}, ${target.ref}, ${target.instrument}, ${target.side},
      sum(quantity), ${unit}, CASE WHEN count(*) = 1 THEN max(entry) ELSE sum(quantity * entry) / sum(quantity) END,
      ${verifiedAt.toISOString()}::timestamptz
    FROM jsonb_to_recordset(${JSON.stringify(amounts)}::jsonb) AS positions(quantity numeric, entry numeric)
    ON CONFLICT (platform, uid_digest, trader_key, position_ref) DO UPDATE SET
      quantity = CASE WHEN EXCLUDED.verified_at >= previous.verified_at THEN EXCLUDED.quantity ELSE previous.quantity END,
      quantity_ticks = CASE WHEN EXCLUDED.verified_at >= previous.verified_at THEN EXCLUDED.quantity_ticks ELSE previous.quantity_ticks END,
      entry_ticks = CASE WHEN EXCLUDED.verified_at >= previous.verified_at THEN EXCLUDED.entry_ticks ELSE previous.entry_ticks END,
      entry_price = CASE WHEN EXCLUDED.verified_at >= previous.verified_at THEN EXCLUDED.entry_price ELSE previous.entry_price END,
      verified_at = greatest(EXCLUDED.verified_at, previous.verified_at)
    RETURNING trim_scale(quantity)::text AS quantity, trim_scale(entry_price)::text AS entry, verified_at`;
  const receipt = (value: string) => String(round2(Number(value)) || "<0.01");
  return { quantity: receipt(saved.quantity), entry: receipt(saved.entry), unit, verifiedAt: new Date(saved.verified_at).toISOString() };
}
