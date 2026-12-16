import test from "node:test";
import assert from "node:assert/strict";
import { device, parseEvents, identify, preference } from "../lib/analytics/server.ts";

test("analytics only accepts bounded client actions, never claimed successes or raw fields",()=>{
  const session=crypto.randomUUID();
  const event={id:crypto.randomUUID(),name:"view",page:"overview",account:"aoying-okx",at:Date.now()};
  const parse=fields=>parseEvents({session,events:[{...event,...fields}]});
  assert.equal(parse({}).rows[0].trader,"aoying");
  assert.equal(parse({channel:"btc7875"}).rows[0].trader,"btc_xingchen");
  assert.equal(parse({channel:"mute"}).rows[0].trader,null);
  assert.ok(!("text" in parse({text:"sensitive"}).rows[0]));
  for(const name of ["follow_success","request_success","subscribe_success"])assert.equal(parse({name}),undefined);
  assert.equal(parse({at:0}),undefined);
  assert.equal(parse({account:"invalid"}),undefined);
  assert.equal(parseEvents({session,events:Array(9).fill(event)}),undefined);
});
test("automation, prefetch and unsigned visitors are excluded",async()=>{
  const request=headers=>new Request("https://example.org",{headers});
  assert.equal(device(request({"user-agent":"Googlebot"})),null);
  assert.equal(device(request({"sec-purpose":"prefetch"})),null);
  assert.equal(device(request({"user-agent":"iPhone"})),"mobile");
  assert.equal(identify(request({cookie:"__Host-pw_usage=forged"})),undefined);
  assert.match(await preference(request({}),"reject"),/Max-Age=0;.*HttpOnly/);
});

import { statementFrom, rememberStatement } from "../lib/statement-source.ts";
import { mentions, reconciledOrders, relatedPositions, timelinePage } from "../lib/trader-timeline.ts";

test("public archive preserves author text without exposing it to previews or attributing other speakers",()=>{
  const item={id:"123",author:"@btc7875",url:"https://x.com/btc7875/status/123",postedAt:Date.now(),preview:"BTC…"};
  assert.equal(statementFrom("btc7875",item,true).linkable,false);
  assert.equal(statementFrom("statements",item,true),undefined);
  rememberStatement(item,"BTC original",true);
  const saved=statementFrom("btc7875",item);
  assert.equal(saved.body,"BTC original");
  assert.equal(saved.linkable,false);
  assert.ok(!JSON.stringify(item).includes("original"));
});
test("only unambiguous asset mentions strictly inside a single known position qualify",()=>{
  const a={ref:{instrument:"BTCUSDT",side:"long",account:"aoying-binance"},start:10,end:30,confirmed:true};
  const b={...a,ref:{...a.ref,instrument:"BTC-USDT-SWAP",account:"aoying-okx"}};
  const post={body:"做多 BTC",at:20,linkable:true};
  assert.deepEqual(relatedPositions(post,[a]),[a.ref]);
  assert.deepEqual(relatedPositions(post,[a,b]),[]);
  assert.deepEqual(relatedPositions(post,[a,{...b,start:null,confirmed:false}]),[]);
  assert.deepEqual(relatedPositions({...post,at:30},[a,{...a,start:30,end:50}]),[]);
  assert.deepEqual(relatedPositions({...post,linkable:false},[a]),[]);
  assert.ok(!mentions("@BTC https://x.com/BTC WBTC","BTC"));
  assert.ok(!mentions("ANTHROPICUSDT","ANT"));
  assert.ok(mentions("开多 ANTUSDT","ANT"));
});
test("same-time pagination, multi-fill net changes and source deduplication",()=>{
  const rows=Array.from({length:25},(_,i)=>({at:1700000000000,id:"p:x:"+i}));
  const page=timelinePage(rows,null), next=timelinePage(rows,page.next);
  assert.equal(new Set([...page.items,...next.items].map(x=>x.id)).size,25);
  const change={id:"a",instrument:"ANTUSDT",unit:"ANT",side:"long",kind:"add",before:10,after:20,at:110};
  const events=[{id:"1",source:"公开平仓信号",account:"aoying-binance",change},
    {id:"2",source:"公开监测快照",account:"aoying-binance",change:{...change,id:"b",at:120,observed:true}}];
  assert.equal(reconciledOrders(events,[]).length,1);
  assert.equal(reconciledOrders(events,[{...change,after:15},{...change,before:15}]).length,0);
  assert.equal(reconciledOrders(events,[{...change,side:"short"}]).length,1);
});
