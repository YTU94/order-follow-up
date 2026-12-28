import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { unstable_dev } from "wrangler";

process.chdir(import.meta.dirname);
const worker = await unstable_dev("worker.mjs", {
  config: "wrangler.jsonc", local: true, ip: "127.0.0.1", port: 18796,
  testScheduled: true,
  experimental: { disableExperimentalWarning: true },
  vars: {
    PRIVATE_MODE: "production", SITE_URL: "http://127.0.0.1:18796",
    DATABASE_BACKEND: "neon",
    NEXT_PUBLIC_TELEGRAM_BOT_USERNAME: "fixture_bot",
    CF_PRIVATE_DATABASE_URL: "postgresql://aoying_cf_private:fixture@fixture.invalid.neon.tech/test?sslmode=require",
    NOTIFICATION_CREDENTIALS_KEY: randomBytes(32).toString("hex"),
    CRON_SECRET: "fixture-only", TELEGRAM_BOT_TOKEN: "fixture-only", TELEGRAM_WEBHOOK_SECRET: "fixture-only",
  },
});
try {
  const scheduled = await worker.fetch("/cdn-cgi/handler/scheduled?cron=*+*+*+*+*");
  assert.equal(scheduled.status, 200, await scheduled.text());
  for (const [path, method, status] of [
    ["notifications/login", "GET", 405], ["position-follows", "GET", 200], ["trader-requests", "GET", 200],
    ["analytics", "POST", 403], ["notifications/login", "POST", 403], ["telegram/webhook", "POST", 401],
    ["cron/collect", "POST", 405], ["database/legacy", "POST", 405],
  ]) {
    const result = await fetch("http://127.0.0.1:18796/api/" + path, { method, headers: { origin: ["cron/collect", "database/legacy"].includes(path) ? "http://127.0.0.1:18796" : "https://other.invalid" } });
    assert.equal(result.status, status, path);
    assert.equal(result.headers.get("Cache-Control"), "private, no-store");
    await result.body?.cancel();
  }
  for (const [path, body, status] of [
    ["analytics", {action:"reject"}, 200], ["analytics", {events:[]}, 403],
    ["notifications/login", {action:"start"}, 200], ["trader-requests", {}, 400], ["position-follows", {}, 400],
  ]) {
    const origin = "http://127.0.0.1:18796";
    const result = await fetch(origin + "/api/" + path, { method:"POST", body:JSON.stringify(body),
      headers:{origin, "content-type":"application/json", cookie:"pw_usage=invalid; pw_notification_session=invalid"} });
    assert.equal(result.status, status, path);
    assert.equal(result.headers.get("Cache-Control"), "private, no-store");
    if (path === "notifications/login") assert.match((await result.json()).url, /^https:\/\/t\.me\/fixture_bot\?/);
    else await result.body?.cancel();
  }
  for (const [body, status] of [["{}", 400], ["x".repeat(65537), 413],
    [JSON.stringify({ update_id: 1, inline_query: { id: "fixture", query: "???" } }), 200]]) {
    const result = await fetch("http://127.0.0.1:18796/api/telegram/webhook", {
      method: "POST", headers: { "x-telegram-bot-api-secret-token": "fixture-only" }, body,
    });
    assert.equal(result.status, status);
    if (status === 200) assert.equal((await result.json()).method, "answerInlineQuery");
    else await result.body?.cancel();
  }
  console.log("Private service route, origin and signed webhook checks passed");
} finally {
  await worker.stop();
}
