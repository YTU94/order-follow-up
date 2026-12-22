import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { db } from "./db.ts";
import { d1, d1Timestamp, statement as st } from "./d1.ts";
import type { TraderRequestPlatform } from "./trader-request-verification.ts";

let schema: Promise<void> | undefined;

function prepare(sql: ReturnType<typeof db>) {
  return schema ??= (async () => {
    const [row] = await sql`SELECT to_regclass('trader_request_challenges') IS NOT NULL AND EXISTS (
      SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('trader_tracking_requests')
        AND attname = 'submission_count' AND NOT attisdropped
    ) AS ready`;
    if (!row.ready) await sql.query(await readFile(join(process.cwd(), "db/005-trader-requests.sql"), "utf8"));
  })().catch(error => { schema = undefined; throw error; });
}

export async function consumeTraderChallenge(signature: string, expiresAt: Date) {
  const sqlite = d1();
  if (sqlite) {
    const expiry = d1Timestamp(expiresAt.toISOString());
    const [, consumed] = await sqlite.batch([
      st`DELETE FROM trader_request_challenges WHERE expires_at<=strftime('%Y-%m-%dT%H:%M:%f000Z')`,
      st`INSERT INTO trader_request_challenges(signature,expires_at)
        SELECT ${signature},${expiry} WHERE ${expiry}>strftime('%Y-%m-%dT%H:%M:%f000Z')
        ON CONFLICT DO NOTHING RETURNING signature`,
    ]);
    return consumed.results.length === 1;
  }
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
}): Promise<number> {
  const sqlite = d1();
  if (sqlite) {
    const [saved] = await sqlite.query(st`INSERT INTO trader_tracking_requests(platform,trader_id,trader_name)
      VALUES (${platform},${traderId},${name?.slice(0,120) ?? null})
      ON CONFLICT(platform,trader_id) DO UPDATE SET
        submission_count=trader_tracking_requests.submission_count+1,
        trader_name=COALESCE(excluded.trader_name,trader_tracking_requests.trader_name),
        last_submitted_at=max(COALESCE(trader_tracking_requests.last_submitted_at,trader_tracking_requests.verified_at),
          trader_tracking_requests.verified_at,excluded.verified_at)
      RETURNING submission_count`);
    return saved.submission_count;
  }
  const sql = db();
  await prepare(sql);
  const [saved] = await sql`INSERT INTO trader_tracking_requests AS previous (platform, trader_id, trader_name)
    VALUES (${platform}, ${traderId}, ${name?.slice(0, 120) ?? null})
    ON CONFLICT (platform, trader_id) DO UPDATE SET
      submission_count = previous.submission_count + 1,
      trader_name = COALESCE(EXCLUDED.trader_name, previous.trader_name),
      last_submitted_at = GREATEST(previous.last_submitted_at, previous.verified_at, EXCLUDED.verified_at)
    RETURNING submission_count`;
  return saved.submission_count;
}

export type TraderRequestSummary = {
  platform: TraderRequestPlatform;
  traderId: string;
  name: string | null;
  lastSubmittedAt: string;
  submissionCount: number;
};

export async function listTraderRequests(): Promise<TraderRequestSummary[]> {
  const sqlite = d1();
  const query = `SELECT platform, trader_id, trader_name, submission_count, COALESCE(last_submitted_at, verified_at) AS submitted_at
    FROM trader_tracking_requests
    ORDER BY submission_count DESC, submitted_at DESC, platform, trader_id`;
  let rows;
  if (sqlite) rows = await sqlite.query({ text: query, params: [] });
  else {
    const sql = db();
    await prepare(sql);
    rows = await sql.query(query);
  }
  return rows.map(row => ({
    platform: row.platform,
    traderId: row.trader_id,
    name: row.trader_name,
    lastSubmittedAt: new Date(row.submitted_at).toISOString(),
    submissionCount: row.submission_count,
  }));
}
