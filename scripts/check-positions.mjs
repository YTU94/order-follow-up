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
