import { requireD1, d1Timestamp, statement as st } from "./d1.ts";
import { publicStatement } from "./d1-public.ts";
import type { TraderRequestPlatform } from "./trader-request-verification.ts";

export async function consumeTraderChallenge(signature: string, expiresAt: Date) {
  const sqlite = requireD1();
  const expiry = d1Timestamp(expiresAt.toISOString());
  const [, consumed] = await sqlite.batch([
    st`DELETE FROM trader_request_challenges WHERE expires_at<=strftime('%Y-%m-%dT%H:%M:%f000Z')`,
    st`INSERT INTO trader_request_challenges(signature,expires_at)
        SELECT ${signature},${expiry} WHERE ${expiry}>strftime('%Y-%m-%dT%H:%M:%f000Z')
        ON CONFLICT DO NOTHING RETURNING signature`,
  ]);
  return consumed.results.length === 1;
}

export async function saveTraderRequest({ platform, traderId, name }: {
  platform: TraderRequestPlatform; traderId: string; name?: string;
}): Promise<number> {
  const sqlite = requireD1();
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

export type TraderRequestSummary = {
  platform: TraderRequestPlatform;
  traderId: string;
  name: string | null;
  lastSubmittedAt: string;
  submissionCount: number;
};

export async function listTraderRequests(): Promise<TraderRequestSummary[]> {
  const sqlite = requireD1();
  const query = publicStatement("traderRequests");
  let rows;
  rows = await sqlite.query(query);
  return rows.map(row => ({
    platform: row.platform,
    traderId: row.trader_id,
    name: row.trader_name,
    lastSubmittedAt: new Date(row.submitted_at).toISOString(),
    submissionCount: row.submission_count,
  }));
}
