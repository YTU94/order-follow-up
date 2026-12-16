import assert from "node:assert/strict";
import { test } from "node:test";
import { neonConfig } from "@neondatabase/serverless";
import { db } from "../lib/db.ts";
import { marketJson, parseMarketJson, storeMarketData } from "../lib/market-storage.ts";
import { number, money, percent, valueText, round2 } from "../lib/numbers.ts";
import { profiles } from "../lib/catalog.ts";
import { followExitEvents, messageFor, observationEvents } from "../lib/telegram/events.ts";
import { simulatedPnl } from "../lib/follows/quotes.ts";

process.env.NEXT_PUBLIC_APP_URL = "https://example.com";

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
