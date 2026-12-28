import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { jobs, runJob, validRole } from "./jobs.mjs";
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
  assert.equal(counts.x, 720);
  assert.equal(counts.btc7875, 720);
  assert.equal(counts.telegram, 720);
  assert.equal(counts.daily, 1);
  assert.deepEqual(Object.keys(counts).sort(), [...profiles.map(p => p.key), "x", "btc7875", "telegram", "daily"].sort());
});

test("mismatched or insecure bindings are rejected", () => {
  const dsn = "postgresql://aoying_cf_collector:fixture@test.neon.tech/db?sslmode=require";
  assert.ok(validRole(dsn,"aoying_cf_collector"));
  for (const invalid of [null, dsn.replace("require","disable"), dsn.replace("collector","private"), dsn.replace("neon.tech","evil.test")])
    assert.equal(validRole(invalid,"aoying_cf_collector"),false);
});

test("unclaimed slots cannot run and a failed slot is recorded without reporting success", async () => {
  let last = -1, calls = 0;
  const sql = async (parts,...values) => {
    if (parts[0].includes("SET slot")) {
      assert.match(parts.join("?"), /owner='cloudflare' AND slot<\? AND leased_until<now\(\)/);
      if (values[0] <= last) return [];
      last = values[0];
      return [{job:"x"}];
    }
    assert.equal(values[0],"failed");
  };
  const work = async () => { calls++; throw Error("upstream"); };
  await assert.rejects(runJob(sql, "x", 3, work), /upstream/);
  assert.equal(await runJob(sql, "x", 3, work), "skipped");
  assert.equal(calls,1);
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
