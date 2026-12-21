import assert from "node:assert/strict";
import { test } from "node:test";
import pages from "./public/_worker.js";

const host = "https://aywatch.pages.dev";
const origin = "https://aoying-position-watch.yuanjiankang94.workers.dev";
const send = (path, init, fetch) => pages.fetch(new Request(host + path, init), { SITE: { fetch } });

test("Pages exposes only the production host and refuses cross-origin writes and task endpoints", async () => {
  assert.equal((await pages.fetch(new Request("https://preview.aywatch.pages.dev/"), {})).status, 404);
  for (const path of ["/api/telegram/webhook", "/api/telegram/poll", "/api/cron/collect"])
    assert.equal((await send(path)).status, 404);
  for (const value of ["null", origin, "https://another.pages.dev", ""])
    assert.equal((await send("/api/notifications", { method: "POST", headers: { Origin: value } })).status, 403);
});

test("same-origin login keeps its request body and host-only cookies", async () => {
  const cookie = "__Host-test=fixture; Path=/; Secure; HttpOnly; SameSite=Lax";
  const response = await send("/api/notifications/login", {
    method: "POST", headers: { Origin: host, Cookie: "__Host-test=old" }, body: "{}",
  }, async request => {
    assert.equal(request.url, origin + "/api/notifications/login");
    assert.equal(request.headers.get("Origin"), origin);
    assert.equal(request.headers.get("Cookie"), "__Host-test=old");
    assert.equal(await request.text(), "{}");
    return Response.json({ ok: true }, { headers: { "Set-Cookie": cookie, "Cache-Control": "private, no-store" } });
  });
  assert.deepEqual(response.headers.getSetCookie(), [cookie]);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
});

test("canonical and index links use Pages without touching unrelated scripts or binary responses", async () => {
  for (const type of ["text/html", "application/xml", "text/x-component", "text/plain", "application/javascript", "image/png"]) {
    const result = await send("/activity/btc7875?a=1&b=2", {}, request => {
      assert.equal(request.url, origin + "/activity/btc7875?a=1&b=2");
      return new Response(origin + "/sources", { headers: { "Content-Type": type } });
    });
    assert.equal(await result.text(), (["application/javascript", "image/png"].includes(type) ? origin : host) + "/sources");
  }
  for (const [path, type] of [["/", "text/html"], ["/_next/static/chunks/report.js", "text/javascript"]]) {
    const response = await send(path, {}, () => new Response(origin, { headers: { "Content-Type": type, ETag: "old" } }));
    assert.equal(await response.text(), host);
    assert.equal(response.headers.get("ETag"), null);
  }
  const redirect = await send("/history", {}, () => Response.redirect(origin + "/history?q=1", 308));
  assert.equal(redirect.headers.get("Location"), host + "/history?q=1");
  const denied = await send("//example.com", {}, request => {
    assert.equal(new URL(request.url).origin, origin);
    return Response.redirect("https://example.com/");
  });
  assert.equal(denied.status, 502);
});

test("share cards use the host-specific static images", async () => {
  for (const [path, file] of [["/opengraph-image", "home"], ["/watch/btc/twitter-image", "watch-btc"], ["/cards/strategy/short", "strategy-short"]]) {
    const response = await pages.fetch(new Request(host + path), { ASSETS: { fetch(request) {
      assert.equal(request.url, host + "/share/" + file + ".png");
      return new Response("cover", { headers: { "Content-Type": "image/png" } });
    } } });
    assert.equal(await response.text(), "cover");
  }
});
