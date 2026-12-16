import { matchOrderEvidence } from "./order-evidence.ts";
import type { ChangesPage, PositionChange } from "./model.ts";
import { dedupeChanges, matchWindowMs } from "./position-lifecycle.ts";

export type Boundary={at:number;seen:number;ids:string[]};
export type Visit={last:Boundary;read:Boundary};
type Change=PositionChange & {merged?:string[];observation?:Pick<PositionChange,"id"|"at"|"source">};
const key=(c:{id:string;source?:string})=>(c.source??"")+"/"+c.id;
const aliases=(c:Change)=>[key(c),...(c.merged??[]),...(c.observation?[key(c.observation)]:[])];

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

export function boundary(page:ChangesPage,rows:Change[]):Boundary {
  const at=Math.max(page.checkedAt??0,...rows.map(c=>c.at));
  const seen=Math.max(0,...rows.map(c=>c.recordedAt??0));
  return {at,seen,ids:rows.filter(c=>at-c.at<=matchWindowMs).flatMap(aliases).slice(0,100)};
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
