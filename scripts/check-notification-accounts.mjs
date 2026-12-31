import assert from "node:assert/strict";
import { test } from "node:test";
import { neonConfig } from "@neondatabase/serverless";
import { POST as login } from "../app/api/notifications/login/route.ts";
import { GET as channels, POST as changeChannel } from "../app/api/notifications/route.ts";
import { notificationDevice, notificationDeviceAccount, notificationLoginCode, notificationSessionAccount } from "../lib/notifications/auth.ts";
import { decryptCredentials, encryptCredentials, hashCredentials } from "../lib/notifications/credentials.ts";
import { processUpdate } from "../lib/telegram/webhook.ts";

const endpoint = "https://position-watch.invalid";
const chat = 3412;
const settings = { url: "https://api.day.app/abcdefghijklmnopq" };

function post(body, { cookie = "", origin = endpoint } = {}) {
  return new Request(`${endpoint}/api/notifications`, {
    method: "POST", headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

function get(cookie = "") {
  return new Request(`${endpoint}/api/notifications`, { headers: { Cookie: cookie } });
}

function telegram(code, id = chat, type = "private") {
  return processUpdate({ update_id: 93, message: { chat: { id, type }, from: { id }, text: `/start ${code}` } });
}

test("browser-paired Telegram registration is single-use and channel access is private", async t => {
  t.mock.method(Date, "now", () => 1_797_237_600_000);
  const fixtureEnv = { DATABASE_URL: "postgresql://fixture:fixture@neon.invalid/fixture",
    NOTIFICATION_CREDENTIALS_KEY_NEXT: "67".repeat(32), NOTIFICATION_CREDENTIALS_KEY: "12".repeat(32), TELEGRAM_WEBHOOK_SECRET: "fixture",
    NEXT_PUBLIC_TELEGRAM_BOT_USERNAME: "positionWatchUp_bot" };
  const lastEnv = Object.fromEntries(Object.keys(fixtureEnv).map(key => [key, process.env[key]]));
  const oldFetch = neonConfig.fetchFunction;
  Object.assign(process.env, fixtureEnv);
  t.after(() => {
    neonConfig.fetchFunction = oldFetch;
    for (const [key, value] of Object.entries(lastEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const bindings = new Map();
  let ding = encryptCredentials({ url: "private-url", secret: "private-secret", keyword: "提醒" }, "-42", "dingtalk");
  let databaseCalls = 0;
  const response = (fields, rows) => Response.json({ fields: fields.map(([name, dataTypeID = 25]) => ({ name, dataTypeID })), rows });
  neonConfig.fetchFunction = async (_url, { body }) => {
    const { query, params } = JSON.parse(body);
    if (query.includes("to_regclass('notification_device_ids')")) return response([["ready", 16]], [["t"]]);
    databaseCalls++;
    if (query.includes("INSERT INTO notification_logins")) {
      assert.match(query, /notification_logins.chat_id=EXCLUDED.chat_id/);
      const [code, id] = params;
      if (!bindings.has(code)) bindings.set(code, { id });
      const binding = bindings.get(code);
      return response([["code"]], binding.id === id && !binding.used ? [[code]] : []);
    }
    if (query.includes("UPDATE notification_logins")) {
      assert.match(query, /consumed_at IS NULL/);
      assert.match(query, /INSERT INTO notification_accounts/);
      const binding = bindings.get(params[0]);
      if (!binding || binding.used) return response([["chat_id"]], []);
      binding.used = true;
      return response([["chat_id"]], [[binding.id]]);
    }
    if (query.includes("array_agg(target_id")) {
      assert.match(query, /WHERE chat_id=\$1::bigint/);
      assert.ok([String(chat), "-42"].includes(params[0]));
      return response([["id"], ["provider"], ["target_ids", 1009], ["min_change_pct"], ["last_status"], ["last_status_at"], ["credentials"]],
        params[0] === "-42" ? [["45", "feishu", "{aoying,liuyuan}", "10", null, null, null],
          ["46", "dingtalk", "{aoying}", "5", null, null, ding]] : [["31", "bark", "{aoying}", "5", null, null, null]]);
    }
    if (query.includes("WITH destination")) {
      assert.deepEqual(params, [String(chat), "32", String(chat)]);
      return response([["provider"], ["credentials"], ["allowed", 16]], []);
    }
    assert.fail(`Unexpected SQL: ${query}`);
  };

  assert.equal((await login(post({ action: "start" }, { origin: "https://other.invalid" }))).status, 403);
  assert.equal((await changeChannel(post({ action: "save" }))).status, 401);
  const forged = post({ action: "logout" }, { origin: "https://other.invalid" });
  forged.headers.set("host", "other.invalid");
  assert.equal((await changeChannel(forged)).status, 403);
  assert.equal((await changeChannel(new Request("http://position-watch.invalid/api/notifications", {
    method: "POST", headers: { origin: endpoint, "x-forwarded-proto": "https" },
  }))).status, 403);
  const started = await login(post({ action: "start" }));
  assert.equal(started.status, 200);
  assert.equal(started.headers.get("cache-control"), "private, no-store");
  const { url } = await started.json();
  const start = new URL(url).searchParams.get("start");
  assert.match(start, /^hooks_[\w-]{1,58}$/);
  const header = started.headers.getSetCookie()[0];
  assert.match(header, /^__Host-pw_notification_login=.*HttpOnly; SameSite=Lax; Secure$/);
  const browser = header.split(";")[0];
  assert.deepEqual(await (await channels(get(browser))).json(), { signedIn: false, channels: [], loginPending: true });
  assert.equal((await login(post({ action: "finish" }))).status, 400);
  assert.deepEqual(await telegram(start, chat, "group"), {});
  const tampered = start.slice(0, -1) + (start.endsWith("X") ? "Y" : "X");
  assert.match((await telegram(tampered)).reply.text, /已失效/);
  assert.equal(databaseCalls, 0);
  const empty = await channels(get());
  assert.equal(empty.headers.has("set-cookie"), false);
  assert.deepEqual(await empty.json(), { signedIn: false, channels: [], loginPending: false });
  const device = "__Host-pw_notification_device=" + notificationDevice("-42");
  const value = device.split("=")[1];
  assert.equal(notificationDeviceAccount(value), "-42");
  assert.equal(notificationDeviceAccount(value.replace("-42", "-41")), null);
  assert.equal(notificationSessionAccount(value), null);
  const guest = await (await channels(get(device))).json();
  assert.equal(guest.signedIn, false);
  assert.deepEqual(guest.channels[0].targetIds, ["aoying", "liuyuan"]);
  assert.deepEqual(guest.channels[1], { id: "46", provider: "dingtalk", keyword: "提醒", targetId: "aoying",
    targetIds: ["aoying"], minChangePct: 5, notifyLifecycle: true, notifyPositionChange: true, lastStatus: null, lastStatusAt: null });
  ding = "unreadable";
  const partial = await (await channels(get(device))).json();
  assert.deepEqual(partial.channels, [guest.channels[0], { ...guest.channels[1], keyword: null }]);
  const edit = { action: "save", device: true, provider: "dingtalk", id: "46", url: "", targetIds: ["aoying"] };
  for (const keyword of [null, ["test"], "a\nb", "A".repeat(65)]) {
    const result = await changeChannel(post({ ...edit, keyword }, { cookie: device }));
    assert.equal(result.status, 400);
    assert.deepEqual(await result.json(), { error: "invalid_keyword" });
  }
  for (const targetIds of [[], ["unknown"], ["aoying", "aoying"], ["aoying", "btc"], ["long"], [7]]) {
    assert.equal((await changeChannel(post({ action: "save", device: true, targetIds }, { cookie: device }))).status, 400);
  }
  assert.equal((await changeChannel(post({ action: "save", targetIds: ["aoying"] }, { cookie: device }))).status, 401);
  assert.equal((await login(post({ action: "finish" }, { cookie: browser }))).status, 409);
  const authorized = await telegram(start);
  assert.match(authorized.reply.text, /已授权/);
  assert.match((await telegram(start, chat + 1)).reply.text, /已失效/);
  const finished = await login(post({ action: "finish" }, { cookie: browser }));
  assert.deepEqual(await finished.json(), { signedIn: true });
  assert.equal(finished.status, 200);
  const [sessionHeader, expiredHeader] = finished.headers.getSetCookie();
  assert.match(expiredHeader, /login=; Max-Age=0/);
  assert.match(sessionHeader, /^__Host-pw_notification_session=.*HttpOnly; SameSite=Lax; Secure$/);
  const session = sessionHeader.split(";")[0];
  assert.equal(notificationSessionAccount(session.slice(session.indexOf("=") + 1)), String(chat));
  assert.equal(notificationSessionAccount(session.split("=")[1].replace("3412", "3413")), null);
  assert.equal((await login(post({ action: "finish" }, { cookie: browser }))).status, 409);
  const listed = await channels(get(session + "; " + device));
  assert.deepEqual(await listed.json(), { signedIn: true, channels: [{ id: "31", provider: "bark", targetId: "aoying",
    targetIds: ["aoying"], minChangePct: 5, notifyLifecycle: true, notifyPositionChange: true, lastStatus: null, lastStatusAt: null }] });
  assert.equal((await changeChannel(post({ action: "save", device: true }, { cookie: session + "; " + device }))).status, 401);
  assert.equal((await changeChannel(post({ action: "test", id: "32" }, { cookie: session }))).status, 404);
  assert.equal((await changeChannel(post({ action: "remove", id: "31" }, { cookie: session, origin: "https://other.invalid" }))).status, 403);
  const logout = await changeChannel(post({ action: "logout" }, { cookie: session }));
  assert.match(logout.headers.getSetCookie()[0], /session=; Max-Age=0/);
  assert.equal(notificationLoginCode("1." + "A".repeat(32)), null);

  const encrypted = encryptCredentials(settings, String(chat), "bark");
  assert.notEqual(encrypted, encryptCredentials(settings, String(chat), "bark"));
  assert.deepEqual(decryptCredentials(encrypted, String(chat), "bark"), settings);
  assert.throws(() => decryptCredentials(encrypted, String(chat + 1), "bark"));
  assert.throws(() => decryptCredentials(encrypted, String(chat), "feishu"));
  assert.notEqual(hashCredentials(settings, String(chat), "bark"), hashCredentials(settings, String(chat + 1), "bark"));
});
