import { publicStatement } from "./d1-public.ts";
import { matchOrderEvidence } from "./order-evidence.ts";
import { profiles } from "./catalog.ts";
import { tradeBookKey, tradeTrace, type TradeBook } from "./copy-trades.ts";
import { db } from "./db.ts";
import { d1, d1Json, d1Timestamp } from "./d1.ts";
import { assetOf, type Position, type PositionChange, type Snapshot, type Source } from "./model.ts";
import { dedupeChanges, matchWindowMs } from "./position-lifecycle.ts";
import { traderSlug } from "./topics.ts";

export type PositionRef = Pick<Position,"id"|"instrument"|"side"|"closedAt"> & {account:string;source:Source};
type Interval = {ref:PositionRef;start:number|null;end:number;confirmed:boolean};
type Statement = {channel:string;post_id:string;author:string;url:string;body:string;excerpt:boolean;linkable:boolean;at:number;seen:number|null};
type Event = {account:string;source:Source;id:string;seen:number;change?:PositionChange;closed?:Position};
type Operation = {kind:PositionChange["kind"];id:string;account:string;at:number;seen:number|null;change:PositionChange;observation?:number;evidence?:PositionChange[]};
type Post = {kind:"post";id:string;at:number;seen:number|null;post:Statement;related:PositionRef[]};
export type TimelineItem = Operation | Post;
export type TimelinePage = {links?:[string,PositionRef[]][];items:TimelineItem[];next?:string;partial:boolean;since:number};
const day=86400000;

export function mentions(text:string,asset:string) {
  const cleaned=text.replace(/https?:\/\/\S+|@[A-Za-z0-9_]+/gi," ");
  const tokens=cleaned.toUpperCase().match(/[A-Z0-9_]+(?:-(?:USDT|USDC)-SWAP)?/g)??[];
  return tokens.some(token=>assetOf(token)===asset) ||
    (asset==="BTC" && /比特币|比特幣/.test(cleaned)) || (asset==="ETH" && /以太坊/.test(cleaned));
}

export function relatedPositions(post:Pick<Statement,"body"|"at"|"linkable">,intervals:Interval[]) {
  if(!post.linkable)return [];
  const candidates=new Map<string,Interval[]>();
  for(const interval of intervals) {
    if(post.at<(interval.start??0) || post.at>interval.end)continue;
    const asset=assetOf(interval.ref.instrument);
    const group=candidates.get(asset)??[];
    group.push(interval);
    candidates.set(asset,group);
  }
  const refs:PositionRef[]=[];
  for(const [asset,group] of candidates) {
    if(group.length!==1 || !mentions(post.body,asset))continue;
    const [{ref,start,end,confirmed}]=group;
    if(confirmed && start && ref.side && start<post.at && post.at<end)refs.push(ref);
  }
  return refs;
}

// Keep source evidence on the final fill of a uniquely matched chain.
export function reconciledOrders(events:Event[],orders:PositionChange[],evidence=new Map<PositionChange,PositionChange[]>()):Operation[] {
  const result:Operation[]=[];
  const changes=events.flatMap(e=>e.change?[{...e.change,source:e.source,recordedAt:e.seen}]:[]);
  const archive=new Map(events.map(e=>[e.source+"/"+e.change?.id,e]));
  const account=events[0]?.account;
  const unique=dedupeChanges(changes).filter((c):c is PositionChange & {observation?:Pick<PositionChange,"id"|"at"|"source">}=>c.kind!=="leverage");
  const matched=new Set<PositionChange>();
  for(const group of matchOrderEvidence(unique,orders)){
    group.events.forEach(c=>matched.add(c));
    evidence.set(group.orders.at(-1)!,group.events);
  }
  for(const change of unique){
    if(matched.has(change))continue;
    const e=archive.get(change.source+"/"+change.id)!;
    result.push({kind:change.kind,id:"e:"+e.id,account,at:change.at,change,seen:e.seen,observation:change.observation?.at});
  }
  return result;
}

export function timelinePage(items:TimelineItem[],cursor:string|null) {
  const sorted=items.sort((a,b)=>b.at-a.at || (a.id>b.id?-1:a.id<b.id?1:0));
  const [at,...rest]=(cursor??"").split(":");
  const after=rest.join(":");
  const remaining=cursor?sorted.filter(x=>x.at<Number(at) || (x.at===Number(at) && x.id<after)):sorted;
  const page=remaining.slice(0,20);
  const tail=page.at(-1);
  return {items:page,next:remaining.length>20 && tail ? tail.at+":"+tail.id:undefined};
}

export async function readTimeline(params:URLSearchParams):Promise<TimelinePage|null> {
  const accounts=profiles.filter(p=>traderSlug(p)===params.get("trader"));
  const days=Number(params.get("days")??7),kind=params.get("kind")??"all";
  const symbol=(params.get("symbol")??"").toUpperCase(),cursor=params.get("cursor");
  const related=params.get("account");
  const linksChannel=params.get("links");
  if(linksChannel && !["x","statements","btc7875"].includes(linksChannel))return null;
  if(!accounts.length || ![7,30,90].includes(days) || !["all","open","add","reduce","close","post"].includes(kind) ||
    !/^[A-Z0-9_\p{Script=Han}-]{0,48}$/u.test(symbol) || (cursor && !/^\d{13}:.{1,450}$/.test(cursor)) ||
    (related && (!accounts.some(p=>p.key===related) || !params.get("id") || !params.get("source"))))return null;
  const since=Date.now()-days*day;
  const from=new Date(since-matchWindowMs).toISOString();
  const sqlite=d1(), sql=sqlite?null:db(), keys=accounts.map(p=>p.key);
  const feeds=keys.flatMap(key=>["job/trader-position-archive/"+key,tradeBookKey(key)]);
  const [packets,archived,posts]=sqlite ? await sqlite.batch([
    publicStatement("timelineFeeds", JSON.stringify(feeds)),
    publicStatement("timelineEvents", JSON.stringify(keys), d1Timestamp(from)),
    publicStatement("timelinePosts", params.get("trader"), d1Timestamp(from)),
  ]).then(([packets, events, posts])=>[
    packets.results.map(row=>({feed_key:row.feed_key,snapshot:d1Json(row.snapshot)})),
    events.results.map(row=>({account:row.account,source:row.source,id:row.id,seen:Date.parse(row.recorded_at),
      change:d1Json(row.change),closed:d1Json(row.closed)})),
    posts.results.map(row=>({channel:row.channel,post_id:row.post_id,author:row.author,body:row.body,url:row.url,
      excerpt:Boolean(row.excerpt),linkable:Boolean(row.linkable),at:Date.parse(row.posted_at),seen:row.first_seen_at?Date.parse(row.first_seen_at):null})),
  ] as const) : await sql!.transaction([
    sql!`SELECT feed_key,CASE WHEN feed_key LIKE 'job/%' THEN packet->'current'->'snapshot' ELSE packet->'snapshot' END AS snapshot
        FROM watch_feed WHERE feed_key=ANY(${feeds}::text[])`,
    sql!`SELECT account_key AS account,source,archive_id::text AS id,floor(extract(epoch FROM recorded_at)*1000)::float8 AS seen,
          event->'change' AS change,event->'close' AS closed
        FROM position_events WHERE account_key=ANY(${keys}::text[]) AND source_event_id IS NOT NULL AND event_at>=${from}::timestamptz AND kind!='leverage'
        ORDER BY event_at DESC,archive_id DESC LIMIT 501`,
    sql!`SELECT channel,post_id,author,body,excerpt,url,linkable,floor(extract(epoch FROM posted_at)*1000)::float8 AS at,
          floor(extract(epoch FROM first_seen_at)*1000)::float8 AS seen
        FROM public_statements WHERE trader=${params.get("trader")} AND posted_at>=${from}::timestamptz
        ORDER BY posted_at DESC,channel,post_id LIMIT 501`
  ]);
  const snapshots=new Map(packets.map(row=>[row.feed_key,row.snapshot]));
  const intervals:Interval[]=[],items:TimelineItem[]=[];
  let partial=archived.length>500 || posts.length>500;
  let canLink=archived.length<=500;
  for(const profile of accounts){
    const account=profile.key;
    const snapshot=snapshots.get("job/trader-position-archive/"+account) as Snapshot|undefined;
    const book=snapshots.get(tradeBookKey(account)) as TradeBook|undefined;
    const events=archived.filter(row=>row.account===account) as Event[];
    if(!snapshot || snapshot.nextCursor){partial=true;canLink=false;}
    const positions=[
      ...(snapshot?.positions??[]).map(row=>({row,source:snapshot!.source,at:Date.parse(snapshot!.updatedAt)})),
      ...events.flatMap(e=>e.closed?.closedAt?[{row:e.closed,source:e.source,at:e.closed.closedAt}]:[]),
    ];
    const orders:PositionChange[]=[];
    for(const {row,source,at} of positions){
      const {instrument,side,id,closedAt}=row;
      const ref={account,instrument,side,id,closedAt,source};
      const trace=book?tradeTrace(row,at,book):undefined;
      const start=trace?.openedAt ?? row.openedAt;
      const confirmed=!!start && (!closedAt || source!=="监测平仓记录" || !!trace?.changes.length);
      intervals.push({ref,start,end:closedAt && trace?.changes.length?trace.changes.at(-1)!.at:at,confirmed});
      if(!trace?.changes.length)continue;
      orders.push(...trace.changes);
    }
    const evidence=new Map<PositionChange,PositionChange[]>();
    items.push(...reconciledOrders(events,orders,evidence));
    for(const c of orders) {
      const sources=evidence.get(c);
      items.push({kind:c.kind,id:["t",account,c.instrument,c.side,c.at,c.before,c.after,c.id].join(":"),account,
        at:c.at,seen:null,change:c,evidence:sources});
    }
  }
  for(const post of posts as Statement[]) {
    const links=canLink?relatedPositions(post,intervals):[];
    if(related && !links.some(r=>r.account===related && r.id===params.get("id") && r.source===params.get("source") &&
      r.instrument===params.get("instrument") && r.side===params.get("side") && (r.closedAt?"history":"current")===params.get("feed")))continue;
    items.push({kind:"post",id:"p:"+post.channel+":"+post.post_id,at:post.at,seen:post.seen,post,related:links});
  }
  const asset=assetOf(symbol);
  if(linksChannel) {
    const links:[string,PositionRef[]][]=[];
    for(const item of items)if(item.kind==="post" && item.post.channel===linksChannel && item.related.length)links.push([item.post.post_id,item.related]);
    return {items:[],partial,since,links};
  }
  return {...timelinePage(items.filter(item=>item.at>=since && (!related || item.kind==="post") &&
    (kind==="all" || item.kind===kind) && (!asset || (item.kind==="post"?mentions(item.post.body,asset):assetOf(item.change.instrument)===asset))),cursor),partial,since};
}
