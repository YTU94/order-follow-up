import { marketJson } from "./market-storage.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { profiles, type Profile } from "./catalog.ts";
import { tradeBookKey, tradeTrace, type TradeBook } from "./copy-trades.ts";
import { db } from "./db.ts";
import type { ChangesPage, Feed, LeverageChange, Position, PositionChange, Reading, Snapshot, Source, State } from "./model.ts";
import { buildLifecycle, matchWindowMs, snapshotSource, type LifecycleTarget } from "./position-lifecycle.ts";
import { hasHistory } from "./site.ts";
import { positionAgeMs } from "./qwer.ts";
import { beijingDate, beijingMidnight, dayMs } from "./beijing-day.ts";

export const archivedTraders = profiles;
export const traderCheckMaxAge = 6 * 60_000;
export function isTraderArchiveCursor(cursor: string) {
  return /^db:[1-9]\d{0,18}$/.test(cursor) && BigInt(cursor.slice(3)) <= 9_223_372_036_854_775_807n;
}
const jobKey = (key: string) => "job/trader-position-archive/" + key;
export const closeKey = (key: string) => "consensus/close/" + key;
const pageSize = 15;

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
  const sql = db();
  const [row] = await sql`SELECT to_regclass('position_snapshots') IS NOT NULL AS ready`;
  if (row.ready) return;
  await sql.query(await readFile(join(process.cwd(), "db/003-position-events.sql"), "utf8"));
  await sql.query(await readFile(join(process.cwd(), "db/004-trader-position-archive.sql"), "utf8"));
}

export async function traderProgress(profile: Profile) {
  const [row] = await db()`SELECT packet FROM watch_feed WHERE feed_key = ${jobKey(profile.key)}`;
  return row?.packet as TraderArchiveProgress | undefined;
}

export async function readTraderArchiveProgress() {
  const keys = archivedTraders.map(profile => jobKey(profile.key));
  const rows = await db()`SELECT feed_key, packet FROM watch_feed WHERE feed_key = ANY(${keys}::text[])`;
  return new Map(archivedTraders.map(profile => [
    profile.key, rows.find(row => row.feed_key === jobKey(profile.key))?.packet as TraderArchiveProgress | undefined,
  ]));
}

export async function saveTraderArchive(
  profile: Profile, previous: TraderArchiveProgress | undefined, progress: TraderArchiveProgress,
  snapshots: Snapshot[], events: TraderArchiveEvent[],
) {
  const closeDay = consensusCloseDay(progress);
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
  const keys = collectors.flatMap(profile => profile.source === "binance"
    ? [tradeBookKey(profile.key), jobKey(profile.key)] : [tradeBookKey(profile.key)]);
  const rows = await db()`SELECT feed_key, packet #>> '{snapshot,checkedAt}' AS book_ms,
    packet #>> '{history,updatedAt}' AS history_at
    FROM watch_feed WHERE feed_key = ANY(${keys}::text[])`;
  const tasks = collectors.map(profile => {
    const bookMs = Number(rows.find(row => row.feed_key === tradeBookKey(profile.key))?.book_ms);
    const book = new Date(bookMs);
    const bookAt = bookMs > 0 && Number.isFinite(book.getTime()) ? book.toISOString() : null;
    const problems: string[] = [];
    if (!bookAt || expired(bookAt)) problems.push("book");
    if (profile.source !== "binance") return { job: "binance/" + profile.key, bookAt, problems };
    const historyAt: string | null = rows.find(row => row.feed_key === jobKey(profile.key))?.history_at ?? null;
    if (!historyAt || expired(historyAt, 10 * 60_000)) problems.push("history");
    return { job: profile.key, bookAt, historyAt, problems };
  });
  return { ok: tasks.length > 0 && tasks.every(task => task.problems.length === 0), tasks };
}

export async function readTraderArchiveHealth() {
  const [rows, counts] = await db().transaction(sql => [
    sql`SELECT feed_key, packet FROM watch_feed WHERE feed_key = ANY(${archivedTraders.map(p => jobKey(p.key))}::text[])`,
    sql`SELECT keys.account_key,
      (SELECT count(*)::int FROM position_snapshots s WHERE s.account_key = keys.account_key) AS snapshots,
      (SELECT count(*)::int FROM position_events e WHERE e.account_key = keys.account_key AND e.source_event_id IS NOT NULL) AS events,
      (SELECT count(*)::int FROM position_events e WHERE e.account_key = keys.account_key AND e.source_event_id IS NOT NULL AND e.event ? 'close') AS closes
      FROM unnest(${archivedTraders.map(p => p.key)}::text[]) AS keys(account_key)`,
  ], { readOnly: true, isolationLevel: "RepeatableRead" });
  const accounts = Object.fromEntries(archivedTraders.map(profile => {
    const progress = rows.find(row => row.feed_key === jobKey(profile.key))?.packet as TraderArchiveProgress | undefined;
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
    const currentReady = currentState === "fresh" && totals?.snapshots || profile.source === "binance" && currentState === "unsupported";
    const ready = Boolean(alive && currentReady &&
      (!hasHistory(profile) || (history?.ready && historyState === "fresh")));
    return [profile.key, {
      ready, alive, checkedAt, sampledAt, currentState, source: current?.snapshot?.source ?? null,
      snapshots: totals?.snapshots ?? 0, events: totals?.events ?? 0, closes: totals?.closes ?? 0,
      history: hasHistory(profile) ? historyState : "unsupported",
      historyCheckedAt: history?.checkedAt ?? null,
      backfillPending: Boolean(history?.cursor && !history.ready),
    }];
  }));
  const statuses = Object.values(accounts);
  return { ok: statuses.every(account => account.ready), alive: statuses.every(account => account.alive), accounts };
}

async function traderEventPage(profile: Profile, history: boolean, cursor?: string) {
  // Open tabs can still send a pre-migration cursor. Restart their pagination from the archive head.
  const anchor = cursor && isTraderArchiveCursor(cursor) ? cursor.slice(3) : null;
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
  const items = row.items as { id: string; seen: number; event: TraderArchiveEvent }[];
  const source = (row.source_count > 1 ? "公开历史归档" : row.first_source) as Source | null;
  return {
    entries: items.slice(0, pageSize).map(({event,seen}) => event.change ? {...event,change:{...event.change,source:event.source,recordedAt:seen}} : event),
    nextCursor: items.length > pageSize ? "db:" + items[pageSize - 1].id : undefined,
    progress: row.progress as TraderArchiveProgress | null, source,
  };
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

export async function readTraderPositions(profile: Profile, feed: Feed, cursor?: string): Promise<Reading> {
  if (feed === "current") {
    const progress = await traderProgress(profile);
    if (!progress) return unavailable;
    const current = progress.current;
    if (!current.snapshot) return current;
    return { state: expired(progress.checkedAt) ? "stale" : current.state, snapshot: { ...current.snapshot, storage: "neon" } };
  }
  if (!hasHistory(profile)) return { state: "unsupported", snapshot: null };
  const { entries, nextCursor, progress, source } = await traderEventPage(profile, true, cursor);
  if (!progress?.history) return unavailable;
  const history = progress.history;
  return {
    state: history.ready ? savedHistoryState(history, progress.checkedAt) : "stale",
    snapshot: {
      source: source ?? history.source, updatedAt: history.updatedAt, nextCursor, storage: "neon",
      positions: entries.flatMap(event => event.close ? [{ ...event.close, source: event.source }] : []),
    },
  };
}

export async function readTraderChanges(profile: Profile, cursor?: string): Promise<{ state: State; snapshot: ChangesPage } | typeof unavailable> {
  const { entries, nextCursor, progress } = await traderEventPage(profile, false, cursor);
  if (!progress) return unavailable;
  const history = progress.history;
  const hidden = profile.source === "binance" && progress.current.state === "unsupported";
  const state = expired(progress.checkedAt) || (!hidden && progress.current.state !== "fresh") ||
    (hasHistory(profile) && (!history || savedHistoryState(history, progress.checkedAt) !== "fresh")) ? "stale" : "fresh";
  const changes: ChangesPage["changes"] = [];
  for (const event of entries) {
    if (event.change) changes.push(event.change);
    else if (event.leverage) {
      const { instrument, side, before, after } = event.leverage;
      changes.push({ id: event.id, instrument, side, before, after, kind: "leverage", unit: "×", at: event.at, source: event.source });
    }
  }
  return { state, snapshot: { changes, checkedAt:Date.parse(progress.checkedAt), nextCursor, storage: "neon", incomplete: Boolean(history && (!history.ready || history.incomplete)) } };
}

// Resolve the row in the public archive first. The client never supplies quantities or time bounds.
export async function readPositionLifecycle(profile: Profile, feed: Feed,
  ref: Pick<Position, "instrument" | "side" | "id"> & { source: string }) {
  const sql = db(), history = feed === "history";
  const [row] = await sql`
    SELECT (SELECT packet FROM watch_feed WHERE feed_key = ${jobKey(profile.key)}) AS progress,
      (SELECT packet->'snapshot' FROM watch_feed WHERE feed_key = ${tradeBookKey(profile.key)}) AS book,
      (SELECT event->'close' FROM position_events
       WHERE ${history} AND account_key = ${profile.key} AND source_event_id IS NOT NULL AND source = ${ref.source} AND kind = 'close'
         AND event->'close'->>'id' = ${ref.id}) AS closed`;
  const progress = row.progress;
  const current: Reading | undefined = progress?.current;
  const snapshot = current?.snapshot;
  const matches = (p: Position) => p.instrument === ref.instrument && p.side === ref.side;
  const candidates = snapshot?.positions.filter(matches) ?? [];
  if (!history && snapshot?.source !== ref.source) return null;
  // Monitored row IDs are array offsets and can change as other positions close.
  const offset = ref.source === "公开监测快照" && /^position-\d+$/.test(ref.id);
  const position: Position | undefined = history ? row.closed :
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

  const trace = profile.platform === "币安" && row.book ? tradeTrace(position, at, row.book as TradeBook) : undefined;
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
  const from = new Date(target.openedAt ?? 0).toISOString();
  const until = new Date(at + (history ? matchWindowMs : 0)).toISOString();
  const events = await sql`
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
  const samples = await sql`
    WITH recent AS (
      SELECT observed_at, snapshot FROM position_snapshots
      WHERE account_key = ${profile.key} AND source = ${snapshotSource(target.source)}
        AND observed_at BETWEEN ${new Date(Math.max(target.openedAt ?? 0, since)).toISOString()}::timestamptz
          AND ${new Date(at).toISOString()}::timestamptz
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
