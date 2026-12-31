import { publicStatement } from "../d1-public.ts";
import { marketJson } from "../market-storage.ts";
import { profiles, type Profile } from "../catalog.ts";
import { tradeBookKey, type TradeBook } from "../copy-trades.ts";
import { d1, requireD1, d1Json, d1Timestamp, statement as st } from "../d1.ts";
import { binanceReplaySource, type LeverageChange, type Position, type PositionChange, type Reading, type Snapshot, type Source, type State } from "../model.ts";
import { positionAgeMs } from "../qwer.ts";
import { beijingDate, beijingMidnight, dayMs } from "../beijing-day.ts";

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

export async function traderProgress(profile: Profile) {
  const sqlite = requireD1();
  const [row] = await sqlite.query(publicStatement("traderProgress", jobKey(profile.key)));
  const progress = d1Json(row?.packet) as TraderArchiveProgress | undefined;
  if (progress) savedPackets.set(progress, row.packet);
  return progress;
}

export async function readTraderArchiveProgress() {
  const keys = archivedTraders.map(profile => jobKey(profile.key));
  const sqlite = requireD1();
  const rows = await sqlite.query(publicStatement("traderProgressBatch", JSON.stringify(keys)));
  return new Map(archivedTraders.map(profile => {
    const packet = rows.find(row => row.feed_key === jobKey(profile.key))?.packet;
    const progress = d1Json(packet) as TraderArchiveProgress | undefined;
    if (progress) savedPackets.set(progress, packet);
    return [profile.key, progress];
  }));
}

export async function saveTraderArchive(
  profile: Profile, previous: TraderArchiveProgress | undefined, progress: TraderArchiveProgress,
  snapshots: Snapshot[], events: TraderArchiveEvent[], diff?: { before: Snapshot; after: Snapshot },
) {
  const closeDay = consensusCloseDay(progress);
  const sqlite = requireD1();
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
