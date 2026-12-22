import assert from "node:assert/strict";
import { test } from "node:test";
import { neonConfig } from "@neondatabase/serverless";
import { profiles } from "../lib/catalog.ts";
import { hasHistory } from "../lib/site.ts";
import { observationEvents, quantities } from "../lib/telegram/events.ts";
import { positionFeed, collectPositions } from "../lib/upstream.ts";

const start = Date.UTC(2026, 0, 1);

function exchangeFixture(url, quantity) {
  if (url.pathname.endsWith("/detail")) {
    return { code: "000000", data: { leadPortfolioId: url.searchParams.get("portfolioId"), portfolioType: "PUBLIC", positionShow: true,
      marginBalance: String(500 * quantity), initInvestAsset: "USDT" } };
  }
  if (url.pathname.endsWith("/performance")) {
    return { code: "000000", data: { timeRange: "30D", roi: 1 } };
  }
  if (url.pathname.endsWith("/public-current-subpositions")) {
    return { code: "0", data: [{ instId: "BTC-USDT-SWAP", subPosId: "1", posSide: "long", subPos: quantity, ccy: "USDT", margin: "43" }] };
  }
  if (url.pathname.endsWith("/lead-data/positions")) {
    return { code: "000000", data: [{ symbol: "BTCUSDT", positionSide: "LONG", positionAmount: quantity }] };
  }
  if (url.pathname.endsWith("-history")) return { code: "000000", data: { list: [] } };
  assert.fail("Unexpected fixture URL " + url);
}

test("official position caches cannot extend the Telegram observation baseline during an outage", async t => {
  delete process.env.DATABASE_URL;
  t.mock.timers.enable({ apis: ["Date"], now: start });
  t.mock.method(console, "warn", () => {});
  const accountProfiles = profiles.filter(p => p.key === "aoying-okx" || p.key === "aoying-binance");
  const cache = new Map();
  let quantity = 1;
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    const cacheable = options.next?.revalidate > 0;
    // Next can return the old successful response when revalidation fails.
    if (cacheable && cache.has(url.href)) return Response.json(cache.get(url.href));
    if (quantity === null || !["www.okx.com", "www.binance.com"].includes(url.hostname)) {
      return new Response(null, { status: 503 });
    }
    const body = exchangeFixture(url, quantity);
    if (cacheable) cache.set(url.href, body);
    return Response.json(body);
  });

  const read = () => Promise.all(accountProfiles.map(profile => positionFeed(profile, "current")));
  const observation = snapshot => ({ at: snapshot.updatedAt, source: snapshot.source, holdings: quantities(snapshot) });
  const first = await read();
  assert.deepEqual(first.map(r => r.snapshot?.positions[0].quantity), [1, 1]);
  assert.equal(first[1].snapshot.account.equity, 500);
  assert.ok(first.every(r => r.state === "fresh" && Date.parse(r.snapshot.updatedAt) === start));

  quantity = null;
  t.mock.timers.tick(31 * 60_000);
  assert.deepEqual((await read()).map(r => r.state), ["unavailable", "unavailable"]);

  quantity = 2;
  t.mock.timers.tick(120_000);
  const recovered = await read();
  assert.deepEqual(recovered.map(r => r.snapshot?.positions[0].quantity), [2, 2]);
  assert.equal(recovered[1].snapshot.account.equity, 1000);
  for (const [index, reading] of recovered.entries()) {
    assert.equal(reading.state, "fresh");
    assert.equal(Date.parse(reading.snapshot.updatedAt), Date.now());
    assert.deepEqual(observationEvents(accountProfiles[index], observation(first[index].snapshot), observation(reading.snapshot)), []);
  }
});

test("OKX keeps its own contract margin and only uses fresh equity from the same monitored account", async t => {
  const profile = profiles.find(p => p.key === "aoying-okx");
  const account = { key: profile.key, positions: [], observedAt: Date.now(), marginBalance: "400" };
  t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input);
    if (url.pathname.endsWith("/leader-positions")) return Response.json({ leaders: { [profile.key]: account } });
    return Response.json(exchangeFixture(url, 2));
  });
  const read = async () => (await positionFeed(profile, "current")).snapshot;
  const current = await read();
  assert.equal(current.account.equity, 400);
  assert.equal(current.positions[0].margin, 43);
  account.observedAt -= 600_000;
  assert.equal((await read()).account, undefined);
});

test("Liuyuan uses shared archive cursors, ignores unrelated events and resets alerts on source change", async t => {
  const profile = profiles.find(p => p.key === "liuyuan");
  const { readTraderPositions, readTraderChanges } = await import("../lib/trader-archive.ts");
  const previous = neonConfig.fetchFunction, dbUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "postgresql://fixture:fixture@neon.invalid/fixture";
  t.after(() => {
    neonConfig.fetchFunction = previous;
    if (dbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = dbUrl;
  });
  const stamp = new Date().toISOString(), source = "监测平仓记录";
  const progress = { checkedAt: stamp, current: { state: "fresh" },
    history: { ready: true, state: "fresh", source, updatedAt: stamp } };
  neonConfig.fetchFunction = async (_url, { body }) => {
    const { query, params } = JSON.parse(body);
    assert.match(query, /source_event_id IS NOT NULL/);
    assert.ok(params.includes("job/trader-position-archive/liuyuan"));
    const items = Array.from({ length: 16 }, (_, i) => {
      const id = String(16 - i);
      return { id, seen: start, event: { id, source, close: { id }, change: { id, kind: "close" } } };
    }).filter(item => !params[2] || Number(item.id) < Number(params[2]));
    return Response.json({ fields: ["progress", "items"].map(name => ({ name, dataTypeID: 3802 })),
      rows: [[JSON.stringify(progress), JSON.stringify(items)]] });
  };
  for (const feed of ["history", "changes"]) {
    const read = cursor => feed === "history" ? readTraderPositions(profile, feed, cursor) : readTraderChanges(profile, cursor);
    const first = await read();
    assert.equal(first.state, "fresh");
    assert.equal(first.snapshot.nextCursor, "db:2");
    const last = await read(first.snapshot.nextCursor);
    const rows = last.snapshot.positions ?? last.snapshot.changes;
    assert.deepEqual(rows.map(row => [row.id, row.source]), [["1", source]]);
  }
  const base = process.env.NEXT_PUBLIC_APP_URL;
  process.env.NEXT_PUBLIC_APP_URL = "https://example.org";
  t.after(() => {
    if (base === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = base;
  });
  const before = { source: "previous", at: new Date(start).toISOString(),
    holdings: [{ instrument: "BTCUSDT", side: "short", unit: "BTC", quantity: 2 }] };
  const after = { source: "公开监测快照", at: new Date(start + 60_000).toISOString(), holdings: [] };
  assert.deepEqual(observationEvents(profile, before, after), []);
  assert.ok(observationEvents(profile, { ...before, source: after.source }, after).length);
});

test("Telegram renews its tick beyond message retention and resumes collection when Neon recovers", async t => {
  process.env.DATABASE_URL = "postgresql://fixture:fixture@neon.invalid/fixture";
  const previousAppUrl = process.env.NEXT_PUBLIC_APP_URL;
  process.env.NEXT_PUBLIC_APP_URL = "https://example.com";
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const queued = [];
  t.mock.module("@vercel/queue", { namedExports: { QueueClient: class {
    async send(topic, message, options) {
      assert.equal(topic, "telegram-position-poll");
      assert.deepEqual(message, { poll: true });
      queued.push(options);
    }
  } } });
  const { pollSubscribers } = await import("../lib/telegram/poller.ts");
  const originalFetch = neonConfig.fetchFunction;
  t.after(() => {
    neonConfig.fetchFunction = originalFetch;
    if (previousAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = previousAppUrl;
  });

  let databaseAvailable = false;
  let active = true;
  let webhookOnly = false;
  let followOnly = false;
  let archiveUnavailable = false;
  const observed = [];
  let webhookEnqueue = false;
  let followExitEvents = [];
  neonConfig.fetchFunction = async (_url, { body }) => {
    const { query, params } = JSON.parse(body);
    if (query.includes("attname='notification_mode'")) {
      if (!databaseAvailable) throw new Error("fixture database outage");
      return Response.json({ fields: [{ name: "ready", dataTypeID: 16 }], rows: [["t"]] });
    }
    if (query.startsWith("SELECT DISTINCT s.target_id")) {
      assert.match(query, /SELECT DISTINCT f\.trader_id, NULL::boolean, true, EXISTS/);
      if (!databaseAvailable) throw new Error("fixture database outage");
      assert.match(query, /FROM notification_channels/);
      assert.match(query, /FROM user_follows f JOIN users u/);
      return Response.json({ fields: [{ name: "target_id", dataTypeID: 25 }, { name: "telegram", dataTypeID: 16 },
        { name: "follow_exit", dataTypeID: 16 }, { name: "exit_due", dataTypeID: 16 }],
        rows: !active ? [] : followOnly ? [["aoying-okx", null, "t", "f"]] : [["btc_xingchen", webhookOnly ? "f" : "t", "f", "f"]] });
    }
    if (query.trimStart().startsWith("WITH claim AS")) {
      return Response.json({ fields: [{ name: "owner", dataTypeID: 16 }], rows: [["t"]] });
    }
    if (query.trimStart().startsWith("WITH saved AS")) {
      return Response.json({ fields: [{ name: "saved", dataTypeID: 23 }], rows: [["1"]] });
    }
    if (query.startsWith("SELECT packet FROM watch_feed")) {
      if (archiveUnavailable) throw Error("archive unavailable");
      assert.equal(queued.length, 1, "Schedule the next tick before reading archived positions");
      const time = new Date().toISOString();
      const progress = { checkedAt: time, current: { state: "fresh", snapshot: {
        source: "公开监测快照", updatedAt: time, positions: [{ id: "btc", instrument: "BTCUSDT", side: "long", unit: "BTC", quantity: 1 }],
      } } };
      return Response.json({ fields: [{ name: "packet", dataTypeID: 3802 }], rows: [[JSON.stringify(progress)]] });
    }
    if (followOnly && query.startsWith("SELECT observed_at")) return Response.json({
      fields: [{ name: "observed_at", dataTypeID: 25 }, { name: "source", dataTypeID: 25 }, { name: "holdings", dataTypeID: 3802 }],
      rows: [[new Date(Date.now() - 60_000).toISOString(), "公开监测快照", JSON.stringify([{ instrument: "BTCUSDT", side: "long", unit: "BTC", quantity: 2 }])]],
    });
    if (query.includes("INSERT INTO telegram_observations")) {
      observed.push(params[0]);
      webhookEnqueue = params[6] === "true" && query.includes("notification_enqueue");
      followExitEvents = JSON.parse(params[9]);
    }
    return Response.json({ fields: [], rows: [] });
  };
  t.mock.method(globalThis, "fetch", () => assert.fail("The observer should use the account archive"));

  const nextTick = () => {
    assert.equal(queued.length, 1);
    const options = queued.shift();
    assert.equal(options.retentionSeconds, 3600);
    assert.equal(options.idempotencyKey, "tick-" + (Math.floor(Date.now() / 120_000) + 1));
    assert.equal(options.delaySeconds, 120);
    t.mock.timers.tick(options.delaySeconds * 1000);
    return options.idempotencyKey;
  };

  let batchId = "initial";
  for (let slot = 0; slot < 31; slot++) {
    await assert.rejects(pollSubscribers(batchId), /fixture database outage/);
    batchId = nextTick();
  }
  assert.ok(Date.now() - start > 3_600_000);
  assert.deepEqual(observed, []);

  databaseAvailable = true;
  assert.deepEqual(await pollSubscribers(batchId), { active: true, sent: 0 });
  assert.deepEqual(observed, ["btc_xingchen"]);
  assert.equal(webhookEnqueue, false);
  batchId = nextTick();

  webhookOnly = true;
  assert.deepEqual(await pollSubscribers(batchId), { active: false, sent: 0 });
  assert.deepEqual(observed, ["btc_xingchen", "btc_xingchen"]);
  assert.equal(webhookEnqueue, true);
  batchId = nextTick();

  followOnly = true;
  assert.deepEqual(await pollSubscribers(batchId), { active: true, sent: 0 });
  assert.deepEqual(observed, ["btc_xingchen", "btc_xingchen", "aoying-okx"]);
  assert.equal(webhookEnqueue, false);
  assert.deepEqual(followExitEvents.map(({ traderId, symbol, side, action, changePct }) => ({ traderId, symbol, side, action, changePct })),
    [{ traderId: "aoying-okx", symbol: "BTC-USDT-SWAP", side: "long", action: "减仓", changePct: -50 }]);
  batchId = nextTick();

  active = false;
  assert.deepEqual(await pollSubscribers(batchId), { active: false, sent: 0 });
  assert.deepEqual(queued, []);

  const before = process.env.CF_PRIVATE_SERVICE;
  t.after(() => {
    if (before === undefined) delete process.env.CF_PRIVATE_SERVICE;
    else process.env.CF_PRIVATE_SERVICE = before;
  });
  process.env.CF_PRIVATE_SERVICE = "1";
  active = archiveUnavailable = true;
  await assert.rejects(pollSubscribers(batchId, async () => ({ sent: 0 })), /feed could not be processed/);
  assert.deepEqual(queued, []);
});

test("Trader archive ticks jitter within 57–63 seconds and share a single schedule", async t => {
  const previousUrl = process.env.DATABASE_URL;
  const previousFetch = neonConfig.fetchFunction;
  process.env.DATABASE_URL = "postgresql://fixture:fixture@neon.invalid/fixture";
  t.after(() => {
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
    neonConfig.fetchFunction = previousFetch;
  });
  t.mock.timers.enable({ apis: ["Date"], now: start });
  let random = 0;
  t.mock.method(Math, "random", () => random);
  const queued = [];
  let failSend = false;
  t.mock.module("@vercel/queue", { exports: { QueueClient: class {
    async send(topic, message, options) {
      assert.equal(topic, "telegram-position-poll");
      assert.deepEqual(message, { pollTraders: true });
      if (failSend) throw new Error("queue offline");
      queued.push(options);
    }
  } } });
  const { scheduleNextTraderPoll, wakeTraderPoll } = await import("../lib/telegram/schedule.ts?traders");
  let due = -Infinity;
  let lease;
  const response = (name, type, rows) => Response.json({ fields: [{ name, dataTypeID: type }], rows });
  neonConfig.fetchFunction = async (_url, { body }) => {
    const { query, params } = JSON.parse(body);
    assert.equal(params[0], "job/trader-archive-schedule");
    if (query.startsWith("SELECT refresh_after")) return response("scheduled", 16, [[due + 15_000 > Date.now() ? "t" : "f"]]);
    if (query.trimStart().startsWith("INSERT INTO watch_feed")) {
      if (due > Date.now()) return response("lease_id", 2950, []);
      lease = params[1];
      due = Date.now() + Number(params[2]) * 1000;
      return response("lease_id", 2950, [[lease]]);
    }
    assert.match(query, /^UPDATE watch_feed/);
    assert.equal(params[1], lease);
    due = -Infinity;
    return Response.json({ fields: [], rows: [] });
  };

  assert.deepEqual(await Promise.all([scheduleNextTraderPoll(), scheduleNextTraderPoll()]), [57, null]);
  await wakeTraderPoll();
  assert.deepEqual(queued.map(options => options.delaySeconds), [57]);
  t.mock.timers.tick(57_000);
  random = 0.999;
  assert.equal(await scheduleNextTraderPoll(), 63);
  await wakeTraderPoll();
  assert.deepEqual(queued.map(options => options.delaySeconds), [57, 63]);
  t.mock.timers.tick(78_000);
  await wakeTraderPoll();
  assert.match(queued.at(-1).idempotencyKey, /^trader-archive-recovery-/);

  random = 0.5;
  failSend = true;
  await assert.rejects(scheduleNextTraderPoll(), /queue offline/);
  failSend = false;
  assert.equal(await scheduleNextTraderPoll(), 60);
});

test("Trader current sampling continues while completed history waits and unfinished history retries", async t => {
  process.env.DATABASE_URL = "postgresql://fixture:fixture@neon.invalid/fixture";
  const previousFetch = neonConfig.fetchFunction;
  t.after(() => {
    neonConfig.fetchFunction = previousFetch;
    delete process.env.DATABASE_URL;
  });
  t.mock.timers.enable({ apis: ["Date"], now: start });
  t.mock.method(console, "warn", () => {});
  const stamp = () => new Date().toISOString();
  const sourceAt = new Date(start - 3_600_000).toISOString();
  const okx = "aoying-okx";
  const binance = "aoying-binance";
  const star = "btc_xingchen";
  const archiveKey = account => "job/trader-position-archive/" + account;
  const traderAccounts = profiles.map(profile => profile.key);
  const historyAccounts = new Set(profiles.filter(hasHistory).map(profile => profile.key));
  const sourceOf = account => account === okx ? "OKX 公开接口" : "公开监测快照";
  const progress = new Map(traderAccounts.map(account => [archiveKey(account), {
    checkedAt: stamp(), current: { state: "unavailable", snapshot: null },
    history: historyAccounts.has(account) ? {
      source: sourceOf(account), updatedAt: sourceAt, state: "fresh", ready: true,
      ...(account !== okx && { checkedAt: stamp() }),
      ...(account === binance && { cursor: "signals:100" }),
    } : undefined,
  }]));

  const currentReads = [];
  const historyReads = [];
  const binancePages = [];
  let binancePageFails = true;
  let okxFails = false;
  const position = (account, updatedAt, nextCursor) => ({
    state: "fresh", snapshot: { source: sourceOf(account), updatedAt, positions: [], nextCursor },
  });
  t.mock.module(new URL("../lib/upstream.ts", import.meta.url).href, { exports: {
    feedKeys: {},
    async collectPositions(profile, feed) {
      if (feed === "current") {
        currentReads.push(profile.key);
        return position(profile.key, stamp());
      }
      historyReads.push(profile.key);
      if (profile.key === okx && okxFails) throw new Error("history unavailable");
      return position(profile.key, sourceAt);
    },
    async collectBinanceArchive(cursor) {
      binancePages.push(cursor ?? "head");
      if (cursor && binancePageFails) throw new Error("history page unavailable");
      return { ...position(binance, sourceAt, cursor ? undefined : "signals:100"),
        signals: { basis: "signal", changes: [] }, holdings: [], leverage: [] };
    },
  } });

  const result = (columns, rows) => Response.json({ fields: columns.map(([name, dataTypeID]) => ({ name, dataTypeID })), rows });
  neonConfig.fetchFunction = async (_url, { body }) => {
    const { query, params } = JSON.parse(body);
    if (query.startsWith("SELECT to_regclass")) return result([["ready", 16]], [["t"]]);
    if (query.startsWith("SELECT feed_key, packet")) {
      return result([["feed_key", 25], ["packet", 3802]],
        [...progress].map(([key, packet]) => [key, JSON.stringify(packet)]));
    }
    if (query.trimStart().startsWith("WITH saved AS")) {
      progress.set(params[0], JSON.parse(params[1]));
      return result([["saved", 16], ["snapshots", 23], ["events", 23]], [["t", "0", "0"]]);
    }
    if (query.startsWith("SELECT packet FROM watch_feed")) {
      return result([["packet", 3802]], [[JSON.stringify(progress.get(params[0]))]]);
    }
    assert.ok(query.trimStart().startsWith("WITH page AS"));
    return result([["progress", 3802], ["items", 3802]], [[JSON.stringify(progress.get(params.at(-1))), "[]"]]);
  };
  const { collectTraderArchives } = await import("../lib/trader-collector.ts");
  const { readTraderPositions, readTraderChanges } = await import("../lib/trader-archive.ts");
  const profile = profiles.find(profile => profile.key === okx);
  const history = account => progress.get(archiveKey(account)).history;
  async function tick() {
    currentReads.length = 0;
    const results = await collectTraderArchives();
    assert.ok(traderAccounts.every(account => results[account].saved));
    assert.deepEqual(currentReads.sort(), [...traderAccounts].sort());
  }

  await tick();
  assert.deepEqual(historyReads, [okx], "Legacy history gets its own check time");
  assert.deepEqual(binancePages, ["head", "signals:100"]);
  assert.equal(history(binance).state, "stale");
  assert.equal(history(binance).cursor, "signals:100");
  assert.equal(history(okx).checkedAt, stamp());

  t.mock.timers.tick(60_000);
  binancePageFails = false;
  await tick();
  assert.deepEqual(historyReads, [okx]);
  assert.deepEqual(binancePages, ["head", "signals:100", "head", "signals:100"]);
  assert.equal(history(binance).state, "fresh");
  assert.equal(history(binance).cursor, undefined);

  t.mock.timers.tick(120_000);
  await tick();
  assert.deepEqual(historyReads, [okx]);
  assert.equal(binancePages.length, 4);
  assert.equal(history(okx).checkedAt, new Date(start).toISOString());
  assert.equal(history(okx).updatedAt, sourceAt);
  assert.equal((await readTraderPositions(profile, "history")).state, "fresh");

  t.mock.timers.tick(60_000);
  okxFails = true;
  await tick();
  assert.deepEqual(historyReads, [okx, okx, star, "liuyuan", "shuangfantian", "sky"]);
  assert.equal(history(okx).state, "stale");
  t.mock.timers.tick(60_000);
  okxFails = false;
  await tick();
  assert.deepEqual(historyReads, [okx, okx, star, "liuyuan", "shuangfantian", "sky", okx]);
  assert.equal(history(okx).checkedAt, stamp());
  assert.equal(history(okx).updatedAt, sourceAt);

  t.mock.timers.tick(6 * 60_000);
  progress.get(archiveKey(okx)).checkedAt = stamp();
  assert.equal((await readTraderPositions(profile, "current")).state, "fresh");
  assert.equal((await readTraderPositions(profile, "history")).state, "stale");
  assert.equal((await readTraderChanges(profile)).state, "stale");
  delete history(okx).checkedAt;
  assert.equal((await readTraderPositions(profile, "history")).state, "fresh", "Old archive packets use the former age check");
});

test("Cloudflare combines fresh exchange data with monitored positions and never refreshes the order book", async t => {
  const prev = process.env, previousFetch = neonConfig.fetchFunction;
  process.env = { ...prev, CF_COLLECTOR:"1", DATABASE_URL:"postgres://user:fixture@fixture.invalid.neon.tech/db" };
  t.after(() => { process.env = prev; neonConfig.fetchFunction = previousFetch; });
  const trader = profiles.find(p => p.key === "liuyuan");
  const now = Date.now();
  const current = { state:"fresh", snapshot:{ positions:[], updatedAt:new Date(now).toISOString(), source:"币安公开组合" } };
  const supplement = { checkedAt:now, performance:{ rate:0.23 }, current };
  const calls = [];
  neonConfig.fetchFunction = async (_, {body}) => {
    const {query,params} = JSON.parse(body);
    calls.push([query,params[0]]);
    const packet = params[0].startsWith("positions/") ? { state:"fresh", snapshot:supplement } : null;
    return Response.json({ fields:[{name:"packet",dataTypeID:3802},{name:"valid",dataTypeID:16}],
      rows:[[JSON.stringify(packet),"t"]] });
  };
  const network = t.mock.method(globalThis, "fetch", async url => Response.json({leaders:{
    liuyuan:{key:"liuyuan", observedAt:now, positions:[{symbol:"BTCUSDT",side:"LONG",quantity:"3"}]} }}));
  const read = () => collectPositions(trader,"current");
  assert.equal((await read()).snapshot.source,"币安公开组合");
  assert.equal(network.mock.callCount(),0);
  assert.deepEqual(calls.map(([,key])=>key),["positions/liuyuan/binance-public","copy-trades/liuyuan"]);
  delete supplement.current;
  const monitored = await read();
  assert.equal(monitored.snapshot.positions[0].quantity,3);
  assert.equal(monitored.snapshot.performance.rate,0.23);
  supplement.current = current;
  supplement.checkedAt -= 91000;
  const expired = await read();
  assert.equal(expired.snapshot.source,"公开监测快照");
  assert.equal(expired.snapshot.performance,undefined);
  assert.ok(calls.every(([query])=>query.startsWith("SELECT")));
  assert.ok(network.mock.calls.every(c=>new URL(c.arguments[0]).hostname==="www.qwer22.com"));
});
