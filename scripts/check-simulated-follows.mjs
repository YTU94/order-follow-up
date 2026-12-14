import assert from "node:assert/strict";
import { test } from "node:test";
import { GET, POST } from "../app/api/simulated-follows/route.ts";
import { profiles } from "../lib/catalog.ts";
import { followMarks, simulatedEntry } from "../lib/follows/market.ts";
import { markForFollow, simulatedPnl } from "../lib/follows/quotes.ts";
import { followInstrument, followTarget } from "../lib/position-follow.ts";
import { myFollowsHref, myFollowsPath } from "../lib/site.ts";

const trader = profiles.find(profile => profile.key === "aoying-okx");
const updatedAt = "2026-12-14T06:00:00Z";
const now = Date.parse(updatedAt) + 60_000;
const position = { instrument: "BTCUSDT", side: "long", quantity: 15, openedAt: 1700000000000, closedAt: null, entry: 99, price: 110 };
const account = { state: "fresh", checkedAt: updatedAt, updatedAt, positions: [position] };
const ref = followTarget(trader.platform, position).ref;

test("a position link opens the independent follow page with the complete position reference", () => {
  const url = new URL(myFollowsHref(trader.key, ref), "https://example.test");
  assert.equal(url.pathname, myFollowsPath);
  assert.equal(url.searchParams.get("trader"), trader.key);
  assert.equal(url.searchParams.get("position"), ref);
  assert.equal(url.hash, "");
});

test("simulated entry uses the saved public mark and requires the current contract episode", () => {
  assert.equal(followInstrument("OKX", "BTCUSDT"), "BTC-USDT-SWAP");
  assert.equal(followInstrument("币安", "BTCUSDT"), "BTCUSDT");
  assert.deepEqual(simulatedEntry(account, trader, ref, now), { symbol: "BTC-USDT-SWAP", side: "long", price: 110 });
  assert.equal(simulatedEntry({ ...account, positions: [{ ...position, price: null }] }, trader, ref, now).price, 99);
  assert.equal(simulatedEntry({ ...account, positions: [{ ...position, openedAt: 1700000050000 }] }, trader, ref, now), null);
  assert.equal(simulatedEntry({ ...account, positions: [{ ...position, entry: null, price: 0 }] }, trader, ref, now), null);
  assert.equal(simulatedEntry({ ...account, state: "stale" }, trader, ref, now), null);
  assert.equal(simulatedEntry(account, trader, ref, now + 10 * 60_000), null);
});

test("quote packet is cross-account, canonical and excludes missing marks without using entry as a current price", () => {
  const marks = followMarks({
    [trader.key]: { ...account, positions: [position, { ...position, closedAt: 1700000500000 }, position] },
    "aoying-binance": { ...account, state: "stale", positions: [{ ...position, side: "short" }, { ...position, price: null }] },
  }, now);
  assert.deepEqual(marks, [
    { traderId: trader.key, symbol: "BTC-USDT-SWAP", side: "long", price: 110, at: updatedAt, stale: false },
    { traderId: "aoying-binance", symbol: "BTCUSDT", side: "short", price: 110, at: updatedAt, stale: true },
  ]);
});

test("a closed leader position can use a fresh same-exchange mark, without mixing contracts or venues", () => {
  const target = { traderId: "aoying-binance", symbol: "BTCUSDT", side: "long" };
  const stale = { ...target, price: 100, at: updatedAt, stale: true };
  const fresh = { ...stale, traderId: "btc_xingchen", side: "short", price: 120, stale: false };
  const wrongVenue = { ...fresh, traderId: "aoying-okx", price: 1200 };
  const wrongContract = { ...fresh, symbol: "BTCUSDC", price: 10 };
  assert.equal(markForFollow(target, [wrongVenue, stale, wrongContract, fresh]), fresh);
  assert.equal(markForFollow(target, [wrongVenue, wrongContract]), undefined);
});

test("one-times simulated P&L reverses direction for shorts and freezes at a known close", () => {
  const open = { side: "long", entryPrice: 100, virtualMargin: 1000, status: "OPEN", exitPrice: null };
  const mark = { traderId: trader.key, symbol: "BTC-USDT-SWAP", side: "long", price: 120, at: updatedAt, stale: false };
  assert.deepEqual(simulatedPnl(open, mark), { amount: 200, ratio: .2 });
  assert.deepEqual(simulatedPnl({ ...open, side: "short" }, mark), { amount: -200, ratio: -.2 });
  assert.deepEqual(simulatedPnl({ ...open, status: "CLOSED", exitPrice: 90 }, mark), { amount: -100, ratio: -.1 });
  assert.equal(simulatedPnl({ ...open, status: "CLOSED" }, mark), null);
  assert.equal(simulatedPnl(open), null);
});

test("the private follow endpoint creates nothing on a passive visit or an unauthenticated write", async () => {
  const endpoint = "https://example.test/api/simulated-follows";
  const response = await GET(new Request(endpoint));
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.deepEqual(await response.json(), { signedIn: false, telegramBound: false, telegramActive: false, follows: [] });
  for (const [origin, status] of [["https://other.test", 403], ["https://example.test", 401]]) {
    const result = await POST(new Request(endpoint, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create", traderId: trader.key, positionRef: ref }) }));
    assert.equal(result.status, status);
    assert.equal(result.headers.get("set-cookie"), null);
  }
});
