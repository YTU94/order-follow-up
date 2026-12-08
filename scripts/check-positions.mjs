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

const { profiles, channels } = await import('../lib/catalog.ts');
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
assert.equal(archived.snapshot.source, 'qwer22 平仓监测');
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

assert.deepEqual(channels.filter(channel => channel.kind !== 'signal').map(channel => channel.key), ['x', 'statements', 'mute', 'position']);
assert.equal(channels.filter(channel => channel.kind === 'signal').length, 4);
const bulletinChannel = channels.find(channel => channel.kind === 'broadcast');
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
}, channels.find(c => c.key === key)).snapshot.items;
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
