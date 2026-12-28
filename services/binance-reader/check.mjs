import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { handle } from "./api/binance.js";
import { portfolios } from "./src/binance.js";
import { profiles } from "../../lib/catalog.ts";

const id = portfolios.keys().next().value;
const key = () => randomBytes(32).toString("hex");
const env = { BN_READER_KEY: key(), BN_LOOKUP_KEY: key() };
function request(query, secret = env.BN_READER_KEY) {
  const body = JSON.stringify({ at: Date.now(), nonce: randomBytes(16).toString("hex"), ...query });
  const sig = createHmac("sha256", secret).update("binance-reader/v1\n" + body).digest("hex");
  return new Request("https://example.org/api/binance", { method: "POST", body,
    headers: { authorization: "Bearer " + sig, "content-type":"application/json" } });
}
const ok = data => Response.json({ success:true, code:"000000", data });
const snapshot = { op:"snapshot", id };
const detail = { leadPortfolioId:id, nickname:"公开组合", portfolioType:"PUBLIC", positionShow:true };
const empty = { total:0, list:[] };

test("only the catalog's Binance IDs and collection modes can be sampled", () => {
  assert.deepEqual([...portfolios], profiles.filter(p => p.platform === "币安").map(p => [p.url.split("/").at(-1), p.reconstructPositions ? "replay" : p.historySource === "binance" ? "history" : "monitor"]));
});
test("deny wrong role, stale requests, tampering, invalid bounds and arbitrary destinations before fetch", async () => {
  let sent = 0;
  const run = async r => (await handle(r, env, () => {sent++;})).status;
  assert.equal(await run(new Request("https://example.org")), 405);
  const original = request(snapshot);
  for (const r of [request(snapshot,key()), request(snapshot, env.BN_LOOKUP_KEY), request({op:"search",name:"foo"}),
    request({...snapshot,at:Date.now()-31000}),request({...snapshot,at:Date.now()+31000}),request({...snapshot,stuff:"x".repeat(1200)}),
    new Request(original.url,{method:"POST",headers:original.headers,body:"{}"})]) assert.equal(await run(r),403);
  for (const q of [{...snapshot,id:"1"},{...snapshot,url:"https://example.org"},{...snapshot,size:500},
    {op:"history",id,pageNumber:-1},{op:"history",id,pageNumber:1.1}]) assert.equal(await run(request(q)),400);
  assert.equal(sent,0);
});
test("snapshot pins upstream, filters fields, honors visibility, and rejects duplicate consumption", async () => {
  const r = request({...snapshot,size:20});
  const calls = [];
  const send = async (url,opts) => {
    assert.equal(new URL(url).origin,"https://www.binance.com");
    assert.equal(opts.redirect,"error");
    assert(!new Headers(opts.headers).has("authorization"));
    const path = new URL(url).pathname.split("/").at(-1);
    calls.push(path);
    if (path === "detail") return ok({...detail,email:"omitted"});
    if (path === "position-history") return ok({total:1,list:[{maxOpenInterest:"1.003",private:"omit"}]});
    if (path === "order-history") {
      assert.equal(JSON.parse(opts.body).pageSize,20);
      return ok({total:1,list:[{totalPnl:"-0.00420101",private:"omit"}]});
    }
    if (path === "positions") return ok([{symbol:"ETHUSDT",positionAmount:"1",takeProfitPrice:"123",stopLossPrice:"95",wallet:"private"}]);
    return ok(path === "performance" ? {timeRange:"30D",roi:"0"} : empty);
  };
  const result = await handle(r.clone(),env,send);
  assert.equal(result.status,200);
  const body = await result.json();
  assert.deepEqual(body.detail,detail);
  assert.deepEqual(body.orders[0].list,[{totalPnl:"-0.00420101"}]);
  assert.deepEqual(body.periods[0].list,[{maxOpenInterest:"1.003"}]);
  assert.deepEqual(body.positions,[{symbol:"ETHUSDT",positionAmount:"1",takeProfitPrice:"123",stopLossPrice:"95"}]);
  assert.equal((await handle(r,env,send)).status,409);
  assert.deepEqual(calls,["detail","order-history","position-history","performance","positions"]);
});
test("upstream refusal, hidden portfolios and short pages cannot masquerade as no positions",async () => {
  for (const response of [new Response("Forbidden",{status:403}),ok({...detail,portfolioType:"PRIVATE"}),
    ok({...detail,leadPortfolioId:"42"}),new Response("<html>"),Response.json({success:false,code:"000000"})]) {
    assert.equal((await handle(request(snapshot),env,async()=>response)).status,502);
  }
  const limited = await handle(request(snapshot),env,async()=>new Response(null,{status:429,headers:{"retry-after":"30"}}));
  assert.equal(limited.status,429);
  assert.equal((await limited.json()).retryAfter,30);
  const r = await handle(request({op:"history",id,pageNumber:2}),env,async (url,opts)=>{
    if (!opts.body) return ok(detail);
    assert.deepEqual(JSON.parse(opts.body),{portfolioId:id,pageNumber:2,pageSize:100,sort:"LATEST"});
    return ok({total:101,list:[]});
  });
  assert.equal(r.status,502);
});
test("hidden positions use only requested mark symbols on replay profiles", async () => {
  const portfolio = [...portfolios].find(([,v])=>v==="replay")[0];
  const r = await handle(request({op:"snapshot",id:portfolio}),env,async url=>{
    if (url.includes("detail?")) return ok({...detail,leadPortfolioId:portfolio,positionShow:false});
    if (url.endsWith("premiumIndex")) return Response.json([{symbol:"BTCUSDT",markPrice:"1"},{symbol:"ETHUSDT",markPrice:"2"}]);
    if (url.includes("performance")) return ok({roi:1,timeRange:"30D"});
    return ok({total:1,list:[{symbol:"BTCUSDT"}]});
  });
  assert.deepEqual((await r.json()).marks,[{symbol:"BTCUSDT",markPrice:"1"}]);
});
test("lookup is bounded and exposes identity only",async () => {
  const run = q => handle(request(q,env.BN_LOOKUP_KEY),env,async url=>url.includes("query-list")?
    ok({total:1,list:[{...detail,marginBalance:35}]}):ok({...detail,marginBalance:35}));
  const name=detail.nickname;
  for (const q of [{op:"search",name,pageNumber:4},{op:"search",name:" "},{op:"detail",id:"100&foo"}])
    assert.equal((await run(q)).status,400);
  const result=await (await run({op:"search",name})).json();
  assert.deepEqual(result.search.list[0],{nickname:name,leadPortfolioId:id,portfolioType:"PUBLIC"});
  assert.deepEqual((await (await run({op:"detail",id})).json()).detail,result.search.list[0]);
});
test("invalid returns, oversized results and business errors fail closed", async () => {
  for (const perf of [{timeRange:"7D",roi:1}, {timeRange:"30D",roi:null}, {timeRange:"30D",roi:""}]) {
    const r = await handle(request(snapshot), env, async url => ok(url.includes("detail?") ? detail :
      url.includes("performance") ? perf : empty));
    assert.equal(r.status,502);
    assert.equal((await r.json()).endpoint,"performance");
  }
  const large = await handle(request({op:"detail",id},env.BN_LOOKUP_KEY),env,async () => ok({...detail,nickname:"x".repeat(1024*1024)}));
  assert.equal(large.status,502);
  const r = await handle(request(snapshot),env,async () => Response.json({code:"123456",message:"must not leak"}));
  assert.deepEqual(await r.json(),{error:"source",endpoint:"detail",status:200,code:"123456"});
});

test("history-only portfolios paginate orders without requesting hidden holdings or marks", async () => {
  const id = profiles.find(p => p.key === "chaodi_jiedao").url.split("/").at(-1);
  const calls = [];
  const r = await handle(request({op:"snapshot",id}),env,async (url,opts)=>{
    const path = url.split("/").at(-1).split("?")[0];
    calls.push(path);
    if (path === "detail") return ok({...detail,leadPortfolioId:id,positionShow:false});
    if (path === "performance") return ok({roi:1,timeRange:"30D"});
    const { pageNumber } = JSON.parse(opts.body);
    return ok({total:201,list:Array(pageNumber === 1 ? 200 : 1).fill({symbol:"ETHUSDT"})});
  });
  assert.equal(r.status,200);
  assert.deepEqual(calls,["detail","order-history","order-history","position-history","position-history","performance"]);
});

test("only incremental replay can request bounded extra public marks", async () => {
  const replayId = [...portfolios].find(([,v])=>v==="replay")[0];
  const query = { op:"snapshot", id:replayId, size:20, symbols:["CLUSDT","龙虾USDT"] };
  const send = async url => {
    if (url.includes("detail?")) return ok({...detail,leadPortfolioId:replayId,positionShow:false});
    if (url.endsWith("premiumIndex")) return Response.json(["BTCUSDT","CLUSDT","龙虾USDT","ETHUSDT"].map(symbol=>({symbol,markPrice:"1",extra:42})));
    if (url.includes("performance")) return ok({roi:1,timeRange:"30D"});
    return ok({total:1,list:[{symbol:"BTCUSDT"}]});
  };
  for (const change of [{id},{size:200},{symbols:["../"]},{symbols:null},{symbols:[1]},{symbols:Array(21).fill("BTCUSDT")}]) {
    assert.equal((await handle(request({...query,...change}),env,()=>assert.fail("invalid input reached upstream"))).status,400);
  }
  assert.deepEqual((await (await handle(request(query),env,send)).json()).marks,
    [{symbol:"BTCUSDT",markPrice:"1"},{symbol:"CLUSDT",markPrice:"1"},{symbol:"龙虾USDT",markPrice:"1"}]);
});

test("mark bars are signed, pinned, closed minutes with a bounded lookback", async () => {
  const end = Math.floor(Date.now()/60000)*60000;
  const q = {op:"markBars", symbol:"BTCUSDT", start:end-60000, end};
  let calls = 0;
  const send = async url => {
    calls++;
    const parsed = new URL(url);
    assert.equal(parsed.origin+parsed.pathname,"https://www.binance.com/fapi/v1/markPriceKlines");
    assert.deepEqual(Object.fromEntries(parsed.searchParams),{
      interval:"1m",symbol:q.symbol,startTime:String(q.start),endTime:String(end-1),limit:"1",
    });
    return Response.json([[q.start,"100","102","99","101","0",end-1,"ignored"]]);
  };
  for (const changes of [{symbol:"BTC&name=1USDT"},{start:q.start-1},{end:end+60000},{start:end-500*60000},{id}]) {
    assert.equal((await handle(request({...q,...changes}),env,send)).status,400);
  }
  assert.equal((await handle(request(q,env.BN_LOOKUP_KEY),env,send)).status,403);
  const data=await (await handle(request(q),env,send)).json();
  assert.deepEqual(data.bars,[[q.start,"100","102","99","101","0",end-1]]);
  assert.equal(calls,1);
});
