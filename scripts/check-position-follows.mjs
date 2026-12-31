import { addOkx } from "./okx-fixture.mjs";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { testD1 } from "./d1-fixture.mjs";
import { solveChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { GET, POST } from "../app/api/position-follows/route.ts";
import { followTarget, signFollowRequests } from "../lib/position-follow.ts";

testD1("save only authorized matches of a current trader position", async (t, { db, feed }) => {
  addOkx(t);
  process.env.CRON_SECRET = "follow-fixture";
  t.after(() => {
    delete process.env.CRON_SECRET;
  });

  const uid = "18446744073709551615";
  const key = "fixture-read-only-key";
  const secret = "fixture-signing-secret";
  const passphrase = "fixture-phrase";
  const okx = followTarget("OKX", { instrument: "ANTHROPICUSDT", side: "short", quantity: 12, openedAt: 123, closedAt: null });
  const binance = followTarget("币安", { instrument: "BTCUSDT", side: "long", quantity: 1, openedAt: null, closedAt: null });
  assert.equal(okx.instrument, "ANTHROPIC-USDT-SWAP");
  assert.equal(followTarget("OKX", { instrument: "BTC-USD-261225", side: "long", quantity: 1, closedAt: null }), null);
  assert.equal(followTarget("币安", { instrument: "BTCUSDT", side: "long", quantity: 1, closedAt: 123 }), null);
  let writableKey = false, oppositeSide = false, fetches = 0;
  function seed(state) {
    const checkedAt = new Date().toISOString();
    for (const [account, instrument, side, quantity, openedAt] of [
      ["aoying-okx", "ANTHROPICUSDT", "short", 12, 123], ["aoying-binance", "BTCUSDT", "long", 1, null],
    ]) feed("job/trader-position-archive/" + account, { checkedAt, current: { state, snapshot: {
      updatedAt: checkedAt, positions: [{ instrument, side, quantity, openedAt, closedAt: null }],
    } } });
  }
  seed("fresh");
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
    const { verifiedAt, ...body } = await res.json();
    if (status === 201) assert.ok(Math.abs(Date.now() - Date.parse(verifiedAt)) < 60_000);
    assert.deepEqual(body, payload);
  }

  const valid = await authorized(okx);
  await reply(await submit(valid, "https://other.invalid"), 403, { error: "invalid_origin" });
  await reply(await submit(valid), 201, { status: "verified", quantity: "3", entry: "110", unit: "张" });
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
  seed("stale");
  await reply(await submit(await authorized(okx)), 409, { error: "target_unavailable" });
  seed("fresh");
  await reply(await submit(await authorized(binance, "aoying-binance")), 201,
    { status: "verified", quantity: "0.25", entry: "50000.13", unit: "BTC" });
  const saved = db.prepare("SELECT * FROM position_follow_verifications ORDER BY rowid").all();
  for (const row of saved) {
    assert.equal(row.uid_digest, createHmac("sha256", process.env.CRON_SECRET).update(`position-follow/${row.platform}/${uid}`).digest("hex"));
    for (const value of [uid, secret, passphrase, key]) assert.ok(!JSON.stringify(row).includes(value));
  }
  assert.deepEqual(JSON.parse(saved[1].entry_ticks), ["50000125", 3]);
  assert.deepEqual(saved.map(row => [row.trader_key, row.position_ref, row.instrument, row.side, row.quantity_unit, +row.quantity, +row.entry_price]), [
    ["aoying-okx", okx.ref, okx.instrument, "short", "张", 3, 110],
    ["aoying-binance", binance.ref, binance.instrument, "long", "BTC", 0.25, 50000.13],
  ]);
});
