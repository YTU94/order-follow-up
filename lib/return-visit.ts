import { matchOrderEvidence } from "./order-evidence.ts";
import { changeKey } from "./feed-page.ts";
import type { Profile } from "./catalog.ts";
import type { ChangesPage, PositionChange } from "./model.ts";
import { dedupeChanges, matchWindowMs } from "./position-lifecycle.ts";

export type Boundary={at:number;seen:number;ids:string[]};
export type Visit={last:Boundary;read:Boundary;since?:Boundary;readIds?:string[]};
type Change=PositionChange & {merged?:string[];observation?:Pick<PositionChange,"id"|"at"|"source">};
const aliases=(c:Change)=>[changeKey(c),...(c.merged??[]),...(c.observation?[changeKey(c.observation)]:[])];

export function visitChanges(page:ChangesPage):Change[]{
  const archived=dedupeChanges(page.changes).filter((c):c is Change=>c.kind!=="leverage");
  const official=page.tradesStale?[]:page.confirmed??[];
  if(!official.length)return archived;
  const matched=new Set<Change>();
  const orders=new Map<PositionChange,Change>();
  for(const group of matchOrderEvidence(archived,official)){
    group.events.forEach(c=>matched.add(c));
    const last=group.orders.at(-1)!;
    orders.set(last,{...last,recordedAt:group.events.at(-1)?.recordedAt,merged:group.events.flatMap(aliases)});
  }
  const trades=official.map(order=>orders.get(order)??order);
  return [...trades,...archived.filter(c=>!matched.has(c))].sort((a,b)=>b.at-a.at);
}

export function boundary(page:ChangesPage,rows:Change[],limit=100):Boundary {
  const at=Math.max(page.checkedAt??0,...rows.map(c=>c.at));
  const seen=Math.max(0,...rows.map(c=>c.recordedAt??0));
  return {at,seen,ids:rows.filter(c=>at-c.at<=matchWindowMs).flatMap(aliases).slice(0,limit)};
}
export function firstVisit(page: ChangesPage, now: number): Visit {
  // Keep every alias in the initial batch, including fills sharing the same timestamp.
  const latest = boundary(page, visitChanges(page), Infinity);
  // A delayed snapshot can predate the visitor by several polling intervals.
  const start = { ...latest, at: Math.max(now, latest.at) };
  return { last: start, read: start, since: start };
}
export function afterVisit(rows:Change[],marker:Boundary) {
  const seen=new Set(marker.ids);
  return rows.filter(c=>c.at>=marker.at && (!c.recordedAt || c.recordedAt>=marker.seen) && !aliases(c).some(id=>seen.has(id)));
}
export function advance(old:Boundary,next:Boundary):Boundary {
  if(old.at>next.at || old.seen>next.seen)return old;
  return old.at===next.at?{...next,ids:[...new Set([...old.ids,...next.ids])].slice(-100)}:next;
}
export function pageMissing(page:ChangesPage,marker:Boundary) {
  return !!page.nextCursor && page.changes.every(c=>c.at>=marker.at);
}

export function parseVisit(raw: string | null): Visit | null {
  const valid = (b: Boundary) => b && Number.isFinite(b.at) && Number.isFinite(b.seen) &&
    Array.isArray(b.ids) && b.ids.every(id => typeof id === "string");
  try {
    const v = JSON.parse(raw ?? "null");
    if (!v || !valid(v.last) || !valid(v.read)) return null;
    return { last: v.last, read: v.read, since: valid(v.since) ? v.since : v.read.at <= v.last.at ? v.read : v.last,
      readIds: Array.isArray(v.readIds) ? v.readIds.filter((id: unknown) => typeof id === "string") : [] };
  } catch { return null; }
}

export function visitPage(page: ChangesPage, visit: Visit, previous: Boundary) {
  const changes = visitChanges(page);
  const since = visit.since ?? visit.read;
  const rows = afterVisit(changes, since);
  const unread = new Set(afterVisit(rows, visit.read));
  const readIds = new Set(visit.readIds);
  const older = pageMissing(page, since) && (rows.length > 0 || page.changes.some(c => c.at > since.at));
  return {
    rows: rows.map(change => ({ change, id: changeKey(change), unread: unread.has(change) && !aliases(change).some(id => readIds.has(id)) })),
    latest: boundary(page, changes), recent: afterVisit(rows, previous).length,
    moreUnread: older && pageMissing(page, visit.read), moreRecent: older && pageMissing(page, previous), older,
  };
}

export function inboxRows(groups: { profile: Profile; data?: ReturnType<typeof visitPage> | null }[]) {
  return groups.flatMap(({ profile, data }) => (data?.rows ?? []).map(row => ({ ...row, profile })))
    .sort((a, b) => b.change.at - a.change.at || a.profile.key.localeCompare(b.profile.key) || a.id.localeCompare(b.id));
}

// Clear through the latest known snapshot, even if this tab is showing a stale or partial page.
export function clearMessages(visit: Visit, latest = visit.last): Visit {
  const end = advance(visit.last, { ...latest, seen: Math.max(visit.last.seen, latest.seen) });
  return { last: end, read: end, since: end };
}

// A partial page can acknowledge individual events, but cannot move the account's read boundary.
export function acknowledge(visit: Visit, rows: Change[], completeThrough?: Boundary): Visit {
  const read = completeThrough ? advance(visit.read, completeThrough) : visit.read;
  const outside = new Set(completeThrough ? afterVisit(rows, read) : rows);
  const ids = new Set(visit.readIds);
  for (const row of rows) for (const id of aliases(row)) {
    if (outside.has(row)) ids.add(id);
    else ids.delete(id);
  }
  return { ...visit, read, readIds: [...ids] };
}
