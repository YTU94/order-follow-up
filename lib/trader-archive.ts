import { eventPageSize as pageSize, publicStatement } from "./d1-public.ts";
import { marketJson } from "./market-storage.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { profiles, usesBinanceHistory, type Profile } from "./catalog.ts";
import { tradeBookKey, tradeTrace, type BookReading, type TradeBook } from "./copy-trades.ts";
import { databaseStorage, db } from "./db.ts";
import { d1, d1Json, d1Timestamp, statement as st, type D1 } from "./d1.ts";
import { positionCoverage, binanceReplaySource, type ChangesPage, type Feed, type LeverageChange, type Position, type PositionChange, type Reading, type Snapshot, type Source, type State } from "./model.ts";
import { buildLifecycle, matchWindowMs, snapshotSource, type LifecycleTarget } from "./position-lifecycle.ts";
import { hasHistory } from "./site.ts";
import { positionAgeMs } from "./qwer.ts";
import { beijingDate, beijingMidnight, dayMs } from "./beijing-day.ts";

// First initialization only. Read original period averages, never locally computed entry prices.
export async function archivedOpenPeriods(key: string, portfolio: string): Promise<TradeBook["periods"]> {
  const sqlite = d1();
  if (!sqlite) return [];
  const rows = await sqlite.query(st`SELECT p.value AS period FROM (
    SELECT packet FROM watch_daily WHERE feed_key=${tradeBookKey(key)} AND day>=date('now','-14 days')
      AND packet->>'state'='fresh' AND coalesce(packet->>'$.snapshot.baseline.portfolio',${portfolio})=${portfolio}
      ORDER BY day DESC LIMIT 14
    ) d, json_each(d.packet,'$.snapshot.periods') p
    WHERE p.value->>'closedAt' IS NULL LIMIT 800`);
  return rows.map(row => d1Json(row.period));
}

export const archivedTraders = profiles;
export const traderCheckMaxAge = 6 * 60_000;
export const archiveRetentionMs = 120 * dayMs;
export function isTraderArchiveCursor(cursor: string) {
  return /^db:[1-9]\d{0,18}$/.test(cursor) && BigInt(cursor.slice(3)) <= 9_223_372_036_854_775_807n;
}
export const jobKey = (key: string) => "job/trader-position-archive/" + key;
export const closeKey = (key: string) => "consensus/close/" + key;
const savedPackets = new WeakMap<TraderArchiveProgress, string>();

export type TraderArchiveProgress = {
  checkedAt: string;
  current: Reading;
  history?: { source: Source; updatedAt: string; checkedAt?: string; state: State; cursor?: string; ready: boolean; incomplete?: boolean };
};

export function sampleMaxAge(source?: Source) {
  return source === "公开监测快照" ? positionAgeMs : traderCheckMaxAge;
}

// Keep the last observation still valid at Beijing midnight, even if the next poll fails.
export function consensusCloseDay({ current, checkedAt }: TraderArchiveProgress) {
  const checked = Date.parse(checkedAt);
  if (current.state !== "fresh" || !Number.isFinite(checked)) return null;
  const { updatedAt, source, positions, nextCursor } = current.snapshot;
  if (source === binanceReplaySource) return null;
  const end = beijingMidnight(checked) + dayMs;
  const observed = Date.parse(updatedAt);
  if (end - checked >= traderCheckMaxAge || !(observed < end && end - observed < sampleMaxAge(source)) ||
    !Array.isArray(positions) || nextCursor) return null;
  return beijingDate(checked);
}

export type TraderArchiveEvent = {
  source: Source;
  id: string;
  kind: PositionChange["kind"] | "leverage";
  at: number;
  close?: Position;
  change?: PositionChange | LeverageChange;
  leverage?: { instrument: string; side: "long" | "short"; quantity: number; unit: string; before: number; after: number };
};

export async function prepareTraderArchive() {
  if (d1()) return;
  const sql = db();
  const [row] = await sql`SELECT to_regclass('position_snapshots') IS NOT NULL AS ready`;
  if (row.ready) return;
  await sql.query(await readFile(join(process.cwd(), "db/003-position-events.sql"), "utf8"));
  await sql.query(await readFile(join(process.cwd(), "db/004-trader-position-archive.sql"), "utf8"));
}

export async function traderProgress(profile: Profile) {
  const sqlite = d1();
  if (sqlite) {
    const [row] = await sqlite.query(publicStatement("traderProgress", jobKey(profile.key)));
    const progress = d1Json(row?.packet) as TraderArchiveProgress | undefined;
    if (progress) savedPackets.set(progress, row.packet);
    return progress;
  }
  const [row] = await db()`SELECT packet FROM watch_feed WHERE feed_key = ${jobKey(profile.key)}`;
  return row?.packet as TraderArchiveProgress | undefined;
}

export async function readTraderArchiveProgress() {
  const keys = archivedTraders.map(profile => jobKey(profile.key));
  const sqlite = d1();
  const rows = await (sqlite ? sqlite.query(publicStatement("traderProgressBatch", JSON.stringify(keys))) :
    db()`SELECT feed_key, packet FROM watch_feed WHERE feed_key = ANY(${keys}::text[])`);
  return new Map(archivedTraders.map(profile => {
    const packet = rows.find(row => row.feed_key === jobKey(profile.key))?.packet;
    const progress = (sqlite ? d1Json(packet) : packet) as TraderArchiveProgress | undefined;
    if (sqlite && progress) savedPackets.set(progress, packet);
    return [profile.key, progress];
  }));
}

export async function saveTraderArchive(
  profile: Profile, previous: TraderArchiveProgress | undefined, progress: TraderArchiveProgress,
  snapshots: Snapshot[], events: TraderArchiveEvent[], diff?: { before: Snapshot; after: Snapshot },
) {
  const closeDay = consensusCloseDay(progress);
  const sqlite = d1();
  if (sqlite) {
    const key = jobKey(profile.key);
    const expected = previous ? savedPackets.get(previous) ?? marketJson(previous) : null;
    const closing = progress.current.snapshot?.updatedAt;
    // Repeated exchange backfills must not recreate rows removed by the daily sweep.
    const cutoff = Date.parse(progress.checkedAt) - archiveRetentionMs;
    const holdings = snapshots.filter(snapshot => snapshot.updatedAt === closing || Date.parse(snapshot.updatedAt) >= cutoff)
      .map(snapshot => [snapshot.source, d1Timestamp(snapshot.updatedAt), marketJson(snapshot)]);
    const updates = events.filter(event => event.at >= cutoff || (event.kind === "open" &&
      progress.current.snapshot?.positions.some(p => p.instrument === event.change?.instrument &&
        p.side === event.change.side && p.openedAt != null && p.openedAt <= event.at)))
      .map(event => [event.source, event.id, event.kind, d1Timestamp(new Date(event.at).toISOString()), marketJson(event)]);
    const packet = marketJson(progress);
    // All writes in this batch compare the same original packet. Advance it last.
    const writes = [];
    if (closeDay && closing) writes.push(
      st`INSERT INTO watch_daily(day,feed_key,packet,collected_at)
        SELECT ${closeDay},${closeKey(profile.key)},json_remove(${packet},'$.history'),${d1Timestamp(closing)}
        WHERE (SELECT packet FROM watch_feed WHERE feed_key=${key}) IS ${expected}
        ON CONFLICT(day,feed_key) DO UPDATE SET packet=excluded.packet,collected_at=excluded.collected_at
        WHERE watch_daily.collected_at<excluded.collected_at`);
    // Persist the pair atomically so an RPC failure cannot erase a short-lived position.
    if (diff) writes.push(st`INSERT INTO watch_feed(feed_key,packet,collected_at)
      SELECT ${"job/position-diff/" + profile.key + "/" + diff.after.updatedAt},${marketJson({ account: profile.key, ...diff })},${d1Timestamp(progress.checkedAt)}
      WHERE (SELECT packet FROM watch_feed WHERE feed_key=${key}) IS ${expected}
        AND (SELECT accepting_writes FROM d1_cutover WHERE id=1)=1
      ON CONFLICT DO NOTHING`);
    const snapshotIndex = writes.length;
    if (holdings.length) writes.push(
      st`INSERT INTO position_snapshots(account_key,source,observed_at,snapshot)
        SELECT ${profile.key},j.value->>0,j.value->>1,j.value->>2 FROM json_each(${JSON.stringify(holdings)}) j
        WHERE (SELECT packet FROM watch_feed WHERE feed_key=${key}) IS ${expected}
        ON CONFLICT(account_key,source,observed_at) DO NOTHING`);
    const eventIndex = writes.length;
    if (updates.length) writes.push(
      st`INSERT INTO position_events(account_key,source,source_event_id,kind,event_at,event)
        SELECT ${profile.key},j.value->>0,j.value->>1,j.value->>2,j.value->>3,j.value->>4
        FROM json_each(${JSON.stringify(updates)}) j
        WHERE (SELECT packet FROM watch_feed WHERE feed_key=${key}) IS ${expected}
        ON CONFLICT(account_key,source,source_event_id) DO UPDATE SET kind=excluded.kind,event_at=excluded.event_at,
          event=(SELECT json_group_object(key,json(payload)) FROM (
            SELECT old.key,position_events.event->old.fullkey AS payload FROM json_each(position_events.event) old
            WHERE NOT EXISTS (SELECT 1 FROM json_each(excluded.event) incoming WHERE incoming.key=old.key)
            UNION ALL SELECT incoming.key,excluded.event->incoming.fullkey FROM json_each(excluded.event) incoming
          ))
        WHERE position_events.event IS NOT excluded.event AND EXISTS (SELECT 1 FROM json_each(excluded.event) incoming
          WHERE (position_events.event->incoming.fullkey) IS NOT (excluded.event->incoming.fullkey))`);
    writes.push(st`INSERT INTO watch_feed(feed_key,packet,collected_at)
      SELECT ${key},${packet},${d1Timestamp(progress.checkedAt)}
      WHERE (SELECT packet FROM watch_feed WHERE feed_key=${key}) IS ${expected}
      ON CONFLICT(feed_key) DO UPDATE SET packet=excluded.packet,collected_at=excluded.collected_at
      RETURNING feed_key`);
    const results = await sqlite.batch(writes);
    return {
      saved: results.at(-1)!.results.length === 1,
      snapshots: holdings.length ? results[snapshotIndex].meta.changes : 0,
      events: updates.length ? results[eventIndex].meta.changes : 0,
    };
  }
  const [row] = await db()`
    WITH saved AS (
      INSERT INTO watch_feed (feed_key, packet, collected_at)
      VALUES (${jobKey(profile.key)}, ${marketJson(progress)}::jsonb, ${progress.checkedAt}::timestamptz)
      ON CONFLICT (feed_key) DO UPDATE SET packet = EXCLUDED.packet, collected_at = EXCLUDED.collected_at
      WHERE watch_feed.packet IS NOT DISTINCT FROM ${previous ? marketJson(previous) : null}::jsonb
         OR watch_feed.packet = ${previous ? JSON.stringify(previous) : null}::jsonb
      RETURNING feed_key, packet
    ), closing AS (
      INSERT INTO watch_daily (day, feed_key, packet, collected_at)
      SELECT ${closeDay}::date, ${closeKey(profile.key)}, packet - 'history',
        (packet->'current'->'snapshot'->>'updatedAt')::timestamptz
      FROM saved WHERE ${closeDay !== null}
      ON CONFLICT (day, feed_key) DO UPDATE SET packet = EXCLUDED.packet, collected_at = EXCLUDED.collected_at
      WHERE watch_daily.collected_at < EXCLUDED.collected_at
    ), holdings AS (
      INSERT INTO position_snapshots (account_key, source, observed_at, snapshot)
      SELECT ${profile.key}, item->>'source', (item->>'updatedAt')::timestamptz, item
      FROM saved CROSS JOIN jsonb_array_elements(${marketJson(snapshots)}::jsonb) AS batch(item)
      ON CONFLICT (account_key, source, observed_at) DO NOTHING RETURNING 1
    ), events AS (
      INSERT INTO position_events (account_key, source, source_event_id, kind, event_at, event)
      SELECT ${profile.key}, item->>'source', item->>'id', item->>'kind',
        to_timestamp((item->>'at')::double precision / 1000), item
      FROM saved CROSS JOIN jsonb_array_elements(${marketJson(events)}::jsonb) AS batch(item)
      ON CONFLICT (account_key, source, source_event_id) DO UPDATE SET
        kind = EXCLUDED.kind, event_at = EXCLUDED.event_at, event = position_events.event || EXCLUDED.event
      WHERE position_events.event IS DISTINCT FROM position_events.event || EXCLUDED.event
      RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM saved) AS saved, (SELECT count(*)::int FROM holdings) AS snapshots,
      (SELECT count(*)::int FROM events) AS events`;
  return { saved: row.saved as boolean, snapshots: row.snapshots as number, events: row.events as number };
}

export async function readBinanceCollectorHealth() {
  const collectors = profiles.filter(profile => profile.platform === "币安");
  const keys = collectors.flatMap(profile => usesBinanceHistory(profile)
    ? [tradeBookKey(profile.key), jobKey(profile.key)] : [tradeBookKey(profile.key)]);
  const sqlite = d1();
  const rows = await (sqlite ? sqlite.query(publicStatement("binanceCollectorHealth", JSON.stringify(keys))) :
    db()`SELECT feed_key, packet #>> '{snapshot,checkedAt}' AS book_ms,
    packet #>> '{history,updatedAt}' AS history_at
    FROM watch_feed WHERE feed_key = ANY(${keys}::text[])`);
  const tasks = collectors.map(profile => {
    const bookMs = Number(rows.find(row => row.feed_key === tradeBookKey(profile.key))?.book_ms);
    const book = new Date(bookMs);
    const bookAt = bookMs > 0 && Number.isFinite(book.getTime()) ? book.toISOString() : null;
    const problems: string[] = [];
    if (!bookAt || expired(bookAt)) problems.push("book");
    const job = profile.source === "binance" ? profile.key : "binance/" + profile.key;
    if (!usesBinanceHistory(profile)) return { job, bookAt, problems };
    const historyAt: string | null = rows.find(row => row.feed_key === jobKey(profile.key))?.history_at ?? null;
    if (!historyAt || expired(historyAt, 10 * 60_000)) problems.push("history");
    return { job, bookAt, historyAt, problems };
  });
  return { ok: tasks.length > 0 && tasks.every(task => task.problems.length === 0), tasks };
}

export async function readTraderArchiveHealth(summary = false) {
  const sqlite = d1();
  const [rows, counts] = sqlite ? (await sqlite.batch([
    publicStatement("traderHealthProgress", JSON.stringify(archivedTraders.map(p => jobKey(p.key)))),
    publicStatement(summary ? "traderHealthSnapshots" : "traderHealthCounts", JSON.stringify(archivedTraders.map(p => p.key))),
  ])).map(result => result.results) : await db().transaction(sql => [
    sql`SELECT feed_key, packet FROM watch_feed WHERE feed_key = ANY(${archivedTraders.map(p => jobKey(p.key))}::text[])`,
    summary ? sql`SELECT keys.account_key,
      EXISTS (SELECT 1 FROM position_snapshots s WHERE s.account_key = keys.account_key) AS snapshots
      FROM unnest(${archivedTraders.map(p => p.key)}::text[]) AS keys(account_key)` :
    sql`SELECT keys.account_key,
      (SELECT count(*)::int FROM position_snapshots s WHERE s.account_key = keys.account_key) AS snapshots,
      (SELECT count(*)::int FROM position_events e WHERE e.account_key = keys.account_key AND e.source_event_id IS NOT NULL) AS events,
      (SELECT count(*)::int FROM position_events e WHERE e.account_key = keys.account_key AND e.source_event_id IS NOT NULL AND e.event ? 'close') AS closes
      FROM unnest(${archivedTraders.map(p => p.key)}::text[]) AS keys(account_key)`,
  ], { readOnly: true, isolationLevel: "RepeatableRead" });
  const accounts = Object.fromEntries(archivedTraders.map(profile => {
    const packet = rows.find(row => row.feed_key === jobKey(profile.key))?.packet;
    const progress = (sqlite ? d1Json(packet) : packet) as TraderArchiveProgress | undefined;
    const totals = counts.find(row => row.account_key === profile.key);
    const current = progress?.current;
    const history = progress?.history;
    const checkedAt = progress?.checkedAt ?? null;
    const alive = !!checkedAt && !expired(checkedAt);
    const sampledAt = current?.snapshot?.updatedAt ?? null;
    const ageLimit = sampleMaxAge(current?.snapshot?.source);
    const currentState = current?.state === "fresh" && (!sampledAt || expired(sampledAt, ageLimit))
      ? "stale" : current?.state ?? "unavailable";
    // Position collection advances checkedAt even when a history refresh fails or isn't due.
    const historyState = history ? savedHistoryState(history, history.updatedAt) : "unavailable";
    const replay = current?.snapshot?.replay;
    const coverage = replay && {
      orders: replay.orders, orderTotal: replay.orderTotal, completeOrders: replay.completeOrders,
      periods: replay.periods, periodTotal: replay.periodTotal, completePeriods: replay.completePeriods,
      missingPrices: replay.missingPrices, pending: replay.pending,
      ...positionCoverage(current.snapshot!.positions),
    };
    const covered = current?.snapshot?.source !== binanceReplaySource ||
      (coverage?.completePeriods && coverage.completeOrders && !coverage.missingPrices);
    const currentReady = currentState === "fresh" && totals?.snapshots && covered ||
      profile.source === "binance" && currentState === "unsupported";
    const ready = Boolean(alive && currentReady &&
      (!hasHistory(profile) || (history?.ready && historyState === "fresh")));
    return [profile.key, {
      ready, alive, checkedAt, sampledAt, currentState, coverage, source: current?.snapshot?.source ?? null,
      ...(!summary && { snapshots: totals?.snapshots ?? 0, events: totals?.events ?? 0, closes: totals?.closes ?? 0 }),
      history: hasHistory(profile) ? historyState : "unsupported",
      historyCheckedAt: history?.checkedAt ?? null,
      backfillPending: Boolean(history?.cursor && !history.ready),
    }];
  }));
  const statuses = Object.values(accounts);
  return { ok: statuses.every(account => account.ready), alive: statuses.every(account => account.alive), accounts };
}

type EventItem = { id: string; seen: number | string; event: TraderArchiveEvent };
function eventPage(items: EventItem[], progress: TraderArchiveProgress | null, source: Source | null = null) {
  return {
    entries: items.slice(0, pageSize).map(({ event, seen }) => event.change
      ? { ...event, change: { ...event.change, source: event.source, recordedAt: typeof seen === "string" ? Date.parse(seen) : seen } } : event),
    nextCursor: items.length > pageSize ? "db:" + items[pageSize - 1].id : undefined,
    progress, source,
  };
}

async function traderEventPage(profile: Profile, history: boolean, cursor?: string) {
  // Open tabs can still send a pre-migration cursor. Restart their pagination from the archive head.
  const anchor = cursor && isTraderArchiveCursor(cursor) ? cursor.slice(3) : null;
  const sqlite = d1();
  if (sqlite) {
    const [row] = await sqlite.query(publicStatement(history ? "historyPage" : "changesPage", profile.key, anchor));
    return eventPage(d1Json(row.items), d1Json(row.progress), row.source);
  }
  const [row] = await db()`
    WITH page AS (
      SELECT archive_id, event_at, recorded_at, event
      FROM position_events
      WHERE account_key = ${profile.key} AND source_event_id IS NOT NULL
        AND CASE WHEN ${history}::boolean THEN event ? 'close' ELSE event ?| ARRAY['change', 'leverage'] END
        AND (${anchor}::bigint IS NULL OR (event_at, archive_id) < (
          SELECT event_at, archive_id FROM position_events WHERE archive_id = ${anchor}::bigint AND account_key = ${profile.key} AND source_event_id IS NOT NULL
        ))
      ORDER BY event_at DESC, archive_id DESC LIMIT ${pageSize + 1}
    ), sources AS (
      SELECT count(DISTINCT source)::int AS count, min(source) AS first
      FROM position_events WHERE ${history}::boolean AND account_key = ${profile.key} AND source_event_id IS NOT NULL AND event ? 'close'
    )
    SELECT (SELECT packet FROM watch_feed WHERE feed_key = ${jobKey(profile.key)}) AS progress,
      (SELECT count FROM sources) AS source_count, (SELECT first FROM sources) AS first_source,
      coalesce(jsonb_agg(jsonb_build_object('id', archive_id::text, 'event', event, 'seen', floor(extract(epoch FROM recorded_at)*1000)) ORDER BY event_at DESC, archive_id DESC), '[]') AS items
    FROM page`;
  return eventPage(row.items, row.progress, row.source_count > 1 ? "公开历史归档" : row.first_source);
}

const unavailable = { state: "unavailable", snapshot: null } as const;
function expired(checkedAt: string, maxAge = traderCheckMaxAge) {
  const time = Date.parse(checkedAt);
  const age = Date.now() - time;
  return !Number.isFinite(age) || age < -60_000 || age >= maxAge;
}

function savedHistoryState(history: NonNullable<TraderArchiveProgress["history"]>, checkedAt: string): State {
  return expired(history.checkedAt ?? checkedAt) ? "stale" : history.state;
}

function currentReading(progress?: TraderArchiveProgress | null): Reading {
  if (!progress) return unavailable;
  const current = progress.current;
  if (!current.snapshot) return current;
  const stale = expired(progress.checkedAt) ||
    (current.snapshot.source === binanceReplaySource && expired(current.snapshot.updatedAt));
  return { state: stale ? "stale" : current.state, snapshot: { ...current.snapshot, storage: databaseStorage() } };
}

function historyState(progress?: TraderArchiveProgress | null): State {
  return progress?.history?.ready ? savedHistoryState(progress.history, progress.checkedAt) : "stale";
}

export function traderSummary(progress?: TraderArchiveProgress | null) {
  return { current: currentReading(progress), historyState: historyState(progress) };
}

function historyReading({ entries, nextCursor, progress, source }: ReturnType<typeof eventPage>): Reading {
  if (!progress?.history) return unavailable;
  const history = progress.history;
  return {
    state: historyState(progress),
    snapshot: {
      source: source ?? history.source, updatedAt: history.updatedAt, nextCursor, storage: databaseStorage(),
      positions: entries.flatMap(event => event.close ? [{ ...event.close, source: event.source }] : []),
    },
  };
}

export async function readTraderPositions(profile: Profile, feed: Feed, cursor?: string): Promise<Reading> {
  if (feed === "current") return currentReading(await traderProgress(profile));
  if (!hasHistory(profile)) return { state: "unsupported", snapshot: null };
  return historyReading(await traderEventPage(profile, true, cursor));
}

function changesReading(profile: Profile, { entries, nextCursor, progress }: ReturnType<typeof eventPage>): { state: State; snapshot: ChangesPage } | typeof unavailable {
  if (!progress) return unavailable;
  const history = progress.history;
  const hidden = profile.source === "binance" && progress.current.state === "unsupported";
  const state = expired(progress.checkedAt) || (!hidden && progress.current.state !== "fresh") ||
    (hasHistory(profile) && (!history || savedHistoryState(history, progress.checkedAt) !== "fresh")) ? "stale" : "fresh";
  const changes: ChangesPage["changes"] = [];
  for (const event of entries) {
    if (event.change) {
      const { change, close, source } = event;
      // Only exchange settlements carry an average exit price. Monitored closes carry a mark.
      const settled = close && (!close.source || close.source === source) && (source === "币安仓位历史" || source === "OKX 公开接口") &&
        change.kind === "close" && change.executionPrice == null && close.id === change.id &&
        close.instrument === change.instrument && close.side === change.side && close.unit === change.unit &&
        close.closedAt === change.at && close.quantity === change.before && change.after === 0 &&
        close.price != null && Number.isFinite(close.price) && close.price > 0;
      changes.push(settled ? { ...change, executionPrice: close.price } : change);
    } else if (event.leverage) {
      const { instrument, side, before, after } = event.leverage;
      changes.push({ id: event.id, instrument, side, before, after, kind: "leverage", unit: "×", at: event.at, source: event.source });
    }
  }
  return { state, snapshot: { changes, checkedAt:Date.parse(progress.checkedAt), nextCursor, storage: databaseStorage(), incomplete: Boolean(history && (!history.ready || history.incomplete)) } };
}

export async function readTraderChanges(profile: Profile, cursor?: string) {
  return changesReading(profile, await traderEventPage(profile, false, cursor));
}

export async function readTraderOverview(sqlite: D1, profile: Profile, cursor?: string) {
  const anchor = cursor && isTraderArchiveCursor(cursor) ? cursor.slice(3) : null;
  const [row] = await sqlite.query(publicStatement("overviewPage", profile.key, anchor, Boolean(profile.okxCode)));
  const progress: TraderArchiveProgress | null = d1Json(row.progress);
  return {
    ...traderSummary(progress), changes: changesReading(profile, eventPage(d1Json(row.items), progress)),
    history: row.closes ? historyReading(eventPage(d1Json(row.closes), progress)) : undefined,
    book: d1Json(row.book) as BookReading | null,
  };
}

// Resolve the row in the public archive first. The client never supplies quantities or time bounds.
export async function readPositionLifecycle(profile: Profile, feed: Feed,
  ref: Pick<Position, "instrument" | "side" | "id"> & { source: string }) {
  const sqlite = d1(), sql = sqlite ? null : db(), history = feed === "history";
  const [row] = await (sqlite ? sqlite.query(publicStatement("lifecyclePosition", jobKey(profile.key), tradeBookKey(profile.key), history, profile.key, ref.source, ref.id)) : sql!`
    SELECT (SELECT packet FROM watch_feed WHERE feed_key = ${jobKey(profile.key)}) AS progress,
      (SELECT packet->'snapshot' FROM watch_feed WHERE feed_key = ${tradeBookKey(profile.key)}) AS book,
      (SELECT event->'close' FROM position_events
       WHERE ${history} AND account_key = ${profile.key} AND source_event_id IS NOT NULL AND source = ${ref.source} AND kind = 'close'
         AND event->'close'->>'id' = ${ref.id}) AS closed`);
  const progress = sqlite ? d1Json(row.progress) : row.progress;
  const current: Reading | undefined = progress?.current;
  const snapshot = current?.snapshot;
  const matches = (p: Position) => p.instrument === ref.instrument && p.side === ref.side;
  const candidates = snapshot?.positions.filter(matches) ?? [];
  if (!history && snapshot?.source !== ref.source) return null;
  // Monitored row IDs are array offsets and can change as other positions close.
  const offset = ref.source === "公开监测快照" && /^position-\d+$/.test(ref.id);
  const position: Position | undefined = history ? (sqlite ? d1Json(row.closed) : row.closed) :
    offset && candidates.length === 1 ? candidates[0] : candidates.find(p => p.id === ref.id);
  if (!position || !matches(position)) return null;
  const at = history ? position.closedAt : Date.parse(snapshot!.updatedAt);
  if (!at || !Number.isFinite(at)) return null;
  const incomplete = hasHistory(profile) && (!progress?.history?.ready || progress.history.incomplete || progress.history.state === "stale");
  const target: LifecycleTarget = { ...position, at, source: history ? ref.source as Source : snapshot!.source,
    incomplete: incomplete || (!history && current?.state === "stale") };
  if (!position.side || (!history && candidates.length > 1 && target.source !== "OKX 公开接口")) {
    return buildLifecycle(target, []);
  }

  const trace = profile.platform === "币安" && row.book ? tradeTrace(position, at, (sqlite ? d1Json(row.book) : row.book) as TradeBook) : undefined;
  // Do not synthesize opens or trades from an estimate correction.
  if (!history && target.source === binanceReplaySource && position.sizeEvidence && position.sizeEvidence !== "verified") {
    return buildLifecycle({ ...target, incomplete: true }, position.sizeEvidence === "window" ? [] : trace?.changes ?? []);
  }
  if (trace?.openedAt) {
    target.openedAt = trace.openedAt;
    target.openingSource = trace.openingSource;
  }
  if (trace?.later.length) target.later = trace.later;
  const orders = trace?.changes ?? [];
  if (orders.length) {
    // Use the exchange sequence as a whole. A reported net change can cover several orders.
    if (history) {
      const close = orders[orders.length - 1];
      target.id = close.id;
      target.source = "币安最新交易记录";
      target.at = target.closedAt = close.at;
      target.quantity = close.before;
    }
    if (orders[0].before === 0) return buildLifecycle({ ...target, incomplete: false }, orders);
  }
  // OKX subpositions have their own IDs. Account-level net changes cannot be assigned to one subposition.
  const subPosition = target.source === "OKX 公开接口";
  const start = target.openedAt || at - 90 * dayMs;
  const from = new Date(start).toISOString();
  const until = new Date(at + (history ? matchWindowMs : 0)).toISOString();
  const events = sqlite ? (await sqlite.query(publicStatement("lifecycleEvents", profile.key, d1Timestamp(from), d1Timestamp(until), ref.instrument, position.side, subPosition, target.source, ref.id))).map(row => ({ source:row.source, closed_at:row.closed_at, change:d1Json(row.change) })) : await sql!`
    SELECT source, event->'change' AS change, event->'close'->>'closedAt' AS closed_at
    FROM position_events
    WHERE account_key = ${profile.key} AND kind <> 'leverage' AND source_event_id IS NOT NULL
      AND event_at BETWEEN ${from}::timestamptz AND ${until}::timestamptz
      AND coalesce(event->'change', event->'close')->>'instrument' = ${ref.instrument}
      AND coalesce(event->'change', event->'close')->>'side' = ${position.side}
      AND (NOT ${subPosition} OR (source = ${target.source} AND event->'close'->>'id' = ${ref.id}))
    ORDER BY event_at DESC, archive_id DESC LIMIT 500`;
  // A close without a published quantity still separates two lifecycles.
  const boundary = events.find(e => !e.change && e.closed_at && Number(e.closed_at) <= at);
  const since = boundary ? Number(boundary.closed_at) + 1 : 0;
  const changes = events.reverse().flatMap(e => e.change && e.change.at >= since
    ? [{ ...e.change, source: e.source } as PositionChange] : []);
  if (orders.length) {
    // Keep older evidence only where it joins the first confirmed order without a quantity gap.
    const earlier = changes.filter(c => c.at < orders[0].at - matchWindowMs);
    const prefix = earlier.at(-1)?.after === orders[0].before ? earlier : [];
    return buildLifecycle(target, [...prefix, ...orders]);
  }
  const result = buildLifecycle(target, changes);
  if (result.coverage === "complete") return result;

  // Sparse archives can contain quantity samples from before change collection was enabled.
  const sampleFrom = new Date(Math.max(start, since)).toISOString(), sampleUntil = new Date(at).toISOString();
  const samples = sqlite ? (await sqlite.query(publicStatement("lifecycleSamples", profile.key, snapshotSource(target.source), d1Timestamp(sampleFrom), d1Timestamp(sampleUntil), subPosition, ref.instrument, position.side, position.unit, subPosition, position.id))).map(row => ({ at: Date.parse(row.observed_at), sample: d1Json(row.sample) })) : await sql!`
    WITH recent AS (
      SELECT observed_at, snapshot FROM position_snapshots
      WHERE account_key = ${profile.key} AND source = ${snapshotSource(target.source)}
        AND observed_at BETWEEN ${sampleFrom}::timestamptz AND ${sampleUntil}::timestamptz
      ORDER BY observed_at DESC LIMIT 500
    )
    SELECT floor(extract(epoch FROM observed_at) * 1000)::float8 AS at,
      CASE WHEN NOT (snapshot ? 'nextCursor') AND (NOT ${subPosition} OR jsonb_array_length(snapshot->'positions') < 100)
      THEN (SELECT CASE WHEN count(*) = 1 THEN jsonb_agg(
         jsonb_build_object('quantity',p->'quantity','_units',p->'_units'))->0 END
       FROM jsonb_array_elements(snapshot->'positions') p
       WHERE p->>'instrument' = ${ref.instrument} AND p->>'side' = ${position.side} AND p->>'unit' = ${position.unit}
         AND (NOT ${subPosition} OR p->>'id' = ${position.id})) END AS sample
    FROM recent ORDER BY observed_at`;
  return buildLifecycle(target, changes, samples.map(({at,sample}) => ({ at, quantity: sample?.quantity ?? null })));
}
