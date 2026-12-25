import assert from "node:assert/strict";
import { accountCode, positionsFromOkx } from "../lib/okx.ts";

const row = {
  subPosId: "649582930998104064", uniqueCode: accountCode, ccy: "USDT", instId: "ETH-USDT-SWAP",
  subPos: "-4", posSide: "net", upl: "-0.12", margin: "", openAvgPx: "2029.13", markPx: "2027.31",
  openTime: "1701144639417", pnl: "0.35", pnlRatio: "0.05", closeAvgPx: "2001.2", closeTime: "1701145659000",
};
const payload = { code: "0", data: [row, row] };
const [current] = positionsFromOkx(payload, "current");
assert.equal(positionsFromOkx(payload, "current").length, 1);
assert.equal(current.id, row.subPosId);
assert.equal(current.side, "short");
assert.equal(current.quantity, 4);
assert.equal(current.margin, null);
assert.equal(current.pnl, -0.12);
assert.equal(current.closedAt, null);
const [history] = positionsFromOkx(payload, "history");
assert.equal(history.price, 2001.2);
assert.equal(history.pnl, 0.35);
assert.equal(history.closedAt, 1701145659000);
assert.deepEqual(positionsFromOkx({ code: "0", data: [] }, "current"), []);
assert.throws(() => positionsFromOkx({ code: "59269", data: [] }, "current"));
assert.throws(() => positionsFromOkx({ code: "0", data: [{ ...row, uniqueCode: "different" }] }, "current"));
console.log("OKX position checks passed");

const { profiles, channels, legacyPositionChannel } = await import('../lib/catalog.ts');
const { qwerPositions, qwerHistory, qwerPerformance, qwerActivity } = await import('../lib/qwer.ts');
const now = new Date().toISOString();
const ordinary = { symbol: 'BTCUSDT', side: 'LONG', quantity: '2', entryPrice: 90, markPrice: 100, leverage: 10 };
const native = { version: 1, portfolioId: '5075281354358777856', source: 'aoying-binance', currency:'USDT', nativePositionsComplete:true, positionsObservedAt:now, positions:[ordinary] };
const primary = profiles.find(account=>account.key==='aoying-binance');
const backup = qwerPositions({ lastBinanceAccountSnapshot:native }, primary);
assert.equal(backup.state, 'stale');
assert.equal(backup.snapshot.positions[0].pnl, 20);
assert.equal(backup.snapshot.positions[0].unit, 'BTC');
const funded = qwerPositions({ binanceAccount: { ...native, observedAt: now, accountMarginBalance: '125.5' } }, primary);
assert.deepEqual(funded.snapshot.account, { equity: 125.5, currency: "USDT" });
assert.equal(funded.snapshot.positions[0].margin, 20);
assert.equal(funded.snapshot.positions[0].marginEstimated, true);
assert.equal(qwerPositions({ binanceAccount: { ...native, observedAt: Date.now() - 600_000,
  accountMarginBalance: 50 } }, primary).snapshot.account, undefined);
const leader = profiles.find(account => account.key === 'btc_xingchen');
const monitored = extras => qwerPositions({ leaders: { btc_xingchen: { key:'btc_xingchen', observedAt:now,
  marginBalance:'100.25', positions:[{...ordinary, marginUsdt:12.5}], ...extras } } }, leader).snapshot;
assert.deepEqual(monitored().account, { equity: 100.25, currency: "USDT" });
assert.equal(monitored().positions[0].margin, 12.5);
assert.equal(monitored({ sourcePortfolioId: 'other' }).account, undefined);
assert.equal(monitored({ marginBalance: null, aumAmount: 5000 }).account, undefined);
assert.equal(monitored({ positions:[{...ordinary, unit:'张'}] }).positions[0].margin, null);
assert.throws(()=>qwerPositions({ binanceAccount:{...native, nativePositionsComplete:false} }, primary));
const archived = qwerHistory({ source:'liuyuan', records:[{ event_type:'CLOSE', event_id:'12', detected_at:Date.now(), position:ordinary }], nextCursor:'123456' }, 'liuyuan');
assert.equal(archived.snapshot.source, '监测平仓记录');
assert.equal(archived.snapshot.nextCursor, '123456');
assert.equal(archived.snapshot.positions[0].pnl, null);
assert.equal(qwerPerformance({leaders:{liuyuan:{status:'ok',rate:6.1,periodDays:30,updatedAt:now}}}, 'liuyuan').rate, .061);
assert.throws(() => qwerActivity({status:"ok",posts:[]},channels[0]), /Unexpected X channel/);
const { xPost } = await import("../lib/x-posts.ts");
const post = xPost(channels[0], "123456789", Date.parse(now), "行情观察。", [], false);
assert.equal(post.url, "https://x.com/thankUcrypto/status/123456789");
assert.equal(xPost(channels[0], "123456780", Date.parse(now), "QQ群二维码和邀请码", [], false), undefined);
console.log('qwer22 source and filtering checks passed');
const signal = qwerActivity({ status:'ok', channel:'sanma', observedAt:Date.now(), items:[
  { id:'signal1', at:Date.now(), author:'交易员', text:'BTC 合约笔记【转发来源 q w e r 2 3 . com，免费订阅】\n确认成交记录' },
] }, channels.find(channel=>channel.key==='sanma'));
assert.equal(signal.snapshot.items[0].preview, 'BTC 合约笔记 确认成交记录');

assert.deepEqual(channels.filter(channel => channel.kind !== 'signal').map(channel => channel.key), ['x', 'statements', 'mute', 'btc7875']);
assert.equal(channels.filter(channel => channel.kind === 'signal').length, 4);
const bulletinChannel = legacyPositionChannel;
function bulletin(text) {
  return qwerActivity({ status: 'ok', lastSyncAt: now, positions: [{ id: 'event', postedAt: now, text }] }, bulletinChannel).snapshot.items[0];
}
assert.deepEqual(bulletin('持仓数量：2\n1. 币种：BTCUSDT 永续 | 全仓 | 10x\n方向：做空 🟥\n保证金：8.22 USDT\n总保证金：88.10 USDT\n总浮动收益：-0.50 USDT').bulletin,
  { count: 2, margin: '88.10 USDT', pnl: '-0.50 USDT', holdings: [{ symbol: 'BTCUSDT', side: '做空' }] });
assert.deepEqual(bulletin('持仓数量：0').bulletin, { count: 0, margin: null, pnl: null, holdings: [] });
assert.equal(bulletin('仓位调整通知').bulletin, undefined);
assert.equal(bulletin('QQ群二维码'), undefined);
const paragraphs = xPost(channels[0], "123456789", Date.parse(now), "首段\n\n次段\nQQ群二维码", [], false);
assert.equal(paragraphs.preview, "首段\n\n次段");

const mediaBase = 'https://www.qwer22.com/api/ao-ying/';
const photoFile = 'a'.repeat(64) + '.jpg';
const readItems = (key, field, rows) => qwerActivity({
  status: 'ok', channel: key, lastSyncAt: now, [field]: rows,
}, key === 'position' ? legacyPositionChannel : channels.find(c => c.key === key)).snapshot.items;
const photoRow = { id: '42', postedAt: now, text: '', image: '/api/ao-ying/media?id=42' };
for (const [key, field] of [['statements', 'messages'], ['mute', 'muteMessages'], ['position', 'positions']]) {
  const [item] = readItems(key, field, [photoRow]);
  assert.deepEqual(item.images, [mediaBase + 'media?id=42']);
  assert.equal(item.preview, '');
  assert.equal(readItems(key, field, [{ ...photoRow, text: '扫码加群' }]).length, 0);
  assert.equal(readItems(key, field, [{ ...photoRow, image: 'https://unrelated.test/api/ao-ying/media?id=42' }]).length, 0);
}
const [withContext] = readItems('statements', 'messages', [{ ...photoRow, context: [
  { senderName: '甲', text: '先看成交量' }, { senderName: '乙', text: '扫码加群' },
] }]);
assert.deepEqual(withContext.context, [{ author: '甲', text: '先看成交量' }]);
const image = "https://pbs.twimg.com/media/abc.jpg";
const multi = xPost(channels[0], "123456789", Date.parse(now), "", [image, "https://unrelated.test/media/img.png", image.replace("abc", "xyz")], false);
assert.deepEqual(multi.images, [image, image.replace("abc", "xyz")]);
const [photoSignal, pending] = readItems('sanma', 'items', [
  { id:'a', at:now, text:'【转发来源 q w e r 2 3 . com，免费订阅】', media:[photoFile, photoFile, '../promo.jpg'], imageCount:2 },
  { id:'b', at:now, text:'', media:[], imageCount:1 },
]);
assert.deepEqual(photoSignal.images, [mediaBase + 'trader-signal-media/' + photoFile]);
assert.equal(photoSignal.preview, '');
assert.equal(photoSignal.pendingImages, 1);
assert.equal(pending.pendingImages, 1);
console.log('Activity photo, image-only, context and unavailable-media checks passed');

const { binanceChanges } = await import('../lib/position-changes.ts');
function report(id, size, side = '做空', count = size ? 1 : 0) {
  const body = size ? `1. 币种：BTCUSDT 永续 | 全仓\n方向：${side}\n持仓量：${size} BTC` : '当前无持仓';
  return { id, type: 'position', text: `熬鹰当前全部持仓\n持仓数量：${count}\n${body}\n更新时间：2025-01-01 10:00:0${id} UTC+8` };
}
const reports = [report(5, 0), report(4, 9), report(3, 10), report(2, 3), report(1, 0)];
const pageOf = (positions, offset = 0, positionHasMore = false) => binanceChanges({ status: 'ok', lastSyncAt: now, positions, positionHasMore }, offset).snapshot;
const timeline = pageOf(reports);
assert.deepEqual(timeline.changes.map(e => [e.kind, e.before, e.after]), [['close', 9, 0], ['reduce', 10, 9], ['add', 3, 10], ['open', 0, 3]]);
assert.equal(timeline.changes[0].at, Date.parse('2025-01-01T02:00:05Z'));
const first = pageOf(reports.slice(0, 3), 0, true);
assert.equal(first.nextCursor, 'snapshots:2');
assert.deepEqual([...first.changes,...pageOf(reports.slice(2), 2).changes],timeline.changes);
assert.equal(pageOf([report(2, 3), report(1, 3)]).changes.length, 0);
assert.equal(pageOf([report(2, 3), report(1, 3, '做多')]).changes.length, 2);
const broken = pageOf([report(3, 3), report(2, 0, '做多', 1), report(1, 0)]);
assert.equal(broken.incomplete, true);
assert.deepEqual(broken.changes, []);
assert.equal(pageOf([report(1, 3), report(2, 0)]).changes.length, 0);
console.log('Position change classification, completeness and overlapping pagination checks passed');

const { signalPage, reportsPage } = await import('../lib/position-changes.ts');
function trade(id, action, amounts) {
  return { id, type: 'position', text: `熬鹰交易信号\n📈 注意，${action}\n币种：BTCUSDT 永续\n方向：做空 🟥\n${amounts}\n更新时间：2025-01-01 10:00:00 UTC+8` };
}
const signals = signalPage(reportsPage({ status: 'ok', lastSyncAt: now, positionHasMore: true, positions: [
  report(5, 0), trade(4, '平仓', '平仓数量：5 BTC'), trade(3, '加仓（杠杆 5x -> 10x）', '原仓位：3 BTC\n现仓位：5 BTC'),
  trade(2, '新开仓', '持仓量：3 BTC'), trade(1, '持仓更新', '原仓位：3 BTC\n现仓位：3 BTC'),
] }), 200);
assert.equal(signals.snapshot.basis, 'signal');
assert.deepEqual(signals.snapshot.changes.map(c=>[c.kind,c.before,c.after]), [['close',5,0],['add',3,5],['open',0,3]]);
assert.equal(signals.snapshot.nextCursor, 'signals:205');
assert.equal(signals.snapshot.incomplete, true);
assert.equal(signalPage(reportsPage({status:'ok',lastSyncAt:now,positions:[trade(4,'加仓','原仓位：3 BTC\n现仓位：2 BTC')]}),0).snapshot.changes.length,0);

const { changeFeed } = await import('../lib/upstream.ts');
const originalFetch = globalThis.fetch;
const databaseUrl = process.env.DATABASE_URL;
delete process.env.DATABASE_URL;
try {
  globalThis.fetch = async input => new URL(input).hostname === "www.binance.com" ?
    Response.json({ code: "000000", data: { leadPortfolioId: primary.url.split("/").at(-1), portfolioType: "PRIVATE" } }) : Response.json({
    status: 'ok', lastSyncAt: now, positionHasMore: false,
    positions: [report(3, 3), report(2, 1), { id: 1, type: 'position', text: '熬鹰交易信号\n格式已变更' }],
  });
  const { snapshot } = await changeFeed(primary);
  assert.equal(snapshot.basis, 'snapshots');
  assert.equal(snapshot.incomplete, true);
  assert.deepEqual(snapshot.changes.map(change => change.kind), ['add']);
} finally {
  globalThis.fetch = originalFetch;
  if (databaseUrl !== undefined) process.env.DATABASE_URL = databaseUrl;
}

const { binanceArchivePage, closedSignalsPage, closedSignalsHistory } = await import('../lib/position-changes.ts');
const close = trade(42, '平仓', '平仓数量：5 BTC\n开仓均价：100 USDT\n标记价格：99 USDT\n已实现盈亏：-8.50 USDT (-2.5%)');
const settledPage = (positions, more = false) => closedSignalsPage(
  reportsPage({ status:'ok', lastSyncAt:now, positions, positionHasMore:more }), 100).snapshot;
const closed = settledPage([report(5, 0), trade(44,'减仓','原仓位：3 BTC\n现仓位：2 BTC'), close, close], true);
assert.equal(closed.positions.length, 1);
assert.equal(closed.nextCursor, 'signals:104');
assert.deepEqual(closed.positions[0], { id:'signal:42', instrument:'BTCUSDT', side:'short', quantity:5, unit:'BTC',
  entry:100, price:99, currency:'USDT', pnl:-8.5, roi:-.025, leverage:null, openedAt:null, closedAt:Date.parse('2025-01-01T02:00:00Z'), margin:null });
const missing = settledPage([trade(43,'平仓','平仓数量：3 BTC\n浮动盈亏：20 USDT')]);
assert.equal(missing.positions[0].pnl, null);
assert.equal(missing.positions[0].price, null);
assert.equal(missing.nextCursor, undefined);
assert.equal(settledPage([trade(43,'平仓','平仓数量：0 BTC')]).positions.length, 0);
assert.throws(() => settledPage([], true));
const sourcePage = (positions, positionHasMore) => reportsPage({status:'ok',lastSyncAt:now,positions,positionHasMore});
const leverage = trade(43, '持仓更新（杠杆 5x -> 10x）', '原仓位：3 BTC\n现仓位：3 BTC');
const imported = binanceArchivePage(sourcePage([report(5, 3), leverage, close], false), 0);
assert.deepEqual(imported.holdings[0].positions.map(row => row.quantity), [3]);
assert.deepEqual(imported.leverage.map(row => [row.id, row.before, row.after]), [['signal:43', 5, 10]]);
assert.deepEqual(imported.signals.changes.map(row => row.id), ['signal:42']);
assert.equal(imported.signals.incomplete, false);
const replay = [sourcePage([report(5,0)],true), sourcePage([close],true), sourcePage([close],false)];
const full = await closedSignalsHistory(0, async offset => replay[offset]);
assert.equal(full.snapshot.positions.length,1);
assert.equal(full.snapshot.nextCursor,undefined);
const partial = await closedSignalsHistory(1, async offset => {
  if (offset === 2) throw Error('temporarily offline');
  return replay[offset];
});
assert.equal(partial.state,'stale');
assert.equal(partial.snapshot.nextCursor,'signals:2');
assert.equal(partial.snapshot.positions.length,1);
await assert.rejects(closedSignalsHistory(0, async () => { throw Error('offline'); }));
console.log('Binance closed history, source fields, pagination and deduplication checks passed');

const { applyFeedPage, rememberFeed } = await import('../lib/feed-page.ts');
const packet = (ids, nextCursor) => ({ state: 'fresh', snapshot: { ids, nextCursor } });
const join = (old, page) => ({ ...page, ids: [...new Set([...page.ids, ...old.ids])] });
const loaded = applyFeedPage(packet([3, 2], 'older'), packet([1], 'oldest'), 'older', join);
const refreshed = applyFeedPage(loaded, packet([4, 3], 'older'), undefined, join);
assert.equal(refreshed.snapshot.nextCursor, 'oldest');
assert.deepEqual(refreshed.snapshot.ids, [4, 3, 1, 2]);
assert.deepEqual(applyFeedPage(refreshed, packet([], undefined), undefined, join), packet([], undefined));
assert.deepEqual(applyFeedPage(refreshed, packet([8], 'other'), undefined, (_, page) => page), packet([8], 'other'));
const neonPage = { state: 'fresh', snapshot: { ids: [7, 4], nextCursor: 'db:4', storage: 'neon' } };
assert.deepEqual(applyFeedPage(refreshed, neonPage, undefined, join), neonPage);
let feeds = new Map();
for (let i = 0; i < 20; i++) feeds = rememberFeed(feeds, String(i), packet([i]));
feeds = rememberFeed(feeds, '0', refreshed);
feeds = rememberFeed(feeds, '20', neonPage);
assert.equal(feeds.size, 20);
assert.equal(feeds.has('1'), false);
assert.equal(feeds.get('0'), refreshed);
console.log('Polling preserves paginated rows and cursors and resets on a complete or different source.');

const { profiles: siteProfiles, channels: siteChannels } = await import("../lib/catalog.ts");
const { siteUrl, exchangeRegistrationHref, migrationTarget, pageHref, resolveSection, hasChanges, hasHistory } = await import("../lib/site.ts");
const { feedKeys, positionFeed } = await import("../lib/upstream.ts");
const liuyuan = siteProfiles.find(profile => profile.key === "liuyuan");
assert.ok(hasHistory(liuyuan) && hasChanges(liuyuan));
assert.equal(feedKeys.position(liuyuan, 'current'), 'positions/liuyuan/current/leader');
assert.equal(feedKeys.position(liuyuan, 'history'), 'positions/liuyuan/history/leader');
assert.equal(feedKeys.change(liuyuan), 'changes/liuyuan/leader');
assert.equal(feedKeys.change(primary), 'changes/aoying-binance');
assert.throws(() => qwerPositions({leaders:{liuyuan:{key:'liuyuan_private', positions:[], observedAt:now}}}, liuyuan));
let showPositions = false;
const requested = new Set();
delete process.env.DATABASE_URL;
try {
  globalThis.fetch = async input => {
    const url = new URL(input);
    const endpoint = url.pathname.split('/').at(-1);
    requested.add(url.hostname + "/" + endpoint);
    if (url.hostname === 'www.binance.com') {
      if (endpoint === 'detail') return Response.json({code:'000000',data:{
        leadPortfolioId:'5108371059752839168',portfolioType:'PUBLIC',positionShow:showPositions }});
      if (endpoint === 'positions') return Response.json({code:'000000',data:[
        {symbol:'ETHUSDT',positionSide:'SHORT',positionAmount:'3'}]});
      if (endpoint === 'performance') return Response.json({code:'000000',data:{timeRange:'30D',roi:1}});
      if (endpoint.endsWith('-history')) return Response.json({code:'000000',data:{list:[]}});
    }
    if (url.hostname === 'www.qwer22.com' && endpoint === 'leader-positions')
      return Response.json({leaders:{liuyuan:{key:'liuyuan',positions:[ordinary],observedAt:now}}});
    if (url.hostname === 'www.qwer22.com' && endpoint === 'leader-history')
      return Response.json({source:url.searchParams.get('source'),records:[
        {event_type:'CLOSE',event_id:'12',detected_at:Date.now(),position:ordinary}],nextCursor:'123456'});
    throw Error("Unexpected endpoint " + url.hostname);
  };
  const monitored = await positionFeed(liuyuan, 'current');
  assert.equal(monitored.state, 'fresh');
  assert.equal(monitored.snapshot.source, '公开监测快照');
  assert.equal(monitored.snapshot.positions[0].quantity, 2);
  assert.ok(!requested.has('www.binance.com/positions'));
  assert.ok(requested.has('www.binance.com/order-history'));
  const past = await positionFeed(liuyuan, 'history');
  assert.equal(past.snapshot.source, '监测平仓记录');
  assert.equal(past.snapshot.nextCursor, 'qwer:123456');
  showPositions = true;
  requested.clear();
  const official = await positionFeed(liuyuan, 'current');
  assert.equal(official.snapshot.source, '币安公开组合');
  assert.equal(official.snapshot.positions[0].quantity, 3);
  assert.ok([...requested].every(key => key.startsWith('www.binance.com/')));
} finally {
  globalThis.fetch = originalFetch;
  if (databaseUrl !== undefined) process.env.DATABASE_URL = databaseUrl;
}
console.log("Liuyuan public portfolio, monitoring fallback and isolated archive checked.");

const shuangfantian = siteProfiles.find(profile => profile.key === "shuangfantian");
const shuangfantianId = "5170016259600335617";
assert.ok(shuangfantian.url.endsWith("/" + shuangfantianId) && hasHistory(shuangfantian));
const { GET: readPositionsApi } = await import("../app/api/positions/route.ts");
const readOfficialPage = (feed, cursor) => readPositionsApi(new Request(
  "https://example.test/api/positions?" + new URLSearchParams({ account: shuangfantian.key, feed, ...(cursor && { cursor }) }),
));
const closedAt = Date.now() - 60_000;
const officialCloses = Array.from({ length: 201 }, (_, index) => ({
  positionId: String(1185573973563691008n + BigInt(index)), symbol: "SOXLUSDT", side: "Short",
  status: index ? "All Closed" : "Partially Closed", opened: index ? closedAt - 60_000 : closedAt + 1, closed: index ? closedAt : null,
  closedVolume: "166.43", avgCost: "34.25", avgClosePrice: "33.30", leverage: "5", closingPnl: "157.56", roi: "0.1382",
}));
const officialRequests = [];
let missingHistoryPage = false;
delete process.env.DATABASE_URL;
try {
  globalThis.fetch = async (input, options) => {
    const url = new URL(input);
    const endpoint = url.pathname.split("/").at(-1);
    officialRequests.push([url.hostname, endpoint]);
    assert.equal(url.hostname, "www.binance.com");
    const packet = data => Response.json({ code: "000000", data });
    if (endpoint === "detail") {
      assert.equal(url.searchParams.get("portfolioId"), shuangfantianId);
      return packet({ leadPortfolioId: shuangfantianId, portfolioType: "PUBLIC", positionShow: false });
    }
    if (endpoint === "performance") return packet({ timeRange: "30D", roi: 1, winOrders: 75, totalOrder: 101 });
    if (endpoint === "premiumIndex") return Response.json([]);
    const { portfolioId, pageSize, pageNumber } = JSON.parse(options.body);
    assert.equal(portfolioId, shuangfantianId);
    if (endpoint === "order-history") return packet({ total: 1, list: [{ symbol: "SOXLUSDT", side: "BUY", positionSide: "SHORT",
      executedQty: "166.43", orderUpdateTime: closedAt, avgPrice: "33.30" }] });
    assert.equal(endpoint, "position-history");
    if (missingHistoryPage && pageSize === 200 && pageNumber === 2) return new Response(null, { status: 503 });
    return packet({ total: officialCloses.length, list: officialCloses.slice((pageNumber - 1) * pageSize, pageNumber * pageSize) });
  };
  const current = (await positionFeed(shuangfantian, "current")).snapshot;
  assert.equal(current.source, "币安成交推算");
  assert.equal(current.positions.length, 1);
  assert.equal(current.positions[0].instrument, "SOXLUSDT");
  assert.equal(current.positions[0].quantity, null);
  assert.equal(current.closed30d.total, 200);
  assert.equal(current.closed30d.wins, 200);
  assert.deepEqual(current.performance.winOrders, { wins: 75, total: 101 });
  const { snapshot } = await positionFeed(shuangfantian, "history");
  assert.equal(snapshot.source, "币安仓位历史");
  assert.equal(snapshot.nextCursor, "binance:2");
  assert.equal(snapshot.positions.length, 99);
  assert.deepEqual(snapshot.positions[0], {
    id: officialCloses[1].positionId, instrument: "SOXLUSDT", side: "short", unit: "SOXL", currency: "USDT",
    quantity: 166.43, entry: 34.25, price: 33.3, leverage: 5, pnl: 157.56, roi: .1382, margin: null,
    openedAt: closedAt - 60_000, closedAt,
  });
  const older = await readOfficialPage("history", snapshot.nextCursor);
  assert.equal(older.status, 200);
  const olderSnapshot = (await older.json()).snapshot;
  assert.equal(olderSnapshot.positions.length, 100);
  assert.equal(olderSnapshot.nextCursor, "binance:3");
  const oldest = (await (await readOfficialPage("history", olderSnapshot.nextCursor)).json()).snapshot;
  assert.deepEqual(oldest.positions.map(row => row.id), [officialCloses.at(-1).positionId]);
  assert.equal(oldest.nextCursor, undefined);
  assert.equal((await readOfficialPage("history", "binance:0")).status, 400);
  const changes = await readOfficialPage("changes");
  assert.equal(changes.status, 200);
  assert.equal((await changes.json()).snapshot.trades[0].instrument, "SOXLUSDT");
  missingHistoryPage = true;
  const partial = (await positionFeed(shuangfantian, "current")).snapshot;
  assert.equal(partial.source, "币安成交推算");
  assert.equal(partial.closed30d, undefined);
  assert.ok(officialRequests.every(([host, endpoint]) => host === "www.binance.com" && endpoint !== "positions"));
} finally {
  globalThis.fetch = originalFetch;
  if (databaseUrl !== undefined) process.env.DATABASE_URL = databaseUrl;
}
console.log("Shuangfantian public closes, orders, reconstructed positions and 30-day win counts checked.");

assert.deepEqual(siteProfiles.map(p => p.key), ["aoying-okx", "aoying-binance", "btc_xingchen", "liuyuan", "chaodi_jiedao", "shuangfantian", "sky"]);
for (const profile of siteProfiles) {
  const url = new URL(pageHref("history", profile.key), "https://example.com");
  assert.equal(url.searchParams.get("account") ?? "aoying-binance", profile.key);
  assert.equal(resolveSection(url.pathname.split("/").filter(Boolean)).view, "history");
}
for (const channel of siteChannels) {
  const url = pageHref("activity", undefined, channel.key);
  assert.equal(resolveSection(url.split("/").filter(Boolean)).channel.key, channel.key);
}
assert.equal(pageHref("activity", undefined, "x"), "/activity");
const { siteOrigin, publicTelegramUrl, siteName, siteNameEn } = await import("../lib/site-config.ts");
const { english } = await import("../lib/english.ts");
assert.equal(english[siteName], siteNameEn);
assert.equal(siteOrigin("https://example.org/"), "https://example.org");
for (const value of ["javascript:alert(1)", "http://example.org", "https://user@example.org", "https://example.org/path", "https://example.org/?token=x", "https://example.org/#fragment"]) {
  assert.throws(() => siteOrigin(value));
}
assert.equal(publicTelegramUrl("https://t.me/example_bot"), "https://t.me/example_bot");
assert.equal(publicTelegramUrl("https://t.me/example_bot?token=x"), "");
assert.equal(publicTelegramUrl(""), "");
assert.equal(migrationTarget("aoying-position-watch.vercel.app"), siteUrl);
assert.equal(migrationTarget("preview.vercel.app."), siteUrl);
for (const host of [new URL(siteUrl).hostname, "localhost", "notvercel.app", "preview.vercel.app.example.org"]) {
  assert.equal(migrationTarget(host), null);
}
assert.equal(resolveSection(["activity", "unknown"]), null);
assert.equal(resolveSection(["history", "extra"]), null);
assert.equal(resolveSection(["activity", "mute", "extra"]), null);
assert.equal(hasHistory({ ...primary, key: "unarchived" }), false);
assert.equal(exchangeRegistrationHref("okx", "XZZ7533Z"), "https://www.okx.com/join/XZZ7533Z");
assert.equal(exchangeRegistrationHref("binance", "48781663"), "https://accounts.binance.com/en/register?ref=48781663");
assert.equal(exchangeRegistrationHref("okx", "../register"), undefined);
assert.equal(exchangeRegistrationHref("binance"), undefined);
const { buildExchangeTradeUrl } = await import("../lib/exchange-contracts.ts");
for (const symbol of ["ANT", "BTC", "ethusdt", "1000PEPEUSDT", "BTCUSDC"]) {
  const pair = /USD[TC]$/i.test(symbol) ? symbol.toUpperCase() : symbol + "USDT";
  assert.equal(buildExchangeTradeUrl("binance", symbol, "48781663"), `https://www.binance.com/en/futures/${pair}?ref=48781663`);
}
for (const symbol of ["ETH", "ethusdt", "ETH-USDT-SWAP"]) {
  assert.equal(buildExchangeTradeUrl("okx", symbol, "XZZ7533Z"), "https://www.okx.com/trade-swap/eth-usdt-swap?channelid=XZZ7533Z");
}
assert.equal(buildExchangeTradeUrl("okx", "BTC-USD-SWAP", "demo"), "https://www.okx.com/trade-swap/btc-usd-swap?channelid=demo");
for (const exchange of ["okx", "binance"]) {
  for (const symbol of ["CL", "CLUSDT", "SKHYNIXUSDT", "NVDA-USDT-SWAP", "UNKNOWN", "", "BTC?ref=other", "../ETH"]) {
    assert.equal(buildExchangeTradeUrl(exchange, symbol, "demo"), exchangeRegistrationHref(exchange, "demo"));
  }
  assert.equal(buildExchangeTradeUrl(exchange, "BTC", "bad&ref=other"), undefined);
}
assert.equal(buildExchangeTradeUrl("okx", "ANT", "demo"), exchangeRegistrationHref("okx", "demo"));
assert.equal(buildExchangeTradeUrl("okx", "ETHUSDC", "demo"), exchangeRegistrationHref("okx", "demo"));
assert.equal(buildExchangeTradeUrl("other", "BTC", "demo"), undefined);
console.log("Canonical account URLs, activity links and invalid routes checked.");

const { findTopic, topicPath, topicProfiles, topics, matchesTopic } = await import("../lib/topics.ts");
assert.equal(new Set(topics.map(topicPath)).size, topics.length);
for (const topic of topics) assert.equal(findTopic(topicPath(topic).slice(1).split("/")), topic);
const btcTopic = findTopic(["watch", "btc"]);
assert.ok(["BTCUSDT", "BTC-USDT-SWAP", "BTCUSDC"].every(instrument => matchesTopic(btcTopic, { instrument, side: null })));
assert.equal(matchesTopic(btcTopic, { instrument: "WBTCUSDT", side: "long" }), false);
assert.equal(matchesTopic(findTopic(["strategy", "short"]), { instrument: "ETHUSDT", side: null }), false);
assert.deepEqual(topicProfiles(findTopic(["trader", "aoying"])).map(p => p.key).sort(), ["aoying-binance", "aoying-okx"]);
assert.equal(findTopic(["watch", "btc", "extra"]), undefined);
assert.equal(findTopic(["trader", "unknown"]), undefined);
console.log("Topic paths, exact asset matching, direction and account groups checked.");

const { summarizeTraderStats, traderStatsDays, binanceSignalSource } = await import("../lib/trader-stats.ts");
const statsTo = Date.parse("2026-12-11T04:00:00Z");
const day = 86_400_000;
const statsFrom = statsTo - traderStatsDays * day;
const statSignal = (id, kind, dayOffset, before, after, accountKey = "aoying-binance") => ({
  accountKey, source: binanceSignalSource, closed: null,
  change: { id, kind, at: statsFrom + dayOffset * day, instrument: "BTCUSDT", side: "long", unit: "BTC", before, after },
});
const statClose = (dayOffset, values) => ({
  accountKey: "aoying-okx", source: "OKX 公开接口", change: null,
  closed: { ...history, closedAt: statsFrom + dayOffset * day, openedAt: null, leverage: null, ...values },
});
const signalClose = statSignal("close", "close", 3, 1, 0);
signalClose.closed = { ...history, id: "close", instrument: "BTCUSDT", side: "long",
  closedAt: signalClose.change.at, openedAt: null, leverage: 8 };
const latest = { source: "币安公开组合", updatedAt: new Date(statsTo).toISOString(), positions: [
  { ...current, instrument: "BTC-USDT-SWAP", side: "long", leverage: 10 },
  { ...current, instrument: "NVDAUSDT", side: null, leverage: Infinity },
  { ...current, instrument: "SOLUSDT", quantity: 0, leverage: 99 },
] };
const traderStats = summarizeTraderStats([latest, { ...latest, updatedAt: new Date(statsFrom - 1).toISOString() }], [
  statSignal("open", "open", -2, 0, 2),
  statClose(-1, { instrument: "SOLUSDT", leverage: 99 }),
  statSignal("reduce", "reduce", 1, 2, 1),
  statClose(2, { pnl: 2, openedAt: statsFrom + day, leverage: 5 }),
  signalClose,
  statClose(4, { pnl: 0, side: null, openedAt: statsFrom + 5 * day, leverage: 0 }),
  statClose(traderStatsDays + 1, { leverage: 99 }),
], statsFrom, statsTo);
assert.deepEqual(traderStats, {
  from: statsFrom, to: statsTo, current: 2, closed: 3,
  settled: { "aoying-okx": { wins: 1, total: 2 } }, assets: [["ETH", 2], ["BTC", 1]], assetSamples: 3, long: 2, short: 1,
  medianMs: 3 * day, durationSamples: 2, leverage: { low: 5, high: 10, samples: 3 },
});
for (const opening of [statSignal("other", "open", 0, 0, 1, "other-account"), statSignal("gap", "open", 0, 0, 2)]) {
  assert.equal(summarizeTraderStats([], [opening, signalClose], statsFrom, statsTo).medianMs, null);
}
assert.equal(summarizeTraderStats([], [], statsFrom, statsTo).leverage, null);
console.log("Trader sample window, source-matched durations, asset counts, direction and leverage verified.");

const { dashboardMetadata, historyHref, historyTab, reportHref } = await import("../lib/site.ts");
assert.equal(reportHref("liuyuan", "BTC-USDT-SWAP", "history"), "/trader/liuyuan?tab=closed&symbol=BTC-USDT-SWAP#positions-title");
assert.equal(reportHref("aoying-binance", "NVDAUSDT", "changes"), "/trader/aoying?tab=changes&symbol=NVDAUSDT#changes");
assert.equal(reportHref("liuyuan", "SOLUSDT", "changes"), "/trader/liuyuan?tab=changes&symbol=SOLUSDT#changes");
assert.equal(reportHref("liuyuan", "SOLUSDT", "current"), "/trader/liuyuan?symbol=SOLUSDT#positions-title");
for (const profile of siteProfiles) {
  const fallback = hasHistory(profile) ? "closed" : "changes";
  assert.equal(historyTab(profile), fallback);
  assert.equal(historyTab(profile, "invalid"), fallback);
  assert.equal(historyTab(profile, ["trades", "changes"]), fallback);
  assert.equal(historyHref(profile.key, "closed"), pageHref("history", profile.key));
  for (const tab of ["changes", "trades"]) {
    const url = new URL(historyHref(profile.key, tab, "BTC-USDT-SWAP"), "https://example.com");
    assert.equal(historyTab(profile, url.searchParams.get("tab")), tab);
    assert.equal(url.searchParams.get("account") ?? "aoying-binance", profile.key);
    assert.equal(url.searchParams.get("symbol"), "BTC-USDT-SWAP");
  }
  const metadata = dashboardMetadata("history", profile, siteChannels[0]);
  assert.match(metadata.title, /交易历史/);
  assert.equal(new URL(metadata.canonical).pathname, "/history");
}

const { binanceVisibility, binancePositions, binancePerformance } = await import("../lib/binance.ts");
const publicBody = data => ({ code: "000000", data });
const publicProfile = { leadPortfolioId: "123", portfolioType: "PUBLIC", positionShow: true };
const portfolio = { ...publicProfile, marginBalance: "102.50", initInvestAsset: "USDT", aumAmount: "10000" };
assert.deepEqual(binanceVisibility(publicBody(portfolio), "123").account, { equity: 102.5, currency: "USDT" });
assert.equal(binanceVisibility(publicBody({ ...portfolio, portfolioType: "PRIVATE" }), "123").account, undefined);
assert.equal(binanceVisibility(publicBody(publicProfile), "123").positions, true);
assert.equal(binanceVisibility(publicBody({ ...publicProfile, positionShow: false }), "123").positions, false);
assert.equal(binanceVisibility(publicBody({ ...publicProfile, portfolioType: "PRIVATE" }), "123").positions, false);
assert.throws(() => binanceVisibility(publicBody(publicProfile), "456"));
const direct = binancePositions(publicBody([{ positionAmount: "0" }, { positionAmount: "-2", symbol: "BTCUSDT", positionSide: "BOTH",
  entryPrice: "100", markPrice: "90", unrealizedProfit: "20", collateral: "USDT", leverage: 10 }]), now);
assert.equal(direct.snapshot.positions.length, 1);
assert.equal(direct.snapshot.positions[0].margin, 18);
assert.equal(direct.snapshot.positions[0].marginEstimated, true);
const reported = binancePositions(publicBody([{ positionAmount: "-2", symbol: "BTCUSDT", positionSide: "SHORT",
  positionInitialMargin: "21.05", markPrice: "90", leverage: 10 }]), now);
assert.equal(reported.snapshot.positions[0].margin, 21.05);
assert.equal(reported.snapshot.positions[0].marginEstimated, undefined);
assert.deepEqual([direct.snapshot.positions[0].side, direct.snapshot.positions[0].quantity, direct.snapshot.positions[0].pnl], ["short", 2, 20]);
assert.throws(() => binancePositions(publicBody([{ positionAmount: null }]), now));
assert.throws(() => binancePositions({code: "error", data: []}, now));
assert.equal(binancePerformance(publicBody({ timeRange: "30D", roi: -7.5 }), now).rate, -0.075);
assert.throws(() => binancePerformance(publicBody({ timeRange: "7D", roi: 3 }), now));
console.log("Binance visibility, portfolio identity, zero contracts and ROI units verified.");
