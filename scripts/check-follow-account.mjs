import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { testD1 } from "./d1-fixture.mjs";
import { GET, POST } from "../app/api/follow-account/route.ts";
import { followAccountId, followSessionCookie } from "../lib/follows/identity.ts";
import { processUpdate } from "../lib/telegram/webhook.ts";

const origin = "https://position-watch.invalid";
const digest = value => createHash("sha256").update(value).digest("hex");
const cookies = response => response.headers.getSetCookie().map(cookie => cookie.split(";")[0]).join("; ");
const request = (body, cookie = "", from = origin) => new Request(`${origin}/api/follow-account`, body ? {
  method: "POST", headers: { Cookie: cookie, Origin: from, "Content-Type": "application/json" }, body: JSON.stringify(body),
} : { headers: { Cookie: cookie } });

testD1("follow access renews a private cookie and upgrades only the original paired browser", async (t, { db, sql, client }) => {
  const existing = "054d6ec8-562a-4d16-b985-8aa0ef83ef24";
  const vars = { NOTIFICATION_CREDENTIALS_KEY_NEXT: "67".repeat(32), NOTIFICATION_CREDENTIALS_KEY: "89".repeat(32),
    TELEGRAM_WEBHOOK_SECRET: "fixture", NEXT_PUBLIC_TELEGRAM_BOT_USERNAME: "positionWatchUp_bot" };
  const previous = Object.fromEntries(Object.keys(vars).map(key => [key, process.env[key]]));
  Object.assign(process.env, vars);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const query = t.mock.method(client, "query"), batch = t.mock.method(client, "batch");
  assert.deepEqual(await (await GET(request())).json(), { signedIn: false, telegramBound: false, telegramActive: false });
  assert.equal((await POST(request({ action: "init" }, "", "https://unrelated.invalid"))).status, 403);
  assert.equal(query.mock.callCount() + batch.mock.callCount(), 0);

  const created = await POST(request({ action: "init" }));
  assert.equal(created.status, 200);
  assert.match(created.headers.getSetCookie()[0], /^__Host-pw_follow_session=.*; Max-Age=34560000; Path=\/; HttpOnly; SameSite=Lax; Secure$/);
  const createdCookie = cookies(created);
  const createdData = await created.json();
  assert.equal(createdData.signedIn, true);
  assert.equal(createdData.telegramBound, false);
  const [{ id, recovery_digest: backupDigest }] = await sql`SELECT * FROM users`;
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
  const [{ token: tokenDigest, browser_digest: browserDigest }] = await sql`SELECT * FROM tg_bind_tokens`;
  assert.equal(tokenDigest, digest(token.slice(5)));
  assert.equal(browserDigest, digest(proof));
  assert.equal(await (await GET(request(null, pairedCookies))).json().then(body => body.bindingPending), true);
  assert.equal((await (await POST(request({ action: "bind-status" }, pairedCookies))).json()).status, "pending");

  const update = (id, type) => ({ update_id: 21, message: { chat: { id, type }, from: { id }, text: `/start ${token}` } });
  assert.deepEqual(await processUpdate(update(901, "supergroup")), {});
  const confirmation = await processUpdate(update(901, "private"));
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
  assert.equal(db.prepare("SELECT tg_chat_id FROM users").get().tg_chat_id, null);
  await sql`INSERT INTO users(id,tg_chat_id,recovery_digest) VALUES(${existing},'901',${digest("existing")})`;
  const confirmed = await processUpdate(callback(901, payload));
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

testD1("dual-key host renews old cookies, and either recovery token works with only the new key", async (t, { db, sql, client }) => {
  const { followBackupToken } = await import("../lib/follows/identity.ts");
  const { notificationDevice, notificationDeviceAccount, notificationSession, notificationSessionAccount } = await import("../lib/notifications/auth.ts");
  const { encryptCredentials, decryptCredentials } = await import("../lib/notifications/credentials.ts");
  const id = "054d6ec8-562a-4d16-b985-8aa0ef83ef24";
  const previous = { ...process.env };
  t.after(() => {
    for (const k of ["NOTIFICATION_CREDENTIALS_KEY", "NOTIFICATION_CREDENTIALS_KEY_NEXT"]) {
      if (previous[k] === undefined) delete process.env[k]; else process.env[k] = previous[k];
    }
  });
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
  await sql`INSERT INTO users(id,recovery_digest,recovery_digest_alt) VALUES(${id},${digest(oldToken)},${digest(newToken)})`;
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
