import type { Profile } from "./catalog.ts";
import { db } from "./db.ts";
import { d1, d1Json, statement as st } from "./d1.ts";
import { timeMs, type ChangesPage, type Position, type Reading, type Snapshot } from "./model.ts";
import { compareHoldings } from "./position-changes.ts";
import { hasHistory } from "./site.ts";
import { quantities } from "./telegram/events.ts";
import {
  archivedTraders, prepareTraderArchive, readTraderArchiveProgress, saveTraderArchive, traderCheckMaxAge,
  type TraderArchiveEvent, type TraderArchiveProgress,
} from "./trader-archive.ts";
import { collectBinanceArchive, collectPositions, feedKeys } from "./upstream.ts";

const unavailable = { state: "unavailable", snapshot: null } as const;
const historyRefreshMs = 4 * 60_000;
type Batch = { snapshots: Snapshot[]; events: Map<string, TraderArchiveEvent> };

function addEvent(batch: Batch, event: TraderArchiveEvent) {
  const key = event.source + "\n" + event.id;
  batch.events.set(key, { ...batch.events.get(key), ...event });
}

function addCloses(profile: Profile, batch: Batch, snapshot: Snapshot) {
  for (const close of snapshot.positions) {
    const at = timeMs(close.closedAt);
    if (!at || !close.id) continue;
    const { id, instrument, side, quantity, unit } = close;
    const event: TraderArchiveEvent = { source: snapshot.source, id, at, kind: "close", close };
    // A separate settlement feed must not synthesize changes already recorded by the monitor.
    if (!profile.historySource && side && quantity && quantity > 0 && unit) {
      event.change = { id, instrument, side, unit, at, kind: "close", before: quantity, after: 0, source: snapshot.source };
    }
    addEvent(batch, event);
  }
}

function addChanges(batch: Batch, snapshot: ChangesPage) {
  const observed = snapshot.basis === "snapshots";
  const source = snapshot.source ?? (observed ? "公开监测快照" : "公开平仓信号");
  for (const change of snapshot.changes) {
    addEvent(batch, {
      source, id: change.id, at: change.at, kind: change.kind, change: { ...change, source, observed },
    });
  }
}

async function seedFromArchive(profile: Profile, batch: Batch) {
  const currentKey = feedKeys.position(profile, "current");
  const historyKey = feedKeys.position(profile, "history");
  const changesKey = feedKeys.change(profile);
  const keys = [currentKey, historyKey, changesKey];
  const sqlite = d1();
  const rows = sqlite ? (await sqlite.query(st`
    SELECT feed_key,collected_at,packet FROM watch_daily WHERE feed_key IN (${currentKey},${historyKey},${changesKey})
    UNION ALL SELECT feed_key,collected_at,packet FROM watch_feed WHERE feed_key IN (${currentKey},${historyKey},${changesKey})
    ORDER BY collected_at NULLS FIRST`)).map(row => ({feed_key:row.feed_key,packet:d1Json(row.packet)})) : await db()`
    SELECT feed_key, collected_at, packet FROM watch_daily WHERE feed_key = ANY(${keys}::text[])
    UNION ALL
    SELECT feed_key, collected_at, packet FROM watch_feed WHERE feed_key = ANY(${keys}::text[])
    ORDER BY collected_at NULLS FIRST`;
  let current: Reading = unavailable;
  let history: TraderArchiveProgress["history"];
  for (const row of rows) {
    if (row.feed_key === changesKey) {
      const reading = row.packet as { snapshot: ChangesPage | null } | null;
      if (reading?.snapshot) addChanges(batch, reading.snapshot);
      continue;
    }
    const reading = row.packet as Reading | null;
    if (!reading?.snapshot) continue;
    if (row.feed_key === historyKey) {
      addCloses(profile, batch, reading.snapshot);
      history = { source: reading.snapshot.source, updatedAt: reading.snapshot.updatedAt, state: "stale", ready: false };
    } else {
      batch.snapshots.push(reading.snapshot);
      current = reading;
    }
  }
  return { current, history };
}

function retainedCurrent(incoming: Reading, previous: Reading): Reading {
  if (!previous.snapshot || incoming.state === "unsupported") return incoming;
  if (incoming.state === "stale" && incoming.snapshot.replay && !incoming.snapshot.positions.length &&
      previous.snapshot.source === incoming.snapshot.source) {
    return { state:"stale", snapshot:{ ...previous.snapshot, replay:incoming.snapshot.replay } };
  }
  const older = incoming.snapshot?.source === previous.snapshot.source && incoming.snapshot.updatedAt < previous.snapshot.updatedAt;
  return incoming.state === "unavailable" || older ? { state: "stale", snapshot: previous.snapshot } : incoming;
}

function signature(positions: Position[]) {
  return positions.map(row => JSON.stringify([row.instrument, row.side, row.unit, row.quantity, row.entry, row.leverage, row.openedAt, row.sizeEvidence, row.corrected])).sort().join("\n");
}

function saveCurrent(profile: Profile, batch: Batch, current: Reading, previous: Reading) {
  const next = current.snapshot;
  if (!next) return;
  if (current.state === "stale" && next.replay) return;
  const last = previous.snapshot;
  const changed = !last || last.source !== next.source || signature(next.positions) !== signature(last.positions) ||
    JSON.stringify(next.replay?.settled) !== JSON.stringify(last.replay?.settled);
  if (changed || next.updatedAt.slice(0, 10) !== last.updatedAt.slice(0, 10)) batch.snapshots.push(next);
  if (!changed) return;

  if (current.state !== "fresh" || previous.state !== "fresh" || last?.source !== next.source) return;
  const at = Date.parse(next.updatedAt), before = Date.parse(last.updatedAt);
  if (at <= before || at - before > traderCheckMaxAge) return;
  const oldHoldings = quantities(last), newHoldings = quantities(next);
  if (!oldHoldings || !newHoldings) {
    if (!last.nextCursor && !next.nextCursor) return { before: last, after: next };
    return;
  }
  const changes = compareHoldings({ id: last.updatedAt, at: before, holdings: oldHoldings },
    { id: next.updatedAt, at, holdings: newHoldings });
  for (const row of changes) {
    if (profile.key !== "aoying-binance" && !profile.historySource && hasHistory(profile) && (row.kind === "close" || row.kind === "open")) continue;
    const change = { ...row, id: "observed:" + row.id, source: next.source, observed: true };
    addEvent(batch, { source: next.source, id: change.id, at, kind: change.kind, change });
  }
  if (changes.length) return { before: last, after: next };
}

async function readHistory(profile: Profile, batch: Batch, cursor?: string) {
  const aoying = profile.key === "aoying-binance";
  const page = aoying ? await collectBinanceArchive(cursor) : await collectPositions(profile, "history", cursor);
  if (!page.snapshot) throw new Error("Public trade history unavailable");
  addCloses(profile, batch, page.snapshot);
  if ("signals" in page) {
    addChanges(batch, page.signals);
    for (const { id, at, ...leverage } of page.leverage) {
      addEvent(batch, { source: page.snapshot.source, id, at, kind: "leverage", leverage });
    }
    batch.snapshots.push(...page.holdings);
  }
  return {
    source: page.snapshot.source, cursor: page.snapshot.nextCursor, updatedAt: page.snapshot.updatedAt,
    checkedAt: "verifiedAt" in page && typeof page.verifiedAt === "string" ? page.verifiedAt : new Date().toISOString(),
    stale: page.state === "stale", incomplete: "signals" in page && Boolean(page.signals.incomplete),
  };
}

async function collectHistory(profile: Profile, batch: Batch, previous: TraderArchiveProgress["history"]) {
  if (previous?.ready && previous.state === "fresh" && !previous.cursor && previous.checkedAt &&
    Date.now() - Date.parse(previous.checkedAt) < historyRefreshMs) return previous;

  let history = previous;
  try {
    const head = await readHistory(profile, batch);
    const sameSource = previous?.source === head.source;
    history = {
      source: head.source, updatedAt: head.updatedAt, checkedAt: head.checkedAt, state: head.stale ? "stale" : "fresh",
      cursor: sameSource ? previous.cursor ?? head.cursor : head.cursor,
      ready: Boolean(sameSource && previous.ready), incomplete: head.incomplete,
    };
    // Reconcile new records before resuming the last committed older cursor.
    const deadline = Date.now() + 22_000;
    for (let i = 0; history.cursor && i < 3 && Date.now() < deadline; i++) {
      const older = await readHistory(profile, batch, history.cursor);
      if (older.source !== history.source || older.cursor === history.cursor) throw new Error("History cursor did not advance");
      history.cursor = older.cursor;
      if (older.stale) history.state = "stale";
      history.incomplete ||= older.incomplete;
    }
    history.ready ||= !history.cursor;
  } catch (error) {
    console.warn("Trader history collection delayed", profile.key, error instanceof Error ? error.message : "source failed");
    if (history) history = { ...history, state: "stale" };
  }
  return history;
}

export async function collectTrader(profile: Profile, previous?: TraderArchiveProgress, onDiff?: () => void, fast = false) {
  const batch: Batch = { snapshots: [], events: new Map() };
  const baseline = previous ?? await seedFromArchive(profile, batch);
  const historyBatch: Batch = { snapshots: [], events: new Map() };
  const historyTask = !fast && hasHistory(profile) ? collectHistory(profile, historyBatch, baseline.history) : undefined;
  const current = retainedCurrent(await collectPositions(profile, "current"), baseline.current);
  const prior = baseline.current.snapshot;
  if (fast) {
    const comparable = current.state === "fresh" && prior && current.snapshot.source === prior.source;
    if (!comparable || signature(current.snapshot.positions) === signature(prior.positions)) {
      return { saved: false, unchanged: !!comparable, current: current.state, history: baseline.history?.state };
    }
  }
  const diff = saveCurrent(profile, batch, current, baseline.current);
  const checkedAt = new Date().toISOString();
  const commit = (history: TraderArchiveProgress["history"], changes: Batch, pending?: typeof diff) =>
    saveTraderArchive(profile, previous, { current, history, checkedAt }, changes.snapshots, [...changes.events.values()], pending);
  // Do not hold a real-time change behind backfill pages.
  if (diff && onDiff) {
    const wrote = await commit(baseline.history, batch, diff);
    if (wrote.saved) onDiff();
    const history = await historyTask ?? baseline.history;
    if (!wrote.saved || !historyTask || history === baseline.history) return { ...wrote, current: current.state, history: history?.state };
    previous = { current, history: baseline.history, checkedAt };
    const saved = await commit(history, historyBatch);
    return { ...saved, current: current.state, history: history?.state, backfilled: history?.ready };
  }
  const history = await historyTask ?? baseline.history;
  batch.snapshots.push(...historyBatch.snapshots);
  for (const event of historyBatch.events.values()) addEvent(batch, event);
  const wrote = await commit(history, batch);
  return { ...wrote, current: current.state, history: history?.state, backfilled: history?.ready };
}

export async function collectTraderArchives(accounts = archivedTraders) {
  await prepareTraderArchive();
  const progress = await readTraderArchiveProgress();
  const results = await Promise.allSettled(accounts.map(profile => collectTrader(profile, progress.get(profile.key))));
  return Object.fromEntries(results.map((result, index) => {
    const key = accounts[index].key;
    if (result.status === "fulfilled") return [key, result.value];
    console.warn("Trader archive write failed", key, result.reason instanceof Error ? result.reason.message : "write failed");
    return [key, { failed: true }];
  }));
}
