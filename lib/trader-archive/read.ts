import { eventPageSize as pageSize, publicStatement } from "../d1-public.ts";
import { type Profile } from "../catalog.ts";
import { type BookReading } from "../copy-trades.ts";
import { requireD1, d1Json, type D1 } from "../d1.ts";
import { binanceReplaySource, type ChangesPage, type Feed, type Reading, type Source, type State } from "../model.ts";
import { hasHistory } from "../site.ts";
import { isTraderArchiveCursor, type TraderArchiveProgress, type TraderArchiveEvent, traderProgress } from "./store.ts";
import { expired, savedHistoryState } from "./health.ts";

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
  const sqlite = requireD1();
  const [row] = await sqlite.query(publicStatement(history ? "historyPage" : "changesPage", profile.key, anchor));
  return eventPage(d1Json(row.items), d1Json(row.progress), row.source);
}

const unavailable = { state: "unavailable", snapshot: null } as const;

function currentReading(progress?: TraderArchiveProgress | null): Reading {
  if (!progress) return unavailable;
  const current = progress.current;
  if (!current.snapshot) return current;
  const stale = expired(progress.checkedAt) ||
    (current.snapshot.source === binanceReplaySource && expired(current.snapshot.updatedAt));
  return { state: stale ? "stale" : current.state, snapshot: { ...current.snapshot, storage: "d1" } };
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
      source: source ?? history.source, updatedAt: history.updatedAt, nextCursor, storage: "d1",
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
  return { state, snapshot: { changes, checkedAt:Date.parse(progress.checkedAt), nextCursor, storage: "d1", incomplete: Boolean(history && (!history.ready || history.incomplete)) } };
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
