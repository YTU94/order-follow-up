import { siteUrl } from "../../lib/site-config.ts";
import { withD1 } from "../../lib/d1.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { neonConfig } from "@neondatabase/serverless";
import { site } from "./worker.mjs";
import { getCache } from "./cache.mjs";

const worker = site({ fetch() { throw Error("unexpected render"); } });
const host = siteUrl;

test("IndexNow only serves the configured public file on the canonical host", async () => {
  const key = randomBytes(16).toString("hex");
  const env = { INDEXNOW_KEY: key };
  const url = host + "/" + key + ".txt";
  const file = await worker.fetch(new Request(url), env);
  assert.equal(file.status, 200);
  assert.match(file.headers.get("content-type"), /^text\/plain/);
  assert.equal(await file.text(), key);
  assert.equal(await (await worker.fetch(new Request(url, { method: "HEAD" }), env)).text(), "");
  assert.equal((await worker.fetch(new Request(url, { method: "POST" }), env)).status, 405);
  assert.equal((await worker.fetch(new Request(url), {})).status, 404);
  assert.equal((await worker.fetch(new Request(url + ".txt"), env)).status, 404);
  assert.equal((await worker.fetch(new Request(url, { headers: { Host: "a.vercel.app" } }), env)).status, 301);
});

test("alternate hosts redirect before rendering, including static overviews and legacy URLs", async () => {
  for (const alternate of ["aoying-position-watch.vercel.app", "branch.vercel.app:443", "other.workers.dev", "linyi798.xyz.example"]) {
    for (const path of ["/", "/trader/shuangfantian", "/trader/shuangfantian?symbol=A%2BB&symbol=C", "/?account=sky", "/sitemap.xml", "//other.test/x"]) {
      const response = await worker.fetch(new Request(host + path, { headers: { Host: alternate } }), {});
      assert.equal(response.status, 301);
      assert.equal(response.headers.get("Location"), "https://linyi798.xyz" + path);
      assert.equal(response.headers.has("X-Robots-Tag"), false);
    }
    const robots = await worker.fetch(new Request("https://" + alternate + "/robots.txt"), {});
    if (alternate === "aoying-position-watch.vercel.app") {
      assert.equal(robots.status, 301);
      assert.equal(robots.headers.get("Location"), siteUrl + "/robots.txt");
      assert.equal(robots.headers.has("X-Robots-Tag"), false);
      continue;
    }
    assert.equal(robots.status, 200);
    assert.equal(robots.headers.get("X-Robots-Tag"), "noindex, nofollow");
    assert.equal(await robots.text(), "User-agent: *\nDisallow: /\n");
  }
  for (const local of ["localhost", "127.0.0.1", "[::1]"]) {
    assert.equal((await worker.fetch(new Request("http://" + local + ":3000/"), {})).status, 503);
  }
});

test("Vercel branch previews remain excluded from indexing", async () => {
  const base = "https://aoying-position-watch-git-feature-team.vercel.app";
  const response = await worker.fetch(new Request(base + "/"), {});
  assert.equal(response.headers.get("X-Robots-Tag"), "noindex, nofollow");
  const robots = await worker.fetch(new Request(base + "/robots.txt"), {});
  assert.equal(await robots.text(), "User-agent: *\nDisallow: /\n");
});

test("public HTTP pages redirect to their HTTPS equivalent without losing account selection", async () => {
  for (const path of ["/trader/btc_xingchen", "/?account=aoying-okx", "/watch/eth", "/sitemap.xml"]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await worker.fetch(new Request(host.replace(/^https:/, "http:") + path, { method }), {});
      assert.equal(response.status, 308);
      assert.equal(response.headers.get("location"), host + path);
    }
  }
});
const send = (path, init, env = {}) => worker.fetch(new Request(host + path, init), env);

test("overview documents and legacy redirects skip Next and D1 only for public, exact URLs", async t => {
  t.mock.property(process, "env", { ...process.env, CF_ARCHIVE_READER: "1" });
  const env = { DATABASE_BACKEND: "d1", D1_ARCHIVE: {}, ASSETS: { fetch(request) {
    const path = new URL(request.url).pathname;
    return new Response(request.method === "HEAD" ? null : path, { headers: { "Content-Type": "text/html" } });
  } } };
  for (const [path, name] of [["/", "home"], ["/trader/sky", "sky"], ["/trader/aoying", "aoying-binance"],
    ["/trader/aoying?platform=okx", "aoying-okx"]]) {
    const result = await send(path, {}, env);
    assert.equal(result.headers.get("X-Aoying-Cache"), "STATIC");
    assert.equal(await result.text(), "/_overviews/" + name + ".html");
    assert.equal(await (await send(path, { method: "HEAD" }, env)).text(), "");
  }
  assert.equal((await send("/_overviews/home.html", {}, env)).status, 404);
  assert.equal((await send("/", {}, { ASSETS: env.ASSETS })).status, 503);
  for (const [query, target] of [["liuyuan_private", "/trader/liuyuan"], ["aoying-okx&tab=changes&symbol=X&symbol=Y",
    "/trader/aoying?platform=okx&tab=changes&symbol=X&symbol=Y"]]) {
    const result = await send("/?account=" + query, {}, env);
    assert.equal(result.status, 301);
    assert.equal(result.headers.get("Location"), host + target);
  }
  const app = site({ fetch: () => new Response("rendered") });
  for (const [path, headers] of [["/?account=unknown"], ["/?account=sky&account=liuyuan"], ["/?symbol=BTCUSDT"],
    ["/trader/sky?tab=closed"], ["/trader/sky?render=1"], ["/trader/unknown"], ["/", { "User-Agent": "Twitterbot" }],
    ["/", { Cookie: "user=1" }], ["/", { RSC: "1" }], ["/", { Accept: "text/x-component" }]]) {
    assert.equal(await (await app.fetch(new Request(host + path, { headers }), env)).text(), "rendered", path);
  }
});

test("telemetry logs only bounded public actions, without D1 or upstream services", async t => {
  const log = t.mock.method(console, "log", () => {});
  const unexpected = t.mock.method(globalThis, "fetch", () => { throw Error("unexpected I/O"); });
  const db = { query: unexpected, batch: unexpected, prepare: unexpected };
  const env = { DATABASE_BACKEND: "d1", D1_ARCHIVE: db, D1_DB: db, PRIVATE_API: { fetch: unexpected } };
  const path = "/api/telemetry";
  assert.equal((await send(path, {}, env)).status, 405);
  async function post(body, headers = {}, overrides = {}) {
    const response = await withD1(db, () => send(path, { method: "POST", body,
      headers: { origin: host, "Content-Type": "application/json", ...headers } }, { ...env, ...overrides }));
    assert.equal(response.status, 204);
    assert.equal(response.body, null);
  }
  const page = { path: "/trader/shuangfantian", lang: "zh" };
  const actions = [
    { event: "switch_trader", trader: "aoying", exchange: "okx" },
    { event: "consensus_drilldown", symbol: "BTC" },
    { event: "copy_consensus_summary", symbol: "ZEC" },
    { event: "generate_report", location: "consensus_card" },
    { event: "generate_report", location: "consensus_modal", symbol: "ETH" },
    { event: "generate_report", location: "account_positions", trader: "sky" },
    { event: "generate_report", location: "position_row", trader: "shuangfantian", symbol: "1000PEPE" },
    { event: "cta_exchange_click", location: "position_row", trader: "sky", symbol: "BTC", exchange: "binance" },
    { event: "cta_exchange_click", location: "position_row", trader: "aoying", symbol: "ZEC", exchange: "okx" },
    { event: "cta_exchange_click", location: "register_card", trader: "sky", exchange: "okx" },
    { event: "copy_ref_code", location: "register_card", trader: "sky", exchange: "binance" },
    { event: "tg_subscribe_click", location: "hero", lang: "en", path: "/" },
    { event: "tg_subscribe_click", location: "empty_position", trader: "shuangfantian" },
    { event: "tg_subscribe_click", location: "consensus_card" },
    { event: "tg_subscribe_click", location: "sidebar" },
    ...["sidebar", "mobile_menu", "register_card", "report_toast", "notify_toast"].map(source => ({ event: "donate_modal_open", source })),
    ...["binance_pay", "okx_pay", "usdt_chain"].map(method => ({ event: "donate_method_switch", method })),
    { event: "donate_action", method: "binance_pay", action: "save_qr" },
    { event: "donate_action", method: "okx_pay", action: "zoom_qr" },
    { event: "donate_action", method: "okx_pay", action: "copy_id" },
    { event: "donate_action", method: "usdt_chain", action: "copy_address" },
  ];
  for (const action of actions) await post(JSON.stringify({ ...page, ...action }));
  const good = JSON.stringify({ ...page, ...actions[1] });
  await post(good.padEnd(1024));
  await post(good.padEnd(1025));
  await post(good, { "content-length": "1025" });
  await post(good, { "content-type": "text/plain" });
  await post(good, { origin: "https://other.test" });
  await post(good, {}, { PRODUCT_ANALYTICS: "off" });
  await post(good, {}, { TELEMETRY_LIMIT: { limit: async () => ({ success: false }) } });
  for (const body of ["{", "null", "[]", "true", "{}"]) await post(body);
  for (const invalid of [{ event: "view" }, { event: "switch_trader", trader: "unknown" },
    { event: "donate_modal_open", source: "unknown" },
    { event: "donate_method_switch", method: "wallet" },
    { event: "donate_action", method: "usdt_chain", action: "copy_id" },
    { event: "donate_action", method: "okx_pay", action: "copy_address" },
    { event: "donate_action", method: "binance_pay", action: "copy_id", payId: "private" },
    { event: "donate_action", method: "usdt_chain", action: "copy_address", address: "private" },
    { event: "generate_report", location: "position_row" }, { event: "tg_subscribe_click", location: "private" },
    { event: "tg_subscribe_click", location: "empty_position" },
    { event: "tg_subscribe_click", location: "sidebar", trader: "sky" },
    { event: "cta_exchange_click", location: "position_row", symbol: "BTC", exchange: "binance" },
    { event: "cta_exchange_click", location: "position_row", trader: "sky", exchange: "binance" },
    { event: "cta_exchange_click", location: "register_card", trader: "sky", exchange: "okx", href: "https://example.org" },
    { event: "copy_ref_code", location: "register_card", trader: "sky", exchange: "binance", code: "BN9678" },
    { event: "copy_ref_code", location: "register_card", trader: "sky", exchange: "other" }]) await post(JSON.stringify({ ...page, ...invalid }));
  for (const invalid of [{ path: "/?secret=1" }, { path: "/admin" },
    { lang: "fr" }, { symbol: ["ETH"] }, { symbol: "BTC\n" }, { symbol: "A".repeat(49) },
    { symbol: null }, { symbol: undefined }, { exchange: "okx" }, { logType: "override" }, { userId: "secret" }])
    await post(JSON.stringify({ ...page, ...actions[1], ...invalid }));
  assert.deepEqual(log.mock.calls.map(call => call.arguments),
    [...actions, actions[1]].map(action => [{ logType: "ux_event", ...page, ...action }]));
  assert.equal(unexpected.mock.callCount(), 0);
});

test("the second hostname never dispatches jobs, webhooks, cross-site writes or arbitrary routes", async t => {
  const upstream = t.mock.method(globalThis, "fetch", () => { throw Error("unexpected request"); });
  for (const path of ["/api/cron/collect", "/api/telegram/poll", "/api/trader-requests/verify", "/api/telegram/webhook",
    "/api/%74elegram/webhook", "//example.com", "/_next/data/test"]) {
    for (const method of ["GET", "POST"]) assert.equal((await send(path, { method })).status, 404);
  }
  for (const origin of ["", "null", "https://other.example", host + ".example"]) {
    assert.equal((await send("/api/notifications", { method: "POST", headers: { origin } })).status, 403);
  }
  assert.equal((await send("/api/consensus", { method: "POST" })).status, 405);
  assert.equal(upstream.mock.callCount(), 0);
});

test("the retired database endpoint never forwards requests to the private service", async t => {
  const fetch = t.mock.fn(() => new Response("unexpected"));
  for (const method of ["GET", "POST"]) {
    const response = await send("/api/database/legacy", {
      method, headers: { origin: host, authorization: "Bearer " + "00".repeat(32) },
    }, { PRIVATE_API: { fetch } });
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  }
  assert.equal(fetch.mock.callCount(), 0);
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
  assert.equal(origin.mock.callCount(), 0);
  assert.deepEqual(await (await read("/api/activity?channel=x&refresh=1")).json(), packet);
  assert.equal(origin.mock.callCount(), 0);
  assert.equal(queries.length, 4);
  for (const { query } of queries) assert.doesNotMatch(query, /\b(INSERT|UPDATE|DELETE|ALTER|CREATE|TRUNCATE)\b/i);
});

test("retired pages redirect and old API clients cannot reach D1 or upstream", async t => {
  t.mock.property(process, "env", { ...process.env, CF_ARCHIVE_READER: "1" });
  const access = t.mock.fn(() => assert.fail("Unexpected feed access"));
  t.mock.method(globalThis, "fetch", access);
  const env = { DATABASE_BACKEND: "d1", D1_ARCHIVE: { query: access, batch: access } };
  for (const key of ["shuqin", "sanma", "yanchi", "fengge"]) {
    const page = await send("/activity/" + key + "?account=sky", {}, env);
    assert.equal(page.status, 301);
    assert.equal(page.headers.get("Location"), host + "/activity");
    for (const path of ["/api/activity?channel=" + key, "/api/activity?cursor=1&channel=" + key,
      "/api/trader-timeline?trader=aoying&links=" + key]) {
      assert.equal((await send(path, {}, env)).status, 410);
    }
  }
  assert.equal(access.mock.callCount(), 0);
});

test("both X channels are archive-only, including cold starts and older pages", async t => {
  const original = process.env;
  process.env = { ...original, CF_ARCHIVE_READER: "1" };
  t.after(() => { process.env = original; });
  const env = { DATABASE_BACKEND: "d1", D1_ARCHIVE: { query: async () => [] } };
  const origin = t.mock.method(globalThis, "fetch", async () => assert.fail("Unexpected origin fetch"));
  for (const key of ["x","btc7875"]) for (const cursor of ["","&cursor=1"]) {
    const response = await send("/api/activity?channel=" + key + cursor, {}, env);
    assert.equal(response.status,503);
    assert.equal((await response.json()).state,"unavailable");
  }
  assert.equal(origin.mock.callCount(),0);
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
      assert.equal(result.headers.get("Cache-Control"), "private, no-store");
      assert.match(result.headers.get("Set-Cookie"), /Max-Age=0/);
      assert.equal((await call()).status, 503);
      assert.equal((await call(() => { throw Error("interrupted"); })).status, 503);
    }
  }
  assert.equal(service.mock.callCount(), 15);
  assert.equal(external.mock.callCount(), 0);
});

test("snapshot cache isolates returned values and expires current and closing snapshots at their own TTL", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const cache = getCache();
  for (const [key, ttl] of [["positions/public-snapshots/v5", 45], ["positions/consensus-close/v2/2026-12-22", 3600]]) {
    await cache.set(key, { rows: [0.000023] }, { ttl });
    (await cache.get(key)).rows.pop();
    t.mock.timers.tick(ttl * 1000 - 1);
    assert.deepEqual(await cache.get(key), { rows: [0.000023] });
    t.mock.timers.tick(1);
    assert.equal(await cache.get(key), null);
  }
  await cache.set("simulated-follows/open-counts/v1", { counts: [] }, { ttl: 30 });
  assert.equal(await cache.get("simulated-follows/open-counts/v1"), null);
});

test("snapshot LRU promotes reads and reuses only unexpired, valid edge JSON", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const edge = new Map();
  const savedCaches = Object.getOwnPropertyDescriptor(globalThis, "caches");
  const match = t.mock.fn(async url => edge.get(url)?.clone());
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { default: {
    match, put: async (url, response) => edge.set(url, response),
  } } });
  t.after(() => { if (savedCaches) Object.defineProperty(globalThis, "caches", savedCaches); else delete globalThis.caches; });
  const cache = getCache();
  const key = i => "positions/consensus-close/test/" + i;
  for (let i = 0; i < 64; i++) await cache.set(key(i), { i }, { ttl: 45 });
  await cache.get(key(0));
  await cache.set(key(64), { i: 64 }, { ttl: 45 });
  await cache.get(key(0));
  assert.equal(match.mock.callCount(), 0);
  t.mock.timers.tick(44_000);
  assert.deepEqual(await cache.get(key(1)), { i: 1 });
  assert.equal(match.mock.callCount(), 1);
  const url = match.mock.calls[0].arguments[0];
  assert.equal(edge.get(url).headers.get("Cache-Control"), "public, max-age=45");
  t.mock.timers.tick(1000);
  assert.equal(await cache.get(key(1)), null);
  await cache.set(key("daily"), { closes: [] }, { ttl: 3600 });
  t.mock.timers.tick(60_000);
  const edgeReads = match.mock.callCount();
  assert.deepEqual(await cache.get(key("daily")), { closes: [] });
  assert.equal(match.mock.callCount(), edgeReads + 1);
  match.mock.mockImplementation(async () => new Response("{", { headers: { "X-Aoying-Snapshot-Expires": String(Date.now() + 1000) } }));
  assert.equal(await cache.get(key(1)), null);
  match.mock.mockImplementation(async () => { throw Error("edge unavailable"); });
  assert.equal(await cache.get(key(1)), null);
  await cache.set("private/session", {}, { ttl: 60 });
  assert.equal(await cache.get("private/session"), null);
  assert.equal(edge.size, 66);
});

test("consensus requests bypassing HTTP cache reuse current and closing D1 reads independently", async t => {
  const original = process.env;
  process.env = { ...original, CF_ARCHIVE_READER: "1" };
  t.after(() => { process.env = original; });
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-23T04:00:00Z") });
  const reads = { current: 0, closes: 0 };
  const env = { DATABASE_BACKEND: "d1", D1_ARCHIVE: { async query({ text }) {
    if (text.includes("watch_daily")) { reads.closes++; return []; }
    reads.current++;
    const now = new Date().toISOString();
    return [{ feed_key: "job/trader-position-archive/liuyuan", packet: { checkedAt: now,
      current: { state: "fresh", snapshot: { source: "公开监测快照", positions: [], updatedAt: now } } } }];
  } } };
  const read = () => send("/api/consensus", { headers: { Cookie: "session=fixture" } }, env);
  assert.equal((await (await read()).json()).state, "fresh");
  await read();
  assert.deepEqual(reads, { current: 1, closes: 1 });
  t.mock.timers.tick(45_000);
  await read();
  assert.deepEqual(reads, { current: 2, closes: 1 });
  t.mock.timers.tick(3_600_000);
  await read();
  assert.deepEqual(reads, { current: 3, closes: 2 });
});

test("only anonymous public HTML and successful public API reads reuse the edge cache", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-23T12:00:00Z") });
  const original = process.env;
  process.env = { ...original, CF_ARCHIVE_READER: "1" };
  const entries = new Map();
  const cache = { match: async key => entries.get(key)?.clone(), put: async (key, res) => entries.set(key, res) };
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { default: cache } });
  t.after(() => { process.env = original; if (descriptor) Object.defineProperty(globalThis, "caches", descriptor); else delete globalThis.caches; });
  let renders = 0, queries = 0;
  const env = { DATABASE_BACKEND: "d1", BOT_INBOUND: "on", PRIVATE_API: { fetch: () => new Response("private") },
    D1_ARCHIVE: { async query() {
      queries++;
      return [{ packet: { state: "fresh", snapshot: { items: [], updatedAt: new Date().toISOString() } }, valid: 1 }];
    } } };
  const app = site({ async fetch(req) {
    const path = new URL(req.url);
    const headers = new Headers({ "Content-Type": "text/html" });
    if (path.searchParams.get("symbol") === "COOKIE") headers.set("Set-Cookie", "session=test");
    if (req.headers.has("RSC")) headers.set("Content-Type", "text/x-component");
    return new Response("render " + ++renders, { headers });
  } }, "build");
  const get = (path, init, ctx) => app.fetch(new Request(host + path, init), env, ctx);
  const path = "/history?account=liuyuan";
  const first = await get(path), second = await get(path);
  assert.equal(first.headers.get("X-Aoying-Cache"), "MISS");
  assert.equal(second.headers.get("X-Aoying-Cache"), "HIT");
  assert.equal(await first.text(), "render 1");
  assert.equal(await second.text(), "render 1");
  assert.equal(await (await get(path, { method: "HEAD" })).text(), "");
  assert.equal(await (await get("/history?account=sky")).text(), "render 2");
  assert.equal(await (await get(path, { headers: { "User-Agent": "Twitterbot" } })).text(), "render 3");
  for (const tab of ["trades", "changes"]) {
    const target = path + "&tab=" + tab;
    assert.equal((await get(target)).headers.get("X-Aoying-Cache"), "MISS");
    assert.equal((await get(target)).headers.get("X-Aoying-Cache"), "HIT");
    assert.equal((await get(target, { headers: { Cookie: "user=a" } })).headers.get("Cache-Control"), "private, no-store");
  }
  for (const target of ["/?tab=trades", "/history?tab=unknown", "/history?tab=changes&tab=trades"]) {
    assert.equal((await get(target)).headers.get("Cache-Control"), "private, no-store");
  }
  for (const headers of [{ Cookie: "user=a" }, { Authorization: "Bearer fixture" }, { RSC: "1" }, { "Next-Router-Prefetch": "1" }]) {
    assert.equal((await get(path, { headers })).headers.get("Cache-Control"), "private, no-store");
  }
  for (const route of ["/?_rsc=1", "/?symbol=COOKIE", "/my-follows", "/notifications", "/api/activity?channel=invalid", "/api/telegram/webhook"]) {
    assert.equal((await get(route)).headers.get("Cache-Control"), "private, no-store", route);
  }
  assert.equal((await get("/api/telegram/webhook", { method: "POST" })).headers.get("Cache-Control"), "private, no-store");
  const api = "/api/activity?channel=x";
  for (const state of ["MISS", "HIT"]) {
    const response = await get(api);
    assert.equal(response.headers.get("X-Aoying-Cache"), state);
    assert.equal(response.headers.get("Cache-Control"), "public, max-age=10, s-maxage=20, stale-while-revalidate=60, no-transform");
    assert.equal(response.headers.has("CDN-Cache-Control"), false);
    assert.equal(response.headers.has("X-Aoying-Cached-At"), false);
  }
  assert.equal(queries, 1);
  const writes = [];
  t.mock.timers.tick(20_000);
  const stale = await get(api, {}, { waitUntil: work => writes.push(work) });
  assert.equal(stale.headers.get("X-Aoying-Cache"), "STALE");
  assert.equal(stale.headers.get("Age"), "20");
  await Promise.all(writes);
  assert.equal((await get(api)).headers.get("Age"), "0");
  assert.equal(queries, 2);
  t.mock.timers.tick(80_000);
  assert.equal((await get(api)).headers.get("X-Aoying-Cache"), "MISS");
  assert.equal(queries, 3);
  assert.equal(entries.size, 6);
  for (const target of ["/api/positions?account=sky&feed=overview&stats=1", "/api/consensus"]) {
    const key = host + "/.aoying-cache/build/d1/json" + target;
    entries.set(key, new Response("old", { headers: { "X-Aoying-Cached-At": String(Date.now() - 20_000) } }));
    const response = await get(target, {}, { waitUntil: task => writes.push(task) });
    assert.notEqual(response.headers.get("X-Aoying-Cache"), "STALE");
    assert.notEqual(await response.text(), "old");
  }
  for (const target of ["/trader/aoying", "/trader/aoying?platform=okx", "/trader/aoying?platform=okx&tab=closed",
    "/trader/sky?tab=changes", "/trader/sky?tab=trades"]) {
    assert.equal((await get(target)).headers.get("X-Aoying-Cache"), "MISS");
    assert.equal((await get(target)).headers.get("X-Aoying-Cache"), "HIT");
    assert.equal((await get(target, { headers: { Cookie: "session=test" } })).headers.get("Cache-Control"), "private, no-store");
  }
  for (const target of ["/trader/sky?platform=okx", "/trader/aoying?platform=okx&platform=okx",
    "/trader/aoying?tab=closed&tab=trades", "/trader/aoying?tab=unknown", "/history?tab=closed"]) {
    assert.equal((await get(target)).headers.get("Cache-Control"), "private, no-store");
  }
});

test("admin fails closed, isolates login cookies and checks auth before dispatching operations", async t => {
  const calls = [];
  const env = { ADMIN_SECRET:"fixture", PRIVATE_API:{
    adminHealth:force=>{calls.push(force);return {accounts:[]};},
    retryAccount:key=>{calls.push(key);return "skipped";},
    testChannel:()=>{calls.push("test");return true;},
  }};
  let cookie = "";
  const post = (action, body, origin=host) => send("/api/admin/"+action, {method:"POST",
    headers:{origin,cookie,"content-type":"application/json"},body:JSON.stringify(body)},env);
  for (const path of ["/admin","/api/admin/login","/api/admin/health"]) assert.equal((await send(path)).status,503);
  assert.equal((await send("/api/admin/health",{},env)).status,401);
  for (const action of ["retry-account","tg-test","smoke-check","unknown/extra"]) assert.equal((await post(action,{})).status,401);
  assert.equal((await post("login",{secret:"fixture"},"https://other.test")).status,403);
  assert.equal((await post("login",{secret:"wrong"})).status,401);
  env.ADMIN_LOGIN_LIMIT = {limit:async()=>({success:false})};
  assert.equal((await post("login",{secret:"fixture"})).status,429);
  delete env.ADMIN_LOGIN_LIMIT;
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-28T00:00:00Z") });
  const login = await post("login",{secret:env.ADMIN_SECRET});
  assert.equal(login.status,200);
  const header = login.headers.get("set-cookie");
  assert.match(header,/^__Host-pw_admin=.*Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict$/);
  assert.doesNotMatch(header,/fixture/);
  cookie=header.split(";")[0];
  const get = (action, value=cookie) => send("/api/admin/"+action,{headers:{cookie:value}},env);
  assert.equal((await get("health",cookie+"x")).status,401);
  assert.equal((await get("retry-account")).status,405);
  assert.equal((await post("health",{})).status,405);
  assert.equal((await post("retry-account",{accountKey:"daily"})).status,400);
  assert.equal((await post("tg-test",{mode:"send"},"https://cross.test")).status,403);
  assert.equal((await post("tg-test",{mode:"other"})).status,400);
  assert.match((await (await post("tg-test",{mode:"dry-run"})).json()).text,/自检/);
  assert.deepEqual(calls,[]);
  assert.equal((await post("tg-test",{mode:"send"})).status,200);
  assert.equal((await post("retry-account",{accountKey:"sky"})).status,409);
  const result = await get("health");
  assert.match(result.headers.get("cache-control"),/private, no-store/);
  assert.equal((await get("health?force=1")).status,200);
  assert.deepEqual(calls,["test","sky",false,true]);

  const fetch = t.mock.method(globalThis,"fetch", async (url,opts)=>{
    assert.equal(new URL(url).origin,host);
    assert.equal(opts.headers,undefined);
    assert.equal(opts.redirect,"manual");
    if(url.endsWith("/robots.txt")) throw Error("timeout");
    return new Response(null,{status:200});
  });
  const smoke = await (await post("smoke-check",{url:"https://other.test"})).json();
  assert.equal(fetch.mock.callCount(),5);
  assert.equal(smoke.results.find(row=>row.path==="/robots.txt").status,0);
  assert.ok(smoke.results.every(row=>row.ms>=0));
  t.mock.timers.tick(30 * 86_400_000 - 1);
  assert.equal((await get("health")).status,200);
  t.mock.timers.tick(1);
  assert.equal((await get("health")).status,401);
});

test("Access requires a verified assertion for the configured application and allowlisted email", async t => {
  const { SignJWT, exportJWK, generateKeyPair } = await import("jose");
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const issuer = "https://team.cloudflareaccess.com", email = "staff@example.test";
  const env = { ADMIN_SECRET:"fixture", ADMIN_ACCESS_EMAILS:"team@test, "+email,
    ADMIN_ACCESS_ISSUER:issuer, ADMIN_ACCESS_AUD:"admin", PRIVATE_API:{adminHealth:()=>({})} };
  t.mock.method(globalThis,"fetch",async url=>{
    assert.equal(String(url),issuer+"/cdn-cgi/access/certs");
    return Response.json({keys:[{...await exportJWK(publicKey),kid:"fixture"}]});
  });
  const token = aud => new SignJWT({email}).setProtectedHeader({alg:"RS256",kid:"fixture"})
    .setIssuer(issuer).setAudience([aud]).setExpirationTime("1m").sign(privateKey);
  const read = async (jwt, value=email) => (await send("/api/admin/health",{headers:{
    "Cf-Access-Authenticated-User-Email":value, "Cf-Access-Jwt-Assertion":jwt,
  }},env)).status;
  assert.equal(await read(""),401);
  assert.equal(await read(await token("another")),401);
  const valid = await token("admin");
  assert.equal(await read(valid,"team@test"),401);
  assert.equal(await read(valid,"outsider@test"),401);
  assert.equal(await read(valid),200);
});

test("admin health shares only a 30-second projection after authentication, including forced refreshes", async t => {
  t.mock.timers.enable({apis:["Date"],now:Date.parse("2026-12-28T06:00:00Z")});
  const entries = new Map();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "caches");
  t.after(() => { if (descriptor) Object.defineProperty(globalThis,"caches",descriptor); else delete globalThis.caches; });
  let reads=0, matches=0;
  const cache = {
    async match(key) { matches++; return entries.get(key)?.clone(); },
    async put(key, value) { entries.set(key, value); },
  };
  Object.defineProperty(globalThis,"caches",{configurable:true,value:{open:async name=>{
    assert.equal(name,"poswatch-admin-health-v1");
    return cache;
  }}});
  const env = {ADMIN_SECRET:"fixture",PRIVATE_API:{adminHealth:()=>({checkedAt:new Date().toISOString(),read:++reads})}};
  const auth=await send("/api/admin/login",{method:"POST",headers:{origin:host,"content-type":"application/json"},
    body:JSON.stringify({secret:"fixture"})},env);
  const cookie=auth.headers.get("set-cookie").split(";")[0];
  async function read(force=false) {
    const r=await send("/api/admin/health"+(force?"?force=1":""),{headers:{cookie}},env);
    assert.equal(r.headers.get("cache-control"),"private, no-store");
    return (await r.json()).read;
  }
  assert.equal(await read(),1);
  assert.equal((await send("/api/admin/health",{},env)).status,401);
  assert.equal(matches,1);
  const [[key,cached]]=entries;
  assert.equal((await send(new URL(key).pathname,{},env)).status,404);
  assert.equal(cached.headers.get("cache-control"),"max-age=30");
  assert.equal(cached.headers.has("set-cookie"),false);
  t.mock.timers.tick(29999);
  assert.equal(await read(),1);
  assert.equal(await read(true),2);
  assert.equal(await read(),2);
  t.mock.timers.tick(30000);
  assert.equal(await read(),3);
});

test("rate limits are per path and IP, before both private writes and lifecycle reads", async t => {
  const keys = [];
  const fetch = t.mock.fn(() => new Response());
  const env = { PRIVATE_API: { fetch }, API_LIMIT: { limit({ key }) { keys.push(key); return { success:false }; } } };
  for (const path of ["/api/notifications", "/api/notifications/login", "/api/follow-account", "/api/analytics", "/api/positions/lifecycle"]) {
    const method = path.endsWith("lifecycle") ? "GET" : "POST";
    const response = await send(path + "?id=ignore", { method, headers: { origin: host, "cf-connecting-ip": "192.0.2.1" } }, env);
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(keys.at(-1), path + ":192.0.2.1");
  }
  assert.equal(fetch.mock.callCount(), 0);
  env.API_LIMIT.limit = () => ({ success:true });
  assert.equal((await send("/api/notifications", {}, env)).status, 200);
  assert.equal(fetch.mock.callCount(), 1);
});

test("public health bypasses rendering and full counts require admin authentication", async t => {
  t.mock.property(process, "env", { ...process.env, CF_ARCHIVE_READER: "1" });
  const sql = [];
  const env = { ADMIN_SECRET: "fixture", PRIVATE_API: {}, DATABASE_BACKEND: "d1", D1_ARCHIVE: {
    query(stmt) { sql.push(stmt.text); return []; },
    batch(list) { return list.map(stmt => ({ results: this.query(stmt) })); },
  } };
  for (const check of ["collectors", "traders", "traders&summary=0", "traders&counts=1"]) {
    const result = await send("/api/health?check=" + check, {}, env);
    assert.equal(result.headers.get("X-Aoying-Source"), "d1");
    assert.equal(result.headers.get("Cache-Control"), "private, no-store");
    const data = await result.json();
    if (check === "collectors") assert.ok(data.tasks.length);
    else assert.equal("snapshots" in data.accounts.sky, false);
  }
  assert.equal((await send("/api/health", {}, env)).status, 400);
  const counts = "/api/admin/health?counts=1";
  assert.equal((await send(counts, {}, env)).status, 401);
  assert.match(sql.join(" "), /EXISTS.*position_snapshots/);
  assert.doesNotMatch(sql.join(" "), /count\(|position_events/i);
  const { loginCookie } = await import("../../lib/admin/auth.ts");
  const cookie = loginCookie("fixture", "fixture").split(";")[0];
  const data = await (await send(counts, { headers: { cookie } }, env)).json();
  assert.equal(data.accounts.sky.closes, 0);
  assert.match(sql.at(-1), /count\(\*\)/);
});

test("5xx logs omit URLs, cookie values and untrusted exception text", async t => {
  const log = t.mock.method(console, "error", () => {});
  const env = { PRIVATE_API: { fetch() { throw Error("D1_ERROR: https://hooks.invalid/secret"); } } };
  const response = await send("/api/notifications?token=secret", { headers: { cookie: "secret" } }, env);
  assert.equal(response.status, 503);
  assert.deepEqual(log.mock.calls[0].arguments, [{ event: "private_request_failed", path: "/api/notifications", error: "D1_ERROR" }]);
});
