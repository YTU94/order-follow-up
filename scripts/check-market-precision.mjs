import assert from "node:assert/strict";
import { test } from "node:test";
import { neonConfig } from "@neondatabase/serverless";
import { db } from "../lib/db.ts";
import { marketJson, parseMarketJson, storeMarketData } from "../lib/market-storage.ts";
import { number, money, percent, sharePercent, percentagePoints, valueText, round2 } from "../lib/numbers.ts";
import { accountEquity, calcEntryPriceDeviation, marginShare } from "../lib/model.ts";
import { profiles } from "../lib/catalog.ts";
import { followExitEvents, messageFor, observationEvents } from "../lib/telegram/events.ts";
import { simulatedPnl } from "../lib/follows/quotes.ts";


test("margin shares use full precision and positive same-currency equity, even above 100%", () => {
  const sample = { account: accountEquity("0.12345", "USDT"), margin: 0.012345 };
  const restored = parseMarketJson(marketJson(sample));
  assert.deepEqual(restored, sample);
  assert.equal(sharePercent.format(marginShare(restored.margin, "USDT", restored.account)), "10%");
  const account = accountEquity(100, "USDT");
  assert.equal(sharePercent.format(marginShare(105.678, "USDT", account)), "105.68%");
  assert.equal(sharePercent.format(marginShare(.00001, "USDT", account)), "<0.01%");
  assert.equal(marginShare(10, "USDC", account), null);
  for (const value of [undefined, null, 0, -1, NaN, Infinity]) {
    assert.equal(marginShare(value, "USDT", account), null);
    assert.equal(marginShare(10, "USDT", accountEquity(value, "USDT")), null);
  }
});

test("entry deviation compares same-side entries before display rounding", () => {
  for (const [longMark, shortMark, advantagePct, status] of [
    [100, 100, 0, "near"],
    [99.701, 100.299, 0.299, "near"],
    [100.299, 99.701, -0.299, "near"],
    [99.7, 100.3, 0.3, "better"],
    [93, 107, 7, "better"],
    [100.3, 99.7, -0.3, "moved"],
    [102, 98, -2, "moved"],
    [104.999, 95.001, -4.999, "moved"],
    [105, 95, -5, "chasing"],
    [107, 93, -7, "chasing"],
  ]) {
    assert.deepEqual(calcEntryPriceDeviation("long", 100, longMark), { advantagePct, status });
    assert.deepEqual(calcEntryPriceDeviation("short", 100, shortMark), { advantagePct, status });
  }
  assert.deepEqual(calcEntryPriceDeviation("long", 0.00001, 0.0000105), { advantagePct: -5, status: "chasing" });
  assert.deepEqual(calcEntryPriceDeviation("short", 400, 402), { advantagePct: 0.5, status: "better" });
});

test("entry deviation requires a known side and two positive finite prices", () => {
  for (const side of ["long", "short"]) {
    for (const price of [null, undefined, NaN, 0, -1, Infinity, -Infinity]) {
      assert.equal(calcEntryPriceDeviation(side, price, 100), null);
      assert.equal(calcEntryPriceDeviation(side, 100, price), null);
    }
  }
  assert.equal(calcEntryPriceDeviation(null, 100, 110), null);
  assert.equal(calcEntryPriceDeviation("long", Number.MIN_VALUE, 100), null);
});

test("decimal ties, nulls, signed amounts and nonzero sub-cent positions", () => {
  assert.deepEqual([1.005, -1.005, 2.675, -0.001, -0].map(round2), [1.01, -1.01, 2.68, 0, 0]);
  assert.equal(number.format(133.93471712), "133.93");
  assert.equal(number.format(24688.37), "24,688.37");
  assert.equal(valueText(null), "—");
  assert.equal(valueText(-0, money, true), "0.00");
  assert.equal(valueText(1.005, money, true), "+1.01");
  assert.equal(valueText(.000001), "<0.01");
  assert.equal(valueText(-.001, money, true), ">-0.01");
  assert.equal(percent.format(-.000001), ">-0.01%");
});

test("dashboard uses two decimals for M and B while preserving smaller prices and percentage formats", () => {
  assert.equal(number.format(43_500.74), "43,500.74");
  assert.equal(number.format(12_000), "12,000");
  assert.equal(money.format(12_000), "12,000.00");
  for (const [amount, expected] of [
    [999_999.99, "999,999.99"], [1_000_000, "1.00M"], [1_100_031.40, "1.10M"],
    [1_005_000, "1.01M"], [74_740_000, "74.74M"], [460_110_000, "460.11M"],
    [999_994_999, "999.99M"], [999_995_000, "1.00B"], [1_000_000_000, "1.00B"],
    [2_840_000_000, "2.84B"], [2_844_999_999, "2.84B"], [2_845_000_000, "2.85B"],
  ]) {
    assert.equal(valueText(amount), expected);
    assert.equal(valueText(amount, money, true), "+" + expected);
    assert.equal(valueText(-amount, money, true), "-" + expected);
  }
  assert.equal(valueText(Infinity, money, true), "—");
  assert.equal(valueText(NaN), "—");
  assert.equal(percent.format(-.0328), "-3.28%");
  assert.equal(percent.format(1_000_000), "+100,000,000%");
  assert.equal(percentagePoints.format(1_000_000), "+1,000,000");
});

test("M and B labels never enter storage, position comparisons or alert quantities", () => {
  const packed = storeMarketData({ quantity: 2_840_000_000, margin: "460110000.123 USDT",
    summary: "多仓 · 2840000000.123 → 74000000.128 BTC" });
  assert.equal(packed.quantity, 2_840_000_000);
  assert.equal(packed.margin, "460,110,000.12 USDT");
  assert.equal(packed.summary, "多仓 · 2,840,000,000.12 → 74,000,000.13 BTC");
  const trader = profiles.find(p => p.key === "aoying-binance");
  const sample = (quantity, at) => ({ source: "public", at: new Date(at).toISOString(),
    holdings: [{ instrument: "BTCUSDT", side: "long", unit: "BTC", quantity }] });
  const [event] = observationEvents(trader, sample(1_100_000, 1000), sample(1_100_001, 2000));
  assert.equal(event.action, "加仓");
  assert.match(event.summary, /1,100,000 → 1,100,001/);
  assert.match(messageFor(event).text, /1,100,000 → 1,100,001/);
});

test("market storage is idempotent and preserves units, time, identity and original posts", () => {
  const position = { id: "0.000234", quantity: .0032, entry: 1.005, price: 1e-8, executionPrice: 133.93471712,
    leverage: 12.345, margin: 3.456, pnl: -9.875, roi: .061, openedAt: 1791234567890, closedAt: null };
  const snapshot = { positions: [position], performance: {rate: -.113456}, preview: "original 0.00000013" };
  const packed = storeMarketData(snapshot);
  const p = packed.positions[0];
  assert.deepEqual([p.entry, p.price, p.quantity, p.leverage,p.executionPrice,p.margin,p.pnl,p.roiPct,packed.performance.ratePct],
    [1.01,0,0,12.35,133.93,3.46,-9.88,6.1,-11.35]);
  assert.deepEqual(p._units.quantity, ["32",4]);
  assert.deepEqual(p._units.price, ["1",8]);
  assert.deepEqual(storeMarketData(packed), packed);
  const read = parseMarketJson(marketJson(snapshot));
  for (const field of ["id","quantity","entry","price","leverage","openedAt","closedAt","roi"]) {
    assert.equal(read.positions[0][field], position[field]);
  }
  assert.equal(read.preview,snapshot.preview);
  assert.equal(percent.format(read.performance.rate), "-11.35%");
  assert.equal(parseMarketJson(marketJson({rate: 0.000001})).rate,0.000001);
  assert.deepEqual(parseMarketJson(JSON.stringify(snapshot)), snapshot);
  assert.deepEqual(storeMarketData(read), packed);
});

test("sub-cent fills keep P&L and exit thresholds independent of display rounding", () => {
  const roundTrip = row => parseMarketJson(marketJson(row));
  const follow = { side:"long", virtualMargin:1000, entryPrice: .000013, exitPrice:.000014, status:"CLOSED" };
  assert.deepEqual(simulatedPnl(roundTrip(follow)), simulatedPnl(follow));
  const trader = profiles.find(p => p.key === "aoying-binance");
  const observation = (quantity,time) => ({source:"public", at:new Date(time).toISOString(),
    holdings:[{instrument:"BTCUSDT",side:"long",unit:"BTC",quantity}]});
  const changes = amount => observationEvents(trader,roundTrip(observation(.004,1000)),observation(amount,2000));
  assert.equal(changes(.004).length,0);
  assert.equal(changes(.0020001)[0].action,"减仓");
  assert.equal(followExitEvents(changes(.0020001)).length,0);
  assert.equal(followExitEvents(changes(.002)).length,1);
  assert.match(messageFor(changes(.002)[0]).text,/&lt;0\.01 → &lt;0\.01/);
});

test("Neon decodes nested JSONB ticks in normal and transactional queries", async t => {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "postgresql://test:test@fixture.invalid/test";
  t.after(() => { if (previous) process.env.DATABASE_URL=previous; else delete process.env.DATABASE_URL; });
  const document = [{ change:{before:.00321,after:.00311},close:{quantity:2.234} }];
  const row = { fields:[{name:"items",dataTypeID:3802}], rows:[[marketJson(document)]] };
  const originalFetch = neonConfig.fetchFunction;
  t.after(() => { neonConfig.fetchFunction = originalFetch; });
  neonConfig.fetchFunction = async (_,init) => Response.json(JSON.parse(init.body).queries ? {results:[row]} : row);
  const sql = db();
  assert.deepEqual((await sql`SELECT 1`)[0].items, document);
  assert.deepEqual((await sql.transaction([sql`SELECT 1`]))[0][0].items, document);
});
