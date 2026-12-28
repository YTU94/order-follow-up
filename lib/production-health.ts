import { db } from "./db.ts";
import { d1, d1Json, statement as st } from "./d1.ts";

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
  const supported = keys.filter((_, index) => readings[index]?.state !== "unsupported");
  const sqlite = d1();
  if (sqlite) {
    const [row] = await sqlite.query(st`SELECT count(*) AS archived FROM watch_daily
      WHERE day=${day} AND feed_key IN (SELECT value FROM json_each(${JSON.stringify(supported)}))`);
    const report = archiveReport(day, readings, row.archived);
    await sqlite.query(st`INSERT INTO watch_daily(day,feed_key,packet) VALUES (${day},${archiveJob},${JSON.stringify(report)})
      ON CONFLICT(day,feed_key) DO UPDATE SET packet=excluded.packet,collected_at=excluded.collected_at
      WHERE watch_daily.packet->>'ok'<>1 OR excluded.packet->>'ok'=1`);
    return report;
  }
  const sql = db();
  const [row] = await sql`SELECT count(*)::int AS archived FROM watch_daily
    WHERE day=${day}::date AND feed_key=ANY(${supported}::text[])`;
  const report = archiveReport(day, readings, row.archived);
  await sql`INSERT INTO watch_daily (day, feed_key, packet) VALUES (${day}::date, ${archiveJob}, ${JSON.stringify(report)}::jsonb)
    ON CONFLICT (day, feed_key) DO UPDATE SET packet=excluded.packet, collected_at=now()
    WHERE watch_daily.packet->>'ok' <> 'true' OR excluded.packet->>'ok' = 'true'`;
  return report;
}

export async function readArchiveReport(day: string) {
  const sqlite = d1();
  const [row] = await (sqlite ? sqlite.query(st`SELECT packet FROM watch_daily WHERE day=${day} AND feed_key=${archiveJob}`) :
    db()`SELECT packet FROM watch_daily WHERE day=${day}::date AND feed_key=${archiveJob}`);
  return (sqlite ? d1Json(row?.packet) : row?.packet) as ReturnType<typeof archiveReport> | undefined;
}
