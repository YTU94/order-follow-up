import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { db } from "./db.ts";
import type { TraderRequestPlatform } from "./trader-request-verification.ts";

let schema: Promise<void> | undefined;

function prepare(sql: ReturnType<typeof db>) {
  return schema ??= (async () => {
    const [row] = await sql`SELECT to_regclass('trader_tracking_requests') IS NOT NULL
      AND to_regclass('trader_request_challenges') IS NOT NULL AS ready`;
    if (!row.ready) await sql.query(await readFile(join(process.cwd(), "db/005-trader-requests.sql"), "utf8"));
  })().catch(error => { schema = undefined; throw error; });
}

export async function consumeTraderChallenge(signature: string, expiresAt: Date) {
  const sql = db();
  await prepare(sql);
  const [consumed] = await sql`WITH expired AS (
      DELETE FROM trader_request_challenges WHERE expires_at <= now()
    )
    INSERT INTO trader_request_challenges (signature, expires_at)
    SELECT ${signature}, ${expiresAt.toISOString()}::timestamptz WHERE ${expiresAt.toISOString()}::timestamptz > now()
    ON CONFLICT DO NOTHING RETURNING signature`;
  return Boolean(consumed);
}

export async function saveTraderRequest({ platform, traderId, name }: {
  platform: TraderRequestPlatform; traderId: string; name?: string;
}) {
  const [saved] = await db()`INSERT INTO trader_tracking_requests (platform, trader_id, trader_name)
    VALUES (${platform}, ${traderId}, ${name?.slice(0, 120) ?? null})
    ON CONFLICT (platform, trader_id) DO NOTHING RETURNING trader_id`;
  return Boolean(saved);
}
