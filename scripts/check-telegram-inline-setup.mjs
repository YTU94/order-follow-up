import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptsTelegramUpdates, syncTelegramCommands, telegramSetupApi, TelegramInlineSetupError } from "../lib/telegram/configure-inline.ts";

test("default webhook updates include Inline, explicit allowlists must cover all three types", () => {
  for (const types of [undefined, [], ["message", "callback_query", "inline_query"]]) assert.ok(acceptsTelegramUpdates(types));
  assert.equal(acceptsTelegramUpdates(["message", "callback_query"]), false);
  assert.throws(() => acceptsTelegramUpdates([false]), TelegramInlineSetupError);
});

test("manual bot registration preserves the command menu and never leaks Telegram errors", async t => {
  const existing = { command: "start", description: "原有说明" };
  let menu = [], changes = 0;
  t.mock.method(globalThis, "fetch", async (input, options) => {
    assert.equal(options.redirect, "error");
    const body = JSON.parse(options.body);
    const method = new URL(input).pathname.split("/").at(-1);
    if (method === "getMyCommands") return Response.json({ ok: true, result: body.scope ? menu : [existing] });
    if (method === "setMyCommands") {
      assert.deepEqual(body.scope, { type: "all_private_chats" });
      menu = body.commands;
      changes++;
      return Response.json({ ok: true, result: true });
    }
    return Response.json({ ok: false, description: "sensitive" }, { status: 503 });
  });
  await syncTelegramCommands("fixture");
  await syncTelegramCommands("fixture");
  assert.equal(changes, 1);
  assert.deepEqual(menu[0], existing);
  assert.ok(menu.some(item => item.command === "open_notif"));
  await assert.rejects(telegramSetupApi("fixture","getMe"), { message: "Telegram getMe failed (HTTP 503)" });
});
