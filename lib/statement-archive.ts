import { db } from "./db.ts";
import type { ActivityReading } from "./model.ts";
import { statementFrom } from "./statement-source.ts";

export async function storeStatements(channel:string, reading:ActivityReading, previous?:ActivityReading, backfill=false) {
  if(!reading.snapshot || process.env.NEXT_PUBLIC_TRADER_TIMELINE==="off" || !process.env.DATABASE_URL)return;
  const last=new Map(previous?.snapshot?.items.map(item=>[item.id,item.preview]));
  const rows=reading.snapshot.items.flatMap(item=>{
    if(last.get(item.id)===item.preview)return [];
    return statementFrom(channel,item,backfill) ?? [];
  });
  if(!rows.length)return;
  await db()`INSERT INTO public_statements(channel,post_id,trader,author,body,excerpt,linkable,url,posted_at,first_seen_at)
    SELECT *,CASE WHEN ${backfill} THEN NULL ELSE now() END
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
      AS x(channel text,post_id text,trader text,author text,body text,excerpt boolean,linkable boolean,url text,posted_at timestamptz)
    WHERE posted_at >= now()-interval '90 days'
    ON CONFLICT(channel,post_id) DO UPDATE SET body=excluded.body,excerpt=excluded.excerpt,linkable=excluded.linkable
    WHERE NOT ${backfill} AND (public_statements.body,public_statements.excerpt,public_statements.linkable)
      IS DISTINCT FROM (excluded.body,excluded.excerpt,excluded.linkable)`;
}

export async function backfillStatements() {
  // Keep the most recent available text per public post. No inferred first-seen timestamps.
  const packets=await db()`SELECT feed_key,packet->'snapshot'->'items' AS items FROM (
    SELECT feed_key,packet,collected_at FROM watch_daily WHERE day>=current_date-90
    UNION ALL SELECT feed_key,packet,collected_at FROM watch_feed
  ) p WHERE feed_key IN ('activity/x','activity/statements','activity/btc7875') ORDER BY collected_at DESC`;
  for(const channel of ["x","statements","btc7875"]){
    const items=packets.filter(p=>p.feed_key==="activity/"+channel).flatMap(p=>p.items??[]);
    const unique=[...new Map(items.reverse().map(item=>[item.id,item])).values()];
    for(let i=0;i<unique.length;i+=100)await storeStatements(channel,{state:"fresh",snapshot:{items:unique.slice(i,i+100),updatedAt:""}},undefined,true);
  }
}
