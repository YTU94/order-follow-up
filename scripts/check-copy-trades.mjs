import { reconcileBook } from "../lib/binance-replay.ts";
import { marketJson, parseMarketJson } from "../lib/market-storage.ts";
import { binanceReplaySource, positionCoverage } from "../lib/model.ts";
import { checkPositions } from "./verify-trader.mjs";

import { siteNameEn, siteUrl } from "../lib/site-config.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { neonConfig } from "@neondatabase/serverless";
import { profiles, starChannel, usesBinanceHistory, xChannel } from "../lib/catalog.ts";
import { binancePeriods, binanceTrades, enrichOpenings, okxTrades, tradeTrace } from "../lib/copy-trades.ts";
import { buildLifecycle } from "../lib/position-lifecycle.ts";
import { priceChanges } from "../lib/order-evidence.ts";
import { binanceClosed30d, binanceHistory, binancePositions, binanceReconstructedPositions } from "../lib/binance.ts";
import { collectPositions, copyTradeFeed } from "../lib/upstream.ts";
import { quantities } from "../lib/telegram/events.ts";
import { followTarget } from "../lib/position-follow.ts";
import { indexedXPosts, parseXPosts, collectXPosts } from "../lib/x-posts.ts";
import { mergePosts, publicPost } from "./repair-btc7875.mjs";
import { pageTitle } from "../lib/site.ts";

const now = Date.UTC(2025, 11, 16, 0, 26);
const packet = (list, total = list.length) => ({ code: "000000", data: { list, total } });
const trade = (quantity, at, side = "SELL") => ({ symbol: "BTCUSDT", positionSide: "SHORT",
  executedQty: quantity, side, avgPrice: 44444, orderTime: at - 420000, orderUpdateTime: at });
const position = { instrument: "BTCUSDT", side: "short", unit: "BTC", quantity: 30, openedAt: null, closedAt: null };
const period = { symbol: "BTCUSDT", side: "Short", opened: now - 117 * 86400000, closed: null, status: "Partially Closed" };
const book = (orders, periods = []) => ({ trades: binanceTrades(packet(orders)), periods: binancePeriods(packet(periods)), checkedAt: now, fullAt: now });

test("Yiqin keeps Chinese contracts in history, win counts, replay and last settlement", () => {
  const symbol="龙虾USDT", at=new Date(now).toISOString();
  const closed={...period, symbol, positionId:"1158095250179649536", closed:now, status:"All Closed", closingPnl:2};
  const list=[closed,{...closed,symbol:"BTCUSDT",positionId:"2",closingPnl:-2,closed:now-5000}];
  assert.equal(binanceHistory(packet(list),at,1).snapshot.positions[0].unit,"龙虾");
  assert.deepEqual(binanceClosed30d(list,at),{wins:1,total:2,updatedAt:at});
  const open = {...trade(3,now-1000),symbol};
  const held = binanceReconstructedPositions({...book([open]),completePeriods:true,orderTotal:1},undefined,[]).snapshot;
  assert.equal(held.positions[0].quantity,3);
  const flat = {...book([{...trade(3,now,"BUY"),symbol},open],list),completePeriods:true,orderTotal:2};
  assert.deepEqual(binanceReconstructedPositions(flat,undefined,[]).snapshot.lastSettlement,{instrument:symbol,side:"short",at:now});
  for(const symbol of ["龙虾/USDT","龙虾 USDT","龙虾USDT?","龙".repeat(33)+"USDT"]) {
    assert.throws(()=>binanceTrades(packet([{...open,symbol}])));
    assert.throws(()=>binanceHistory(packet([{...closed,symbol}]),at,1));
  }
});

test("match only unique executions in the same position and weight complete batches by size", () => {
  const change = { id: "snapshot", source: "公开监测快照", at: now, instrument: "BTCUSDT", unit: "BTC",
    side: "short", kind: "reduce", before: 2.3, after: 2 };
  const fill = { ...position, increase: false, quantity: 0.3, price: 110, at: now - 90_000 };
  const price = (...fills) => priceChanges([change], fills)[0].executionPrice;
  assert.deepEqual(priceChanges([change], [fill]), [{ ...change, executionPrice: 110 }]);
  const weighted = price({ ...fill, at: now, quantity: 0.2, price: 140 }, { ...fill, quantity: 0.1 });
  assert.ok(Math.abs(weighted - 130) < 1e-10);
  assert.equal(price({ ...fill, quantity: 0.1 }, { ...fill, quantity: 0.2, price: null }), undefined);
  for (const patch of [{ at: now + 1 }, { at: now - 90_001 }, { instrument: "BTCUSDC" }, { side: "long" },
    { unit: "张" }, { increase: true }, { quantity: 0.301 }, { price: null }, { price: 0 }, { price: Infinity }]) {
    assert.equal(price({ ...fill, ...patch }), undefined);
  }
  assert.equal(price(fill, { ...fill, at: now }), undefined);
  assert.equal(price(fill, { ...fill, at: now, quantity: 0.1, increase: true }), undefined);
  assert.deepEqual(priceChanges([change, { ...change, id: "other" }], [fill]).map(c => c.executionPrice), [undefined, undefined]);
  assert.equal(priceChanges([{ ...change, kind: "leverage" }], [fill])[0].executionPrice, undefined);
  assert.equal(priceChanges([{ ...change, executionPrice: 99 }], [fill])[0].executionPrice, 99);
  assert.equal(change.executionPrice, undefined);
});

test("Liuyuan BTC uses the exchange opening, keeps the 30 BTC snapshot and isolates the subsequent 5 BTC fill", () => {
  const at = now - 86400000;
  const history = book([trade(5, now), trade(5, at - 1000), trade(9, at, "BUY")], [period]);
  const snapshot = { positions: [{ ...position }], updatedAt: new Date(at).toISOString() };
  enrichOpenings(snapshot, history);
  const row = snapshot.positions[0];
  assert.equal(row.openedAt, period.opened);
  assert.equal(row.openingSource, "币安仓位历史");
  assert.equal(row.quantity, 30);
  const trace = tradeTrace(row, at, history);
  assert.deepEqual(trace.changes.map(c => [c.kind,c.before,c.after]), [["add",34,39],["reduce",39,30]]);
  assert.deepEqual(trace.later.map(t => [t.at, t.quantity, t.increase]), [[now,5,true]]);
  assert.equal(snapshot.updatedAt, new Date(at).toISOString());
});

test("order changes reconcile to zero across exact decimals and stop at reopen, excluding other directions", () => {
  const history = book([trade(.2, now), trade(.1, now - 1000), trade(2, now - 2000,"BUY"),
    { ...trade(9, now - 600), positionSide:"LONG" },{ ...trade(9, now - 400), symbol:"ETHUSDT" }]);
  const trace = tradeTrace({ ...position, quantity: .3 }, now, history);
  assert.equal(trace.openedAt, now - 1000);
  assert.equal(trace.openingSource, "币安最新交易记录");
  assert.deepEqual(trace.changes.map(t => [t.kind,t.after]), [["open",.1],["add",.3]]);
  assert.equal(tradeTrace(position, now, history).openedAt, undefined);
  assert.equal(tradeTrace(position, now, book([trade(31,now)])).changes.length, 0);
  assert.equal(tradeTrace(position, now, book([trade(30,now)], [period])).openedAt, period.opened);
  assert.equal(tradeTrace(position, now, book([trade(30,now)], [period])).changes.length, 0);
  assert.equal(tradeTrace(position, now, { ...history, checkedAt: now - 3600000 }), undefined);
  assert.throws(() => binanceTrades(packet([{ ...trade(1,now),positionSide:"BOTH" }])));
  assert.throws(() => binanceTrades(packet([{ ...trade(1,now),orderUpdateTime:null }])));
});

test("a matched close uses the actual order time and cannot borrow a nearby ambiguous lifecycle", () => {
  const closed = { ...period, opened: now - 50000, closed: now, status:"All Closed", closedVolume: 30 };
  const rows = [trade(30, now, "BUY"), trade(12,now-20000),trade(18,closed.opened)];
  const ref = { ...position,closedAt: now + 40000 };
  const trace = tradeTrace(ref, ref.closedAt, book(rows,[closed]));
  assert.equal(trace.openedAt,closed.opened);
  assert.deepEqual(trace.changes.map(c => [c.kind,c.at]),[["open",closed.opened],["add",now-20000],["close",now]]);
  assert.equal(tradeTrace(ref,ref.closedAt,book(rows,[closed,closed])),undefined);
  assert.equal(tradeTrace(ref,ref.closedAt,book(rows,[{...closed,closed: now-60000}])),undefined);
});

test("official openTime is honored, updateTime is not an entry, OKX only includes official subpositions", () => {
  const raw = { positionSide:"SHORT",symbol:"BTCUSDT",positionAmount:"-30",updateTime:now-50 };
  const read = row => binancePositions({ code:"000000", data:[row] },new Date(now).toISOString()).snapshot.positions[0];
  assert.equal(read(raw).openedAt,null);
  assert.equal(read({...raw, openTime: now-70000}).openedAt,now-70000);
  const snap = { source:"OKX 公开接口",positions:[{...position,openedAt:now-5000,closedAt:now},
    {...position,openedAt:now-1000,source:"监测平仓记录"}] };
  assert.deepEqual(okxTrades(null,snap).map(t=>[t.increase,t.at]),[[false,now],[true,now-5000]]);
});

test("OKX counts an opening once across snapshots and keeps simultaneous subpositions", () => {
  const row = { ...position, id: "11", openedAt: now - 5000 };
  const current = { source: "OKX 公开接口", positions: [row, { ...row, id: "12" }] };
  const history = { source: "OKX 公开接口", positions: [{ ...row, closedAt: now }] };
  assert.deepEqual(okxTrades(current, history).map(t => [t.increase, t.at]),
    [[false, now], [true, row.openedAt], [true, row.openedAt]]);
});

test("all Binance public portfolios use their own copy trades even when positionShow is off", async t => {
  delete process.env.DATABASE_URL;
  let isPublic = true;
  const requests = [];
  t.mock.method(globalThis,"fetch",async (input,options)=>{
    const url = new URL(input);
    if (url.pathname.endsWith("/detail")) return Response.json({code:"000000",data:{
      portfolioType:isPublic?"PUBLIC":"PRIVATE",leadPortfolioId:url.searchParams.get("portfolioId"),positionShow:false }});
    requests.push([JSON.parse(options.body).portfolioId, url.pathname.split("/").at(-1)]);
    return Response.json(packet(url.pathname.endsWith("order-history")?[trade(5,now)]:[period]));
  });
  const traders = profiles.filter(p=>p.platform === "币安");
  assert.ok(traders.find(p=>p.key==="liuyuan").url.endsWith("/5108371059752839168"));
  for(const p of traders) assert.equal((await copyTradeFeed(p)).snapshot.trades[0].quantity,5);
  isPublic=false;
  assert.equal((await copyTradeFeed(traders[0])).state,"unsupported");
  assert.deepEqual(requests,traders.flatMap(p=>["order-history","position-history"].map(k=>[p.url.split("/").at(-1),k])));
});

test("blocked Binance portfolios never produce an empty position snapshot or trade book", async t => {
  t.mock.property(process, "env", { ...process.env, DATABASE_URL: "" });
  t.mock.method(globalThis, "fetch", async () => new Response("Forbidden", { status: 403 }));
  const unavailable = { state: "unavailable", snapshot: null };
  for (const profile of profiles.filter(p => p.platform === "币安")) {
    assert.deepEqual(await copyTradeFeed(profile), unavailable);
    if (profile.source === "binance") assert.deepEqual(await collectPositions(profile, "current"), unavailable);
    if (usesBinanceHistory(profile)) {
      assert.deepEqual(await collectPositions(profile, "history"), unavailable);
    }
  }
});

test("30-day win counts use unique fully closed positions and signed realized PnL", () => {
  const at = new Date(now).toISOString(), start = now - 30 * 86400000;
  const close = (id, closed, pnl) => ({ ...period, positionId: id, closed, closingPnl: pnl, status: "All Closed" });
  const win = close("1", start, "0.0001");
  const rows = [win, win, close("2", now, 0), close("3", now, -2), close("4", start - 1, 1), close("5", now + 1, 1), period];
  assert.deepEqual(binanceClosed30d(rows, at), { wins: 1, total: 3, updatedAt: at });
  assert.deepEqual(binanceClosed30d([period], at), { wins: 0, total: 0, updatedAt: at });
  assert.equal(binanceClosed30d([...rows, close("6", now, null)], at), undefined);
});

test("Sky reconciles a paginated public fill history and distinguishes old positions from visible increases", async t => {
  const at = Date.now(), opened = at - 500_000;
  const history = [
    { ...period, opened, closedVolume: 2, updateTime: at - 1000, leverage: "3", avgCost: "44444" },
    { ...period, symbol: "ETHUSDT", opened: opened - 60_000, closedVolume: 1, updateTime: at - 2000, leverage: "2", avgCost: "1500" },
  ];
  const orders = [trade(2, at - 1000, "BUY"), { ...trade(1, at - 2000, "BUY"), symbol: "ETHUSDT" },
    ...Array.from({ length: 198 }, (_, i) => ({ ...trade(1, at - 3000 - i), symbol: "SOLUSDT" })),
    trade(5, opened - 1), { ...trade(1, opened - 2000, "BUY"), symbol: "TRXUSDT" }];
  const pages = [];
  const profile = profiles.find(p => p.key === "sky");
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/detail")) return Response.json({code:"000000",data:{
      leadPortfolioId: "4532994172262753536", portfolioType:"PUBLIC", positionShow:false, marginBalance: "50000", initInvestAsset: "USDT",
    }});
    if (url.pathname.endsWith("/performance")) return Response.json({code:"000000",data:{ timeRange:"30D", roi:5 }});
    if (url.pathname.endsWith("/premiumIndex")) {
      assert.equal(url.hostname, "www.binance.com");
      return Response.json([{symbol:"BTCUSDT",markPrice:"44000",time:at}]);
    }
    const { pageNumber, pageSize, portfolioId } = JSON.parse(options.body);
    assert.equal(portfolioId, "4532994172262753536");
    if (url.pathname.endsWith("/order-history")) {
      pages.push(pageNumber);
      return Response.json(packet(orders.slice((pageNumber - 1)*pageSize, pageNumber*pageSize), orders.length));
    }
    assert.ok(url.pathname.endsWith("/position-history"));
    return Response.json(packet(history));
  });
  const reading = await collectPositions(profile, "current");
  assert.equal(reading.state, "fresh");
  assert.deepEqual(pages, [1, 2]);
  const { snapshot } = reading;
  assert.equal(snapshot.source, binanceReplaySource);
  const [btc, eth, sol] = snapshot.positions;
  assert.deepEqual(snapshot.positions.map(row => row.instrument), ["BTCUSDT", "ETHUSDT", "SOLUSDT"]);
  assert.deepEqual([btc.quantity, btc.entry, btc.pnl, btc.margin, btc.openedAt], [3, 44444, 1332, 44000, opened]);
  assert.deepEqual([eth.quantity, eth.entry, eth.pnl, sol.quantity, sol.openedAt], [null, null, null, 198, null]);
  assert.deepEqual([btc.sizeEvidence,eth.sizeEvidence,sol.sizeEvidence],["verified","unknown","window"]);
  assert.equal(quantities({ ...snapshot, positions: [btc] }), null);
  assert.equal(followTarget(profile.platform, btc), null);
});

test("JSONB key order, new trades and gaps never trigger a second order request in one refresh", async t => {
  const originalFetch = neonConfig.fetchFunction;
  process.env.DATABASE_URL = "postgresql://fixture:fixture@neon.invalid/fixture";
  t.after(() => { neonConfig.fetchFunction = originalFetch; delete process.env.DATABASE_URL; });
  let stored = null;
  neonConfig.fetchFunction = async (_, { body }) => {
    const { query, params } = JSON.parse(body);
    if (query.trimStart().startsWith("WITH claim AS")) {
      const fields = [{ name: "packet", dataTypeID: 3802 }, ...["owner", "valid"].map(name => ({ name, dataTypeID: 16 }))];
      return Response.json({ fields, rows: [[stored, "t", "f"]] });
    }
    const packet = JSON.parse(params[0]);
    packet.snapshot.trades = packet.snapshot.trades.map(row => Object.fromEntries(Object.entries(row).reverse()));
    stored = JSON.stringify(packet);
    return Response.json({ fields: [{ name: "saved", dataTypeID: 23 }], rows: [["1"]] });
  };
  const requests = [];
  const orders = Array.from({length: 25}, (_, i) => trade(1, now - i * 1000));
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/detail")) return Response.json({ code: "000000", data: {
      portfolioType: "PUBLIC", leadPortfolioId: url.searchParams.get("portfolioId"), positionShow: false } });
    const size = JSON.parse(options.body).pageSize;
    if (url.pathname.endsWith("/order-history")) {
      requests.push(size);
      return Response.json(packet(orders.slice(0, size)));
    }
    requests.push("periods");
    return Response.json(packet([period]));
  });
  const read = () => copyTradeFeed(profiles.find(p => p.key === "liuyuan"));
  assert.equal((await read()).snapshot.trades.length, 25);
  assert.equal((await read()).snapshot.trades.length, 25);
  assert.deepEqual(requests.splice(0), [200, "periods", 20]);
  orders.unshift(trade(5, now + 1000));
  const updated = await read();
  assert.equal(updated.snapshot.trades.length, 26);
  assert.equal(updated.snapshot.trades[0].quantity, 5);
  assert.deepEqual(requests.splice(0), [20, "periods"]);
  await read();
  orders.unshift(...Array.from({ length: 21 }, (_, i) => trade(1, now + (30 - i) * 1000)));
  assert.equal((await read()).snapshot.trades.length, 20);
  assert.equal((await read()).snapshot.trades.length, 47);
  assert.deepEqual(requests, [200, "periods", 20, "periods", 200, "periods"]);
});

test("X originals retain only the named author's public, dated posts and trusted photos, without regressing", () => {
  function entry(id, at, handle = "btc7875") {
    return {content:{itemContent:{tweet_results:{result:{ rest_id:id,core:{user_results:{result:{core:{screen_name:handle}}}},
      details:{created_at_ms:at,full_text:"test post https://t.co/post"},media_entities2:[
        {type:"photo",media_url_https:"https://pbs.twimg.com/media/abc.png"},
        {type:"photo",media_url_https:"https://not.example/media/abc.png"}] }}}}};
  }
  const page = entries => "value:" + JSON.stringify(JSON.stringify({data:{user_result_by_screen_name:{result:{
    profile_user_originals_timeline:{timeline:{instructions:[{entries}]}}}}}}));
  const earlier = entry("123456789",now-1000), latest=entry("123456790",now);
  const quote = entry("123456792",now);
  quote.content.itemContent.tweet_results.result.quoted_status_result = {};
  const reading = parseXPosts(starChannel, page([earlier,latest,latest,quote,entry("123456791",now,"thankUcrypto")]));
  assert.deepEqual(reading.snapshot.items.map(i=>i.id),["123456790","123456789"]);
  assert.equal(reading.snapshot.items[0].url,"https://x.com/btc7875/status/123456790");
  assert.deepEqual(reading.snapshot.items[0].images,["https://pbs.twimg.com/media/abc.png"]);
  assert.equal(parseXPosts(starChannel, page([earlier]),reading).snapshot,reading.snapshot);
  assert.equal(parseXPosts(starChannel, page([earlier]),reading).refreshFailed,true);
  assert.throws(()=>parseXPosts(starChannel, "<html>Unavailable</html>"));
  assert.ok(!pageTitle("activity",profiles[2],starChannel).startsWith("熬鹰 ·"));
});

test("both X feeds recover from an RSS-only poll without changing the first-seen time", async t => {
  const id = "2136516232006533400", firstSeenAt = "2026-12-25T17:47:37.635Z";
  const agent = siteNameEn.replace(/[^a-z0-9_-]/gi, "");
  t.mock.method(globalThis, "fetch", async (path, { headers }) => {
    const channel = [xChannel, starChannel].find(c => path === "https://ruf.st/" + c.handle + "/rss");
    if (!channel || headers["User-Agent"] !== agent + "-RSS-Reader/1.0 (+" + siteUrl + "/sources)")
      return new Response(null, {status:403});
    return new Response(`<channel><item><dc:creator>@${channel.handle}</dc:creator><guid>${id}</guid>` +
      `<link>${channel.source}/status/${id}</link></item></channel>`, {headers:{"content-type":"application/rss+xml"}});
  });
  for (const channel of [xChannel, starChannel]) {
    const items = [{id, author:"@" + channel.handle, preview:"Original"}];
    const result = await collectXPosts(channel, {state:"stale", snapshot:{items}, poll:{failures:80,firstSeenAt,limits:{}}});
    assert.equal(result.state, "fresh");
    assert.equal(result.poll.failures, 0);
    assert.equal(result.poll.firstSeenAt, firstSeenAt);
    assert.deepEqual(result.snapshot.items, items);
  }
});

test("btc7875 verifies indexed originals with X, keeps history and refuses stale or unverified heads", async t => {
  const prior = "1874581234567890123", id = "1874581234567890124";
  const url = starChannel.source + "/status/" + id;
  const photo = "https://pbs.twimg.com/media/original.jpg";
  const entry = key => '<item><dc:creator>@btc7875</dc:creator><guid isPermaLink="false">' + key +
    '</guid><link>https://example.org/btc7875/status/' + key + '#m</link><title>Untrusted text</title><img src="' + photo + '"/></item>';
  let index = entry(id) + entry(id) + entry("1874581234567890125").replace("<title>", "<blockquote>") + entry(prior);
  let listing = '<div class="timeline-item "><a class="tweet-link" href="/btc7875/status/' + id +
    '#m"></a><a class="still-image" href="' + photo + '?name=orig"></a></div>';
  const embed = { url, author_url: starChannel.source, html: '<p>Verified text <a>pic.twitter.com/abc</a></p>' };
  let checks = 0;
  t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal(options.redirect, "error");
    if (path.endsWith("/btc7875/rss")) {
      if (!index) throw new Error("index unavailable");
      return new Response("<channel>" + index + "</channel>", { headers: {"content-type":"application/rss+xml"} });
    }
    if (path.startsWith("https://publish.x.com/oembed?")) { checks++; return Response.json(embed); }
    if (path.startsWith("https://api.fxtwitter.com/")) return new Response(null, {status:503});
    assert.equal(path, "https://nitter.ip6arpa.uk/btc7875");
    return new Response(listing,{status:listing ? 200 : 403,headers:{"content-type":"text/html"}});
  });
  const old = { state: "stale", snapshot: { items: [{id:prior, postedAt:1}] } };
  const saved = await indexedXPosts(starChannel, old);
  assert.equal(saved.state, "fresh");
  assert.deepEqual(saved.snapshot.items.map(row => row.id), [id,prior]);
  assert.equal(saved.snapshot.items[0].preview, "Verified text");
  assert.deepEqual(saved.snapshot.items[0].images, [photo]);
  assert.deepEqual((await indexedXPosts(starChannel, saved)).snapshot.items, saved.snapshot.items);
  assert.equal(checks, 1); // No repeated embed request for an unchanged, known head.
  const complete = listing;
  listing = "";
  const partial = await indexedXPosts(starChannel, old);
  assert.equal(partial.snapshot.items[0].pendingImages, 1);
  assert.equal(partial.snapshot.items[0].preview, "Verified text");
  assert.ok(!JSON.stringify(partial).includes(photo));
  listing = complete;
  assert.deepEqual((await indexedXPosts(starChannel, partial)).snapshot.items, saved.snapshot.items);
  index = "";
  assert.deepEqual((await indexedXPosts(starChannel, saved)).snapshot.items,saved.snapshot.items);
  listing = "";
  await assert.rejects(indexedXPosts(starChannel, saved), /Missing current X post/);
  listing = complete;
  embed.author_url = "https://x.com/impostor";
  await assert.rejects(indexedXPosts(starChannel, old));
  embed.author_url = starChannel.source;
  index = entry(prior);
  listing = "";
  await assert.rejects(indexedXPosts(starChannel, saved), /Missing current X post/);
  index = entry(id);
  listing = complete.replace("original.jpg", "wrong.jpg");
  const conflict = await indexedXPosts(starChannel, old);
  assert.equal(conflict.snapshot.items[0].preview, "Verified text");
  assert.equal(conflict.snapshot.items[0].pendingImages, 1);
  assert.ok(!JSON.stringify(conflict).includes("twimg.com"));
  listing += '<div class="replying-to"></div>';
  await assert.rejects(indexedXPosts(starChannel, old), /Missing current X post/);
});

test("X repairs only original media, independently of the timeline, with persisted retries", async t => {
  const id = "2134150330602647966", url = xChannel.source + "/status/" + id;
  const images = ["one", "two"].map(name => "https://pbs.twimg.com/media/" + name + ".jpg");
  const tweet = { type:"status", provider:"twitter", id, url, author:{screen_name:xChannel.handle},
    media:{ photos: images.map((src, i) => ({ type:"photo", id:String(i+1), url:src+"?name=orig" })) },
    raw_text:{facets:images.map((_,i)=>({type:"media",id:String(i+1),original:"https://t.co/ABC",replacement:url+"/photo/"+(i+1)}))} };
  let live = true, data = tweet;
  let requests = 0, embeds = 0;
  t.mock.method(globalThis, "fetch", async (path, options) => {
    if (live && path.endsWith("/rss")) return new Response("<channel><item><dc:creator>@thankUcrypto</dc:creator><guid>" +
      id + "</guid><link>" + url + '</link><img src="' + images[0] + '"/></item></channel>', {headers:{"content-type":"application/rss+xml"}});
    if (path.startsWith("https://publish.x.com/oembed?")) {
      embeds++;
      return Response.json({ author_url:xChannel.source, url, html:'<p><a href="https://t.co/ABC">pic.twitter.com/ABC</a></p>' });
    }
    if (path === "https://api.fxtwitter.com/2/status/" + id) {
      assert.equal(options.headers["User-Agent"], `${siteNameEn.replace(/[^a-z0-9_-]/gi, "")}/1.0 (+${siteUrl}/sources)`);
      requests++;
      if (requests === 1) return new Response(null,{status:429,headers:{"Retry-After":"400"}});
      return Response.json({ code:200, status:data });
    }
    return new Response(null,{status:403});
  });
  const first = await collectXPosts(xChannel);
  const item = first.snapshot.items[0];
  assert.equal(first.state,"fresh");
  assert.equal(item.preview,"");
  assert.equal(item.pendingImages,1);
  assert.ok(!JSON.stringify(first).includes("twimg.com"));
  assert.ok(first.media[id].retryAt > Date.now());
  assert.ok(first.poll.limits["api.fxtwitter.com"] > Date.now());
  live = false;
  const pending = await collectXPosts(xChannel, JSON.parse(JSON.stringify(first)));
  assert.equal(pending.state,"stale");
  assert.equal(requests,1);
  pending.media[id].retryAt = 0;
  await collectXPosts(xChannel, pending);
  assert.equal(requests,1);
  pending.poll.limits = {};
  for (const invalid of [
    { author:{screen_name:"btc7875"} }, {id:"2134150330602647967"}, {url:url+"1"}, {quote:{}}, {replying_to_status:"1"},
    {raw_text:{facets:tweet.raw_text.facets.map(f=>({...f,original:"https://t.co/other"}))}},
    {raw_text:{facets:tweet.raw_text.facets.slice(1)}},
    {media:{photos:tweet.media.photos.map(p=>({...p,url:"https://evil.example/media/fake.jpg"}))}},
  ]) {
    data = {...tweet,...invalid};
    const failed = await collectXPosts(xChannel,pending);
    assert.equal(failed.media[id].failures,2);
    assert.deepEqual(failed.snapshot.items,[item]);
  }
  data = tweet;
  const fixed = await collectXPosts(xChannel,pending);
  assert.equal(fixed.state,"stale");
  assert.equal(fixed.snapshot.updatedAt,first.snapshot.updatedAt);
  assert.equal(fixed.poll.firstSeenAt,first.poll.firstSeenAt);
  assert.deepEqual(fixed.snapshot.items[0].images,images);
  assert.equal(fixed.snapshot.items[0].pendingImages,undefined);
  assert.equal(fixed.media,undefined);
  assert.deepEqual(pending.snapshot.items[0].images,[]);
  assert.equal(embeds,1);
  const count = requests;
  live = true;
  const next = await collectXPosts(xChannel,fixed);
  assert.equal(next.state,"fresh");
  assert.equal(requests,count);
  assert.deepEqual(next.snapshot.items,fixed.snapshot.items);
});

test("X backfills older photos in small batches without adding or reordering statements", async t => {
  const stamp = Date.now() - 60000;
  const ids = Array.from({length:5}, (_,i)=>String(BigInt(stamp-i*1000-1288834974657)<<22n));
  const photo = id => "https://pbs.twimg.com/media/" + id + ".png";
  const url = id => starChannel.source + "/status/" + id;
  const items = [{id:ids[0],postedAt:stamp,preview:"Head",images:[photo(ids[0])]}];
  let checks = 0;
  t.mock.method(globalThis, "fetch", async path => {
    if (path.endsWith("/rss")) return new Response("<channel>" + ids.map(id =>
      '<item><dc:creator>@btc7875</dc:creator><guid>'+id+'</guid><link>'+url(id)+'</link><img src="'+photo(id)+'?name=orig"/></item>'
    ).join("") + "</channel>", {headers:{"content-type":"application/rss+xml"}});
    if (path.endsWith("/btc7875")) return new Response(ids.map(id =>
      '<div class="timeline-item "><a class="tweet-link" href="/btc7875/status/'+id+'#m"></a><a class="still-image" href="'+photo(id)+'"></a></div>'
    ).join(""),{headers:{"content-type":"text/html"}});
    checks++;
    return Response.json({url:new URL(path).searchParams.get("url"),author_url:starChannel.source,html:"<p>Older <a>pic.twitter.com/abc</a></p>"});
  });
  const first = await indexedXPosts(starChannel,{state:"fresh",snapshot:{items}});
  assert.equal(checks,3);
  const second = await indexedXPosts(starChannel,JSON.parse(JSON.stringify(first)));
  assert.equal(checks,4);
  assert.deepEqual(second.snapshot.items,items);
  for (const id of ids.slice(1)) assert.deepEqual(second.media[id].images,[photo(id)]);
  await indexedXPosts(starChannel,second);
  assert.equal(checks,4);
});

test("both X accounts keep separate author checks, recover legacy images and back off after failures", async t => {
  const id = "2134150330602647966", photo = "https://pbs.twimg.com/media/a.png";
  const old = { state:"fresh", snapshot:{ items:[{ id, author:"@thankUcrypto", images:["https://www.qwer22.com/old"] }] } };
  const calls = [];
  let down = false;
  t.mock.method(globalThis, "fetch", async url => {
    calls.push(url);
    if (down) return new Response(null, {status:429, headers:{"Retry-After":"400"}});
    if (url === xChannel.source) return new Response("<html/>", {headers:{"content-type":"text/html"}});
    if (url.endsWith("/thankUcrypto/rss")) return new Response('<channel><item><dc:creator>@thankUcrypto</dc:creator>' +
      '<guid>'+id+'</guid><link>https://example.org/thankUcrypto/status/'+id+'</link><img src="'+photo+'"/></item></channel>',
      {headers:{"content-type":"application/rss+xml"}});
    if (url.endsWith("/thankUcrypto")) return new Response('<div class="timeline-item "><a class="tweet-link" href="/thankUcrypto/status/'+id+
      '#m"></a><a class="still-image" href="'+photo+'?name=orig"></a></div>', {headers:{"content-type":"text/html"}});
    return Response.json({author_url:xChannel.source,url:xChannel.source+"/status/"+id,html:"<p>Verified <a>pic.twitter.com/abc</a></p>"});
  });
  const saved = await collectXPosts(xChannel, old);
  assert.equal(saved.state,"fresh");
  assert.deepEqual(saved.snapshot.items[0].images,[photo]);
  assert.equal(saved.snapshot.items[0].author,"@thankUcrypto");
  assert.equal(saved.poll.firstSeenAt,undefined);
  assert.ok(calls.every(url=>!url.includes("qwer22")));
  await assert.rejects(indexedXPosts(starChannel, old));
  down = true;
  let reading = await collectXPosts(xChannel, saved);
  const count = calls.length;
  for (const retry of [15,300,300,900]) {
    reading = await collectXPosts(xChannel, reading);
    assert.equal(reading.retrySeconds,retry);
    assert.equal(reading.snapshot,saved.snapshot);
    assert.equal(reading.state,"stale");
  }
  assert.equal(calls.length,count);
  down = false;
  const recovered = await collectXPosts(xChannel, {...reading,poll:{...reading.poll,limits:{}}});
  assert.equal(recovered.poll.failures,0);
  assert.equal(recovered.state,"fresh");
});

test("a verified X embed repairs a missing head without dropping older posts or counting repeats as fresh", async t => {
  const id = "1874581234567890123";
  const photo = "https://pbs.twimg.com/media/photo.jpg";
  const post = { author_url: starChannel.source, url: starChannel.source + "/status/" + id,
    html: '<blockquote><p lang="en">A &amp; B<br/>line 2 <a href="https://t.co/abc">pic.twitter.com/abc</a></p></blockquote>' };
  t.mock.method(globalThis, "fetch", async url => url === photo
    ? new Response(null, { headers: { "content-type": "image/jpeg" } }) : Response.json(post));
  const item = await publicPost(id + "," + photo);
  assert.equal(item.preview, "A & B\nline 2");
  assert.deepEqual(item.images, [photo]);
  const old = { ...item, id: "1874581234567890122", postedAt: item.postedAt - 1 };
  const media = { "1874581234567890121": {images:[photo]} };
  const result = mergePosts([item, item], { media, snapshot: { items: [old] } });
  assert.deepEqual(result.media,media);
  assert.deepEqual(result.snapshot.items, [item, old]);
  assert.equal(mergePosts([item], result).snapshot, null);
  await assert.rejects(publicPost(id + ",https://elsewhere.example/file.jpg"));
  await assert.rejects(publicPost(id));
  await assert.rejects(publicPost(old.id + "," + photo));
  post.author_url = "https://x.com/another";
  await assert.rejects(publicPost(id + "," + photo));
});

test("a Binance order may precede its position by exactly 1 ms only when the opening reconciles", () => {
  const opened = now - 120000;
  const closed = { ...period, opened, closed:now, status:"All Closed", closedVolume:30 };
  const row = { ...position, openedAt:opened, closedAt:now };
  const orders = [trade(30,now,"BUY"),trade(12,now-1000)];
  const trace = (opening, periods=[closed]) => tradeTrace(row,now,book([...orders,...opening],periods));
  const early = trade(18,opened-1);
  const result = trace([early]);
  assert.equal(result.openedAt,opened-1);
  assert.equal(result.openingSource,"币安最新交易记录");
  assert.equal(buildLifecycle({...row, at:now, openedAt:result.openedAt, id:result.changes.at(-1).id,
    source:"币安最新交易记录"},result.changes).coverage,"complete");
  for (const candidate of [[trade(18,opened-2)], [trade(17,opened-1)], [early,early], [trade(18,opened-1,"BUY")]]) {
    assert.equal(trace(candidate).changes[0].kind,"add");
  }
  assert.equal(trace([early],[{...closed,closedVolume:31}]).changes.length,0);
  assert.equal(trace([early],[closed,{...closed,opened:opened-60000,closed:opened-1}]).changes[0].kind,"add");
});

test("order coverage is independent of periods and a fourth page never implies unbounded history", async t => {
  t.mock.property(process,"env",{...process.env,DATABASE_URL:""});
  const profile = profiles.find(p=>p.key==="smartstar1");
  for (const total of [600,601,800,801]) {
    const orders = Array.from({length:total},(_,i)=>trade(1,now-i));
    const sample = {size:200,orders:[0,200,400,600].map(offset=>({total,list:orders.slice(offset,offset+200)})),
      periods:[{list:[],total:0}]};
    const {snapshot} = await copyTradeFeed(profile,async()=>sample);
    const {replay} = binanceReconstructedPositions(snapshot,undefined,[]).snapshot;
    assert.equal(replay.orders,Math.min(800,total));
    assert.equal(replay.orderTotal,total);
    assert.equal(replay.completeOrders,total<=800);
    assert.equal(replay.completePeriods,true);
  }
});

const instrument = "BTCUSDT";
const fill = (seconds, quantity, price = 100, symbol = instrument) => ({
  instrument:symbol, unit:symbol.slice(0,-4), side:"short", increase:quantity > 0,
  quantity:Math.abs(quantity), price, at:now + seconds*1000,
});
const cycle = (start, update, closedVolume, extra = {}) => ({
  instrument, side:"short", openedAt:fill(start,1).at, updatedAt:fill(update,1).at,
  closedAt:null, closedVolume, leverage:2, ...extra,
});
const done = (start,end,quantity) => cycle(start,end,quantity,{closedAt:fill(end,1).at});
function refresh(orders, periods, last, { archive = [], portfolio = "42", observed, total = orders.length } = {}) {
  const b = { trades:[...orders].reverse(), periods, orderTotal:total, completePeriods:true,
    periodTotal:periods.length, checkedAt:now+90000, fullAt:now };
  b.baseline = reconcileBook(b,portfolio,last,archive,observed);
  return parseMarketJson(marketJson(b));
}
const view = b => binanceReconstructedPositions(b,undefined,[{symbol:instrument,markPrice:90,time:Date.now()}]).snapshot;
const btc = b => view(b).positions.find(r => r.instrument===instrument && r.side==="short");

test("initial visible adds remain provisional, precise and isolated until a cycle reconciles", () => {
  const adds = [fill(1,.011,50_000),fill(2,.018,48_000)];
  const first = refresh(adds,[]);
  assert.deepEqual([btc(first).sizeEvidence,btc(first).quantity,btc(first).leverage,btc(first).margin],["window",.029,null,null]);
  assert.equal(btc(first).openedAt,null);
  const summary = positionCoverage(view(first).positions);
  assert.equal(checkPositions(view(first),summary).quality,"partial");
  assert.throws(()=>checkPositions(view(first),{...summary,verified:1}));
  assert.equal(btc(refresh(adds,[],undefined,{total:801})).quantity,null);
  const anchored = refresh([fill(-1,1,50,"ETHUSDT"),...adds],[done(-3,0,1)],first);
  assert.equal(btc(anchored).sizeEvidence,"verified");
  assert.equal(btc(anchored).corrected,true);
  assert.equal(btc(refresh(adds,[],first,{observed:[{...btc(first),quantity:3,entry:100}]})).quantity,3);
});

test("cycle survives expiry of its opening order, overlapping pages and a delayed partial close", () => {
  const prior = done(-10,0,1), a = fill(1,5), b = fill(2,1,160), c = fill(3,-2);
  const first = refresh([fill(-1,1),a,b],[prior]);
  assert.equal(btc(first).entry,110);
  const pending = refresh([b,c],[prior],first);
  assert.equal(btc(pending).sizeEvidence,"pending");
  assert.equal(btc(pending).quantity,null);
  const part = cycle(1,3,2);
  const restored = refresh([b,c],[part,prior],pending);
  assert.deepEqual([btc(restored).quantity,btc(restored).entry,btc(restored).pnl],[4,110,80]);
  const repeated = refresh([b,c],[part,prior],restored);
  assert.deepEqual(btc(repeated),btc(restored));
  const add = fill(4,1,130);
  const next = refresh([c,add],[cycle(1,4,2)],repeated);
  assert.deepEqual([btc(next).quantity,btc(next).entry],[5,114]);
  assert.equal(btc(refresh([c,add],[cycle(1,4,2)],repeated,{portfolio:"43"})).quantity,null);
  const closed = refresh([add,fill(5,-5)],[done(1,5,7)],next);
  assert.equal(btc(closed),undefined);
  assert.equal(view(closed).lastSettlement.at,fill(5,1).at);
  const reopened = btc(refresh([fill(5,-5),fill(6,2,120)],[done(1,5,7)],closed));
  assert.deepEqual([reopened.quantity,reopened.entry,reopened.leverage],[2,120,null]);
});

test("old positions require a constrained peak or a stable, same-cycle average inversion", () => {
  const p = cycle(-10,2,42.35,{maximum:58.26,entry:123});
  const orders = [fill(1,51.4),fill(2,-40.88)];
  const peak = btc(refresh(orders,[p]));
  assert.deepEqual([peak.quantity,peak.sizeEvidence,peak.entry,peak.pnl],[17.38,"peak",null,null]);
  assert.equal(btc(refresh(orders,[{...p,closedVolume:100}])).quantity,null);
  assert.equal(btc(refresh(orders,[{...p,closedVolume:1}])).quantity,null);
  const before = cycle(-10,1,8,{maximum:8,entry:100});
  const current = cycle(-10,2,8,{maximum:8,entry:101});
  const old = refresh([fill(0,1,90,"ETHUSDT"),fill(1,-1)],[before]);
  const newer = [...old.trades].reverse().concat(fill(2,1,111));
  for (const next of [refresh(newer,[current],old),refresh(newer,[current],undefined,{archive:[before]})]) {
    assert.deepEqual([btc(next).sizeEvidence,btc(next).quantity,btc(next).entry,btc(next).pnl],["cost",3,null,null]);
    assert.equal(btc(refresh(newer,[current],next)).quantity,3);
  }
  for(const wrong of [{openedAt:1},{entry:101},{entry:101.00000001},{closedVolume:7},{side:"long"}])
    assert.equal(btc(refresh(newer,[current],undefined,{archive:[{...before,...wrong}]})).quantity,null);
});

test("replay of revised orders and two-sided positions never doubles the quantity", () => {
  const prior = done(-10,0,1), first = fill(-1,1);
  const orders = [first,fill(1,5),{...fill(2,3),side:"long"}];
  const b = refresh(orders,[prior]);
  const changed = refresh([first,fill(1,4),orders[2],fill(3,1)],[prior],b);
  assert.equal(btc(changed).quantity,5);
  assert.equal(btc(changed).corrected,true);
  assert.equal(view(changed).positions.find(r=>r.side==="long").quantity,3);
  assert.equal(btc(refresh([fill(4,-1)],[cycle(1,4,1)],changed)).quantity,null);
});

test("opening-only positions price margin from portfolio history without asserting actual leverage or opening time", () => {
  const orders = [fill(0,1,50,"ETHUSDT"),fill(1,.011),fill(2,.018)];
  const history = [1,2,3].map(i=>({...done(-2*i,-2*i+1,1),instrument:"SOLUSDT",leverage:20}));
  const first = refresh(orders,history);
  const p = btc(first);
  assert.equal(p.firstIncreaseAt,orders[1].at);
  assert.deepEqual([p.leverage,p.openedAt,p.estimatedLeverage,p.marginEstimated],[null,null,20,true]);
  assert.equal(p.margin,.029*90/20);
  const snapshot = {...view(first),positions:[p]};
  assert.equal(checkPositions(snapshot,positionCoverage([p])).quality,"partial");
  assert.throws(()=>checkPositions({...snapshot,positions:[{...p,margin:0}]},positionCoverage([p])));
  assert.equal(btc(refresh(orders,[history[0]])).margin,null);
  assert.equal(btc(refresh(orders,history.map((p,i)=>({...p,leverage:i+1})))).margin,null);
  assert.equal(btc(refresh(orders,history.map(p=>({...p,instrument:"SOLUSDC"})))).margin,null);
  const grown = refresh([...orders.slice(2),fill(3,.001)],history,first);
  assert.equal(btc(grown).firstIncreaseAt,orders[1].at);
  assert.equal(btc(grown).margin,.03*90/20);
  const confirmed = btc(refresh([...orders,fill(3,-.009)],[cycle(1,3,.009,{leverage:5}),...history],first));
  assert.deepEqual([confirmed.sizeEvidence,confirmed.openedAt,confirmed.leverage,confirmed.estimatedLeverage,confirmed.firstIncreaseAt],
    ["verified",orders[1].at,5,undefined,undefined]);
  assert.equal(confirmed.margin,.02*90/5);
});

test("old cycles use reduction PnL to narrow bounds and reprice later additions once", () => {
  const [raw] = binanceTrades(packet([{...trade(2,now,"BUY"),totalPnl:"0.00015369"}]),true);
  assert.equal(parseMarketJson(marketJson(raw)).realizedPnl,.00015369);
  const a = {...fill(1,-2,90),realizedPnl:20}, b = fill(2,2,140), c = {...fill(3,-1,95),realizedPnl:15};
  const open = cycle(-10,1,7,{maximum:11});
  const first = refresh([a],[open]);
  const range = btc(first);
  assert.deepEqual([range.sizeEvidence,range.sizeRange,range.quantity,range.entry],["range",[4,9],6.5,100]);
  checkPositions(view(first),positionCoverage(view(first).positions));
  const shifted = refresh([a,b],[{...open,updatedAt:b.at}],first);
  assert.deepEqual(btc(shifted).sizeRange,[6,11]);
  const part = cycle(-10,3,8,{maximum:11});
  const resolved = refresh([a,b,c],[part],shifted);
  const p = btc(resolved);
  assert.deepEqual([p.sizeEvidence,p.sizeRange,p.quantity,p.entry,p.pnl,p.corrected],["realized",undefined,7,110,140,true]);
  const more = [a,b,c,fill(4,1,150)];
  const last = {...part,updatedAt:more[3].at};
  const next = refresh(more,[last],resolved);
  assert.deepEqual([btc(next).quantity,btc(next).entry,btc(next).pnl],[8,115,200]);
  assert.deepEqual(btc(refresh(more,[last],next)),btc(next));
  const orders = [a,b,c].map(t=>({...t,side:"long",realizedPnl:t.increase?undefined:-t.realizedPnl}));
  const long = view(refresh(orders,[{...part,side:"long"}])).positions[0];
  assert.deepEqual([long.quantity,long.entry,long.pnl],[7,110,-140]);
  assert.equal(btc(refresh([a,b,{...c,realizedPnl:6}],[part])).quantity,null);
  assert.equal(btc(refresh([a],[open],undefined,{total:801})).quantity,null);
  assert.equal(btc(refresh([a],[{...open,closedVolume:1}])).quantity,null);
});

test("cumulative entry is a labeled display proxy for old cycles with visible additions only", () => {
  const period = cycle(-10,1,1,{maximum:10,entry:120});
  const b = refresh([fill(1,5)],[period]);
  const p = btc(b);
  assert.deepEqual([p.sizeEvidence,p.entryEvidence,p.entry,p.pnl],["peak","average",120,300]);
  assert.equal(b.baseline.rows[0].size.entry,null);
  const bounded = btc(refresh([fill(1,2)],[{...period,closedVolume:5}]));
  assert.deepEqual([bounded.sizeRange,bounded.quantity,bounded.entryEvidence],[[7,10],8.5,"average"]);
  const traded = btc(refresh([fill(1,5),{...fill(2,-1,95),realizedPnl:15}],[cycle(-10,2,2,{maximum:10,entry:120})],b));
  assert.deepEqual([traded.entryEvidence,traded.entry,traded.quantity,traded.pnl],["realized",110,9,180]);
});
