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
assert.throws(()=>qwerPositions({ binanceAccount:{...native, nativePositionsComplete:false} }, primary));
const archived = qwerHistory({ source:'liuyuan', records:[{ event_type:'CLOSE', event_id:'12', detected_at:Date.now(), position:ordinary }], nextCursor:'123456' }, 'liuyuan');
assert.equal(archived.snapshot.source, '监测平仓记录');
assert.equal(archived.snapshot.nextCursor, '123456');
assert.equal(archived.snapshot.positions[0].pnl, null);
assert.equal(qwerPerformance({leaders:{liuyuan:{status:'ok',rate:6.1,periodDays:30,updatedAt:now}}}, 'liuyuan').rate, .061);
const x = qwerActivity({ status:'delayed', lastSyncAt:now, posts:[
  { id:'1', postedAt:now, url:'https://x.com/thankUcrypto/status/123456789', text:'行情观察。' },
  { id:'2', postedAt:now, url:'https://x.com/thankUcrypto/status/123456788', text:'QQ群二维码和邀请码' },
  { id:'3', postedAt:now, url:'https://unrelated.test/status/123456788', text:'另一条信息' },
] }, channels[0]);
assert.equal(x.state, 'stale');
assert.equal(x.snapshot.items.length, 1);
assert.equal(x.snapshot.items[0].url, 'https://x.com/thankUcrypto/status/123456789');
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
const paragraphs = qwerActivity({ status: 'ok', lastSyncAt: now, posts: [
  { postedAt: now, url: 'https://x.com/thankUcrypto/status/123456789', text: '首段\n\n次段\nQQ群二维码' }
] }, channels[0]);
assert.equal(paragraphs.snapshot.items[0].preview, '首段\n\n次段');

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
const xUrl = 'https://x.com/thankUcrypto/status/123456789';
const xPath = '/api/ao-ying/x-media?postId=123456789&index=';
const [multi] = readItems('x', 'posts', [{ postedAt: now, url: xUrl, media: [
  { url: xPath + '0' }, { url: 'invalid', previewUrl: xPath + '1' }, { url: xPath + '0' },
  { url: '/api/ao-ying/x-media?postId=222222222&index=0' }, { url: 'https://unrelated.test' + xPath + '2' },
] }]);
assert.deepEqual(multi.images, [0, 1].map(i => mediaBase + 'x-media?postId=123456789&index=' + i));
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

const { applyFeedPage } = await import('../lib/feed-page.ts');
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
console.log('Polling preserves paginated rows and cursors and resets on a complete or different source.');

const { profiles: siteProfiles, channels: siteChannels, liuyuanChannelUrl, liuyuanSource } = await import("../lib/catalog.ts");
const { pageHref, resolveSection, hasChanges, hasHistory } = await import("../lib/site.ts");
const { feedKeys, positionFeed } = await import("../lib/upstream.ts");
const { liuyuanEventPage, liuyuanPositions } = await import("../lib/liuyuan-telegram.ts");
const liuyuan = siteProfiles.find(profile => profile.key === "liuyuan");
const tgPost = (id, lines, postedAt = '2025-01-01T02:01:00+00:00') => '<div data-post="liuyuan777/' + id + '"><div class="tgme_widget_message_text js-message_text">' +
  '<b>【鎏渊（公域）币安实盘】</b><br/><br/>' + lines.join("<br/>") +
  '</div><time datetime="' + postedAt + '"></time></div>';
const tgSnapshot = [
  'ETHUSDT · 空', '【持仓量】 1,200 ETH · 【持仓均价】 1,532.13 USDT',
  '【浮动收益】 +23,788.05 USDT（99.81%）', '【实际杠杆】 44x · 【强平价格】 暂无数据',
];
const tgTime = "2025/01/01 10:00:00（北京时间）";
const telegramPage = '<a data-before="20"></a>' + tgPost(20, [
  '🔴 平仓 · SNDKUSDT 永续 · 平多', '【平仓量】 12,000.31 SNDK · 已全部平仓', '【本次平仓均价】 89.00 USDT',
  '【平仓前持仓均价】 87.29 USDT', '【本次已实现盈亏】 +20,507.43 USDT', tgTime,
]) + tgPost(21, ['🟢 开仓 · ETHUSDT 永续 · 做空', '【开仓量】 1,100 ETH', tgTime]) +
  tgPost(22, ['📈 加仓 · ETHUSDT 永续 · 做空', '【原仓位】 1,100 ETH → 【现仓位】 1,200 ETH', tgTime,
    '【持仓快照】 2025/01/01 10:00:10（北京时间）', '当前持仓 · 1 个', ...tgSnapshot]);
const incompletePost = tgPost(23, ['📉 减仓 · ETHUSDT 永续 · 做空', '【原仓位】 1,200 ETH', tgTime, '当前持仓 · 2 个', ...tgSnapshot]);
const tgPlaceholder = id => `<div class="tgme_widget_message text_not_supported_wrap" data-post="liuyuan777/${id}">` +
  '<div class="message_media_not_supported_wrap">Please open Telegram to view this post</div><time datetime="2025-01-01T02:08:00+00:00"></time></div>';
const canonicalPost = (id, lines) => `<meta property="og:description" content="【鎏渊（公域）币安实盘】&#10;&#10;${lines.join('&#10;')}">` +
  `<script data-telegram-post="liuyuan777/${id}"></script>`;
delete process.env.DATABASE_URL;
try {
  let preview = telegramPage + incompletePost;
  const canonical = new Map();
  globalThis.fetch = async (requested, options) => {
    const url = new URL(requested);
    if (url.hostname === "www.binance.com") return Response.json({ code: "000000", data: {
      leadPortfolioId: liuyuan.url.split("/").at(-1), portfolioType: "PRIVATE" } });
    assert.equal(options.cache, "no-store");
    if (canonical.has(url.pathname)) {
      assert.equal(url.origin, 'https://t.me');
      return new Response(canonical.get(url.pathname), { headers: { "content-type": "text/html" } });
    }
    assert.equal(url.origin + url.pathname, liuyuanChannelUrl);
    if (preview === null) return new Response(null, { status: 503 });
    const before = url.searchParams.get("before");
    const page = before === "20" ? tgPost(19, [
      '📉 减仓 · BTCUSDT 永续 · 做空', '【原仓位】 35 BTC → 【现仓位】 25 BTC', tgTime,
    ]) : preview;
    return new Response(page, { headers: { "content-type": "text/html" } });
  };
  const current = await positionFeed(liuyuan, 'current');
  assert.equal(current.state, 'stale');
  assert.equal(current.snapshot.source, liuyuanSource);
  assert.equal(current.snapshot.updatedAt, '2025-01-01T02:00:10.000Z');
  assert.deepEqual(current.snapshot.positions.map(row => [row.instrument, row.side, row.quantity, row.entry, row.price, row.leverage]),
    [['ETHUSDT', 'short', 1200, 1532.13, null, 44]]);
  assert.equal(current.snapshot.performance, undefined);
  assert.equal(feedKeys.position(liuyuan, 'current'), 'positions/liuyuan/current/telegram');
  assert.ok(hasHistory(liuyuan) && hasChanges(liuyuan));
  const telegram = await liuyuanEventPage();
  const closes = telegram.events.flatMap(event => event.close ? [event.close] : []);
  assert.deepEqual(closes.map(row => [row.quantity, row.price, row.pnl, row.closedAt]),
    [[12000.31, 89, 20507.43, Date.parse('2025-01-01T02:00:00Z')]]);
  assert.deepEqual(telegram.events.map(({ change }) => [change.kind, change.before, change.after]),
    [['add', 1100, 1200], ['open', 0, 1100], ['close', 12000.31, 0]]);
  assert.deepEqual(telegram.unparsed, [23]);
  assert.equal(telegram.nextCursor, 'tg:20');
  const older = await liuyuanEventPage(telegram.nextCursor);
  assert.deepEqual(older.events.map(({ change }) => [change.kind, change.before, change.after]), [['reduce', 35, 25]]);
  assert.equal(older.nextCursor, undefined);

  canonical.set('/liuyuan777/23', canonicalPost(23, ['📈 加仓 · MINIMAXUSDT · 成交笔数待确认', '【方向】 做多 🟩',
    '【原仓位】 85.26 MINIMAX', '【现仓位】 5,000 MINIMAX', tgTime, '当前持仓 · 1 个',
    'MINIMAXUSDT · 多', '【持仓量】 5,000 MINIMAX · 【持仓均价】 28.00 USDT', '【账户保证金】 751…']));
  canonical.set('/liuyuan777/24', canonicalPost(23, ['当前持仓 · 0 个']));
  canonical.set('/liuyuan777/25', canonicalPost(25, ['当前持仓 · 2 个', ...tgSnapshot]));
  preview = telegramPage + tgPlaceholder(23) + tgPlaceholder(24) + tgPlaceholder(25);
  const recovered = await positionFeed(liuyuan, 'current');
  assert.equal(recovered.state, 'stale');
  assert.equal(recovered.snapshot.telegramPostId, '23');
  assert.equal(recovered.snapshot.updatedAt, '2025-01-01T02:08:00.000Z');
  assert.deepEqual(recovered.snapshot.positions.map(row => [row.instrument, row.side, row.quantity, row.entry]),
    [['MINIMAXUSDT', 'long', 5000, 28]]);
  const recoveredEvents = await liuyuanEventPage();
  assert.deepEqual(recoveredEvents.events[0].change, { id: 'tg:23', kind: 'add', instrument: 'MINIMAXUSDT',
    side: 'long', before: 85.26, after: 5000, unit: 'MINIMAX', at: Date.parse('2025-01-01T02:00:00Z') });
  assert.deepEqual(recoveredEvents.unparsed, [24]);
  assert.ok(recoveredEvents.resolved.includes(23));
  preview = telegramPage + tgPlaceholder(23);
  assert.equal((await positionFeed(liuyuan, 'current')).state, 'quiet');

  canonical.set('/liuyuan777/27', '<meta property="og:description" content="手续费折扣推广">' +
    '<script data-telegram-post="liuyuan777/27"></script>');
  canonical.set('/liuyuan777/28', canonicalPost(28, ['【持仓数量】 1', 'ZECUSDT · 空', '【持仓量】…']));
  preview = telegramPage + tgPlaceholder(27) + tgPlaceholder(28);
  const afterPromo = await liuyuanEventPage();
  assert.deepEqual(afterPromo.unparsed, []);
  assert.ok(afterPromo.resolved.includes(27));
  assert.equal((await liuyuanPositions()).state, 'stale');
  const confirmed = { ...recovered.snapshot, telegramPostId: '28' };
  assert.deepEqual(await liuyuanPositions(confirmed), { state: 'quiet', snapshot: confirmed });
  canonical.set('/liuyuan777/29', canonicalPost(29, ['【持仓数量】 1', 'ZECUSDT · 空', '【持仓量】…']));
  preview += tgPlaceholder(29);
  assert.deepEqual(await liuyuanPositions(confirmed), { state: 'stale', snapshot: confirmed });

  preview = telegramPage + tgPost(24, ['频道公告']);
  assert.deepEqual(await positionFeed(liuyuan, 'current'), { ...current, state: 'quiet' });
  const postedAt = new Date().toISOString();
  preview += tgPost(25, ['当前持仓 · 0 个'], postedAt);
  const latest = await positionFeed(liuyuan, 'current');
  assert.equal(latest.state, 'fresh');
  assert.equal(latest.snapshot.updatedAt, postedAt);
  assert.deepEqual(latest.snapshot.positions, []);
  preview = null;
  assert.deepEqual(await positionFeed(liuyuan, 'current'), { state: 'unavailable', snapshot: null });
} finally {
  globalThis.fetch = originalFetch;
  if (databaseUrl !== undefined) process.env.DATABASE_URL = databaseUrl;
}
console.log("Liuyuan Telegram holdings, sync states, signals, history and pagination checked.");

assert.deepEqual(siteProfiles.map(p => p.key), ["aoying-okx", "aoying-binance", "btc_xingchen", "liuyuan", "chaodi_jiedao"]);
for (const profile of siteProfiles) {
  for (const view of ["overview", "history"]) {
    const url = new URL(pageHref(view, profile.key), "https://example.com");
    assert.equal(url.searchParams.get("account") ?? "aoying-binance", profile.key);
    assert.equal(resolveSection(url.pathname.split("/").filter(Boolean)).view, view);
  }
}
for (const channel of siteChannels) {
  const url = pageHref("activity", undefined, channel.key);
  assert.equal(resolveSection(url.split("/").filter(Boolean)).channel.key, channel.key);
}
assert.equal(pageHref("activity", undefined, "x"), "/activity");
assert.equal(resolveSection(["activity", "unknown"]), null);
assert.equal(resolveSection(["history", "extra"]), null);
assert.equal(resolveSection(["activity", "mute", "extra"]), null);
assert.equal(hasHistory({ ...primary, key: "unarchived" }), false);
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
  statClose(2, { openedAt: statsFrom + day, leverage: 5 }),
  signalClose,
  statClose(4, { side: null, openedAt: statsFrom + 5 * day, leverage: 0 }),
  statClose(traderStatsDays + 1, { leverage: 99 }),
], statsFrom, statsTo);
assert.deepEqual(traderStats, {
  from: statsFrom, to: statsTo, current: 2, closed: 3,
  assets: [["BTC", 2], ["ETH", 2], ["NVDA", 1]], assetSamples: 5, long: 2, short: 1,
  medianMs: 3 * day, durationSamples: 2, leverage: { low: 5, high: 10, samples: 3 },
});
for (const opening of [statSignal("other", "open", 0, 0, 1, "other-account"), statSignal("gap", "open", 0, 0, 2)]) {
  assert.equal(summarizeTraderStats([], [opening, signalClose], statsFrom, statsTo).medianMs, null);
}
assert.equal(summarizeTraderStats([], [], statsFrom, statsTo).leverage, null);
console.log("Trader sample window, source-matched durations, asset counts, direction and leverage verified.");

const { reportHref } = await import("../lib/site.ts");
assert.equal(reportHref("liuyuan", "BTC-USDT-SWAP", "history"), "/history?account=liuyuan&symbol=BTC-USDT-SWAP#positions-title");
assert.equal(reportHref("aoying-binance", "NVDAUSDT", "changes"), "/?symbol=NVDAUSDT#changes");

const { binanceVisibility, binancePositions, binancePerformance } = await import("../lib/binance.ts");
const publicBody = data => ({ code: "000000", data });
const publicProfile = { leadPortfolioId: "123", portfolioType: "PUBLIC", positionShow: true };
assert.equal(binanceVisibility(publicBody(publicProfile), "123").positions, true);
assert.equal(binanceVisibility(publicBody({ ...publicProfile, positionShow: false }), "123").positions, false);
assert.equal(binanceVisibility(publicBody({ ...publicProfile, portfolioType: "PRIVATE" }), "123").positions, false);
assert.throws(() => binanceVisibility(publicBody(publicProfile), "456"));
const direct = binancePositions(publicBody([{ positionAmount: "0" }, { positionAmount: "-2", symbol: "BTCUSDT", positionSide: "BOTH",
  entryPrice: "100", markPrice: "90", unrealizedProfit: "20", collateral: "USDT", leverage: 10 }]), now);
assert.equal(direct.snapshot.positions.length, 1);
assert.deepEqual([direct.snapshot.positions[0].side, direct.snapshot.positions[0].quantity, direct.snapshot.positions[0].pnl], ["short", 2, 20]);
assert.throws(() => binancePositions(publicBody([{ positionAmount: null }]), now));
assert.throws(() => binancePositions({code: "error", data: []}, now));
assert.equal(binancePerformance(publicBody({ timeRange: "30D", roi: -7.5 }), now).rate, -0.075);
assert.throws(() => binancePerformance(publicBody({ timeRange: "7D", roi: 3 }), now));
console.log("Binance visibility, portfolio identity, zero contracts and ROI units verified.");
