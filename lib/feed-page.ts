import type { ChangesPage, Reading } from "./model.ts";

type Page = { nextCursor?: string; storage?: "neon" | "d1"; incomplete?: boolean };
export type Packet<T> = { state: Reading["state"]; snapshot: (T & Page) | null; paged?: boolean; refreshFailed?: boolean };

export function rememberFeed<T>(previous: Map<string, T>, url: string, entry: T) {
  const next = new Map(previous);
  next.delete(url);
  next.set(url, entry);
  if (next.size > 20) next.delete(next.keys().next().value!);
  return next;
}

export function applyFeedPage<T extends object>(
  previous: Packet<T> | undefined, incoming: Packet<T>, cursor?: string,
  merge?: (previous: T, page: T, refresh: boolean) => T,
): Packet<T> {
  const head = !cursor;
  // A recovered first page must clear any incomplete state from the fallback.
  if (head && previous?.refreshFailed && previous.snapshot?.incomplete && !incoming.refreshFailed) return incoming;
  const refresh = head && (incoming.refreshFailed || (previous?.paged === true && Boolean(incoming.snapshot?.nextCursor)));
  if (!merge || !previous?.snapshot || !incoming.snapshot || (head && !refresh)) return incoming;
  if (previous.snapshot.storage !== incoming.snapshot.storage) return incoming;
  const combined = merge(previous.snapshot, incoming.snapshot, refresh);
  if (combined === incoming.snapshot) return incoming; // The source or pagination format changed.
  return {
    ...incoming,
    state: cursor && previous.state === "stale" ? "stale" : incoming.state,
    snapshot: refresh ? { ...combined, nextCursor: previous.snapshot.nextCursor } : combined,
    paged: true,
  };
}

export const changeKey = (row: { id: string; source?: string }) => (row.source ?? "") + "/" + row.id;

export function mergeChanges(previous: ChangesPage, page: ChangesPage, refresh: boolean): ChangesPage {
  if (previous.basis !== page.basis || previous.source !== page.source) return page;
  const known = new Map(previous.changes.map(change => [changeKey(change), change]));
  // A disjoint head has a gap. Keep its cursor so unseen events can still be loaded and read.
  if (refresh && !page.changes.some(change => known.has(changeKey(change)))) return page;
  for (const change of page.changes) known.set(changeKey(change), change);
  return {
    ...page, checkedAt: refresh ? page.checkedAt ?? previous.checkedAt : previous.checkedAt,
    confirmed: page.confirmed ?? previous.confirmed, trades: page.trades ?? previous.trades,
    tradesStale: page.tradesStale ?? previous.tradesStale, incomplete: previous.incomplete || page.incomplete,
    changes: [...known.values()],
  };
}
