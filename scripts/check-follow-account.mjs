import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { neonConfig } from "@neondatabase/serverless";
import { GET, POST } from "../app/api/follow-account/route.ts";
import { followAccountId, followSessionCookie } from "../lib/follows/identity.ts";
import { processUpdate } from "../lib/telegram/webhook.ts";

const origin = "https://position-watch.invalid";
const digest = value => createHash("sha256").update(value).digest("hex");
const cookies = response => response.headers.getSetCookie().map(cookie => cookie.split(";")[0]).join("; ");
const request = (body, cookie = "", from = origin) => new Request(`${origin}/api/follow-account`, body ? {
  method: "POST", headers: { Cookie: cookie, Origin: from, "Content-Type": "application/json" }, body: JSON.stringify(body),
} : { headers: { Cookie: cookie } });

test("follow access renews a private cookie and upgrades only the original paired browser", async t => {
  const existing = "054d6ec8-562a-4d16-b985-8aa0ef83ef24";
  const vars = { DATABASE_URL: "postgresql://fixture:fixture@neon.invalid/fixture", NOTIFICATION_CREDENTIALS_KEY_NEXT: "67".repeat(32), NOTIFICATION_CREDENTIALS_KEY: "89".repeat(32),
    TELEGRAM_WEBHOOK_SECRET: "fixture", NEXT_PUBLIC_TELEGRAM_BOT_USERNAME: "positionWatchUp_bot" };
  const previous = Object.fromEntries(Object.keys(vars).map(key => [key, process.env[key]]));
  Object.assign(process.env, vars);
  const fetch = neonConfig.fetchFunction;
  t.after(() => {
    neonConfig.fetchFunction = fetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const result = (fields, rows) => Response.json({ fields: fields.map(([name, dataTypeID = 25]) => ({ name, dataTypeID })), rows });
  const columns = [["id"], ["telegram_bound", 16], ["is_tg_active", 16]];
  let id, backupDigest, tokenDigest, browserDigest, chatId, queries = 0;
  neonConfig.fetchFunction = async (_url, { body }) => {
    queries++;
    const { query, params } = JSON.parse(body);
    if (query.startsWith("INSERT INTO users")) {
      [id, backupDigest] = params;
      return result([], []);
    }
    if (query.startsWith("SELECT id,") && query.includes("FROM users")) {
      assert.match(query, /merged_into IS NULL/);
      if (params[0] === existing) return result(columns, [[existing, "t", "t"]]);
      if (!chatId && [id, backupDigest].includes(params[0])) return result(columns, [[id, "f", "t"]]);
      return result(columns, []);
    }
    if (query.startsWith("INSERT INTO tg_bind_tokens")) {
      [tokenDigest, browserDigest] = params;
      assert.deepEqual(params.slice(2), ["300", id]);
      return result([["token"]], [[tokenDigest]]);
    }
    if (query.startsWith("SELECT token FROM tg_bind_tokens")) {
      assert.match(query, /expires_at>now\(\) AND bound_user_id IS NULL/);
      return result([["token"]], !chatId && params[0] === tokenDigest ? [[tokenDigest]] : []);
    }
    if (query.startsWith("SELECT bind_follow_telegram")) {
      if (params[0] !== tokenDigest || (chatId && chatId !== params[1])) return result([["wake", 16]], [[null]]);
      chatId = params[1];
      return result([["wake", 16]], [["t"]]);
    }
    assert.match(query, /^WITH paired AS/);
    assert.deepEqual(params, [tokenDigest, browserDigest, id]);
    return result([["bound_user_id"], ...columns], chatId ? [[existing, existing, "t", "t"]] : [[null, null, "f", null]]);
  };

  assert.deepEqual(await (await GET(request())).json(), { signedIn: false, telegramBound: false, telegramActive: false });
  assert.equal((await POST(request({ action: "init" }, "", "https://unrelated.invalid"))).status, 403);
  assert.equal(queries, 0);

  const created = await POST(request({ action: "init" }));
  assert.equal(created.status, 200);
  assert.match(created.headers.getSetCookie()[0], /^__Host-pw_follow_session=.*; Max-Age=34560000; Path=\/; HttpOnly; SameSite=Lax; Secure$/);
  const createdCookie = cookies(created);
  const createdData = await created.json();
  assert.equal(createdData.signedIn, true);
  assert.equal(createdData.telegramBound, false);
  assert.equal(digest(createdData.backupToken), backupDigest);
  assert.equal(followAccountId(request(null, createdCookie)), id);
  assert.equal(followAccountId(request(null, createdCookie.replace(id, existing))), null);
  const restored = await POST(request({ action: "restore", backupToken: createdData.backupToken }));
  assert.equal(followAccountId(request(null, cookies(restored))), id);
  assert.match((await GET(request(null, createdCookie))).headers.getSetCookie()[0], /Max-Age=34560000/);

  const pairing = await POST(request({ action: "bind" }, createdCookie));
  const pairedCookies = cookies(pairing);
  const { url, confirmationCode } = await pairing.json();
  const deepLink = new URL(url);
  assert.match(confirmationCode, /^\d{6}$/);
  assert.equal(deepLink.host, "t.me");
  const token = deepLink.searchParams.get("start");
  assert.match(token, /^bind_[\w-]{32}$/);
  const proof = pairing.headers.getSetCookie()[1].split(";")[0].split(".")[1];
  assert.equal(tokenDigest, digest(token.slice(5)));
  assert.equal(browserDigest, digest(proof));
  assert.equal(await (await GET(request(null, pairedCookies))).json().then(body => body.bindingPending), true);
  assert.equal((await (await POST(request({ action: "bind-status" }, pairedCookies))).json()).status, "pending");

  const update = (id, type) => ({ update_id: 21, message: { chat: { id, type }, from: { id }, text: `/start ${token}` } });
  assert.deepEqual(await processUpdate(update(901, "supergroup")), {});
  const confirmation = await processUpdate(update(901, "private"));
  assert.equal(confirmation.wake, undefined);
  assert.ok(confirmation.reply.text.includes(confirmationCode));
  const [{ text, callback_data: payload }] = confirmation.reply.reply_markup.inline_keyboard[0];
  assert.equal(text, "确认绑定或找回");
  assert.ok(Buffer.byteLength(payload) <= 64);
  assert.equal((await (await POST(request({ action: "bind-status" }, pairedCookies))).json()).status, "pending");
  const callback = (id, data) => ({ update_id: 22, callback_query: { id: "fixture", from: { id }, data,
    message: { chat: { id, type: "private" } } } });
  assert.match((await processUpdate(callback(902, payload))).reply.text, /已失效/);
  const forged = payload.slice(0, -1) + (payload.endsWith("A") ? "B" : "A");
  assert.match((await processUpdate(callback(901, forged))).reply.text, /已失效/);
  assert.equal(chatId, undefined);
  const confirmed = await processUpdate(callback(901, payload));
  assert.equal(confirmed.wake, true);
  assert.equal(confirmed.reply.method, "answerCallbackQuery");
  assert.equal((await (await POST(request({ action: "bind-status" }, createdCookie))).json()).status, "expired");
  const bound = await POST(request({ action: "bind-status" }, pairedCookies));
  assert.equal((await bound.json()).status, "bound");
  assert.equal(followAccountId(request(null, cookies(bound))), existing);
  assert.match(bound.headers.getSetCookie()[1], /pw_follow_binding=; Max-Age=0/);
  assert.equal((await POST(request({ action: "restore", backupToken: createdData.backupToken }))).status, 401);

  const originalNow = Date.now;
  const expiredCookie = t.mock.method(Date, "now", () => originalNow() - 401 * 24 * 60 * 60_000);
  const issued = followSessionCookie(request(), existing).split(";")[0];
  expiredCookie.mock.restore();
  assert.equal(followAccountId(request(null, issued)), null);
});

test("dual-key host renews old cookies, and either recovery token works with only the new key", async t => {
  const { followBackupToken } = await import("../lib/follows/identity.ts");
  const { notificationDevice, notificationDeviceAccount, notificationSession, notificationSessionAccount } = await import("../lib/notifications/auth.ts");
  const { encryptCredentials, decryptCredentials } = await import("../lib/notifications/credentials.ts");
  const id = "054d6ec8-562a-4d16-b985-8aa0ef83ef24";
  const previous = { ...process.env }, fetch = neonConfig.fetchFunction;
  t.after(() => {
    neonConfig.fetchFunction = fetch;
    for (const k of ["DATABASE_URL", "NOTIFICATION_CREDENTIALS_KEY", "NOTIFICATION_CREDENTIALS_KEY_NEXT"]) {
      if (previous[k] === undefined) delete process.env[k]; else process.env[k] = previous[k];
    }
  });
  process.env.DATABASE_URL = "postgresql://fixture:fixture@neon.invalid/fixture";
  process.env.NOTIFICATION_CREDENTIALS_KEY = "12".repeat(32);
  delete process.env.NOTIFICATION_CREDENTIALS_KEY_NEXT;
  const settings = { url: "https://api.day.app/abcdefghijklmnopq" };
  const oldDevice = notificationDevice("-42"), oldSession = notificationSession("42");
  const oldCookie = followSessionCookie(request(), id).split(";")[0];
  const legacy = encryptCredentials(settings, "-42", "bark"), oldToken = followBackupToken(id);
  process.env.NOTIFICATION_CREDENTIALS_KEY_NEXT = "34".repeat(32);
  assert.equal(notificationDeviceAccount(oldDevice), "-42");
  assert.equal(notificationSessionAccount(oldSession), "42");
  assert.equal(followAccountId(request(null, oldCookie)), id);
  assert.deepEqual(decryptCredentials(legacy, "-42", "bark"), settings);
  assert.throws(() => decryptCredentials(legacy, "-41", "bark"));
  const newToken = followBackupToken(id), current = encryptCredentials(settings, "-42", "bark");
  const renewed = followSessionCookie(request(), id).split(";")[0], newDevice = notificationDevice("-42");
  assert.notEqual(oldToken, newToken);
  process.env.NOTIFICATION_CREDENTIALS_KEY = process.env.NOTIFICATION_CREDENTIALS_KEY_NEXT;
  delete process.env.NOTIFICATION_CREDENTIALS_KEY_NEXT;
  assert.equal(notificationDeviceAccount(oldDevice), null);
  assert.equal(notificationDeviceAccount(newDevice), "-42");
  assert.equal(followAccountId(request(null, oldCookie)), null);
  assert.equal(followAccountId(request(null, renewed)), id);
  assert.throws(() => decryptCredentials(legacy, "-42", "bark"));
  assert.deepEqual(decryptCredentials(current, "-42", "bark"), settings);
  neonConfig.fetchFunction = async (_, { body }) => {
    const { query, params } = JSON.parse(body);
    assert.match(query, /recovery_digest=\$1 OR recovery_digest_alt=\$2\) AND merged_into IS NULL/);
    const match = params[0] === digest(oldToken) || params[1] === digest(newToken);
    return Response.json({ fields: [{ name: "id", dataTypeID: 25 }], rows: match ? [[id]] : [] });
  };
  for (const backupToken of [oldToken, newToken]) {
    const res = await POST(request({ action: "restore", backupToken }));
    assert.equal(followAccountId(request(null, cookies(res))), id);
    assert.equal((await res.json()).backupToken, newToken);
  }
  assert.equal((await POST(request({ action: "restore", backupToken: "x".repeat(43) }))).status, 401);
  process.env.NOTIFICATION_CREDENTIALS_KEY_NEXT = "malformed";
  assert.equal(notificationDeviceAccount(newDevice), null);
  assert.throws(() => decryptCredentials(current, "-42", "bark"));
});
