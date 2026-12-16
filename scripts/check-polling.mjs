import assert from "node:assert/strict";
import { test } from "node:test";
import { neonConfig } from "@neondatabase/serverless";
import { profiles } from "../lib/catalog.ts";
import { observationEvents, quantities } from "../lib/telegram/events.ts";
import { changeFeed, positionFeed } from "../lib/upstream.ts";

const start = Date.UTC(2026, 0, 1);

function exchangeFixture(url, quantity) {
  if (url.pathname.endsWith("/detail")) {
    return { code: "000000", data: { leadPortfolioId: url.searchParams.get("portfolioId"), portfolioType: "PUBLIC", positionShow: true } };
  }
  if (url.pathname.endsWith("/performance")) {
    return { code: "000000", data: { timeRange: "30D", roi: 1 } };
  }
  if (url.pathname.endsWith("/public-current-subpositions")) {
    return { code: "0", data: [{ instId: "BTC-USDT-SWAP", subPosId: "1", posSide: "long", subPos: quantity }] };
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
  assert.ok(first.every(r => r.state === "fresh" && Date.parse(r.snapshot.updatedAt) === start));

  quantity = null;
  t.mock.timers.tick(31 * 60_000);
  assert.deepEqual((await read()).map(r => r.state), ["unavailable", "unavailable"]);

  quantity = 2;
  t.mock.timers.tick(120_000);
  const recovered = await read();
  assert.deepEqual(recovered.map(r => r.snapshot?.positions[0].quantity), [2, 2]);
  for (const [index, reading] of recovered.entries()) {
    assert.equal(reading.state, "fresh");
    assert.equal(Date.parse(reading.snapshot.updatedAt), Date.now());
    assert.deepEqual(observationEvents(accountProfiles[index], observation(first[index].snapshot), observation(reading.snapshot)), []);
  }
});

test("Telegram keeps the confirmed snapshot during a refresh and marks a failed read stale", async t => {
  process.env.DATABASE_URL = "postgresql://fixture:fixture@neon.invalid/fixture";
  t.after(() => { delete process.env.DATABASE_URL; });
  t.mock.timers.enable({ apis: ["Date"], now: start });
  t.mock.method(console, "warn", () => {});
  const originalFetch = neonConfig.fetchFunction;
  t.after(() => { neonConfig.fetchFunction = originalFetch; });
  let packet = null;
  let owner = true;
  neonConfig.fetchFunction = async (_url, { body }) => {
    const { query, params } = JSON.parse(body);
    if (query.trimStart().startsWith("WITH claim AS")) {
      const fields = [{ name: "packet", dataTypeID: 3802 }, ...["owner", "valid"].map(name => ({ name, dataTypeID: 16 }))];
      return Response.json({ fields, rows: [[packet, owner ? "t" : "f", "f"]] });
    }
    assert.ok(query.trimStart().startsWith("WITH saved AS"));
    packet = params[0];
    return Response.json({ fields: [{ name: "saved", dataTypeID: 23 }], rows: [["1"]] });
  };
  let available = true;
  let postId = 106;
  t.mock.method(globalThis, "fetch", async () => available ?
    new Response('<div data-post="liuyuan777/' + postId + '"><div class="tgme_widget_message_text">' +
      '【鎏渊（公域）币安实盘】<br>当前持仓 · 0 个</div><time datetime="' + new Date(start).toISOString() + '"></time></div>',
    { headers: { "content-type": "text/html" } }) : new Response(null, { status: 503 }));
  const liuyuan = profiles.find(profile => profile.source === "telegram");
  const read = () => positionFeed(liuyuan, "current");
  const first = await read();
  assert.equal(first.state, "fresh");
  owner = false;
  assert.deepEqual(await read(), first);
  owner = true;
  t.mock.timers.tick(60_000);
  const quiet = await read();
  assert.deepEqual(quiet, { ...first, state: "quiet" });
  available = false;
  assert.deepEqual(await read(), { ...quiet, state: "stale" });
  available = true;
  assert.deepEqual(await read(), quiet);
  postId++;
  const newer = await read();
  assert.deepEqual(newer, { state: "fresh", snapshot: { ...quiet.snapshot, telegramPostId: "107" } });
  postId--;
  assert.deepEqual(await read(), { ...newer, state: "stale" });
});

test("Liuyuan history and changes paginate saved events during a Telegram outage", async t => {
  process.env.DATABASE_URL = "postgresql://fixture:fixture@neon.invalid/fixture";
  const originalFetch = neonConfig.fetchFunction;
  t.after(() => {
    neonConfig.fetchFunction = originalFetch;
    delete process.env.DATABASE_URL;
  });
  t.mock.timers.enable({ apis: ["Date"], now: start });
  t.mock.method(globalThis, "fetch", () => assert.fail("Reading saved events contacted Telegram"));
  const at = start - 60_000;
  const events = Array.from({ length: 18 }, (_, index) => {
    const messageId = 20 - index;
    const id = "tg:" + messageId;
    const close = messageId !== 20;
    return { messageId,
      change: { id, instrument: "BTCUSDT", side: "long", unit: "BTC", at, kind: close ? "close" : "add", before: 2, after: close ? 0 : 3 },
      ...(close ? { close: { id, instrument: "BTCUSDT", quantity: 2, closedAt: at } } : {}),
    };
  });
  const progress = { through: 20, scan: null, failed: true, lastSuccessAt: new Date(at).toISOString(), unparsed: [] };
  neonConfig.fetchFunction = async (_url, { body }) => {
    const { query, params } = JSON.parse(body);
    if (query.trimStart().startsWith("WITH claim AS")) {
      return Response.json({ fields: [{ name: "owner", dataTypeID: 16 }], rows: [["t"]] });
    }
    if (query.trimStart().startsWith("WITH saved AS")) {
      return Response.json({ fields: [{ name: "saved", dataTypeID: 23 }], rows: [["1"]] });
    }
    if (query.startsWith("SELECT packet FROM watch_feed WHERE feed_key") && params[0] === "copy-trades/liuyuan") {
      return Response.json({ fields: [{ name: "packet", dataTypeID: 3802 }], rows: [] });
    }
    assert.ok(query.includes("FROM position_events"));
    const [, account, source, before, , closesOnly, limit] = params;
    assert.equal(account, "liuyuan");
    assert.equal(source, "Telegram @liuyuan777");
    const page = events.filter(event => (before === null || event.messageId < Number(before)) &&
      (closesOnly !== "true" || event.close)).slice(0, Number(limit));
    const fields = ["progress", "events"].map(name => ({ name, dataTypeID: 3802 }));
    return Response.json({ fields, rows: [[JSON.stringify(progress), JSON.stringify(page)]] });
  };
  const liuyuan = profiles.find(profile => profile.key === "liuyuan");
  const history = await positionFeed(liuyuan, "history");
  assert.equal(history.state, "stale");
  assert.equal(history.snapshot.nextCursor, "tg:5");
  const older = await positionFeed(liuyuan, "history", history.snapshot.nextCursor);
  assert.deepEqual(older.snapshot.positions.map(row => row.id), ["tg:4", "tg:3"]);
  assert.equal(older.snapshot.nextCursor, undefined);
  const changes = await changeFeed(liuyuan);
  assert.equal(changes.state, "stale");
  assert.equal(changes.snapshot.changes[0].kind, "add");
  assert.equal(changes.snapshot.nextCursor, "tg:6");
  assert.deepEqual((await changeFeed(liuyuan, changes.snapshot.nextCursor)).snapshot.changes.map(row => row.id), ["tg:5", "tg:4", "tg:3"]);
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
  const observed = [];
  let webhookEnqueue = false;
  let followExitEvents = [];
  neonConfig.fetchFunction = async (_url, { body }) => {
    const { query, params } = JSON.parse(body);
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
  const traderAccounts = profiles.filter(profile => profile.source !== "telegram").map(profile => profile.key);
  const sourceOf = account => account === okx ? "OKX 公开接口" : "公开监测快照";
  const progress = new Map(traderAccounts.map(account => [archiveKey(account), {
    checkedAt: stamp(), current: { state: "unavailable", snapshot: null },
    history: [okx, binance, star].includes(account) ? {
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
  assert.deepEqual(historyReads, [okx, okx, star]);
  assert.equal(history(okx).state, "stale");
  t.mock.timers.tick(60_000);
  okxFails = false;
  await tick();
  assert.deepEqual(historyReads, [okx, okx, star, okx]);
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
