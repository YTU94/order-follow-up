import { testD1 } from "../../scripts/d1-fixture.mjs";
import { useDatabase } from "../database/runtime.mjs";
import { readBinance } from "../../lib/binance-reader.mjs";
import test from "node:test";
import { registerHooks } from "node:module";
import { archiveReader } from "../../lib/d1-public.ts";
import { withD1 } from "../../lib/d1.ts";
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
    assert.equal(due.includes("chat"), slot % 2 === 0);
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
  assert.equal(counts.chat, 720);
  assert.equal(counts.x, 720);
  assert.equal(counts.btc7875, 720);
  assert.equal(counts.telegram, 720);
  assert.equal(counts.daily, 1);
  assert.deepEqual(Object.keys(counts).sort(), [...profiles.map(p => p.key), "x", "btc7875", "telegram", "daily", "chat"].sort());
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

testD1("one chat poll updates both feeds; expired leases, outages and operator holds stay distinct", async (t, { db, client }) => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === "cloudflare:workers") return { url:"data:text/javascript,export class WorkerEntrypoint {}", shortCircuit:true };
      if (name === "react") return { url:new URL("./runtime.mjs", import.meta.url).href, shortCircuit:true };
      return next(name,context);
    },
  });
  t.after(() => hooks.deregister());
  const { Collector } = await import("./worker.mjs");
  const { GET } = await import("../../app/api/activity/route.ts");
  const env = { COLLECTOR_MODE:"production", D1_COLLECTOR:client };
  const worker = Object.assign(new Collector(), { env });
  const enable = readFileSync(new URL("./enable-chat.sql", import.meta.url), "utf8");
  db.exec(enable);
  db.exec("UPDATE d1_cutover SET accepting_writes=1");
  const slot = Math.round(Date.now() / 60000);
  const run = () => worker.execute("chat", slot);
  const now = Date.now();
  const source = { status:"ok", lastSyncAt:now - 300000,
    messages:[{id:"s", text:"BTC 观察", postedAt:now - 360000, senderName:"Allincrypto 熬鹰资本"}],
    muteMessages:[{id:"m", text:"禁言群消息", postedAt:now - 360000}] };
  let down = false;
  const calls = t.mock.method(globalThis,"fetch", async () =>
    down ? new Response(null,{status:503}) : Response.json(source));
  assert.equal(await run(), "fresh");
  assert.equal(await run(), "skipped");
  assert.equal(calls.mock.callCount(), 1);
  const rows = () => db.prepare("SELECT feed_key, packet, collected_at FROM watch_feed ORDER BY feed_key").all();
  const first = rows();
  assert.deepEqual(first.map(r=>r.feed_key), ["activity/mute","activity/statements"]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM public_statements WHERE channel='statements'").get().n, 1);
  const reader = archiveReader(client);
  const read = key => withD1(reader, () => GET(new Request("https://example.test/api/activity?channel=" + key)));
  t.mock.property(process,"env",{...process.env,CF_ARCHIVE_READER:"1"});
  db.exec("UPDATE watch_feed SET refresh_after='-infinity'");
  for (const [key,id] of [["mute","m"],["statements","s"]]) {
    const data = await (await read(key)).json();
    assert.equal(data.state,"fresh");
    assert.equal(data.snapshot.items[0].id,id);
    assert.equal(Date.parse(data.snapshot.updatedAt),source.lastSyncAt);
    assert.ok(Date.parse(data.snapshot.checkedAt) >= now);
  }
  t.mock.timers.enable({apis:["Date"], now:now + 166000});
  const expired = await read("mute");
  assert.equal((await expired.json()).state,"stale");
  assert.ok(!expired.headers.has("CDN-Cache-Control"));
  assert.equal(calls.mock.callCount(),1);
  t.mock.timers.reset();
  delete process.env.CF_ARCHIVE_READER;
  down = true;
  db.exec("UPDATE cf_jobs SET slot=-1");
  assert.equal(await run(),"stale");
  assert.equal(calls.mock.callCount(),2);
  assert.deepEqual(rows().map(r=>r.collected_at),first.map(r=>r.collected_at));
  for (const row of rows()) assert.equal(JSON.parse(row.packet).state,"stale");
  down = false;
  const reset = () => db.exec("UPDATE cf_jobs SET slot=-1; UPDATE watch_feed SET refresh_after='-infinity'");
  reset();
  db.exec(`CREATE TRIGGER prevent_mute_write BEFORE UPDATE OF packet ON watch_feed
    WHEN NEW.feed_key='activity/mute' BEGIN SELECT RAISE(ABORT,'fixture'); END;`);
  assert.equal(await run(),"stale");
  assert.deepEqual(rows().map(r=>JSON.parse(r.packet).state),["stale","fresh"]);
  db.exec("DROP TRIGGER prevent_mute_write; UPDATE watch_feed SET lease_id=NULL, lease_until='-infinity'");
  reset();
  assert.equal(await run(),"fresh");
  assert.equal(calls.mock.callCount(),4);
  assert.deepEqual(rows().map(r=>JSON.parse(r.packet).state),["fresh","fresh"]);
  db.exec("UPDATE cf_jobs SET owner='hold', slot=-1");
  db.exec(enable);
  assert.equal(await run(),"skipped");
  assert.equal(calls.mock.callCount(),4);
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
