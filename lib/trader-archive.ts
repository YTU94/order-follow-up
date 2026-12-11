import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { profiles, type Profile } from "./catalog.ts";
import { db } from "./db.ts";
import type { Position, PositionChange, Reading, Snapshot, Source, State } from "./model.ts";
import { hasHistory } from "./site.ts";

export const archivedTraders = profiles.filter(profile => profile.source !== "telegram");
export const traderCheckMaxAge = 6 * 60_000;
const jobKey = (key: string) => "job/trader-position-archive/" + key;

export type TraderArchiveProgress = {
  checkedAt: string;
  current: Reading;
  history?: { source: Source; updatedAt: string; state: State; cursor?: string; ready: boolean; incomplete?: boolean };
};

export type TraderArchiveEvent = {
  source: Source;
  id: string;
  kind: PositionChange["kind"] | "leverage";
  at: number;
  close?: Position;
  change?: PositionChange;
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

export async function saveTraderArchive(
  profile: Profile, previous: TraderArchiveProgress | undefined, progress: TraderArchiveProgress,
  snapshots: Snapshot[], events: TraderArchiveEvent[],
) {
  const [row] = await db()`
    WITH saved AS (
      INSERT INTO watch_feed (feed_key, packet, collected_at)
      VALUES (${jobKey(profile.key)}, ${JSON.stringify(progress)}::jsonb, ${progress.checkedAt}::timestamptz)
      ON CONFLICT (feed_key) DO UPDATE SET packet = EXCLUDED.packet, collected_at = EXCLUDED.collected_at
      WHERE watch_feed.packet IS NOT DISTINCT FROM ${previous ? JSON.stringify(previous) : null}::jsonb
      RETURNING feed_key
    ), holdings AS (
      INSERT INTO position_snapshots (account_key, source, observed_at, snapshot)
      SELECT ${profile.key}, item->>'source', (item->>'updatedAt')::timestamptz, item
      FROM saved CROSS JOIN jsonb_array_elements(${JSON.stringify(snapshots)}::jsonb) AS batch(item)
      ON CONFLICT (account_key, source, observed_at) DO NOTHING RETURNING 1
    ), events AS (
      INSERT INTO position_events (account_key, source, source_event_id, kind, event_at, event)
      SELECT ${profile.key}, item->>'source', item->>'id', item->>'kind',
        to_timestamp((item->>'at')::double precision / 1000), item
      FROM saved CROSS JOIN jsonb_array_elements(${JSON.stringify(events)}::jsonb) AS batch(item)
      ON CONFLICT (account_key, source, source_event_id) DO UPDATE SET
        kind = EXCLUDED.kind, event_at = EXCLUDED.event_at, event = position_events.event || EXCLUDED.event
      WHERE position_events.event IS DISTINCT FROM position_events.event || EXCLUDED.event
      RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM saved) AS saved, (SELECT count(*)::int FROM holdings) AS snapshots,
      (SELECT count(*)::int FROM events) AS events`;
  return { saved: row.saved as boolean, snapshots: row.snapshots as number, events: row.events as number };
}

export async function readTraderArchiveHealth() {
  const [rows, counts] = await db().transaction(sql => [
    sql`SELECT feed_key, packet FROM watch_feed WHERE feed_key = ANY(${archivedTraders.map(p => jobKey(p.key))}::text[])`,
    sql`SELECT keys.account_key,
      (SELECT count(*)::int FROM position_snapshots s WHERE s.account_key = keys.account_key) AS snapshots,
      (SELECT count(*)::int FROM position_events e WHERE e.account_key = keys.account_key AND e.source_event_id IS NOT NULL) AS events,
      (SELECT count(*)::int FROM position_events e WHERE e.account_key = keys.account_key AND e.event ? 'close') AS closes
      FROM unnest(${archivedTraders.map(p => p.key)}::text[]) AS keys(account_key)`,
  ], { readOnly: true, isolationLevel: "RepeatableRead" });
  const accounts = Object.fromEntries(archivedTraders.map(profile => {
    const progress = rows.find(row => row.feed_key === jobKey(profile.key))?.packet as TraderArchiveProgress | undefined;
    const totals = counts.find(row => row.account_key === profile.key);
    const current = progress?.current;
    const history = progress?.history;
    const checkedAt = progress?.checkedAt ?? null;
    const ready = Boolean(current?.snapshot && totals?.snapshots && checkedAt &&
      Date.now() - Date.parse(checkedAt) < traderCheckMaxAge && (!hasHistory(profile) || history?.ready));
    return [profile.key, {
      ready, checkedAt, currentState: current?.state ?? "unavailable", source: current?.snapshot?.source ?? null,
      snapshots: totals?.snapshots ?? 0, events: totals?.events ?? 0, closes: totals?.closes ?? 0,
      history: hasHistory(profile) ? history?.state ?? "unavailable" : "unsupported",
      backfillPending: Boolean(history?.cursor && !history.ready),
    }];
  }));
  return { ok: Object.values(accounts).every(account => account.ready), accounts };
}
