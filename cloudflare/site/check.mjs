import assert from "node:assert/strict";
import { test } from "node:test";
import { neonConfig } from "@neondatabase/serverless";
import { site } from "./worker.mjs";

const worker = site({ fetch() { throw Error("unexpected render"); } });
const host = "https://linyi798.xyz";
const send = (path, init, env = {}) => worker.fetch(new Request(host + path, init), env);

test("the second hostname never dispatches jobs, webhooks, cross-site writes or arbitrary routes", async t => {
  const upstream = t.mock.method(globalThis, "fetch", () => { throw Error("unexpected request"); });
  for (const path of ["/api/cron/collect", "/api/telegram/poll", "/api/telegram/webhook",
    "/api/%74elegram/webhook", "//example.com", "/_next/data/test"]) {
    for (const method of ["GET", "POST"]) assert.equal((await send(path, { method })).status, 404);
  }
  for (const origin of ["", "null", "https://other.example", "https://linyi798.xyz.example"]) {
    assert.equal((await send("/api/notifications", { method: "POST", headers: { origin } })).status, 403);
  }
  assert.equal((await send("/api/consensus", { method: "POST" })).status, 405);
  assert.equal(upstream.mock.callCount(), 0);
});

test("pages use the local Next renderer, even for RSC, and APIs use the configured service", async t => {
  const origin = t.mock.method(globalThis, "fetch", () => { throw Error("external origin"); });
  const url = "postgresql://aoying_cf_public_reader:fixture@test.neon.tech/db?sslmode=require";
  const original = process.env;
  process.env = { ...original, DATABASE_URL: url, CF_ARCHIVE_READER: "1" };
  t.after(() => { process.env = original; });
  const app = site({ async fetch(request, env) {
    assert.equal(request.headers.get("RSC"), "1");
    assert.equal(env.DATABASE_URL, url);
    assert.equal(env.CF_ARCHIVE_READER, "1");
    return new Response("rendered");
  } });
  const env = { CF_READER_DATABASE_URL: url, PRIVATE_API: { fetch: () => new Response("private") } };
  for (const page of ["/?account=liuyuan", "/history", "/my-follows", "/sources", "/activity/x", "/request-trader"]) {
    const result = await app.fetch(new Request(host + page, {headers:{RSC:"1"}}), env);
    assert.equal(result.headers.get("X-Aoying-Source"), "cloudflare");
    assert.match(result.headers.get("cache-control"), /no-store/);
    assert.equal(await result.text(), "rendered");
  }
  assert.equal(await (await send("/api/simulated-follows/counts", {}, env)).text(), "private");
  assert.equal((await send("/api/telegram/webhook", { method: "POST" }, env)).status, 404);
  assert.equal(origin.mock.callCount(), 0);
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
  assert.deepEqual(origin.mock.calls.map(c => new URL(c.arguments[0]).hostname), ["qwer22.com", "www.qwer22.com"]);
  assert.equal(queries.length, 3);
  for (const { query } of queries) assert.doesNotMatch(query, /\b(INSERT|UPDATE|DELETE|ALTER|CREATE|TRUNCATE)\b/i);
});

test("webhook and job health use only the private service, even on failure", async t => {
  t.mock.method(globalThis, "fetch", () => { throw Error("unexpected legacy request"); });
  const path = "/api/telegram/webhook";
  const env = { BOT_INBOUND: "on", PRIVATE_API: { fetch: async request => {
    if (request.method === "POST") {
      assert.equal(request.headers.get("x-telegram-bot-api-secret-token"), "fixture");
      assert.equal(await request.text(), "{}");
    }
    return new Response("private");
  } } };
  const post = { method: "POST", headers: { "x-telegram-bot-api-secret-token": "fixture" }, body: "{}" };
  assert.equal((await send(path, {}, env)).status, 405);
  assert.equal(await (await send(path, post, env)).text(), "private");
  for (const check of ["archive", "polls"]) {
    assert.equal(await (await send("/api/health?check=" + check, {}, env)).text(), "private");
  }
  env.PRIVATE_API.fetch = () => { throw Error("interrupted"); };
  assert.equal((await send(path, post, env)).status, 503);
  assert.equal((await send("/api/health?check=polls", {}, env)).status, 503);
});

test("release polling requires the serving build SHA, runtime version and healthy private polls", async () => {
  const sha = "1".repeat(40);
  const versionId = "8056c523-c8ec-47cc-948f-1e08bfe3a5bc";
  const app = site({}, sha);
  let ok = false;
  const env = { CF_VERSION_METADATA: { id: versionId }, PRIVATE_API: { fetch: () =>
    Response.json({ ok }, { status: ok ? 200 : 503 }) } };
  const poll = (expected, bindings = env) => app.fetch(new Request(host + "/api/health?check=polls&sha=" + expected), bindings);
  assert.equal((await poll("2".repeat(40))).status, 409);
  assert.equal((await poll(sha, { PRIVATE_API: env.PRIVATE_API })).status, 409);
  assert.equal((await poll(sha)).status, 503);
  ok = true;
  const response = await poll(sha);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { ok: true, commit: sha, versionId });
});

test("forms, verification challenges and counts stay on the private Worker even on failure", async t => {
  const external = t.mock.method(globalThis, "fetch", () => { throw Error("unexpected external fetch"); });
  const service = t.mock.fn(async request => {
    assert.equal(new URL(request.url).origin, host);
    if (request.method === "POST") {
      assert.equal(request.headers.get("origin"), host);
      assert.equal(await request.text(), "{}");
    }
    return new Response("private", { headers: {"Set-Cookie":"__Host-pw_usage=; Max-Age=0; Secure; Path=/"} });
  });
  for (const path of ["follow-account","simulated-follows","notifications","notifications/login","analytics",
    "position-follows","trader-requests","simulated-follows/counts"]) {
    for (const method of path.endsWith("counts") ? ["GET"] : ["GET","POST"]) {
      const init = method === "POST" ? { method, body:"{}", headers:{origin:host} } : {};
      const call = fetch => send("/api/" + path, init, fetch ? { PRIVATE_API:{fetch} } : {});
      const result = await call(service);
      assert.equal(await result.text(), "private");
      assert.match(result.headers.get("Set-Cookie"), /Max-Age=0/);
      assert.equal((await call()).status, 503);
      assert.equal((await call(() => { throw Error("interrupted"); })).status, 503);
    }
  }
  assert.equal(service.mock.callCount(), 15);
  assert.equal(external.mock.callCount(), 0);
});
