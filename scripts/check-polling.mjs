import { addOkx } from "./okx-fixture.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { testD1 } from "./d1-fixture.mjs";
import { profiles } from "../lib/catalog.ts";
import { hasHistory } from "../lib/site.ts";
import { observationEvents, quantities } from "../lib/telegram/events.ts";
import { positionFeed, collectPositions } from "../lib/upstream.ts";

addOkx();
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

testD1("Liuyuan uses shared archive cursors, ignores unrelated events and resets alerts on source change", async (t, { db, feed: seed }) => {
  const profile = profiles.find(p => p.key === "liuyuan");
  const { readTraderPositions, readTraderChanges } = await import("../lib/trader-archive.ts");
  const stamp = new Date().toISOString(), source = "监测平仓记录";
  const progress = { checkedAt: stamp, current: { state: "fresh" },
    history: { ready: true, state: "fresh", source, updatedAt: stamp } };
  seed("job/trader-position-archive/liuyuan", progress);
  for (let i = 1; i <= 16; i++) {
    const id = String(i), event = { id, source, close: { id }, change: { id, kind: "close" } };
    db.prepare("INSERT INTO position_events(account_key,source,source_event_id,kind,event_at,event) VALUES('liuyuan',?,?,'close',?,?)")
      .run(source, id, stamp, JSON.stringify(event));
  }
  db.prepare("INSERT INTO position_events(account_key,source,message_id,kind,event_at,event) VALUES('liuyuan',?,'1','close',?,'{}')").run(source, stamp);
  for (const feed of ["history", "changes"]) {
    const read = cursor => feed === "history" ? readTraderPositions(profile, feed, cursor) : readTraderChanges(profile, cursor);
    const first = await read();
    assert.equal(first.state, "fresh");
    assert.equal(first.snapshot.nextCursor, "db:2");
    const last = await read(first.snapshot.nextCursor);
    const rows = last.snapshot.positions ?? last.snapshot.changes;
    assert.deepEqual(rows.map(row => [row.id, row.source]), [["1", source]]);
  }
  const before = { source: "previous", at: new Date(start).toISOString(),
    holdings: [{ instrument: "BTCUSDT", side: "short", unit: "BTC", quantity: 2 }] };
  const after = { source: "公开监测快照", at: new Date(start + 60_000).toISOString(), holdings: [] };
  assert.deepEqual(observationEvents(profile, before, after), []);
  assert.ok(observationEvents(profile, { ...before, source: after.source }, after).length);
});

testD1("Worker ticks resume after a database outage and dispatch only the subscribed transports", async (t, { db, feed, client }) => {
  const { pollSubscribers } = await import("../lib/telegram/poller.ts");
  const started = Date.now() - 62 * 60_000;
  t.mock.timers.enable({ apis: ["Date"], now: started });
  t.mock.method(globalThis, "fetch", () => assert.fail("The observer should use the account archive"));
  const deliveries = [];
  const tick = () => pollSubscribers(async (...flags) => {
    deliveries.push(flags);
    return { sent: 0 };
  });
  const failure = t.mock.method(client, "query", async () => { throw Error("fixture database outage"); });
  for (let slot = 0; slot < 31; slot++) {
    await assert.rejects(tick(), /fixture database outage/);
    t.mock.timers.tick(120_000);
  }
  failure.mock.restore();
  const observed = () => db.prepare("SELECT account FROM telegram_observations ORDER BY rowid").all().map(row => row.account);
  assert.deepEqual(observed(), []);
  const seed = (key, quantity) => {
    const checkedAt = new Date().toISOString();
    feed("job/trader-position-archive/" + key, { checkedAt, current: { state: "fresh", snapshot: {
      source: "公开监测快照", updatedAt: checkedAt, positions: [{ id: "btc", instrument: "BTCUSDT", side: "long", unit: "BTC", quantity }],
    } } });
  };
  db.exec(`INSERT INTO telegram_subscribers(chat_id) VALUES('1');
    INSERT INTO trader_subscriptions(chat_id,target_id) VALUES('1','btc_xingchen');`);
  seed("btc_xingchen", 2);
  assert.deepEqual(await tick(), { active: true, sent: 0 });
  assert.deepEqual(observed(), ["btc_xingchen"]);

  db.exec(`DELETE FROM trader_subscriptions;
    INSERT INTO notification_channels(chat_id,provider,credentials,credential_hash,target_id,revision,created_at)
    VALUES('1','bark','test','test','btc_xingchen','v1','-infinity');`);
  t.mock.timers.tick(60_000);
  seed("btc_xingchen", 1);
  assert.deepEqual(await tick(), { active: false, sent: 0 });
  assert.equal(db.prepare("SELECT count(*) AS n FROM notification_deliveries").get().n, 1);

  db.exec(`DELETE FROM notification_channels;
    INSERT INTO users(id,tg_chat_id,recovery_digest) VALUES('user','901','${"a".repeat(64)}');
    INSERT INTO user_follows(id,user_id,trader_id,position_ref,symbol,side,entry_price,created_at)
      VALUES('follow','user','aoying-okx','test','BTC-USDT-SWAP','long','100','-infinity');`);
  seed("aoying-okx", 2);
  assert.deepEqual(await tick(), { active: true, sent: 0 });
  t.mock.timers.tick(60_000);
  seed("aoying-okx", 1);
  assert.deepEqual(await tick(), { active: true, sent: 0 });
  assert.deepEqual(observed(), ["btc_xingchen", "aoying-okx"]);
  const { traderId, symbol, side, action, changePct } = JSON.parse(db.prepare("SELECT event FROM follow_exit_deliveries").get().event);
  assert.deepEqual({ traderId, symbol, side, action, changePct },
    { traderId: "aoying-okx", symbol: "BTC-USDT-SWAP", side: "long", action: "减仓", changePct: -50 });
  assert.deepEqual(deliveries, [[true, false, false], [false, true, false], [false, false, false], [false, false, true]]);
  db.exec("UPDATE users SET is_tg_active=0");
  assert.deepEqual(await tick(), { active: false, sent: 0 });
  db.exec("UPDATE users SET is_tg_active=1; DROP TABLE watch_feed");
  await assert.rejects(tick(), /feed could not be processed/);
});

testD1("Trader current sampling continues while completed history waits and unfinished history retries", async (t, { db, feed }) => {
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

  for (const [key, packet] of progress) feed(key, packet);
  const { collectTraderArchives } = await import("../lib/trader-collector.ts");
  const { readTraderPositions, readTraderChanges } = await import("../lib/trader-archive.ts");
  const profile = profiles.find(profile => profile.key === okx);
  const history = account => progress.get(archiveKey(account)).history;
  async function tick() {
    currentReads.length = 0;
    const results = await collectTraderArchives();
    for (const { feed_key, packet } of db.prepare("SELECT feed_key,packet FROM watch_feed").all()) progress.set(feed_key, JSON.parse(packet));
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
  assert.deepEqual(historyReads, [okx, okx, star, "liuyuan", "chaodi_jiedao", "shuangfantian", "sky", "smartstar1", "xingchen_yiqin"]);
  assert.equal(history(okx).state, "stale");
  t.mock.timers.tick(60_000);
  okxFails = false;
  await tick();
  assert.deepEqual(historyReads, [okx, okx, star, "liuyuan", "chaodi_jiedao", "shuangfantian", "sky", "smartstar1", "xingchen_yiqin", okx]);
  assert.equal(history(okx).checkedAt, stamp());
  assert.equal(history(okx).updatedAt, sourceAt);

  t.mock.timers.tick(6 * 60_000);
  progress.get(archiveKey(okx)).checkedAt = stamp();
  feed(archiveKey(okx), progress.get(archiveKey(okx)));
  assert.equal((await readTraderPositions(profile, "current")).state, "fresh");
  assert.equal((await readTraderPositions(profile, "history")).state, "stale");
  assert.equal((await readTraderChanges(profile)).state, "stale");
  delete history(okx).checkedAt;
  feed(archiveKey(okx), progress.get(archiveKey(okx)));
  assert.equal((await readTraderPositions(profile, "history")).state, "fresh", "Old archive packets use the former age check");
});

testD1("Cloudflare combines fresh exchange data with monitored positions and never refreshes the order book", async (t, { client, feed }) => {
  t.mock.property(process, "env", { ...process.env, CF_COLLECTOR:"1" });
  const trader = profiles.find(p => p.key === "liuyuan");
  const now = Date.now();
  const current = { state:"fresh", snapshot:{ positions:[], updatedAt:new Date(now).toISOString(), source:"币安公开组合" } };
  const supplement = { checkedAt:now, performance:{ rate:0.23 }, current };
  const calls = t.mock.method(client, "query");
  const seed = () => feed("positions/liuyuan/binance-public", { state:"fresh", snapshot:supplement });
  seed();
  const network = t.mock.method(globalThis, "fetch", async url => Response.json({leaders:{
    liuyuan:{key:"liuyuan", observedAt:now, positions:[{symbol:"BTCUSDT",side:"LONG",quantity:"3"}]} }}));
  const read = () => collectPositions(trader,"current");
  assert.equal((await read()).snapshot.source,"币安公开组合");
  assert.equal(network.mock.callCount(),0);
  assert.deepEqual(calls.mock.calls.map(c => c.arguments[0].params[0]),["positions/liuyuan/binance-public","copy-trades/liuyuan"]);
  delete supplement.current;
  seed();
  const monitored = await read();
  assert.equal(monitored.snapshot.positions[0].quantity,3);
  assert.equal(monitored.snapshot.performance.rate,0.23);
  supplement.current = current;
  supplement.checkedAt -= 91000;
  seed();
  const expired = await read();
  assert.equal(expired.snapshot.source,"公开监测快照");
  assert.equal(expired.snapshot.performance,undefined);
  assert.ok(calls.mock.calls.every(c => c.arguments[0].text.startsWith("SELECT")));
  assert.ok(network.mock.calls.every(c=>new URL(c.arguments[0]).hostname==="www.qwer22.com"));
});
