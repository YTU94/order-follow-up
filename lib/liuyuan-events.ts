import { marketJson } from "./market-storage.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { liuyuanSource } from "./catalog.ts";
import { db } from "./db.ts";
import { liuyuanEventPage, type LiuyuanEvent, type LiuyuanPageReader } from "./liuyuan-telegram.ts";
import type { ChangesPage, Reading, State } from "./model.ts";

const account = "liuyuan";
const jobKey = "job/liuyuan-position-events";
const pageSize = 15;
type Progress = {
  through: number;
  scan: { head: number; before: string } | null;
  checkedAt: string | null;
  lastSuccessAt: string | null;
  failed: boolean;
  unparsed: number[];
};

function inSync(progress: Progress | null) {
  return progress?.lastSuccessAt && !progress.failed && !progress.scan && progress.unparsed.length === 0 &&
    Date.now() - Date.parse(progress.lastSuccessAt) < 6 * 60_000;
}

export async function collectLiuyuanEvents(read?: LiuyuanPageReader) {
  const sql = db();
  const [row] = await sql`SELECT packet FROM watch_feed WHERE feed_key = ${jobKey}`;
  const previous = row?.packet as Progress | undefined;
  if (!previous) {
    const migration = await readFile(join(process.cwd(), "db/003-position-events.sql"), "utf8");
    await sql.query(migration);
  }
  const next: Progress = previous ? { ...previous, failed: false } : {
    through: 0, scan: null, checkedAt: null, lastSuccessAt: null, failed: false, unparsed: [],
  };
  const unparsed = new Set(next.unparsed);
  const events: LiuyuanEvent[] = [];
  const startedAt = Date.now();
  try {
    // Keep long backfills within the queue request deadline and resume at the next older page.
    for (let page = 0; page < 6 && Date.now() - startedAt < 28_000; page++) {
      const incoming = await liuyuanEventPage(next.scan?.before, read);
      const head = next.scan?.head ?? incoming.newestPostId;
      if (head < next.through) throw new Error("Telegram preview has regressed");
      events.push(...incoming.events);
      for (const id of incoming.unparsed) unparsed.add(id);
      for (const id of incoming.resolved) unparsed.delete(id);
      if (!incoming.nextCursor || Number(incoming.nextCursor.slice(3)) <= next.through) {
        next.through = head;
        next.scan = null;
        next.lastSuccessAt = new Date().toISOString();
        break;
      }
      next.scan = { head, before: incoming.nextCursor };
    }
  } catch (error) {
    next.failed = true;
    console.warn("Liuyuan event collection delayed", error instanceof Error ? error.message : "source read failed");
  }
  next.checkedAt = new Date().toISOString();
  next.unparsed = [...unparsed];
  // The previous checkpoint must still match, so overlapping queue deliveries cannot move it backwards.
  const [result] = await sql`
    WITH saved AS (
      INSERT INTO watch_feed (feed_key, packet, collected_at)
      VALUES (${jobKey}, ${JSON.stringify(next)}::jsonb, ${next.lastSuccessAt}::timestamptz)
      ON CONFLICT (feed_key) DO UPDATE SET packet = EXCLUDED.packet, collected_at = EXCLUDED.collected_at
      WHERE watch_feed.packet IS NOT DISTINCT FROM ${previous ? JSON.stringify(previous) : null}::jsonb
      RETURNING feed_key
    ), inserted AS (
      INSERT INTO position_events (account_key, source, message_id, kind, event_at, event)
      SELECT ${account}, ${liuyuanSource}, (item->>'messageId')::bigint, item->'change'->>'kind',
        to_timestamp((item->'change'->>'at')::double precision / 1000), item
      FROM saved CROSS JOIN jsonb_array_elements(${marketJson(events)}::jsonb) AS batch(item)
      ON CONFLICT (account_key, source, message_id) DO NOTHING RETURNING 1
    )
    SELECT count(*)::int AS added FROM inserted`;
  return { added: result.added, through: next.through, pending: Boolean(next.scan), failed: next.failed };
}

export async function readLiuyuanEventHealth() {
  const [row] = await db()`
    SELECT (SELECT packet FROM watch_feed WHERE feed_key = ${jobKey}) AS progress,
      count(*)::int AS events, count(*) FILTER (WHERE kind = 'close')::int AS closes,
      to_jsonb(min(event_at)) AS earliest, to_jsonb(max(event_at)) AS latest
    FROM position_events WHERE account_key = ${account} AND source = ${liuyuanSource}`;
  const progress = row.progress as Progress | null;
  const backfilled = Boolean(progress?.through);
  return {
    ok: Boolean(backfilled && inSync(progress) && row.events > 0),
    backfilled, events: row.events, closes: row.closes, earliest: row.earliest, latest: row.latest,
    checkedAt: progress?.checkedAt ?? null, lastSuccessAt: progress?.lastSuccessAt ?? null,
    through: progress?.through ?? 0, pending: Boolean(progress?.scan), failed: progress?.failed ?? false,
    unparsed: progress?.unparsed ?? [],
  };
}

async function eventPage(closesOnly: boolean, cursor?: string) {
  const before = cursor ? Number(cursor.slice(3)) : null;
  const [row] = await db()`
    SELECT (SELECT packet FROM watch_feed WHERE feed_key = ${jobKey}) AS progress,
      coalesce(jsonb_agg(event || jsonb_build_object('seen',floor(extract(epoch FROM recorded_at)*1000)) ORDER BY message_id DESC), '[]'::jsonb) AS events
    FROM (
      SELECT message_id, recorded_at, event FROM position_events
      WHERE account_key = ${account} AND source = ${liuyuanSource}
        AND (${before}::bigint IS NULL OR message_id < ${before}::bigint)
        AND (NOT ${closesOnly}::boolean OR kind = 'close')
      ORDER BY message_id DESC LIMIT ${pageSize + 1}
    ) AS page`;
  const progress = row.progress as Progress | null;
  if (!progress?.lastSuccessAt) throw new Error("Liuyuan event backfill has not finished");
  const rows = row.events as (LiuyuanEvent & {seen:number})[];
  const events = rows.slice(0, pageSize);
  const nextCursor = rows.length > pageSize ? "tg:" + events[pageSize - 1].messageId : undefined;
  const state: State = inSync(progress) ? "fresh" : "stale";
  return {
    events, nextCursor, state, updatedAt: progress.lastSuccessAt,
    incomplete: progress.unparsed.length > 0 || Boolean(progress.scan),
  };
}

export async function liuyuanEventHistory(cursor?: string): Promise<Reading> {
  const { events, nextCursor, state, updatedAt } = await eventPage(true, cursor);
  return { state, snapshot: {
    positions: events.flatMap(event => event.close ? [event.close] : []),
    source: liuyuanSource, updatedAt, nextCursor,
  } };
}

export async function liuyuanEventChanges(cursor?: string): Promise<{ state: State; snapshot: ChangesPage }> {
  const { events, nextCursor, state, incomplete, updatedAt } = await eventPage(false, cursor);
  return { state, snapshot: {
    checkedAt: Date.parse(updatedAt),
    changes: events.map(event => ({...event.change,recordedAt:event.seen,source:liuyuanSource})), source: liuyuanSource, basis: "signal", nextCursor, incomplete,
  } };
}
