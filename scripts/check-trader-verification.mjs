import assert from "node:assert/strict";
import { parseTraderRequestIdentity, verifyTraderRequest } from "../lib/trader-request-verification.ts";

const binance = parseTraderRequestIdentity("binance", " 5075281354358777856 ");
const okx = parseTraderRequestIdentity("okx", " 10d55B51A3A16F9D ");
assert.deepEqual(binance, { platform: "binance", traderId: "5075281354358777856" });
assert.deepEqual(okx, { platform: "okx", traderId: "10d55B51A3A16F9D" });
assert.equal(parseTraderRequestIdentity("okx", "381749205163847291")?.traderId, "381749205163847291");
assert.equal(parseTraderRequestIdentity("binance", "9223372036854775807")?.traderId, "9223372036854775807");
for (const [platform, id] of [
  ["other", binance.traderId], ["binance", 5075281354358777856], ["binance", "9223372036854775808"],
  ["binance", "000123"], ["binance", "1e6"], ["okx", "A".repeat(17)], ["okx", "A".repeat(15) + "&"],
]) {
  assert.equal(parseTraderRequestIdentity(platform, id), null);
}

function fixture(payload, status = 200) {
  return async (url, options) => {
    assert.equal(url.protocol, "https:");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.ok(options.signal instanceof AbortSignal);
    if (url.hostname === "www.binance.com") {
      assert.equal(url.pathname, "/bapi/futures/v1/friendly/future/copy-trade/lead-portfolio/detail");
      assert.equal(url.searchParams.get("portfolioId"), binance.traderId);
    } else {
      assert.equal(url.hostname, "www.okx.com");
      assert.equal(url.pathname, "/api/v5/copytrading/public-stats");
      assert.deepEqual(Object.fromEntries(url.searchParams), { instType: "SWAP", uniqueCode: okx.traderId, lastDays: "1" });
    }
    return Response.json(payload, { status });
  };
}

const portfolio = { leadPortfolioId: binance.traderId, portfolioType: "PUBLIC", nickname: "熬鹰资本", positionShow: false };
const binanceResponse = data => ({ code: "000000", success: true, data });
assert.deepEqual(await verifyTraderRequest(binance, fixture(binanceResponse(portfolio))), { state: "verified", name: "熬鹰资本" });
assert.deepEqual(await verifyTraderRequest(binance, fixture(binanceResponse({ ...portfolio, portfolioType: "PRIVATE" }))), { state: "not_found" });
assert.deepEqual(await verifyTraderRequest(binance, fixture(binanceResponse({ ...portfolio, leadPortfolioId: "42" }))), { state: "unavailable" });
assert.deepEqual(await verifyTraderRequest(binance, fixture({ code: "11012030", success: false })), { state: "not_found" });
assert.deepEqual(await verifyTraderRequest(binance, fixture({ code: "000002", success: false }, 400)), { state: "unavailable" });

const stats = { winRatio: "0", profitDays: "0", lossDays: "0" };
assert.deepEqual(await verifyTraderRequest(okx, fixture({ code: "0", data: [stats] })), { state: "verified" });
assert.deepEqual(await verifyTraderRequest(okx, fixture({ code: "59269", data: [] })), { state: "not_found" });
for (const data of [[], [{}], [{ ...stats, uniqueCode: okx.traderId.toUpperCase() }]]) {
  assert.deepEqual(await verifyTraderRequest(okx, fixture({ code: "0", data })), { state: "unavailable" });
}
assert.deepEqual(await verifyTraderRequest(okx, fixture({ code: "50011", data: [] }, 429)), { state: "unavailable" });
assert.deepEqual(await verifyTraderRequest(okx, async () => new Response("<html>")), { state: "unavailable" });
assert.deepEqual(await verifyTraderRequest(okx, async () => { throw new Error("timeout"); }), { state: "unavailable" });

console.log("Trader verification checks passed");
