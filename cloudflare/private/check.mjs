import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { unstable_dev } from "wrangler";

process.chdir(import.meta.dirname);
const worker = await unstable_dev("worker.mjs", {
  config: "wrangler.jsonc", local: true, ip: "127.0.0.1", port: 18796,
  experimental: { disableExperimentalWarning: true },
  vars: {
    PRIVATE_MODE: "production", NEXT_PUBLIC_APP_URL: "http://127.0.0.1:18796",
    NEXT_PUBLIC_TELEGRAM_BOT_USERNAME: "fixture_bot",
    CF_PRIVATE_DATABASE_URL: "postgresql://aoying_cf_private:fixture@fixture.invalid.neon.tech/test?sslmode=require",
    NOTIFICATION_CREDENTIALS_KEY: randomBytes(32).toString("hex"),
    CRON_SECRET: "fixture-only", TELEGRAM_BOT_TOKEN: "fixture-only", TELEGRAM_WEBHOOK_SECRET: "fixture-only",
  },
});
try {
  for (const [path, method, status] of [
    ["notifications/login", "GET", 405], ["position-follows", "GET", 200], ["trader-requests", "GET", 200],
    ["analytics", "POST", 403], ["notifications/login", "POST", 403], ["telegram/webhook", "POST", 401],
    ["cron/collect", "POST", 405],
  ]) {
    const result = await fetch("http://127.0.0.1:18796/api/" + path, { method, headers: { origin: path === "cron/collect" ? "http://127.0.0.1:18796" : "https://other.invalid" } });
    assert.equal(result.status, status, path);
    await result.body?.cancel();
  }
  console.log("Private service route and origin checks passed");
} finally {
  await worker.stop();
}
