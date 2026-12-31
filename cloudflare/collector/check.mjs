import { testD1 } from "../../scripts/d1-fixture.mjs";
import { useDatabase } from "../database/runtime.mjs";
import { readBinance } from "../../lib/binance-reader.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { jobs, runJob } from "./jobs.mjs";
import { profiles } from "../../lib/catalog.ts";

test("Workers can reject redirects before sending bot credentials or following upstream redirects", () => {
  for (const config of ["wrangler.jsonc", "probe.jsonc", "../private/wrangler.jsonc", "../../wrangler.jsonc"]) {
    const settings = JSON.parse(readFileSync(new URL(config, import.meta.url), "utf8"));
    assert.ok(settings.compatibility_flags.includes("fetch_redirect_error"), config);
  }
});

test("UTC minutes cover every profile, stagger X and notifications, and archive once", () => {
  const counts = {};
  for (let slot = 0; slot < 1440; slot++) {
    const { due, initial, retryDay } = jobs(slot * 60000);
    assert.equal(retryDay, slot >= 100 && slot % 20 === 0 ? "1970-01-01" : undefined);
    assert.deepEqual(initial, slot > 91 && slot < 1439 ? ["preflight","daily"] : ["preflight"]);
    assert.notEqual(due.includes("x"), due.includes("telegram"));
    assert.equal(due.includes("btc7875"), slot % 2 === 1);
    if (due.includes("daily")) assert.equal(slot, 91);
    for (const key of due) counts[key] = (counts[key] ?? 0) + 1;
  }
  for (const p of profiles) assert.equal(counts[p.key], 1440);
  assert.equal(counts["aoying-okx"], undefined);
  assert.equal(counts["aoying-binance"], 1440);
  const { vars } = JSON.parse(readFileSync(new URL("wrangler.jsonc", import.meta.url), "utf8"));
  assert.ok(!vars.FAST_POSITION_ACCOUNTS?.split(",").includes("aoying-okx"));
  assert.equal(counts.x, 720);
  assert.equal(counts.btc7875, 720);
  assert.equal(counts.telegram, 720);
  assert.equal(counts.daily, 1);
  assert.deepEqual(Object.keys(counts).sort(), [...profiles.map(p => p.key), "x", "btc7875", "telegram", "daily"].sort());
});

test("a missing D1 binding fails before work begins", () => {
  assert.throws(() => useDatabase({}, () => assert.fail("unbound operation")), /D1 binding unavailable/);
});

testD1("unclaimed slots cannot run and a failed slot is recorded without reporting success", async (t, { db }) => {
  db.exec("INSERT INTO cf_jobs(job,owner) VALUES('x','cloudflare')");
  const slot = Math.round(Date.now() / 60000);
  const work = t.mock.fn(async () => { throw Error("upstream"); });
  assert.equal(await runJob("x", slot, work), "skipped");
  db.exec("UPDATE d1_cutover SET accepting_writes=1");
  await assert.rejects(runJob("x", slot, work), /upstream/);
  assert.equal(await runJob("x", slot, work), "skipped");
  assert.equal(db.prepare("SELECT state FROM cf_jobs WHERE job='x'").get().state, "failed");
  assert.equal(work.mock.callCount(), 1);
});

test("the configured Binance reader endpoint applies to signed requests", async () => {
  const env = { BN_READER_KEY: "af".repeat(32), BN_READER_URL: "https://reader.example/api/binance" };
  const send = async (url, options) => {
    assert.equal(url, env.BN_READER_URL);
    const { nonce, id, op } = JSON.parse(options.body);
    return Response.json({ version: 1, sampledAt: Date.now(), nonce, id, op, size: 200 });
  };
  const request = { op: "snapshot", id: "1234" };
  await readBinance(env, request, send);
  await assert.rejects(readBinance({ ...env, BN_READER_URL: "http://reader.example" }, request, send), /invalid reader URL/);
});

test("Cloudflare replay shares one signed snapshot, preserves cursors and rejects unavailable data", async t => {
  const { collectPositions } = await import("../../lib/upstream.ts");
  const profile = profiles.find(p => p.key === "sky");
  t.mock.property(process,"env",{CF_COLLECTOR:"1",BN_READER_KEY:"af".repeat(32)});
  const calls = [];
  let failed = false;
  t.mock.method(globalThis,"fetch",async (url,opts)=>{
    assert.equal(url,"https://aoying-binance-reader.vercel.app/api/binance");
    const query = JSON.parse(opts.body);
    calls.push([query.op,query.pageNumber]);
    if (failed) return new Response(null,{status:502});
    const now = query.at;
    const row = {symbol:"ETHUSDT",side:"Long",opened:now-5000,closed:null,status:"Partially Closed",
      closedVolume:1,updateTime:now-1000,leverage:5,avgCost:123};
    return Response.json({...query,version:1,sampledAt:now,
      detail:{leadPortfolioId:query.id,portfolioType:"PUBLIC",positionShow:false},
      orders:[{total:0,list:[]}],periods:[{total:1,list:[row]}],performance:{timeRange:"30D",roi:2},
      marks:[{symbol:"ETHUSDT",markPrice:175,time:now}],history:{total:101,list:[row]}});
  });
  const first = await collectPositions(profile,"current");
  assert.equal(first.state,"fresh");
  assert.equal(first.snapshot.positions[0].price,175);
  assert.equal(first.snapshot.performance.rate,0.02);
  assert.equal((await collectPositions(profile,"history","binance:2")).state,"fresh");
  assert.deepEqual(calls,[["snapshot",undefined],["history",2]]);
  failed = true;
  for (const feed of ["current","history"]) {
    assert.deepEqual(await collectPositions(profile,feed),{state:"unavailable",snapshot:null});
  }
});
