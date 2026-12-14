import assert from "node:assert/strict";
import { test } from "node:test";
import { neonConfig } from "@neondatabase/serverless";
import { TelegramInlineSetupError, configureTelegramInline, inlinePlaceholder } from "../lib/telegram/configure-inline.ts";

const app = "https://app.example.test";
const url = app + "/api/telegram/webhook";
const jobKey = "job/telegram-inline-v1";
const env = {
  VERCEL_ENV: "production", DATABASE_URL: "postgresql://fixture:fixture@neon.invalid/fixture",
  TELEGRAM_BOT_TOKEN: "fixture-token", TELEGRAM_WEBHOOK_SECRET: "fixture_secret",
  NEXT_PUBLIC_TELEGRAM_BOT_USERNAME: "positionWatchUp_bot", NEXT_PUBLIC_APP_URL: app,
};

function fixture(t, settings = {}) {
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const previousFetch = neonConfig.fetchFunction;
  Object.assign(process.env, env);
  t.after(() => {
    neonConfig.fetchFunction = previousFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const calls = [];
  const webhook = { url, has_custom_certificate: false, max_connections: 3,
    allowed_updates: ["message", "callback_query", "chat_member"], ...settings.webhook };
  const bot = { username: env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME, supports_inline_queries: false, ...settings.bot };
  let lease, configured = false, databaseCalls = 0;
  let enableFailure = settings.enableFailure;
  const rows = values => Response.json({ fields: [{ name: "feed_key", dataTypeID: 25 }], rows: values });
  neonConfig.fetchFunction = async (_, { body }) => {
    databaseCalls++;
    const { query, params: [key, claim] } = JSON.parse(body);
    assert.equal(key, jobKey);
    if (query.trimStart().startsWith("INSERT INTO watch_feed")) {
      assert.match(query, /packet IS NULL AND watch_feed.lease_until <= now\(\)/);
      if (configured || lease) return rows([]);
      lease = claim;
      return rows([[key]]);
    }
    assert.equal(lease, claim);
    lease = undefined;
    if (query.includes("configured")) configured = true;
    else assert.match(query, /SET lease_id = NULL/);
    return rows([[key]]);
  };
  t.mock.method(console, "info", () => {});
  t.mock.method(globalThis, "fetch", async (input, options) => {
    assert.equal(new URL(input).origin, "https://api.telegram.org");
    assert.equal(options.redirect, "error");
    const method = new URL(input).pathname.split("/").at(-1);
    const body = JSON.parse(options.body);
    calls.push({ method, body });
    let result;
    if (method === "getMe") result = bot;
    else if (method === "getWebhookInfo") result = webhook;
    else if (method === "setWebhook") {
      webhook.allowed_updates = body.allowed_updates;
      result = true;
    } else {
      assert.equal(method, "setMySettings");
      if (enableFailure) {
        enableFailure = false;
        return Response.json({ ok: false, description: "Sensitive upstream data" }, { status: 503 });
      }
      bot.supports_inline_queries = body.supports_inline_queries;
      result = true;
    }
    return Response.json({ ok: true, result });
  });
  return { calls, configured: () => configured, databaseCalls: () => databaseCalls };
}

test("the live bot registers inline updates once without losing other updates or pending messages", async t => {
  const state = fixture(t);
  await Promise.all([configureTelegramInline(), configureTelegramInline()]);
  assert.deepEqual(state.calls.map(call => call.method), [
    "getMe", "getWebhookInfo", "setWebhook", "setMySettings", "getMe", "getWebhookInfo",
  ]);
  assert.deepEqual(state.calls[2].body, {
    url, secret_token: env.TELEGRAM_WEBHOOK_SECRET, max_connections: 3, drop_pending_updates: false,
    allowed_updates: ["message", "callback_query", "chat_member", "inline_query"],
  });
  assert.deepEqual(state.calls[3].body, { supports_inline_queries: true, inline_query_placeholder: inlinePlaceholder });
  assert.equal(state.configured(), true);
  await configureTelegramInline();
  assert.equal(state.calls.length, 6);
});

for (const allowed_updates of [undefined, []]) {
  test("the Telegram default update set does not need webhook re-registration (" +
    (allowed_updates ? "empty" : "absent") + ")", async t => {
    const state = fixture(t, { webhook: { allowed_updates, has_custom_certificate: true } });
    await configureTelegramInline();
    assert.deepEqual(state.calls.map(call => call.method), ["getMe", "getWebhookInfo", "setMySettings", "getMe", "getWebhookInfo"]);
    assert.equal(state.configured(), true);
  });
}

test("preview and unexpected bot identity or webhook settings do not mutate Telegram", async t => {
  const state = fixture(t, { webhook: { url: "https://different.example.test" } });
  process.env.VERCEL_ENV = "preview";
  await configureTelegramInline();
  assert.equal(state.databaseCalls(), 0);
  assert.deepEqual(state.calls, []);
  process.env.VERCEL_ENV = "production";
  await assert.rejects(configureTelegramInline(), { message: "Telegram webhook URL mismatch" });
  assert.deepEqual(state.calls.map(call => call.method), ["getMe", "getWebhookInfo"]);
  assert.equal(state.configured(), false);
});

test("a certificate that cannot be preserved prevents re-registration", async t => {
  const state = fixture(t, { webhook: { has_custom_certificate: true } });
  await assert.rejects(configureTelegramInline(), /certificate or connection limit/);
  assert.deepEqual(state.calls.map(call => call.method), ["getMe", "getWebhookInfo"]);
  assert.equal(state.configured(), false);
});

test("a Telegram error releases the setup for retry and does not leak its response", async t => {
  const state = fixture(t, { enableFailure: true });
  await assert.rejects(configureTelegramInline(), error => error instanceof TelegramInlineSetupError &&
    error.message === "Telegram setMySettings failed (HTTP 503)");
  assert.equal(state.configured(), false);
  await configureTelegramInline();
  assert.equal(state.configured(), true);
  assert.equal(state.calls.filter(call => call.method === "setWebhook").length, 1);
});
