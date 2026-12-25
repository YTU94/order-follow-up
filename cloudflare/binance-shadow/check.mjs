import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { profiles } from "../../lib/catalog.ts";
import { readBinance } from "../../lib/binance-reader.mjs";
import { verifySubmittedTrader } from "../../lib/trader-request-relay.ts";
import { compareLegacyJob } from "../collector/jobs.mjs";
import { compare } from "./compare.mjs";
import worker from "./worker.mjs";

const profile = profiles.find(p => p.key === "aoying-binance");
const id = profile.url.split("/").at(-1);
const detail = { leadPortfolioId:id, portfolioType:"PUBLIC", nickname:"测试组合", positionShow:false };
const now = Date.now();
const at = new Date(now).toISOString();
const env = { SHADOW_MODE:"compare", SHADOW_TOKEN:"42".repeat(32), BN_READER_KEY:"a1".repeat(32),
  SHADOW_START:now-5000, SHADOW_END:now+60000 };
const empty = { total:0, list:[] };
const sample = { op:"snapshot", id, size:200, detail, sampledAt:now, orders:[empty], periods:[empty],
  performance:{timeRange:"30D",roi:"1.23"} };
const baseline = { state:"fresh", snapshot:{ trades:[], periods:[], checkedAt:now, fullAt:now } };
const progress = { current:{ state:"fresh", snapshot:{ updatedAt:at, positions:[],
  performance:{ source:"币安公开组合", rate:0.0123, state:"fresh", days:30, updatedAt:at } } } };

function validate(url, options, key) {
  assert.equal(url,"https://aoying-binance-reader.vercel.app/api/binance");
  assert.equal(options.redirect,"error");
  const sig = createHmac("sha256",key).update("binance-reader/v1\n"+options.body).digest("hex");
  assert.equal(options.headers.Authorization,"Bearer "+sig);
  return JSON.parse(options.body);
}

test("a stale, incomplete, misdirected or unauthorized reply is not an empty portfolio", async () => {
  const query = { op:"snapshot", id };
  for (const change of [{nonce:"wrong"},{version:2},{sampledAt:now-60000},{id:"1"},{size:20}]) {
    await assert.rejects(readBinance(env,query,async (url,opts) => {
      const q = validate(url,opts,env.BN_READER_KEY);
      return Response.json({version:1,nonce:q.nonce,...sample,...change});
    }),/mismatch/);
  }
  await assert.rejects(readBinance(env,query,async()=>new Response(null,{status:429})),/429/);
  assert.throws(()=>compare(profile,{...sample,orders:[{total:1,list:[]}]},baseline,progress));
  assert.throws(()=>compare(profile,{...sample,id:"0"},baseline,progress));
  assert.throws(()=>compare(profile,{...sample,periods:[{total:1,list:[{}]}]},baseline,progress));
  assert.equal(compare(profile,sample,{...baseline,state:"stale"},progress).state,"stale");
  assert.equal(compare(profile,sample,baseline,progress,now+360001).state,"stale");
  assert.equal(compare(profile,{...sample,performance:{timeRange:"30D",roi:2}},baseline,progress).state,"roi_delta");
});

test("a shifted period is reported without losing matching rows or rejecting a Chinese contract", () => {
  const row = {symbol:"牛来USDT",side:"Long",opened:now-1000,closed:now,status:"All Closed",closedVolume:1.002};
  const previous = {instrument:row.symbol,side:"long",openedAt:row.opened,closedAt:now,closedVolume:1,_units:{closedVolume:["1002",3]}};
  const actual = {...sample,periods:[{total:2,list:[{...row,symbol:"ETHUSDT"},row]}]};
  const result = compare(profile,actual,{...baseline,snapshot:{...baseline.snapshot,periods:[previous]}},progress);
  assert.deepEqual(result.history,{actual:2,expected:1,equal:1,match:false});
  assert.equal(result.state,"different");
  assert.equal(result.positions,null);
  const replay = profiles.find(p => p.key === "sky");
  const s = {...sample,id:replay.url.split("/").at(-1),marks:[]};
  s.detail = {...detail,leadPortfolioId:s.id};
  assert.equal(compare(replay,s,baseline,progress).state,"different");
});

test("shadow defaults off, rejects privileged bindings and reads only the two archive packets", async t => {
  const config = JSON.parse(readFileSync(new URL("wrangler.jsonc",import.meta.url)));
  assert.equal(config.vars.SHADOW_MODE,"off");
  assert.deepEqual(config.triggers.crons,[]);
  assert.equal(config.workers_dev,false);
  assert.deepEqual(config.services.map(s=>s.entrypoint),["ArchiveReader"]);
  let reads = 0;
  const archive = { query: async sql => {
    assert.match(sql.text,/^SELECT feed_key,packet FROM watch_feed/);
    assert.deepEqual(JSON.parse(sql.params[0]),["copy-trades/"+profile.key,"job/trader-position-archive/"+profile.key].slice(0,reads ? 1 : 2));
    reads++;
    return JSON.parse(sql.params[0]).map((feed_key,i)=>({feed_key,packet:JSON.stringify(i?progress:baseline)}));
  }};
  const run = (patch={}, token=env.SHADOW_TOKEN, action="compare") => worker.fetch(
    new Request("https://shadow/"+action+"/"+profile.key,{method:"POST",headers:{authorization:"Bearer "+token}}),
    {...env,D1_ARCHIVE:archive,...patch});
  t.mock.method(globalThis,"fetch",async (url,opts)=>{
    const q = validate(url,opts,env.BN_READER_KEY);
    return Response.json({version:1,...sample,...q,history:empty});
  });
  for (const patch of [{SHADOW_MODE:"off"},{SHADOW_END:now-1},{SHADOW_END:now+73*3600000},
    {D1_DB:{}},{D1_COLLECTOR:{}},{PRIVATE_API:{}},{TELEGRAM_BOT_TOKEN:"denied"}])
    assert.equal((await run(patch)).status,404);
  assert.equal((await run({},"bad")).status,404);
  assert.equal(reads,0);
  for (const action of ["compare","incremental","history"]) {
    const result = await (await run({},env.SHADOW_TOKEN,action)).json();
    assert.equal(result.state,"match");
    assert.ok(!JSON.stringify(result).includes(id));
  }
  assert.equal(reads,3);
});

test("Collector opt-in checks only Vercel ownership and never claims the job",async t=>{
  const queries=[], calls=[];
  let legacy=false;
  t.mock.method(console,"log",()=>{});
  const bindings = { ...env,BN_SHADOW_MODE:"compare", D1_COLLECTOR:{query:async stmt=>{
    assert.equal(stmt.text,"SELECT job FROM cf_jobs WHERE job=? AND owner='vercel'");
    queries.push(stmt.params[0]);
    return legacy?[{job:stmt.params[0]}]:[];
  }}, BN_SHADOW:{fetch:async url=>{calls.push(url);return Response.json({state:"match"});}} };
  await compareLegacyJob({...bindings,BN_SHADOW_MODE:"off"},0);
  await compareLegacyJob(bindings,1);
  assert.equal(queries.length,0);
  await compareLegacyJob(bindings,0);
  assert.equal(calls.length,0);
  legacy=true;
  for (let slot=0;slot<60;slot+=10) await compareLegacyJob(bindings,slot);
  assert.deepEqual(queries.slice(1),["binance/aoying-binance","binance/btc_xingchen","binance/liuyuan",
    "binance/chaodi_jiedao","shuangfantian","sky"]);
  assert.equal(calls.length,6);
});

test("Private lookup uses its own key and preserves name + ID checks without recording a request",async t=>{
  const key="cd".repeat(32);
  t.mock.property(process,"env",{CF_PRIVATE_SERVICE:"1",BN_LOOKUP_MODE:"reader",BN_LOOKUP_KEY:key});
  t.mock.method(globalThis,"fetch",async (url,opts)=>{
    const q=validate(url,opts,key);
    return Response.json({version:1,...q,sampledAt:q.at,search:{total:1,list:[detail]},detail});
  });
  const target = {platform:"binance",name:detail.nickname};
  const verified = {state:"verified",name:detail.nickname,traderId:id};
  assert.deepEqual(await verifySubmittedTrader(target),verified);
  assert.deepEqual(await verifySubmittedTrader({platform:"binance",traderId:id}),verified);
  assert.deepEqual(await verifySubmittedTrader({platform:"binance",traderId:"1"}),{state:"unavailable",traderId:"1"});
  delete process.env.BN_LOOKUP_KEY;
  assert.deepEqual(await verifySubmittedTrader(target),{state:"unavailable"});
});
