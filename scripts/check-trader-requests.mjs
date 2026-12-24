import assert from "node:assert/strict";
import { test } from "node:test";
import { neonConfig } from "@neondatabase/serverless";
import { solveChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { GET, POST } from "../app/api/trader-requests/route.ts";
import { POST as lookup } from "../app/api/trader-requests/verify/route.ts";
import { verifySubmittedTrader } from "../lib/trader-request-relay.ts";
import { listTraderRequests } from "../lib/trader-request-store.ts";

test("the private Worker delegates only the signed Binance lookup and validates the result", async t => {
  const key = "37".repeat(32), name = "先及格", traderId = "5346049371556180737";
  const target = { platform: "binance", name };
  t.mock.property(process, "env", { ...process.env, CF_PRIVATE_SERVICE: "1", VERCEL_ENV: "production", D1_RELAY_KEY: key });
  let sent, override;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const path = new URL(url);
    calls.push(path.hostname);
    if (path.hostname === "www.okx.com") return Response.json({ code: "0", data: [{ winRatio: "0", profitDays: "0", lossDays: "0" }] });
    if (path.hostname === "aoying-position-watch.vercel.app") {
      sent = new Request(url, options);
      return override ?? lookup(sent.clone());
    }
    const row = { nickname: name, leadPortfolioId: traderId, portfolioType: "PUBLIC" };
    const data = options.method === "POST" ? { total: 1, list: [row] } : row;
    return Response.json({ code: "000000", success: true, data });
  });
  const verified = { state: "verified", traderId, name };
  assert.deepEqual(await verifySubmittedTrader(target), verified);
  assert.deepEqual(calls, ["aoying-position-watch.vercel.app", "www.binance.com", "www.binance.com"]);
  assert.equal(sent.redirect, "error");
  assert.equal(sent.cache, "no-store");
  assert.deepEqual([...sent.headers.keys()].sort(), ["authorization", "content-type"]);
  assert.ok(!sent.headers.get("authorization").includes(key));
  const body = await sent.json();
  assert.deepEqual(body, { platform: "binance", traderName: name, at: body.at });
  for (const patch of [{ traderName: "其他" }, { at: body.at - 60000 }, { platform: "okx" }]) {
    const res = await lookup(new Request(sent.url, { method: "POST", headers: sent.headers, body: JSON.stringify({ ...body, ...patch }) }));
    assert.equal(res.status, 403);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
  }
  assert.equal(calls.length, 3);
  const byId = { platform: "binance", traderId };
  assert.deepEqual(await verifySubmittedTrader(byId), verified);
  for (const state of ["ambiguous", "not_found"]) {
    override = Response.json({ state });
    assert.deepEqual(await verifySubmittedTrader(target), { state });
  }
  for (const bad of [{ ...verified, name: "其他" }, { ...verified, traderId: "invalid" }, { state: "unexpected" }]) {
    override = Response.json(bad);
    assert.deepEqual(await verifySubmittedTrader(target), { state: "unavailable" });
  }
  override = Response.json({ ...verified, traderId: "42" });
  assert.deepEqual(await verifySubmittedTrader(byId), { state: "unavailable" });
  for (const status of [403, 503]) {
    override = new Response(null, { status });
    assert.deepEqual(await verifySubmittedTrader(target), { state: "unavailable" });
  }
  const okx = { platform: "okx", traderId: "10D55B51A3A16F9D" };
  const start = calls.length;
  assert.deepEqual(await verifySubmittedTrader(okx), { state: "verified", traderId: okx.traderId });
  assert.deepEqual(calls.slice(start), ["www.okx.com"]);
});

for (const relay of [false, true]) test(`${relay ? "Signed" : "Direct"} lookups count verified submissions once and reject replayed proofs`, async t => {
  t.mock.property(process, "env", { ...process.env, CF_PRIVATE_SERVICE: relay ? "1" : "0",
    VERCEL_ENV: "production", D1_RELAY_KEY: "37".repeat(32) });
  const oldFetch = neonConfig.fetchFunction;
  process.env.DATABASE_URL = "postgresql://fixture:fixture@neon.invalid/fixture";
  process.env.CRON_SECRET = "trader-request-fixture";
  t.after(() => {
    neonConfig.fetchFunction = oldFetch;
    delete process.env.DATABASE_URL;
    delete process.env.CRON_SECRET;
  });

  const trader = { nickname: "爽翻翻", leadPortfolioId: "5261429206216458753", portfolioType: "PUBLIC" };
  const similar = { nickname: "爽翻天", leadPortfolioId: "5170016259600335617", portfolioType: "PUBLIC" };
  const consumed = new Set();
  const requests = new Map();
  const exchangeCalls = [];
  let databaseCalls = 0;
  const sqlResult = (name, dataTypeID, rows) => Response.json({ fields: [{ name, dataTypeID }], rows });
  neonConfig.fetchFunction = async (_url, { body }) => {
    databaseCalls++;
    const { query, params } = JSON.parse(body);
    if (query.startsWith("SELECT to_regclass")) return sqlResult("ready", 16, [["t"]]);
    if (query.startsWith("WITH expired")) {
      assert.match(query, /ON CONFLICT DO NOTHING/);
      const [signature] = params;
      if (consumed.has(signature)) return sqlResult("signature", 25, []);
      consumed.add(signature);
      return sqlResult("signature", 25, [[signature]]);
    }
    if (query.startsWith("SELECT platform")) {
      assert.match(query, /ORDER BY submission_count DESC, submitted_at DESC/);
      return Response.json({
        fields: [
          { name: "platform", dataTypeID: 25 }, { name: "trader_id", dataTypeID: 25 },
          { name: "trader_name", dataTypeID: 25 }, { name: "submission_count", dataTypeID: 23 },
          { name: "submitted_at", dataTypeID: 1184 },
        ],
        rows: [...requests.values()].map(row => [row.platform, row.id, row.name, String(row.count), "2026-12-16 14:00:00+00"]),
      });
    }
    assert.match(query, /ON CONFLICT \(platform, trader_id\) DO UPDATE/);
    assert.match(query, /submission_count = previous.submission_count \+ 1/);
    const [platform, id, name] = params;
    const identity = `${platform}/${id}`;
    const count = (requests.get(identity)?.count ?? 0) + 1;
    requests.set(identity, { platform, id, name, count });
    return sqlResult("submission_count", 23, [[String(count)]]);
  };
  let blocked = false;
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (relay && url.hostname === "aoying-position-watch.vercel.app") return lookup(new Request(input, options));
    assert.equal(url.hostname, "www.binance.com");
    if (blocked) return new Response("Forbidden", { status: 403 });
    if (url.pathname.endsWith("/home-page/query-list")) {
      assert.equal(options.method, "POST");
      const { nickname } = JSON.parse(options.body);
      exchangeCalls.push({ nickname, proofCount: consumed.size });
      const list = nickname === "同名交易员" ? [trader, similar].map(row => ({ ...row, nickname })) : [similar, trader];
      return Response.json({ code: "000000", success: true, data: { total: list.length, list } });
    }
    assert.ok(url.pathname.endsWith("/lead-portfolio/detail"));
    const id = url.searchParams.get("portfolioId");
    exchangeCalls.push({ id, proofCount: consumed.size });
    const portfolio = [trader, similar].find(row => row.leadPortfolioId === id);
    return portfolio ? Response.json({ code: "000000", success: true, data: portfolio }) :
      Response.json({ code: "11012030", success: false });
  });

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
  assert.equal(databaseCalls, 0);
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
  assert.deepEqual(await listTraderRequests(), [{
    platform: "binance", traderId: trader.leadPortfolioId, name: trader.nickname,
    submissionCount: 2, lastSubmittedAt: "2026-12-16T14:00:00.000Z",
  }]);
});
