import type { Position } from "../model.ts";
import { profiles } from "../catalog.ts";
import { d1Json, statement as st, type D1, type Row } from "../d1.ts";
import { channelKey, channelSettings } from "../telegram/channel.ts";
import { jobKey } from "../trader-archive.ts";
import type { AdminEnv } from "./auth.ts";

const minuteJobs = profiles.map(p => p.key);
const recurring = [...minuteJobs, "consensus", "x", "btc7875", "telegram", "daily"];

function jobHealth({ job, owner, state, slot, leased_until, finished_at }: Row, now: number) {
  const lease = Date.parse(leased_until);
  const active = lease > now;
  const limit = job === "daily" || job === "telegram" ? 240 : 55;
  const stuck = leased_until !== "-infinity" && (!active || lease > now + (limit + 1) * 1000);
  // Supplements borrow the account lease. Preflight and retired queues have no minute schedule.
  const maxGap = job === "daily" ? 86400 + 1200 : minuteJobs.includes(job) ? 180 : 300;
  const overdue = recurring.includes(job) && !active &&
    (owner !== "cloudflare" || !(Date.parse(finished_at) >= now - maxGap * 1000));
  const failed = recurring.includes(job) && !!state && !["fresh", "idle", "active", "skipped"].includes(state);
  return { job, owner, state, slot, leased_until, finished_at, active, stuck, overdue, failed };
}

async function readHealth(sql: D1, env: AdminEnv, now: number) {
  const channelId = env.TG_CHANNEL_ID?.trim() || null;
  const [tasks, gate, channel, ...feeds] = await sql.batch([
    st`SELECT job,owner,slot,leased_until,state,finished_at FROM cf_jobs ORDER BY job`,
    st`SELECT accepting_writes FROM d1_cutover WHERE id=1`,
    st`SELECT collected_at,packet->>'access' AS access,packet->>'lastPushAt' AS pushed,packet->>'lastError' AS error,
      packet->>'$.board.updatedAt' AS board_updated,packet->>'$.board.error' AS board_error
      FROM watch_feed WHERE feed_key=${channelId ? channelKey(channelId) : ""}`,
    ...minuteJobs.map(key => st`SELECT packet->>'$.current.state' AS state,packet->>'$.current.snapshot.updatedAt' AS updated,
      packet->'$.current.snapshot.positions' AS positions FROM watch_feed WHERE feed_key=${jobKey(key)}`),
  ]);
  const jobs = tasks.results.map(row => jobHealth(row, now));
  const accounts = profiles.map(({ key, name, platform, source }, index) => {
    const feed = feeds[index].results[0];
    // Expanding positions with json_each charges a D1 read for each position.
    const positions: Position[] | undefined = d1Json(feed?.positions);
    const job = jobs.find(j => j.job === key);
    const time = Date.parse(feed?.updated);
    const valid = time <= now + 60000 && Array.isArray(positions);
    const lagSeconds = valid ? Math.max(0, Math.floor((now - time) / 1000)) : null;
    const status = lagSeconds === null || lagSeconds > 600 ? "error" : lagSeconds > 180 ? "warn" : "ok";
    const lastError = !valid ? "missing_snapshot" : !job ? "missing_job" : job.failed ? job.state :
      feed?.state === "fresh" ? null : feed?.state ?? "unavailable";
    return { accountKey: key, name, exchange: platform, channel: source, lastSuccessAt: valid ? feed?.updated : null,
      lagSeconds, status, openPositionCount: valid ? positions.filter(p => p.closedAt == null && p.quantity !== 0).length : null, lastError };
  });
  const tg = channel.results[0];
  let settings;
  try { settings = channelSettings(env); } catch { /* Keep the rest of the dashboard available. */ }
  const channelEnabled = !!settings;
  const boardUpdatedAt: string | null = tg?.board_updated ?? null;
  const boardStatus: string = !settings?.board ? "disabled" : tg?.board_error ?? (!boardUpdatedAt ? "pending" :
    Date.parse(boardUpdatedAt) >= now - 32 * 60000 ? "ok" : "overdue");
  const lastError = !channelEnabled ? (env.TG_CHANNEL_ENABLED === "true" ? "invalid_configuration" : null) :
    !tg ? "missing_baseline" : tg.access !== "ready" ? tg.access || "access_unknown" :
    !(Date.parse(tg.collected_at) >= now - 180000) ? "tick_overdue" : tg.error;
  return {
    checkedAt: new Date(now).toISOString(), accounts, jobs,
    missingJobs: recurring.filter(key => !jobs.some(row => row.job === key)),
    d1_cutover: { accepting_writes: gate.results[0]?.accepting_writes === 1 },
    telegram: { channelEnabled, channelId, lastPushAt: tg?.pushed ?? null, lastError, boardUpdatedAt, boardStatus },
  };
}

export type AdminHealth = Awaited<ReturnType<typeof readHealth>>;

// Only cache the projection in this private Worker isolate, never an authenticated HTTP response.
let cached: AdminHealth | undefined;
export async function adminHealth(sql: D1, env: AdminEnv, force: boolean) {
  const now = Date.now();
  if (!force && cached && now - Date.parse(cached.checkedAt) < 30000) return cached;
  const result = await readHealth(sql, env, now);
  cached = result;
  return result;
}
