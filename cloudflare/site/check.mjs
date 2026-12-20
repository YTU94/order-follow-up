import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "./worker.mjs";
import { siteUrl } from "../../lib/site.ts";

const host = "https://dashboard.example";
const send = (path, init) => worker.fetch(new Request(host + path, init));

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

test("preserve archived positions, cursor, precision, status and Next navigation", async t => {
  const body = '{"quantity":0,"_units":{"quantity":["32",4]}}';
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response(body, {
    headers: { "Set-Cookie": "private=discard", "Cache-Control": "public" },
  }));
  for (const path of ["/?account=liuyuan", "/api/consensus", "/api/positions?feed=history&cursor=db%3A343",
    "/api/positions/lifecycle?account=liuyuan&instrument=ANTUSDT&source=%E5%85%AC", "/api/trader-timeline"]) {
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
  assert.equal((await send("/api/consensus")).status, 503);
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
