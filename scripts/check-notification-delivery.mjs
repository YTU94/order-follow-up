import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { parseNotificationCredentials, sendPositionWebhook, sendWebhookTest } from "../lib/notifications/providers.ts";

const discord = "https://discord.com/api/webhooks/1234567890123456789/" + "a".repeat(68);
const bark = "https://api.day.app/nysrshcqielvoxsa";
const feishu = "https://open.feishu.cn/open-apis/bot/v2/hook/f99fed8d-9b01-4dfe-ab56-21eafc850680";

test("notification destinations are limited to official provider credential paths", () => {
  assert.deepEqual(parseNotificationCredentials("discord", discord), { url: discord.replace("/api/", "/api/v10/") });
  assert.deepEqual(parseNotificationCredentials("bark", bark + "/%E6%B5%8B%E8%AF%95"), { url: bark });
  assert.deepEqual(parseNotificationCredentials("feishu", feishu, " fixture-secret "), { url: feishu, secret: "fixture-secret" });
  for (const address of [
    discord.replace("https://", "http://"), discord.replace("discord.com", "discord.com.example.org"),
    discord.replace("discord.com", "127.0.0.1"), discord.replace("discord.com", "[::1]"),
    discord.replace("discord.com", "discord.com:443"), discord.replace("discord.com", "foo@discord.com"),
    discord.replace("discord.com", "discord.com\\@example.com"), discord.replace("/api/", "/./api/"),
    discord.replace("/api/", "/%2e/api/"), discord + "?wait=false", discord + "#fragment", discord + "/slack",
    discord.replace("/api/", "/not-api/"),
  ]) assert.equal(parseNotificationCredentials("discord", address), null, address);
  assert.equal(parseNotificationCredentials("feishu", feishu, "not\nallowed"), null);
  assert.equal(parseNotificationCredentials("bark", bark, "unexpected-secret"), null);
  assert.equal(parseNotificationCredentials("bark", "https://api.day.app/healthz"), null);
  assert.equal(parseNotificationCredentials("bark", "https://private.example.com/nysrshcqielvoxsa"), null);
  assert.equal(parseNotificationCredentials("feishu", "https://open.larksuite.com/open-apis/bot/v2/hook/f99fed8d-9b01-4dfe-ab56-21eafc850680"), null);
});

test("DingTalk signs the timestamp and PushPlus sends only to WeChat at the fixed endpoint", async t => {
  process.env.NEXT_PUBLIC_APP_URL = "https://positions.example.com";
  const ding = "https://oapi.dingtalk.com/robot/send?access_token=" + "a".repeat(64);
  const token = "ab12".repeat(8);
  const secret = "SEC-fixture";
  for (const invalid of [ding + "&sign=1", ding + "#x", ding.replace("oapi.", "user@oapi."),
    ding.replace("dingtalk.com", "dingtalk.com.invalid"), ding.replace("https:", "http:")]) {
    assert.equal(parseNotificationCredentials("dingtalk", invalid), null);
  }
  assert.equal(parseNotificationCredentials("pushplus", ding), null);
  assert.equal(parseNotificationCredentials("pushplus", token, secret), null);
  const requests = [];
  const results = [{ errcode: 0 }, { errcode: 310000 }, { code: 200, data: "task" }, { code: 905 }];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push([new URL(url), JSON.parse(init.body)]);
    return Response.json(results.shift());
  });
  assert.equal(await sendWebhookTest("dingtalk", { url: ding, secret }), "sent");
  const [[url, payload]] = requests;
  const timestamp = url.searchParams.get("timestamp");
  assert.match(timestamp, /^\d{13}$/);
  assert.equal(url.searchParams.get("sign"), createHmac("sha256", secret).update(timestamp + "\n" + secret).digest("base64"));
  assert.equal(payload.msgtype, "text");
  assert.match(payload.text.content, /持仓观察 · 测试通知/);
  assert.equal(await sendWebhookTest("dingtalk", { url: ding }), "rejected");
  assert.equal(requests[1][0].href, ding);
  const wechat = parseNotificationCredentials("pushplus", token);
  assert.equal(await sendWebhookTest("pushplus", wechat), "sent");
  assert.equal(requests[2][0].href, "https://www.pushplus.plus/send");
  assert.equal(requests[2][1].token, token);
  assert.equal(requests[2][1].channel, "wechat");
  assert.equal(await sendWebhookTest("pushplus", wechat), "rejected");
});

test("provider requests use confirmation, safe mentions, a fixed Bark endpoint and official Feishu signatures", async t => {
  process.env.NEXT_PUBLIC_APP_URL = "https://positions.example.com";
  const requests = [];
  const fetcher = t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    const payload = JSON.parse(options.body);
    requests.push({ url, payload });
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
    if (url.hostname === "discord.com") return Response.json({ id: "789" });
    if (url.hostname === "api.day.app") return Response.json({ code: 200 });
    return Response.json({ code: 0 });
  });
  const event = { targetName: "熬鹰", action: "平仓", symbol: "BTCUSDT", changePct: -100,
    summary: "熬鹰 · OKX · 多仓 · 1 → 0 BTC", detailUrl: "/trader/aoying", at: "2026-12-14T00:00:00.000Z" };
  assert.deepEqual(await sendPositionWebhook("discord", { url: discord }, event), { status: "sent" });
  assert.equal(requests[0].url.searchParams.get("wait"), "true");
  assert.deepEqual(requests[0].payload.allowed_mentions, { parse: [] });
  assert.match(requests[0].payload.content, /平仓.*BTCUSDT[\s\S]*-100%[\s\S]*08:00:00（北京时间）[\s\S]*\/trader\/aoying/);
  assert.equal(await sendWebhookTest("bark", { url: bark }), "sent");
  assert.equal(requests[1].url.href, "https://api.day.app/push");
  assert.equal(requests[1].payload.device_key, "nysrshcqielvoxsa");
  assert.equal(requests[1].payload.url, "https://positions.example.com/notifications");
  assert.equal(await sendWebhookTest("feishu", { url: feishu, secret: "fixture-secret" }), "sent");
  const { payload } = requests[2];
  assert.equal(payload.msg_type, "text");
  assert.equal(payload.sign, createHmac("sha256", `${payload.timestamp}\nfixture-secret`).digest("base64"));
  assert.match(payload.content.text, /持仓观察 · 测试通知/);
  assert.equal(await sendWebhookTest("discord", { url: "https://wrong.example.com/" }), "rejected");
  assert.equal(fetcher.mock.callCount(), 3);
});

test("provider application errors, rate limits and uncertain sends are distinguished", async t => {
  process.env.NEXT_PUBLIC_APP_URL = "https://positions.example.com";
  const responses = [Response.json({ code: 19021 }), Response.json({ StatusCode: 0 }), Response.json({ code: 11232 }),
    Response.json({ code: 400 }), new Response(null, { status: 429, headers: { "retry-after": "45" } }),
    new Response(null, { status: 502 }), Response.json({ unexpected: true })];
  t.mock.method(globalThis, "fetch", async () => responses.shift() ?? Promise.reject(new Error("fixture timeout")));
  const event = { targetName: "熬鹰", action: "加仓", symbol: "BTCUSDT", changePct: 20,
    summary: "持仓变化", detailUrl: "/trader/aoying", at: "2026-12-14T00:00:00.000Z" };
  assert.equal(await sendWebhookTest("feishu", { url: feishu }), "rejected");
  assert.equal(await sendWebhookTest("feishu", { url: feishu }), "sent");
  assert.deepEqual(await sendPositionWebhook("feishu", { url: feishu }, event), { status: "rejected", retryAfter: 60 });
  assert.equal(await sendWebhookTest("bark", { url: bark }), "rejected");
  assert.deepEqual(await sendPositionWebhook("discord", { url: discord }, event), { status: "rejected", retryAfter: 45 });
  assert.equal(await sendWebhookTest("discord", { url: discord }), "unknown");
  assert.equal(await sendWebhookTest("discord", { url: discord }), "unknown");
  assert.equal(await sendWebhookTest("discord", { url: discord }), "unknown");
});
