import type { ChangesPage, CopyTrade, PositionChange } from "./model.ts";
import { matchWindowMs } from "./position-lifecycle.ts";

const key=(c:PositionChange)=>[c.instrument,c.side,c.unit].join("/");
type Pair={orders:PositionChange[];events:PositionChange[]};

// One account per call. Exchanges may report a single fill for multiple updates or vice versa.
// Anchor the end of each chain on time and quantity. Reject gaps, reversals and ambiguous assignments.
function chain(target:PositionChange,rows:PositionChange[]){
  const candidates:PositionChange[][]=[];
  const increasing=target.after>target.before;
  for(let i=0;i<rows.length;i++){
    const tail=rows[i];
    if(tail.after!==target.after || Math.abs(tail.at-target.at)>matchWindowMs)continue;
    for(let j=i;j>=0;j--){
      const row=rows[j];
      if((row.after>row.before)!==increasing || (j<i && (row.after===0 || row.after!==rows[j+1].before)))break;
      if(row.before===target.before){
        if((j===i && target.kind===row.kind) || (j<i && tail.at-row.at<=6*3600000))candidates.push(rows.slice(j,i+1));
        break;
      }
      if(increasing ? row.before<target.before:row.before>target.before)break;
    }
  }
  return candidates.length===1?candidates[0]:undefined;
}

export function matchOrderEvidence(archived:PositionChange[],official:PositionChange[]){
  const sorted=(rows:PositionChange[])=>[...rows].sort((a,b)=>a.at-b.at);
  const pairs:Pair[]=[];
  const uses=new Map<PositionChange,number>();
  for(const k of new Set(official.map(key))){
    const orders=sorted(official.filter(o=>key(o)===k));
    const events=sorted(archived.filter(e=>key(e)===k));
    for(const order of orders){
      const group=chain(order,events);
      if(group)pairs.push({orders:[order],events:group});
    }
    for(const event of events){
      const group=chain(event,orders);
      if(group && group.length>1)pairs.push({orders:group,events:[event]});
    }
  }
  for(const pair of pairs)for(const row of [...pair.orders,...pair.events])uses.set(row,(uses.get(row)??0)+1);
  return pairs.filter(pair=>[...pair.orders,...pair.events].every(r=>uses.get(r)===1));
}

// A snapshot can span several fills. Require one contiguous run, never a future fill
// or an arbitrary subset across a reversal. Compare unrounded quantities.
function matchingFills(row: PositionChange, trades: CopyTrade[]) {
  const size = Math.abs(row.after - row.before);
  const tolerance = 8 * Number.EPSILON * Math.max(row.before, row.after);
  if (!Number.isFinite(size) || row.before < 0 || row.after < 0 || size <= tolerance) return;
  const recent = trades.filter(t => t.at <= row.at && row.at - t.at <= matchWindowMs &&
    t.instrument === row.instrument && t.side === row.side && t.unit === row.unit).sort((a, b) => a.at - b.at);
  if (recent.some(t => t.increase !== (row.after > row.before) || !Number.isFinite(t.quantity) || t.quantity <= 0)) return;
  let match: CopyTrade[] | undefined, first = 0, total = 0;
  for (const [last, trade] of recent.entries()) {
    total += trade.quantity;
    while (first <= last && total > size + tolerance) total -= recent[first++].quantity;
    if (Math.abs(total - size) > tolerance) continue;
    // Orders with the same timestamp have no reliable internal sequence.
    if (match || recent[first - 1]?.at === recent[first].at || recent[last + 1]?.at === trade.at) return;
    match = recent.slice(first, last + 1);
  }
  return match;
}

// One account and one page per call. Keep event identities, timestamps and sources intact.
export function priceChanges(changes: ChangesPage["changes"], trades: CopyTrade[]) {
  const uses = new Map<CopyTrade, number>();
  const matches = changes.map(row => {
    if (row.kind === "leverage") return;
    const fills = matchingFills(row, trades);
    for (const fill of fills ?? []) uses.set(fill, (uses.get(fill) ?? 0) + 1);
    return fills;
  });
  return changes.map((row, index) => {
    const fills = matches[index];
    if (row.executionPrice != null || !fills?.length ||
        fills.some(t => uses.get(t) !== 1 || t.price == null || !Number.isFinite(t.price) || t.price <= 0)) return row;
    const price = fills.length === 1 ? fills[0].price! :
      fills.reduce((sum, t) => sum + t.quantity * t.price!, 0) / fills.reduce((sum, t) => sum + t.quantity, 0);
    return Number.isFinite(price) ? { ...row, executionPrice: price } : row;
  });
}
