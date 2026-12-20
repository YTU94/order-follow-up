import assert from "node:assert/strict";
import { test } from "node:test";
import { neonConfig } from "@neondatabase/serverless";
import worker from "./worker.mjs";
import { siteUrl } from "../../lib/site.ts";

const host = "https://dashboard.example";
const send = (path, init, env = {}) => worker.fetch(new Request(host + path, init), env);

test("the second hostname never dispatches jobs, webhooks, cross-site writes or arbitrary routes", async t => {
  const upstream = t.mock.method(globalThis, "fetch", () => { throw Error("unexpected request"); });
  for (const path of ["/api/cron/collect", "/api/telegram/poll", "/api/telegram/webhook",
    "/api/%74elegram/webhook", "//example.com", "/_next/data/test"]) {
    for (const method of ["GET", "POST"]) assert.equal((await send(path, { method })).status, 404);
  }
  for (const origin of ["", "null", "https://other.example", siteUrl]) {
    assert.equal((await send("/api/notifications", { method: "POST", headers: { origin } })).status, 403);
  }
  assert.equal((await send("/api/consensus", { method: "POST" })).status, 405);
  assert.equal(upstream.mock.callCount(), 0);
});

test("preserve Next navigation and origin status without leaking headers", async t => {
  const body = '{"quantity":0,"_units":{"quantity":["32",4]}}';
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response(body, {
    headers: { "Set-Cookie": "private=discard", "Cache-Control": "public" },
  }));
  for (const path of ["/?account=liuyuan", "/api/activity?channel=x&cursor=30", "/api/simulated-follows/counts"]) {
    const response = await send(path, { headers: { Cookie: "__Host-pw_follow_session=private", RSC: "1",
      "X-Forwarded-Host": "other.example", Authorization: "none" } });
    const [url, init] = upstream.mock.calls.at(-1).arguments;
    assert.equal(url.href, siteUrl + path);
    assert.equal(init.headers.get("rsc"), "1");
    for (const key of ["cookie", "authorization", "x-forwarded-host"]) assert.equal(init.headers.has(key), false);
    assert.equal(response.headers.has("set-cookie"), false);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal(await response.text(), body);
  }
  upstream.mock.mockImplementation(async () => new Response(null, { status: 308, headers: { location: "/activity" } }));
  assert.equal((await send("/activity/x")).headers.get("location"), host + "/activity");
  upstream.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  assert.equal((await send("/api/health")).status, 503);
});

test("public routes reject missing or privileged bindings without consulting the origin", async t => {
  const origin = t.mock.method(globalThis, "fetch", () => { throw Error("unexpected request"); });
  for (const p of ["/api/consensus", "/api/activity?channel=x", "/api/trader-timeline",
    "/api/positions", "/api/positions/lifecycle"]) {
    for (const url of [undefined, "postgresql://owner:invalid@test.neon.tech/db?sslmode=require"]) {
      assert.equal((await send(p, {}, { CF_READER_DATABASE_URL: url })).status, 503);
    }
  }
  assert.equal(origin.mock.callCount(), 0);
});

test("archive reads use SELECT only, preserve pagination and keep stale data on refresh failure", async t => {
  const url = "postgresql://aoying_cf_public_reader:fixture@test.neon.tech/db?sslmode=require";
  const env = { CF_READER_DATABASE_URL: url };
  const original = process.env;
  process.env = { ...original, DATABASE_URL: url, CF_ARCHIVE_READER: "1" };
  const previous = neonConfig.fetchFunction;
  t.after(() => { process.env = original; neonConfig.fetchFunction = previous; });
  const origin = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 502 }));
  const queries = [];
  const date = new Date().toISOString();
  const item = { id: "position-0", instrument: "ANTUSDT", side: "short", quantity: 0.0032 };
  const current = { state: "fresh", snapshot: { positions: [item], updatedAt: date, source: "公开监测快照" } };
  const progress = { checkedAt: date, current, history: { updatedAt: date, ready: true, state: "fresh" } };
  neonConfig.fetchFunction = async (_, request) => {
    const { query, params } = JSON.parse(request.body);
    queries.push({ query, params });
    const field = (name, dataTypeID = 3802) => ({ name, dataTypeID });
    if (query.includes("refresh_after")) return Response.json({
      fields: [field("packet"), field("valid", 16)],
      rows: [[JSON.stringify({ state: "fresh", snapshot: { items: [{ id: "saved" }] } }), "f"]],
    });
    if (query.includes("WITH page")) return Response.json({
      fields: [field("progress"), field("items")], rows: [[JSON.stringify(progress), "[]"]],
    });
    return Response.json({ fields: [field("packet")], rows: [[JSON.stringify(progress)]] });
  };
  const read = path => send(path, {}, env);
  const response = await read("/api/positions?account=liuyuan&feed=current");
  assert.equal(response.headers.get("x-aoying-source"), "neon");
  assert.deepEqual((await response.json()).snapshot.positions[0]._units.quantity, ["32", 4]);
  assert.equal((await read("/api/positions?account=liuyuan&feed=history&cursor=db%3A343")).status, 200);
  assert.ok(queries.at(-1).params.includes("343"));
  assert.equal((await read("/api/positions?account=liuyuan_private&feed=current")).status, 400);
  assert.equal(origin.mock.callCount(), 0);
  const packet = await (await read("/api/activity?channel=x")).json();
  assert.equal(packet.state, "stale");
  assert.equal(packet.snapshot.items[0].id, "saved");
  assert.equal(origin.mock.callCount(), 1);
  assert.equal(queries.length, 3);
  for (const { query } of queries) assert.doesNotMatch(query, /\b(INSERT|UPDATE|DELETE|ALTER|CREATE|TRUNCATE)\b/i);
});

test("pass only app cookies and same-origin form bodies without replaying a write", async t => {
  const cookies = ["__Host-pw_notification_login=; Max-Age=0; Path=/; Secure; HttpOnly",
    "__Host-pw_notification_session=sample; Path=/; Secure; HttpOnly"];
  const upstream = t.mock.method(globalThis, "fetch", async () => {
    const headers = new Headers();
    for (const cookie of [...cookies, "other=unrelated"]) headers.append("Set-Cookie", cookie);
    return new Response("{}", { headers });
  });
  const body = '{"action":"finish"}';
  const response = await send("/api/notifications/login", { method: "POST", body, headers: {
    origin: host, "content-type": "application/json", cookie: "__Host-pw_notification_login=sample; unrelated=hidden",
  } });
  assert.equal(upstream.mock.callCount(), 1);
  const [url, init] = upstream.mock.calls[0].arguments;
  assert.equal(url.origin, siteUrl);
  assert.equal(init.headers.get("origin"), siteUrl);
  assert.equal(init.headers.get("cookie"), "__Host-pw_notification_login=sample");
  assert.equal(await new Response(init.body).text(), body);
  assert.equal(init.redirect, "manual");
  assert.deepEqual(response.headers.getSetCookie(), cookies);
  assert.match(response.headers.get("cache-control"), /no-store/);
});
