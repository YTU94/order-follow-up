import assert from "node:assert/strict";
import { test } from "node:test";
import { neonConfig } from "@neondatabase/serverless";
import { POST as login } from "../app/api/notifications/login/route.ts";
import { GET as channels, POST as changeChannel } from "../app/api/notifications/route.ts";
import { notificationDeviceAccount, notificationLoginCode, notificationSessionAccount } from "../lib/notifications/auth.ts";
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
    NOTIFICATION_CREDENTIALS_KEY: "12".repeat(32), TELEGRAM_WEBHOOK_SECRET: "fixture",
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
  let databaseCalls = 0;
  const response = (fields, rows) => Response.json({ fields: fields.map(([name, dataTypeID = 25]) => ({ name, dataTypeID })), rows });
  neonConfig.fetchFunction = async (_url, { body }) => {
    const { query, params } = JSON.parse(body);
    if (query.includes("to_regclass('notification_device_ids')")) return response([["ready", 16]], [["t"]]);
    if (query.includes("nextval('notification_device_ids')")) return response([["id", 20]], [["-42"]]);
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
      return response([["id"], ["provider"], ["target_ids", 1009], ["min_change_pct"], ["last_status"], ["last_status_at"]],
        params[0] === "-42" ? [["45", "feishu", "{aoying,liuyuan}", "10", null, null]] :
          [["31", "bark", "{aoying}", "5", null, null]]);
    }
    if (query.includes("WITH destination")) {
      assert.deepEqual(params, [String(chat), "32", String(chat)]);
      return response([["provider"], ["credentials"], ["allowed", 16]], []);
    }
    assert.fail(`Unexpected SQL: ${query}`);
  };

  assert.equal((await login(post({ action: "start" }, { origin: "https://other.invalid" }))).status, 403);
  assert.equal((await changeChannel(post({ action: "save" }))).status, 401);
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
  const device = (await channels(get())).headers.getSetCookie()[0].split(";")[0];
  const value = device.split("=")[1];
  assert.equal(notificationDeviceAccount(value), "-42");
  assert.equal(notificationDeviceAccount(value.replace("-42", "-41")), null);
  assert.equal(notificationSessionAccount(value), null);
  const guest = await (await channels(get(device))).json();
  assert.equal(guest.signedIn, false);
  assert.deepEqual(guest.channels[0].targetIds, ["aoying", "liuyuan"]);
  for (const targetIds of [[], ["unknown"], ["aoying", "aoying"], ["aoying", "btc"], ["long"], [7]]) {
    assert.equal((await changeChannel(post({ action: "save", device: true, targetIds }, { cookie: device }))).status, 400);
  }
  assert.equal((await changeChannel(post({ action: "save", targetIds: ["aoying"] }, { cookie: device }))).status, 401);
  assert.equal((await login(post({ action: "finish" }, { cookie: browser }))).status, 409);
  const authorized = await telegram(start);
  assert.match(authorized.reply.text, /已授权/);
  assert.equal(authorized.wake, undefined);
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
    targetIds: ["aoying"], minChangePct: 5, lastStatus: null, lastStatusAt: null }] });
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

test("rotation checks the old destinations and recovery token before staging new encrypted data", async t => {
  const { reencryptChannel, stageRotation } = await import("../lib/notifications/rotation.ts");
  const { recoveryDigest } = await import("../lib/follows/identity.ts");
  const old = Buffer.alloc(32, 13), next = Buffer.alloc(32, 14);
  const id = "054d6ec8-562a-4d16-b985-8aa0ef83ef24";
  const vars = { NOTIFICATION_CREDENTIALS_KEY: old.toString("hex"), NOTIFICATION_CREDENTIALS_KEY_NEXT: next.toString("hex"),
    DATABASE_URL: "postgresql://fixture:fixture@neon.invalid/fixture" };
  const previous = { ...process.env }, fetch = neonConfig.fetchFunction;
  Object.assign(process.env, vars);
  t.after(() => {
    neonConfig.fetchFunction = fetch;
    for (const k of Object.keys(vars)) if (previous[k] === undefined) delete process.env[k]; else process.env[k] = previous[k];
  });
  const row = { chat_id: "-42", provider: "bark", credentials: encryptCredentials(settings, "-42", "bark"),
    credential_hash: hashCredentials(settings, "-42", "bark") };
  assert.throws(() => reencryptChannel({ ...row, chat_id: "-43" }, next));
  assert.throws(() => reencryptChannel({ ...row, credential_hash: "x" }, next));
  const result = obj => ({ fields: Object.keys(obj).map(name => ({ name, dataTypeID: 25 })), rows: [Object.values(obj)] });
  let recovery_digest = "x", writes = 0;
  neonConfig.fetchFunction = async (_, { body }) => {
    const { queries } = JSON.parse(body);
    if (queries[0].query.startsWith("SELECT")) return Response.json({ results: [
      result({ ...row, id: "1", revision: id }), result({ id, recovery_digest }),
    ] });
    writes++;
    assert.match(queries[0].query, /AND revision=/);
    assert.match(queries[1].query, /recovery_digest_alt IS NULL/);
    assert.ok(!body.includes(settings.url));
    const [sealed, hash] = queries[0].params;
    assert.deepEqual(decryptCredentials(sealed, "-42", "bark", next), settings);
    assert.throws(() => decryptCredentials(sealed, "-42", "bark", old));
    assert.equal(hash, hashCredentials(settings, "-42", "bark", next));
    assert.deepEqual(queries[1].params, [recoveryDigest(id, next), id, recovery_digest]);
    return Response.json({ results: [{ fields: [], rows: [] }, { fields: [], rows: [] }] });
  };
  await assert.rejects(stageRotation(), /Recovery digest mismatch/);
  assert.equal(writes, 0);
  recovery_digest = recoveryDigest(id);
  await stageRotation();
  assert.equal(writes, 1);
});
