import assert from "node:assert/strict";
import { test } from "node:test";
import { testD1 } from "./d1-fixture.mjs";
import { solveChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { GET, POST } from "../app/api/trader-requests/route.ts";
import { handle } from "../services/binance-reader/api/binance.js";
import { verifySubmittedTrader } from "../lib/binance-reader.mjs";
import { listTraderRequests } from "../lib/trader-request-store.ts";

test("a missing reader key never falls back to the old site, OKX stays direct", async t => {
  t.mock.property(process, "env", { CF_PRIVATE_SERVICE: "1" });
  const calls = [];
  t.mock.method(globalThis, "fetch", async url => {
    calls.push(new URL(url).hostname);
    return Response.json({ code: "0", data: [{ winRatio: "0", profitDays: "0", lossDays: "0" }] });
  });
  assert.deepEqual(await verifySubmittedTrader({ platform: "binance", name: "先及格" }), { state: "unavailable" });
  const okx = { platform: "okx", traderId: "10D55B51A3A16F9D" };
  assert.deepEqual(await verifySubmittedTrader(okx), { state: "verified", traderId: okx.traderId });
  assert.deepEqual(calls, ["www.okx.com"]);
});

for (const relay of [false, true]) testD1(`${relay ? "Signed" : "Direct"} lookups count verified submissions once and reject replayed proofs`, async (t, { db, client }) => {
  t.mock.property(process, "env", { ...process.env, CF_PRIVATE_SERVICE: relay ? "1" : "0",
    BN_LOOKUP_KEY: "37".repeat(32) });
  process.env.CRON_SECRET = "trader-request-fixture";
  t.after(() => {
    delete process.env.CRON_SECRET;
  });

  const trader = { nickname: "爽翻翻", leadPortfolioId: "5261429206216458753", portfolioType: "PUBLIC" };
  const similar = { nickname: "爽翻天", leadPortfolioId: "5170016259600335617", portfolioType: "PUBLIC" };
  const exchangeCalls = [];
  const count = () => db.prepare("SELECT count(*) AS n FROM trader_request_challenges").get().n;
  const query = t.mock.method(client, "query"), batch = t.mock.method(client, "batch");
  let blocked = false;
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (relay && url.hostname === "aoying-binance-reader.vercel.app") {
      return handle(new Request(input, options), { BN_LOOKUP_KEY: "37".repeat(32) }, exchange);
    }
    assert.equal(relay, false);
    return exchange(input, options);
  });
  async function exchange(input, options) {
    const url = new URL(input);
    assert.equal(url.hostname, "www.binance.com");
    if (blocked) return new Response("Forbidden", { status: 403 });
    if (url.pathname.endsWith("/home-page/query-list")) {
      assert.equal(options.method, "POST");
      const { nickname } = JSON.parse(options.body);
      exchangeCalls.push({ nickname, proofCount: count() });
      const list = nickname === "同名交易员" ? [trader, similar].map(row => ({ ...row, nickname })) : [similar, trader];
      return Response.json({ code: "000000", success: true, data: { total: list.length, list } });
    }
    assert.ok(url.pathname.endsWith("/lead-portfolio/detail"));
    const id = url.searchParams.get("portfolioId");
    exchangeCalls.push({ id, proofCount: count() });
    const portfolio = [trader, similar].find(row => row.leadPortfolioId === id);
    return portfolio ? Response.json({ code: "000000", success: true, data: portfolio }) :
      Response.json({ code: "11012030", success: false });
  }

  const origin = "https://fixture.invalid";
  const submit = (body, from = origin) => POST(new Request("http://localhost/api/trader-requests", {
    method: "POST", headers: { Origin: from, Host: "fixture.invalid", "X-Forwarded-Proto": "https", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));
  const reply = async (response, status, body) => {
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await response.json(), body);
  };
  const submission = { platform: "binance", traderName: ` ${trader.nickname} ` };
  async function prove() {
    const response = await GET();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const challenge = await response.json();
    const solution = await solveChallenge({ challenge, deriveKey });
    assert.ok(solution);
    return { challenge, solution };
  }
  const base64 = proof => Buffer.from(JSON.stringify(proof)).toString("base64");

  await reply(await submit(submission, "https://other.invalid"), 403, { error: "invalid_origin" });
  await reply(await submit({ ...submission, note: "x".repeat(4096) }), 400, { error: "invalid_input" });
  await reply(await submit({ ...submission, traderName: 123 }), 400, { error: "invalid_input" });
  await reply(await submit(submission), 400, { error: "captcha_invalid" });
  const proof = await prove();
  const expired = structuredClone(proof);
  expired.challenge.parameters.expiresAt = Math.floor(Date.now() / 1000) - 1;
  await reply(await submit({ ...submission, captcha: base64(expired) }), 400, { error: "captcha_invalid" });
  const tampered = structuredClone(proof);
  tampered.challenge.signature = "0".repeat(64);
  await reply(await submit({ ...submission, captcha: base64(tampered) }), 400, { error: "captcha_invalid" });
  assert.equal(query.mock.callCount() + batch.mock.callCount(), 0);
  assert.deepEqual(exchangeCalls, []);

  const captcha = base64(proof);
  const responses = await Promise.all([submit({ ...submission, captcha }), submit({ ...submission, captcha })]);
  responses.sort((left, right) => left.status - right.status);
  await reply(responses[0], 201, { status: "submitted", traderName: trader.nickname });
  await reply(responses[1], 409, { error: "captcha_reused" });
  await reply(await submit({ platform: "binance", traderId: trader.leadPortfolioId, captcha: base64(await prove()) }), 200,
    { status: "duplicate", traderName: trader.nickname });

  const unlisted = { ...submission, traderName: "爽翻", captcha: base64(await prove()) };
  await reply(await submit(unlisted), 404, { error: "trader_not_found" });
  await reply(await submit({ ...submission, captcha: unlisted.captcha }), 409, { error: "captcha_reused" });
  await reply(await submit({ ...submission, traderName: "同名交易员", captcha: base64(await prove()) }), 409, { error: "ambiguous_trader" });
  await reply(await submit({ platform: "binance", traderId: similar.leadPortfolioId, captcha: base64(await prove()) }), 200,
    { status: "already_tracked", traderName: similar.nickname });
  assert.deepEqual(exchangeCalls, [
    { nickname: trader.nickname, proofCount: 1 }, { id: trader.leadPortfolioId, proofCount: 1 },
    { id: trader.leadPortfolioId, proofCount: 2 }, { nickname: "爽翻", proofCount: 3 }, { nickname: "同名交易员", proofCount: 4 },
    { id: similar.leadPortfolioId, proofCount: 5 },
  ]);
  blocked = true;
  for (const target of [{ traderName: trader.nickname }, { traderId: trader.leadPortfolioId }]) {
    const attempt = { platform: "binance", ...target, captcha: base64(await prove()) };
    await reply(await submit(attempt), 503, { error: "platform_unavailable" });
    await reply(await submit(attempt), 409, { error: "captcha_reused" });
  }
  const [{ lastSubmittedAt }] = await listTraderRequests();
  assert.ok(Number.isFinite(Date.parse(lastSubmittedAt)));
  assert.deepEqual(await listTraderRequests(), [{
    platform: "binance", traderId: trader.leadPortfolioId, name: trader.nickname,
    submissionCount: 2, lastSubmittedAt,
  }]);
});
