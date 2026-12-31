import assert from "node:assert/strict";
import { test } from "node:test";
import { neonConfig } from "@neondatabase/serverless";
import { profiles } from "../lib/catalog.ts";
import { hasHistory } from "../lib/site.ts";
import { GET as positions } from "../app/api/positions/route.ts";
import { GET as health } from "../app/api/health/route.ts";
import { traderCheckMaxAge } from "../lib/trader-archive.ts";
import { positionAgeMs } from "../lib/qwer.ts";
import { applyFeedPage } from "../lib/feed-page.ts";
import { collectBinanceArchive } from "../lib/upstream.ts";
import { withD1 } from "../lib/d1.ts";

const now = Date.UTC(2026, 0, 1);
const stamp = (age = 0) => new Date(now - age).toISOString();
const result = (fields, rows) => ({ fields: fields.map(([name, dataTypeID]) => ({ name, dataTypeID })), rows });
function fixture(t, handle) {
  const previous = neonConfig.fetchFunction, database = process.env.DATABASE_URL;
  t.mock.timers.enable({ apis: ["Date"], now });
  process.env.DATABASE_URL = "postgresql://fixture:fixture@neon.invalid/fixture";
  neonConfig.fetchFunction = async (_url, { body }) => Response.json(handle(JSON.parse(body)));
  t.after(() => {
    neonConfig.fetchFunction = previous;
    if (database === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = database;
  });
}
const change = { id: "open-1", instrument: "BTCUSDT", side: "long", kind: "open", before: 0, after: 2, unit: "BTC", at: now - 60_000 };
const progress = () => ({
  checkedAt: stamp(), current: { state: "fresh", snapshot: { source: "公开监测快照", updatedAt: stamp(), positions: [] } },
  history: { ready: true, state: "fresh", checkedAt: stamp(), updatedAt: stamp(3_600_000) },
});

for (const cached of [false, true]) for (const age of [0, 2 * 3_600_000]) {
  test("Changes outage with " + (cached ? "saved" : "no") + " changes and " + (age ? "expired" : "fresh") + " trades", async t => {
    const old = { changes: [change], checkedAt: now - 60_000, nextCursor: "db:45", storage: "neon" };
    let packet = cached ? { state: "fresh", snapshot: old } : null;
    let fails = true, warm = false, saved;
    fixture(t, ({query, params}) => {
      if (query.includes("WITH claim AS")) return result([["owner",16],["valid",16],["packet",3802]],
        [[warm ? "f" : "t", warm ? "t" : "f", JSON.stringify(packet)]]);
      if (query.includes("WITH page AS")) {
        if (fails) throw new Error("event query failed");
        return result([["progress",3802],["items",3802]], [[JSON.stringify(progress()), "[]"]]);
      }
      if (query.includes("AS positions")) return result([["packet",3802]], [[JSON.stringify({
        state: "fresh", snapshot: { checkedAt: now - age, trades: [{ instrument: "ETHUSDT", at: now - age }] }
      })]]);
      assert.match(query, /WITH saved AS/);
      packet = JSON.parse(params[0]);
      saved = { delay: Number(params[1]), keepCollected: params[2], archive: params.at(-1) };
      return result([["saved",16]], [["t"]]);
    });
    const read = async () => {
      const response = await positions(new Request("https://example.test/api/positions?account=liuyuan&feed=changes"));
      assert.equal(response.status, 200);
      assert.equal(response.headers.has("CDN-Cache-Control"), !fails);
      return response.json();
    };
    const failed = await read();
    assert.equal(failed.state, "stale");
    assert.equal(failed.refreshFailed, true);
    assert.equal(failed.snapshot.tradesStale, age > 0);
    assert.equal(failed.snapshot.trades[0].instrument, "ETHUSDT");
    assert.deepEqual(failed.snapshot.changes, cached ? [change] : []);
    if (cached) {
      assert.equal(failed.snapshot.checkedAt, old.checkedAt);
      assert.equal(failed.snapshot.nextCursor, old.nextCursor);
    } else assert.equal(failed.snapshot.incomplete, true);
    assert.deepEqual(saved, { delay: 15, keepCollected: "true", archive: "false" });
    warm = true;
    assert.deepEqual(await read(), failed);
    warm = fails = false;
    const recovered = await read();
    assert.equal(recovered.state, "fresh");
    assert.equal(recovered.refreshFailed, undefined);
    assert.equal(recovered.snapshot.incomplete, false);
    assert.deepEqual(recovered.snapshot.changes, []);
    assert.deepEqual(saved, { delay: 55, keepCollected: "false", archive: "true" });
  });
}

test("An OKX read failure retains cached changes without claiming the old trades are fresh", async t => {
  const packet = { state: "fresh", snapshot: { changes: [change], trades: [{ at: now }], tradesStale: false } };
  fixture(t, ({query}) => {
    if (query.includes("WITH claim AS")) return result([["owner",16],["packet",3802]], [["t", JSON.stringify(packet)]]);
    if (query.includes("WITH page AS")) throw Error("event query failed");
    return result([["saved",16]], [["t"]]);
  });
  const response = await positions(new Request("https://example.test/api/positions?account=aoying-okx&feed=changes"));
  assert.equal(response.status, 200);
  assert.equal(response.headers.has("CDN-Cache-Control"), false);
  const reading = await response.json();
  assert.equal(reading.refreshFailed, true);
  assert.equal(reading.state, "stale");
  assert.deepEqual(reading.snapshot.changes, [change]);
  assert.equal(reading.snapshot.tradesStale, true);
});

test("An incomplete refresh preserves browser records and clears the error on recovery", () => {
  const last = { state: "fresh", snapshot: { changes: [change], storage: "neon", nextCursor: "db:45" } };
  const partial = { state: "stale", refreshFailed: true, snapshot: { storage: "neon", changes: [], incomplete: true } };
  const merge = (before, page) => ({ ...page, changes: [...before.changes, ...page.changes] });
  const fallback = applyFeedPage(last, partial, undefined, merge);
  assert.equal(fallback.refreshFailed, true);
  assert.deepEqual(fallback.snapshot.changes, [change]);
  assert.equal(fallback.snapshot.nextCursor, "db:45");
  assert.deepEqual(applyFeedPage(fallback, last, undefined, merge), last);
});

test("No trade book or cached changes returns 503, never an empty success", async t => {
  fixture(t, ({ query }) => {
    if (query.includes("WITH claim AS")) return result([["owner",16]], [["t"]]);
    if (query.includes("WITH page AS")) throw Error("event query failed");
    return result([["saved",16]], [["t"]]);
  });
  for (const cursor of ["", "&cursor=db:45"]) {
    const response = await positions(new Request("https://example.test/api/positions?account=liuyuan&feed=changes" + cursor));
    assert.equal(response.status, 503);
    assert.equal(response.headers.has("CDN-Cache-Control"), false);
    assert.equal((await response.json()).snapshot, null);
  }
});

test("offline Aoying relay requires a fresh matching book, complete orders and settlements", async t => {
  t.mock.timers.enable({ apis: ["Date"], now });
  const portfolioId = profiles.find(p => p.key === "aoying-binance").url.split("/").at(-1);
  const signal = (id, time, action, size) => ({ id, type: "position",
    text: `熬鹰交易信号\n注意，${action}\n币种：BTCUSDT 永续\n方向：做空\n${size}\n更新时间：2025-12-31 ${time} UTC+8` });
  const page = { status: "ok", syncOnline: false, lastSyncAt: stamp(3600000), positionHasMore: false,
    binanceAccount: { source: "aoying-binance", portfolioId }, positionTotal: 3, positions: [
      signal(3, "19:00:00", "平仓", "平仓数量：5 BTC"),
      signal(2, "18:02:00", "加仓", "原仓位：3 BTC\n现仓位：5 BTC"),
      signal(1, "18:00:00", "加仓", "原仓位：2 BTC\n现仓位：3 BTC"),
    ] };
  const at = Date.parse("2025-12-31T11:00:00Z");
  const fill = { instrument: "BTCUSDT", side: "short", unit: "BTC", at: at-5000, increase: false, quantity: 5 };
  const trades = [fill, { ...fill, at: at-3500000, increase: true, quantity: 2.997 }];
  const periods = [{ instrument: fill.instrument, side: fill.side, closedAt: fill.at }];
  const book = { checkedAt: now-60000, orderTotal: 2, portfolioId, trades, periods, completePeriods: true };
  let relay = page;
  t.mock.method(globalThis, "fetch", async () => Response.json(relay));
  const read = (changes = {}, state = "fresh") => withD1({ async query({ params }) {
    assert.deepEqual(params, ["copy-trades/aoying-binance"]);
    return [{ packet: { state, snapshot: { ...book, ...changes } }, valid: 0 }];
  } }, () => collectBinanceArchive());
  const verified = await read();
  assert.equal(verified.state, "fresh");
  assert.equal(verified.verifiedAt, stamp(60000));
  assert.equal(verified.snapshot.updatedAt, page.lastSyncAt);
  assert.deepEqual(verified.snapshot.positions.map(p => p.id), ["signal:3"]);
  assert.equal(verified.signals.changes.length, 3);
  for (const change of [{ portfolioId: "other" }, { checkedAt: now-traderCheckMaxAge }, { checkedAt: now+1 },
    { trades: [] }, { orderTotal: 3 }, { completePeriods: false }, { periods: [] }, { periods: [...periods, ...periods] },
    { orderTotal: 3, trades: [{ ...fill, at: now-90000 }, ...trades] }, { trades: [fill, { ...trades[1], quantity: 2 }] }]) {
    assert.equal((await read(change)).state, "stale", JSON.stringify(change));
  }
  assert.equal((await read({}, "stale")).state, "stale");
  for (const change of [{ status: "delayed" }, { positionTotal: 4 }, { positionHasMore: true },
    { positions: [page.positions[0], page.positions[1], { type: "position", text: "熬鹰交易信号\n?" }] }]) {
    relay = { ...page, ...change };
    assert.equal((await read()).state, "stale");
  }
  relay = { ...page, syncOnline: true };
  assert.equal((await read({}, "stale")).state, "fresh");
});

test("collector health identifies each missing or overdue book and independently checks Binance histories", async t => {
  const keys = ["aoying-binance", "btc_xingchen", "chaodi_jiedao", "liuyuan", "shuangfantian", "sky", "smartstar1", "xingchen_yiqin"];
  const rows = new Map(keys.map(key => ["copy-trades/" + key, [String(now), null]]));
  const history = "job/trader-position-archive/shuangfantian";
  rows.set(history, [null, stamp()]);
  rows.set("job/trader-position-archive/chaodi_jiedao", [null, stamp()]);
  rows.set("job/trader-position-archive/sky", [null, stamp()]);
  rows.set("job/trader-position-archive/smartstar1", [null, stamp()]);
  rows.set("job/trader-position-archive/xingchen_yiqin", [null, stamp()]);
  fixture(t, ({query, params}) => {
    assert.match(query, /history,updatedAt/);
    assert.equal(query.includes("collected_at"), false);
    return result([["feed_key",25],["book_ms",25],["history_at",25]],
      [...rows].filter(([key]) => params[0].includes(key)).map(([key, times]) => [key, ...times]));
  });
  async function check(status) {
    const response = await health(new Request("https://example.test/api/health?check=collectors"));
    assert.equal(response.status, status);
    const report = await response.json();
    assert.equal(report.tasks.length, keys.length);
    return report.tasks.filter(task => task.problems.length);
  }
  assert.deepEqual(await check(200), []);
  for (const key of keys) {
    const feed = "copy-trades/" + key;
    rows.delete(feed);
    const expected = ["shuangfantian", "sky", "smartstar1", "xingchen_yiqin"].includes(key) ? key : "binance/" + key;
    assert.deepEqual((await check(503)).map(t => [t.job,t.problems]), [[expected,["book"]]]);
    rows.set(feed, [String(now), null]);
  }
  rows.set("copy-trades/liuyuan", [String(now - traderCheckMaxAge), null]);
  rows.set(history, [null, stamp(600_000)]);
  assert.deepEqual((await check(503)).map(t => t.problems), [["book"], ["history"]]);
  rows.set("copy-trades/liuyuan", [String(now - traderCheckMaxAge + 1), null]);
  rows.set(history, [null, stamp(599_999)]);
  assert.deepEqual(await check(200), []);
});

test("Trader health separates queue liveness from sample age, history failures and recovery", async t => {
  const accounts = new Map(profiles.map(profile => {
    const data = progress();
    if (!hasHistory(profile)) delete data.history;
    if (profile.key === "shuangfantian") data.current = { state: "unsupported", snapshot: null };
    return [profile.key, data];
  }));
  let transactions = 0;
  fixture(t, ({queries}) => {
    ++transactions;
    assert.equal(queries.length, 2);
    assert.match(queries[1].query, /EXISTS/);
    assert.doesNotMatch(queries[1].query, /count\(/i);
    return { results: [
      result([["feed_key",25],["packet",3802]], [...accounts].map(([key,p])=>["job/trader-position-archive/"+key, JSON.stringify(p)])),
      result([["account_key",25],["snapshots",23]], [...accounts.keys()].map(key=>[key,key === "shuangfantian" ? "0" : "1"])),
    ] };
  });
  async function check(ok, alive = true) {
    const calls = transactions;
    const response = await health(new Request("https://example.test/api/health?check=traders"));
    assert.equal(transactions, calls + 1);
    assert.equal(response.status, ok ? 200 : 503);
    const report = await response.json();
    assert.equal(report.ok, ok);
    assert.equal(report.alive, alive);
    assert.equal(report.accounts.liuyuan.alive, alive);
    assert.equal(report.accounts.liuyuan.ready, ok);
    assert.equal(report.accounts.chaodi_jiedao.history, "fresh");
    assert.equal(report.accounts.chaodi_jiedao.ready, true);
    assert.equal(report.accounts.shuangfantian.currentState, "unsupported");
    assert.equal(report.accounts.shuangfantian.ready, true);
    return report.accounts.liuyuan;
  }

  const p = accounts.get("liuyuan");
  assert.equal((await check(true)).sampledAt, stamp(), "a fresh empty position list is valid");
  p.current.state = "stale";
  await check(false);
  for (const age of [60_000, 2 * 3_600_000]) {
    p.current.snapshot.updatedAt = stamp(age);
    p.checkedAt = stamp(age === 60_000 ? 30_000 : 0);
    assert.equal((await check(false)).sampledAt, stamp(age));
  }
  p.current.state = "fresh";
  for (const sample of [stamp(positionAgeMs + 1), stamp(2 * 3_600_000), "invalid", stamp(-61_000)]) {
    p.current.snapshot.updatedAt = sample;
    assert.equal((await check(false)).currentState, "stale");
  }
  p.current.snapshot.updatedAt = stamp();
  await check(true);
  p.current.snapshot.source = "币安公开组合";
  p.current.snapshot.updatedAt = stamp(traderCheckMaxAge);
  await check(false);
  p.current.snapshot.updatedAt = stamp();
  p.history.state = "stale";
  await check(false);
  p.history.state = "fresh";
  p.history.checkedAt = stamp(traderCheckMaxAge);
  await check(false);
  p.history.checkedAt = stamp();
  p.history.ready = false;
  await check(false);
  p.history.ready = true;
  p.checkedAt = stamp(traderCheckMaxAge);
  await check(false, false);
  p.checkedAt = stamp();
  await check(true);
});

test("onboarding distinguishes a new heartbeat from a new sample and rejects partial coverage", async () => {
  const { checkSample, advanced } = await import("./verify-trader.mjs");
  const { traderSummary } = await import("../lib/trader-archive.ts");
  const p = profiles.find(p=>p.key==="smartstar1");
  const tasks = [{job:p.key,bookAt:stamp(),historyAt:stamp(),problems:[]}];
  const coverage = {orders:81,orderTotal:81,periods:25,periodTotal:25,completePeriods:true,completeOrders:true};
  const account = {ready:true,snapshots:1,currentState:"fresh",checkedAt:stamp(),sampledAt:stamp(),
    history:"fresh",historyCheckedAt:stamp(),source:"币安成交推算",coverage};
  const first = checkSample(p,account,tasks,now);
  assert.deepEqual(checkSample(p,{...account,snapshots:undefined},tasks,now), first);
  assert.throws(()=>checkSample(p,{...account,snapshots:0},tasks,now));
  assert.ok(!advanced(first,{...first,checkedAt:stamp(-60000)}));
  assert.ok(advanced(first,Object.fromEntries(Object.keys(first).map(k=>[k,stamp(-120000)]))));
  for (const fields of [{orderTotal:801},{completePeriods:false},{missingPrices:1},{pending:1}]) {
    assert.throws(()=>checkSample(p,{...account,coverage:{...coverage,...fields}},tasks,now));
  }
  const current = {state:"fresh",snapshot:{source:account.source,updatedAt:new Date(Date.now()-traderCheckMaxAge).toISOString()}};
  assert.equal(traderSummary({checkedAt:new Date().toISOString(),current}).current.state,"stale");
});
