import { getCache } from "@vercel/functions";
import { db } from "./db.ts";
import { pollIntervalMs } from "./telegram/schedule.ts";

const archiveJob = "job/daily-archive";
type Reading = { state: string; snapshot: unknown } | undefined;

export function archiveReport(day: string, readings: Reading[], archived: number) {
  const feeds = readings.filter(reading => reading?.state !== "unsupported").length;
  const fresh = readings.filter(reading => reading?.snapshot && reading.state === "fresh").length;
  const stale = readings.filter(reading => reading?.snapshot && reading.state === "stale").length;
  const unavailable = feeds - fresh - stale;
  return { day, feeds, fresh, stale, unavailable, archived, ok: fresh > 0 && unavailable === 0 && archived === feeds };
}

export async function recordArchive(day: string, keys: string[], readings: Reading[]) {
  const sql = db();
  const supported = keys.filter((_, index) => readings[index]?.state !== "unsupported");
  const [row] = await sql`SELECT count(*)::int AS archived FROM watch_daily
    WHERE day=${day}::date AND feed_key=ANY(${supported}::text[])`;
  const report = archiveReport(day, readings, row.archived);
  await sql`INSERT INTO watch_daily (day, feed_key, packet) VALUES (${day}::date, ${archiveJob}, ${JSON.stringify(report)}::jsonb)
    ON CONFLICT (day, feed_key) DO UPDATE SET packet=excluded.packet, collected_at=now()
    WHERE watch_daily.packet->>'ok' <> 'true' OR excluded.packet->>'ok' = 'true'`;
  return report;
}

export async function readArchiveReport(day: string) {
  const [row] = await db()`SELECT packet FROM watch_daily WHERE day=${day}::date AND feed_key=${archiveJob}`;
  return row?.packet as ReturnType<typeof archiveReport> | undefined;
}

type PollKind = "x" | "telegram";
type PollState = "fresh" | "stale" | "unavailable" | "active" | "idle";
type PollTick = { batchId: string; state: PollState };

function pollKey(deployment: string, kind: PollKind, slot: number) {
  return `aoying-position-watch/poll/${deployment}/${kind}/${slot}`;
}

export async function recordPoll(deployment: string | undefined, kind: PollKind, startedAt: number, tick: PollTick) {
  if (!deployment) return;
  try {
    await getCache().set(pollKey(deployment, kind, Math.floor(startedAt / pollIntervalMs)), tick, { ttl: 480 });
  } catch {
    console.warn(`Could not record ${kind} polling status`);
  }
}

export function pollReadiness(ticks: (PollTick | null)[]) {
  const index = ticks.findIndex(Boolean);
  const latest = ticks[index];
  const previous = ticks[index + 1];
  if (!latest || !previous || latest.batchId === previous.batchId) return "pending";
  if (latest.state === "unavailable" || previous.state === "unavailable") return "pending";
  if (latest.state === "idle" || previous.state === "idle") return "pending";
  return latest.state;
}

export async function readPoll(deployment: string, kind: PollKind) {
  if (process.env.VERCEL_ENV === "production") {
    const [row] = await db()`SELECT owner, state, prior_state,
      finished_at>now()-interval '160 seconds' AND finished_at-prior_at BETWEEN interval '70 seconds' AND interval '165 seconds' AS consecutive
      FROM cf_jobs WHERE job=${kind}`;
    if (row?.owner === "hold") return "pending";
    if (row?.owner === "cloudflare") {
      const ok = kind === "x" ? ["fresh", "stale"] : ["active", "idle"];
      return row.consecutive && ok.includes(row.state) && ok.includes(row.prior_state) ? row.state : "pending";
    }
  }
  const slot = Math.floor(Date.now() / pollIntervalMs);
  const ticks = await Promise.all([slot, slot - 1, slot - 2].map(async time =>
    await getCache().get(pollKey(deployment, kind, time)) as PollTick | null));
  return pollReadiness(ticks);
}
