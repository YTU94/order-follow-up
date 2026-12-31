import { syncDeviceChannels } from "../lib/notifications/sync.ts";
import { GET as me } from "../app/api/me/route.ts";
import { GET as notifications } from "../app/api/notifications/route.ts";
import { notificationDevice, notificationSession } from "../lib/notifications/auth.ts";
import { encryptCredentials, decryptCredentials } from "../lib/notifications/credentials.ts";
import { missingColumns } from "../cloudflare/database/account-identity.mjs";

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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

testD1("dual-key host renews old cookies, and either recovery token works with only the new key", async (t, { sql }) => {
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

testD1("account migration resumes after a partial run and leaves existing users intact", async (t, {db}) => {
  db.exec("ALTER TABLE users DROP COLUMN tg_first_name; ALTER TABLE users DROP COLUMN last_login_at");
  db.prepare("INSERT INTO users(id,recovery_digest) VALUES(?,?)").run("original", digest("backup"));
  const missing = () => missingColumns(db.prepare("PRAGMA table_info(users)").all());
  assert.equal(missing().length, 2);
  db.exec(missing()[0]);
  assert.equal(missing().length, 1);
  for (let i = 0; i < 2; i++) for (const sql of missing()) db.exec(sql);
  assert.deepEqual(missing(), []);
  assert.equal(db.prepare("SELECT id FROM users").get().id, "original");
});

testD1("anonymous /api/me never reads or writes D1, and logout expires both sessions without touching data", async (t, {client}) => {
  const query = t.mock.method(client, "query"), batch = t.mock.method(client, "batch");
  for (const cookie of ["", "__Host-pw_notification_login=pending", "__Host-pw_notification_session=fake; __Host-pw_follow_session=fake"]) {
    const response = await me(request(null, cookie));
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.has("set-cookie"), false);
    assert.deepEqual(await response.json(), { state: "anonymous", user: null, assets: { webhooks: 0, tgMode: null, tgTopics: 0, openFollows: 0 } });
  }
  assert.equal((await POST(request({action:"logout"}, "", "https://other.invalid"))).status, 403);
  const result = await POST(request({action:"logout"}));
  assert.deepEqual(result.headers.getSetCookie().map(c => {
    assert.match(c,/=; Max-Age=0; Path=\/; HttpOnly; SameSite=Lax; Secure$/);
    return c.split("=")[0];
  }).sort(), ["__Host-pw_follow_binding","__Host-pw_follow_session","__Host-pw_notification_login","__Host-pw_notification_session"]);
  assert.equal(query.mock.callCount() + batch.mock.callCount(), 0);
});

testD1("me counts channels, topics and open follows, syncs paired guests and exposes only safe Telegram fields", async (t,{ db, sql }) => {
  t.mock.property(process, "env", { ...process.env, NOTIFICATION_CREDENTIALS_KEY: "34".repeat(32),
    TELEGRAM_WEBHOOK_SECRET: "test", NEXT_PUBLIC_TELEGRAM_BOT_USERNAME: "fixture_bot" });
  const chat = 912345678, device = "-123";
  const profile = async cookie => (await me(request(null, cookie))).json();
  const oldSession = "__Host-pw_notification_session=" + notificationSession(String(chat));
  const guest = cookies(await POST(request({action:"init"})));
  const deviceCookie = "__Host-pw_notification_device=" + notificationDevice(device);
  const browser = guest + "; " + deviceCookie;
  assert.equal((await profile(oldSession)).user.displayName, "Telegram 用户");
  assert.equal((await profile(browser)).state, "anonymous");
  const source = followAccountId(request(null,guest));
  await sql`INSERT INTO user_follows(id,user_id,trader_id,position_ref,symbol,side,entry_price,status,closed_at)
    VALUES('o',${source},'aoying','a','BTC','long','10','OPEN',NULL),('c',${source},'aoying','b','ETH','long','10','CLOSED','2026-01-01')`;
  const saved = { url:"https://api.day.app/private-value" };
  const sealed = encryptCredentials(saved,device,"bark");
  for (const target of ["aoying","liuyuan"]) await sql`INSERT INTO notification_channels(chat_id,provider,credentials,credential_hash,target_id,revision)
    VALUES(${device},'bark',${sealed},'private-hash',${target},'rev')`;
  assert.equal((await profile(deviceCookie)).state, "guest");
  assert.deepEqual(await profile(browser), { state:"guest",user:null,assets:{webhooks:1,tgMode:null,tgTopics:0,openFollows:1} });
  const binding = await POST(request({action:"bind"},browser));
  const {url, confirmationCode} = await binding.json();
  const from = { id:chat, first_name:"  \u202e阿\n明" + "🐳".repeat(70) + "  " };
  const message = { chat:{id:chat,type:"private"},from,text:"/start "+new URL(url).searchParams.get("start") };
  const {reply} = await processUpdate({update_id:1,message});
  assert.ok(reply.text.includes(confirmationCode));
  const data = reply.reply_markup.inline_keyboard[0][0].callback_data;
  await processUpdate({update_id:2,callback_query:{id:"ok",from,message,data}});
  const otherTab = await POST(request({action:"bind-status", confirmationCode:"mismatch"},cookies(binding)));
  assert.equal((await otherTab.json()).status,"expired");
  const bound = await POST(request({action:"bind-status",confirmationCode},cookies(binding)+"; "+deviceCookie));
  const result = await bound.json();
  assert.equal(result.status,"bound");
  assert.equal(result.firstName,"阿明"+"🐳".repeat(62));
  assert.equal(result.displayName,result.firstName);
  assert.equal(result.avatarInitial,"阿");
  assert.ok(Number.isFinite(Date.parse(result.lastLoginAt)));
  assert.equal(result.backupToken,undefined);
  const cloud = cookies(bound);
  assert.doesNotMatch(cloud,/912345678/);
  assert.equal((await profile(guest)).state,"anonymous");
  assert.equal((await profile(deviceCookie)).state,"anonymous");
  assert.equal((await (await notifications(request(null,cloud))).json()).channels.length,1);
  const moved = db.prepare("SELECT chat_id,credentials FROM notification_channels").all();
  assert.equal(moved.length,2);
  for (const row of moved) {
    assert.equal(row.chat_id,String(chat));
    assert.deepEqual(decryptCredentials(row.credentials,row.chat_id,"bark"),saved);
  }
  from.username = "Alice";
  await processUpdate({update_id:3,message:{...message,text:"/start sub_aoying"}});
  await sql`INSERT INTO trader_subscriptions(chat_id,target_id,min_change_pct,cooldown_minutes) VALUES(${String(chat)},'all_traders','0',0)`;
  const view = await profile(cloud);
  assert.equal(view.state,"authenticated");
  assert.equal(view.user.displayName,"@Alice");
  assert.equal(view.user.avatarInitial,"A");
  assert.equal(view.user.telegramBound,true);
  assert.equal(view.user.telegramActive,true);
  assert.deepEqual(view.assets,{webhooks:1,tgMode:"selected",tgTopics:1,openFollows:1});
  assert.deepEqual(await profile(oldSession),view);
  const account = await (await GET(request(null,cloud))).json();
  assert.equal(account.displayName,"@Alice");
  assert.doesNotMatch(JSON.stringify([view,account,result]),/912345678|chat.?id|digest|private-value|private-hash|backupToken|credentials/i);
  await sql`UPDATE users SET is_tg_active=0 WHERE tg_chat_id=${String(chat)}`;
  assert.equal((await profile(cloud)).user.telegramActive,false);
  await POST(request({action:"logout"},cloud));
  assert.equal((await profile(oldSession)).assets.openFollows,1);
});

testD1("cloud conflicts and unreadable guest credentials stay on the device without splitting a provider", async (t, {sql}) => {
  t.mock.property(process,"env",{...process.env,NOTIFICATION_CREDENTIALS_KEY:"70".repeat(32)});
  const cookie = "__Host-pw_notification_device=" + notificationDevice("-10");
  for (const [owner,provider,target] of [["123","bark","btc"],["-10","bark","eth"],["-10","discord","btc"],
    ["-10","discord","eth"],["-10","feishu","btc"]]) {
    const sealed = provider === "discord" && target === "eth" ? "damaged" :
      encryptCredentials({url:"https://example.invalid"},owner,provider);
    await sql`INSERT INTO notification_channels(chat_id,provider,credentials,credential_hash,target_id,revision)
      VALUES(${owner},${provider},${sealed},'fixture',${target},'revision')`;
  }
  for (let i=0;i<2;i++) await syncDeviceChannels(request(null,cookie),"123");
  const rows = await sql`SELECT chat_id,provider FROM notification_channels ORDER BY id`;
  assert.deepEqual(rows.map(row=>[row.chat_id,row.provider]), [
    ["123","bark"],["-10","bark"],["-10","discord"],["-10","discord"],["123","feishu"]]);
});
