import type { Reading } from "./model.ts";

type Page = { nextCursor?: string; storage?: "neon" };
export type Packet<T> = { state: Reading["state"]; snapshot: T | null; paged?: boolean };

export function applyFeedPage<T extends Page>(
  previous: Packet<T> | undefined, incoming: Packet<T>, cursor?: string,
  merge?: (previous: T, page: T, refresh: boolean) => T,
): Packet<T> {
  const head = !cursor;
  const refresh = head && previous?.paged === true && Boolean(incoming.snapshot?.nextCursor);
  if (!merge || !previous?.snapshot || !incoming.snapshot || (head && !refresh)) return incoming;
  if (previous.snapshot.storage !== incoming.snapshot.storage) return incoming;
  const combined = merge(previous.snapshot, incoming.snapshot, refresh);
  if (combined === incoming.snapshot) return incoming; // The source or pagination format changed.
  return {
    state: cursor && previous.state === "stale" ? "stale" : incoming.state,
    snapshot: refresh ? { ...combined, nextCursor: previous.snapshot.nextCursor } : combined,
    paged: true,
  };
}
