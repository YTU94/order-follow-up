import type { PositionChange } from "./model.ts";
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
