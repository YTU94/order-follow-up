import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { neonConfig } from "@neondatabase/serverless";
import { solveChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { GET, POST } from "../app/api/position-follows/route.ts";
import { followTarget, signFollowRequests } from "../lib/position-follow.ts";

test("save only authorized matches of a current trader position", async t => {
  const oldFetch = neonConfig.fetchFunction;
  process.env.DATABASE_URL = "postgresql://fixture:fixture@neon.invalid/fixture";
  process.env.CRON_SECRET = "follow-fixture";
  t.after(() => {
    neonConfig.fetchFunction = oldFetch;
    delete process.env.DATABASE_URL;
    delete process.env.CRON_SECRET;
  });

  const uid = "18446744073709551615";
  const key = "fixture-read-only-key";
  const secret = "fixture-signing-secret";
  const passphrase = "fixture-phrase";
  const verifiedAt = "2026-12-14T09:30:00.000Z";
  const okx = followTarget("OKX", { instrument: "ANTHROPICUSDT", side: "short", quantity: 12, openedAt: 123, closedAt: null });
  const binance = followTarget("币安", { instrument: "BTCUSDT", side: "long", quantity: 1, openedAt: null, closedAt: null });
  assert.equal(okx.instrument, "ANTHROPIC-USDT-SWAP");
  assert.equal(followTarget("OKX", { instrument: "BTC-USD-261225", side: "long", quantity: 1, closedAt: null }), null);
  assert.equal(followTarget("币安", { instrument: "BTCUSDT", side: "long", quantity: 1, closedAt: 123 }), null);
  let traderFresh = true;
  let writableKey = false;
  let oppositeSide = false;
  let fetches = 0;
  const claims = new Set();
  const saved = [];
  const response = (columns, rows) => Response.json({ fields: columns.map(([name, dataTypeID]) => ({ name, dataTypeID })), rows });

  neonConfig.fetchFunction = async (_url, { body }) => {
    const { query, params } = JSON.parse(body);
    if (query.startsWith("SELECT to_regclass")) return response([["ready", 16]], [["t"]]);
    if (query.startsWith("WITH expired")) {
      const [signature] = params;
      if (claims.has(signature)) return response([["signature", 25]], []);
      claims.add(signature);
      return response([["signature", 25]], [[signature]]);
    }
    if (query.startsWith("SELECT packet FROM watch_feed")) {
      const isOkx = params[0].endsWith("/aoying-okx");
      const positions = isOkx ? [{ instrument: "ANTHROPICUSDT", side: "short", quantity: 12, openedAt: 123, closedAt: null }] :
        [{ instrument: "BTCUSDT", side: "long", quantity: 1, openedAt: null, closedAt: null }];
      return response([["packet", 3802]], [[JSON.stringify({ checkedAt: new Date().toISOString(),
        current: { state: traderFresh ? "fresh" : "stale", snapshot: { positions } } })]]);
    }
    assert.match(query, /ON CONFLICT \(platform, uid_digest, trader_key, position_ref\) DO UPDATE/);
    assert.match(query, /sum\(quantity \* entry\) \/ sum\(quantity\)/);
    const [platform, digest, trader, ref, instrument, side, unit, at, data] = params;
    assert.ok(Number.isFinite(Date.parse(at)));
    assert.equal(digest, createHmac("sha256", process.env.CRON_SECRET).update(`position-follow/${platform}/${uid}`).digest("hex"));
    assert.ok(!params.includes(uid) && !params.includes(secret) && !params.includes(passphrase) && !params.includes(key));
    saved.push({ trader, ref, instrument, side, unit, amounts: JSON.parse(data) });
    return response([["quantity", 25], ["entry", 25], ["verified_at", 1184]],
      [[platform === "okx" ? "3" : "0.25", platform === "okx" ? "110" : "50000.125", "2026-12-14 09:30:00+00"]]);
  };

  t.mock.method(globalThis, "fetch", async (input, options) => {
    fetches++;
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "error");
    assert.equal(options.method, undefined);
    const url = new URL(input);
    const hmac = value => createHmac("sha256", secret).update(value);
    if (url.hostname === "www.okx.com") {
      assert.equal(options.headers.get("OK-ACCESS-KEY"), key);
      assert.equal(options.headers.get("OK-ACCESS-PASSPHRASE"), passphrase);
      const at = options.headers.get("OK-ACCESS-TIMESTAMP");
      assert.equal(options.headers.get("OK-ACCESS-SIGN"), hmac(at + "GET" + url.pathname + url.search).digest("base64"));
      if (url.pathname.endsWith("/config")) return Response.json({ code: "0", data: [{ uid, perm: writableKey ? "read_only,trade" : "read_only" }] });
      assert.equal(url.searchParams.get("instId"), okx.instrument);
      return Response.json({ code: "0", data: [
        { instId: okx.instrument, posSide: "net", pos: oppositeSide ? "2" : "-2", avgPx: "100" },
        { instId: okx.instrument, posSide: oppositeSide ? "long" : "short", pos: "1", avgPx: "130" },
        { instId: okx.instrument, posSide: "short", pos: "0", avgPx: "0" },
        { instId: "ANTHROPIC-USDC-SWAP", posSide: "short", pos: "1", avgPx: "99" },
      ] });
    }
    assert.match(url.hostname, /^(fapi|api)\.binance\.com$/);
    assert.equal(options.headers.get("X-MBX-APIKEY"), key);
    const signature = url.searchParams.get("signature");
    url.searchParams.delete("signature");
    assert.equal(signature, hmac(url.searchParams.toString()).digest("hex"));
    if (url.pathname.endsWith("/account")) return new Response(`{"uid":${uid}}`);
    if (url.pathname.endsWith("/apiRestrictions")) return Response.json({ enableReading: true, enableWithdrawals: false, enableFutures: writableKey });
    assert.equal(url.searchParams.get("symbol"), "BTCUSDT");
    return Response.json([
      { symbol: "BTCUSDT", positionSide: "BOTH", positionAmt: "0.25", entryPrice: "50000.125" },
      { symbol: "BTCUSDT", positionSide: "SHORT", positionAmt: "-10", entryPrice: "49999" },
    ]);
  });

  async function authorized(target, trader = "aoying-okx", givenUid = uid) {
    const challenge = await (await GET()).json();
    const solution = await solveChallenge({ challenge, deriveKey });
    assert.ok(solution);
    const captcha = Buffer.from(JSON.stringify({ challenge, solution })).toString("base64");
    const timestamp = Date.now();
    return { trader, position: target.ref, uid: givenUid, timestamp, captcha, apiKey: key, passphrase,
      signatures: await signFollowRequests(target, timestamp, secret), quantity: "9999", entry: "0.5" };
  }
  const submit = (body, origin = "https://fixture.invalid") => POST(new Request("https://fixture.invalid/api/position-follows", {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
  }));
  async function reply(res, status, payload) {
    assert.equal(res.status, status);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await res.json(), payload);
  }

  const valid = await authorized(okx);
  await reply(await submit(valid, "https://other.invalid"), 403, { error: "invalid_origin" });
  await reply(await submit(valid), 201, { status: "verified", quantity: "3", entry: "110", unit: "张", verifiedAt });
  await reply(await submit(valid), 409, { error: "captcha_reused" });
  assert.equal(fetches, 2);
  await reply(await submit(await authorized(okx, "aoying-okx", "12345")), 422, { error: "uid_mismatch" });
  assert.equal(fetches, 3);
  writableKey = true;
  await reply(await submit(await authorized(okx)), 422, { error: "read_only_required" });
  await reply(await submit(await authorized(binance, "aoying-binance")), 422, { error: "read_only_required" });
  writableKey = false;
  oppositeSide = true;
  await reply(await submit(await authorized(okx)), 422, { error: "position_not_found" });
  traderFresh = false;
  await reply(await submit(await authorized(okx)), 409, { error: "target_unavailable" });
  traderFresh = true;
  await reply(await submit(await authorized(binance, "aoying-binance")), 201,
    { status: "verified", quantity: "0.25", entry: "50000.125", unit: "BTC", verifiedAt });
  assert.deepEqual(saved, [
    { trader: "aoying-okx", ref: okx.ref, instrument: okx.instrument, side: "short", unit: "张",
      amounts: [{ quantity: "2", entry: "100" }, { quantity: "1", entry: "130" }] },
    { trader: "aoying-binance", ref: binance.ref, instrument: binance.instrument, side: "long", unit: "BTC",
      amounts: [{ quantity: "0.25", entry: "50000.125" }] },
  ]);
});
