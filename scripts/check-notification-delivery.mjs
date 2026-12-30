import { siteName } from "../lib/site-config.ts";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { profiles } from "../lib/catalog.ts";
import { parseNotificationCredentials, sendPositionWebhook, sendWebhookTest } from "../lib/notifications/providers.ts";
import { observationEvents, quantities } from "../lib/telegram/events.ts";

const discord = "https://discord.com/api/webhooks/1234567890123456789/" + "a".repeat(68);
const bark = "https://api.day.app/nysrshcqielvoxsa";
const feishu = "https://open.feishu.cn/open-apis/bot/v2/hook/f99fed8d-9b01-4dfe-ab56-21eafc850680";
const ding = "https://oapi.dingtalk.com/robot/send?access_token=" + "a".repeat(64);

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

process.env.SITE_URL = "https://positions.example.com";

test("DingTalk uses the saved keyword for tests and alerts, defaulting to DT for old subscriptions", async t => {
  const messages = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const payload = JSON.parse(init.body);
    assert.equal(payload.msgtype, "markdown");
    messages.push(payload.markdown);
    return Response.json({ errcode: 0 });
  });
  const event = { targetName: "熬鹰", action: "开仓", symbol: "ETHUSDC",
    changePct: 100, summary: "多仓", detailUrl: "/trader/aoying", at: "2026-12-14T00:00:00.000Z" };
  for (const [keyword, expected] of [[undefined, "DT"], ["  ", "DT"], ["  提醒Ab  ", "提醒Ab"], ["dt", "dt"], ["Desk_A", "Desk_A"]]) {
    await sendWebhookTest("dingtalk", { url: ding, keyword });
    await sendPositionWebhook("dingtalk", { url: ding, keyword }, event);
    const [testMessage, positionMessage] = messages.splice(0);
    assert.equal(testMessage.title, `【${expected}】${siteName} · 测试通知`);
    assert.equal(positionMessage.title, `【${expected}】熬鹰 · 开仓 · ETHUSDC`);
    const tag = `【${expected.replaceAll("_", "\\_")}】`;
    assert.ok(testMessage.text.startsWith(`### ${tag}${siteName} · 测试通知`));
    assert.ok(positionMessage.text.includes(`**熬鹰** ${tag}`));
    assert.match(positionMessage.text, /- \*\*详情\*\* 多仓\n- \*\*事件时间\*\* 2026\/12\/14 08:00:00（北京时间）/);
  }
  for (const keyword of ["a\nb", "a\u2028b", "A".repeat(65), 42]) {
    assert.deepEqual(await sendWebhookTest("dingtalk", { url: ding, keyword }), { status: "rejected" });
  }
  assert.equal(messages.length, 0);
});

test("DingTalk renders observed position fields and labels the pre-close snapshot", async t => {
  const messages = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    messages.push(JSON.parse(init.body));
    return Response.json({ errcode: 0 });
  });
  const profile = profiles.find(p => p.key === "chaodi_jiedao");
  const source = "币安公开组合";
  const position = { id: "fixture", instrument: "SKHYNIXUSDT", side: "short", unit: "SKHYNIX", quantity: 17.02,
    leverage: 15, currency: "USDT", entry: 872.37, price: 872.62, margin: 990.13, pnl: -4.21, roi: -.0043, openedAt: null };
  const before = { source, at: "2026-12-22T12:37:20Z", holdings: [] };
  const opened = { source, at: "2026-12-22T12:38:20Z", holdings: quantities({ source, positions: [position] }) };
  const closed = { ...before, at: "2026-12-22T12:39:20Z" };
  const [openAlert] = observationEvents(profile, before, opened);
  const [closeAlert] = observationEvents(profile, opened, closed);
  for (const event of [openAlert, closeAlert]) {
    assert.deepEqual(await sendPositionWebhook("dingtalk", { url: ding }, event), { status: "sent" });
  }
  assert.deepEqual(messages[0], { msgtype: "markdown", markdown: {
    title: "【DT】Eth孙满仓 · 币安 · 开仓 · SKHYNIXUSDT",
    text: ["### 🆕【新开头仓】Eth孙满仓 · 币安 | 开空 SKHYNIX", "", "**Eth孙满仓 · 币安** 【DT】", "",
      "- **合约** SKHYNIXUSDT · 15x", "- **方向** 做空 🟥", "- **持仓量** 0 → 17.02 SKHYNIX（+100%）",
      "- **开仓均价** 872.37 USDT", "- **标记价** 872.62 USDT", "- **保证金** 990.13 USDT",
      "- **浮动盈亏** -4.21 USDT（-0.43%）", "- **观察时间** 2026/12/22 20:38:20（北京时间）", "",
      "[查看完整持仓与图表](https://positions.example.com/trader/chaodi_jiedao)",
    ].join("\n"),
  } });
  assert.match(messages[1].markdown.text, /^### 🚨 平仓提醒/);
  assert.match(messages[1].markdown.text, /\*\*持仓量\*\* 17\.02 → 0 SKHYNIX（-100%）/);
  assert.match(messages[1].markdown.text, /\*\*平仓前标记价\*\* 872\.62 USDT\n- \*\*平仓前保证金\*\* 990\.13 USDT\n- \*\*平仓前浮动盈亏\*\* -4\.21 USDT/);
  assert.match(messages[1].markdown.text, /\*\*平仓前采样\*\* 2026\/12\/22 20:38:20\n- \*\*观察时间\*\* 2026\/12\/22 20:39:20（北京时间）/);
});

test("DingTalk distinguishes keyword failures from other 310000 errors without exposing provider messages", async t => {
  const fetcher = t.mock.method(globalThis, "fetch");
  const mismatch = { status: "rejected", reason: "keyword_mismatch" };
  for (const [errmsg, expected] of [
    ["keywords not in content, more: private details", mismatch], ["关键词不在消息内容中", mismatch],
    ["sign not match", { status: "rejected" }], ["ip 192.0.2.1 not in whitelist", { status: "rejected" }],
  ]) {
    fetcher.mock.mockImplementation(async () => Response.json({ errcode: 310000, errmsg }));
    assert.deepEqual(await sendWebhookTest("dingtalk", { url: ding }), expected, errmsg);
  }
});

test("DingTalk signs the timestamp and PushPlus sends only to WeChat at the fixed endpoint", async t => {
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
  assert.deepEqual(await sendWebhookTest("dingtalk", { url: ding, secret }), { status: "sent" });
  const [[url, payload]] = requests;
  const timestamp = url.searchParams.get("timestamp");
  assert.match(timestamp, /^\d{13}$/);
  assert.equal(url.searchParams.get("sign"), createHmac("sha256", secret).update(timestamp + "\n" + secret).digest("base64"));
  assert.equal(payload.msgtype, "markdown");
  assert.equal(payload.markdown.text, `### 【DT】${siteName} · 测试通知\n\n通知渠道已连通。\n\n[打开通知设置](https://positions.example.com/notifications)`);
  assert.deepEqual(await sendWebhookTest("dingtalk", { url: ding }), { status: "rejected" });
  assert.equal(requests[1][0].href, ding);
  const wechat = parseNotificationCredentials("pushplus", token);
  assert.deepEqual(await sendWebhookTest("pushplus", wechat), { status: "sent" });
  assert.equal(requests[2][0].href, "https://www.pushplus.plus/send");
  assert.equal(requests[2][1].token, token);
  assert.equal(requests[2][1].channel, "wechat");
  assert.deepEqual(await sendWebhookTest("pushplus", wechat), { status: "rejected" });
});

test("provider requests use confirmation, safe mentions, a fixed Bark endpoint and official Feishu signatures", async t => {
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
  assert.deepEqual(await sendWebhookTest("bark", { url: bark }), { status: "sent" });
  assert.equal(requests[1].url.href, "https://api.day.app/push");
  assert.equal(requests[1].payload.device_key, "nysrshcqielvoxsa");
  assert.equal(requests[1].payload.url, "https://positions.example.com/notifications");
  assert.deepEqual(await sendWebhookTest("feishu", { url: feishu, secret: "fixture-secret" }), { status: "sent" });
  const { payload } = requests[2];
  assert.equal(payload.msg_type, "text");
  assert.equal(payload.sign, createHmac("sha256", `${payload.timestamp}\nfixture-secret`).digest("base64"));
  assert.ok(payload.content.text.startsWith(`${siteName} · 测试通知`));
  assert.ok(payload.content.text.includes("持仓观察"));
  assert.deepEqual(await sendWebhookTest("discord", { url: "https://wrong.example.com/" }), { status: "rejected" });
  assert.equal(fetcher.mock.callCount(), 3);
});

test("provider application errors, rate limits and uncertain sends are distinguished", async t => {
  const responses = [Response.json({ code: 19021 }), Response.json({ StatusCode: 0 }), Response.json({ code: 11232 }),
    Response.json({ code: 400 }), new Response(null, { status: 429, headers: { "retry-after": "45" } }),
    new Response(null, { status: 502 }), Response.json({ unexpected: true })];
  t.mock.method(globalThis, "fetch", async () => responses.shift() ?? Promise.reject(new Error("fixture timeout")));
  const event = { targetName: "熬鹰", action: "加仓", symbol: "BTCUSDT", changePct: 20,
    summary: "持仓变化", detailUrl: "/trader/aoying", at: "2026-12-14T00:00:00.000Z" };
  assert.deepEqual(await sendWebhookTest("feishu", { url: feishu }), { status: "rejected" });
  assert.deepEqual(await sendWebhookTest("feishu", { url: feishu }), { status: "sent" });
  assert.deepEqual(await sendPositionWebhook("feishu", { url: feishu }, event), { status: "rejected", retryAfter: 60 });
  assert.deepEqual(await sendWebhookTest("bark", { url: bark }), { status: "rejected" });
  assert.deepEqual(await sendPositionWebhook("discord", { url: discord }, event), { status: "rejected", retryAfter: 45 });
  assert.deepEqual(await sendWebhookTest("discord", { url: discord }), { status: "unknown" });
  assert.deepEqual(await sendWebhookTest("discord", { url: discord }), { status: "unknown" });
  assert.deepEqual(await sendWebhookTest("discord", { url: discord }), { status: "unknown" });
});

test("the same alert preserves all five webhook payloads and both required keywords", async t => {
  const event = { targetName: "熬鹰", action: "加仓", symbol: "BTCUSDT", changePct: 25,
    summary: "持仓变化", detailUrl: "/trader/aoying", at: "2026-12-14T00:00:00.000Z" };
  const link = "https://positions.example.com/trader/aoying";
  const title = "熬鹰 · 加仓 · BTCUSDT";
  const body = "合约 BTCUSDT\n数量变动 +25%\n详情 持仓变化\n事件时间 2026/12/14 08:00:00（北京时间）";
  const content = [title, body, link].join("\n");
  const token = "ab12".repeat(8);
  const payloads = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    payloads.push(JSON.parse(init.body));
    return Response.json({ok:true});
  });
  for (const [provider, url] of Object.entries({ dingtalk:ding, feishu, pushplus:"", discord, bark })) {
    await sendPositionWebhook(provider, { url, token }, event);
  }
  assert.deepEqual(payloads, [
    {msgtype:"markdown",markdown:{title:"【DT】" + title,text:[
      "### ➕ 加仓提醒", "", "**熬鹰** 【DT】", "", "- **合约** BTCUSDT", "- **数量变动** +25%",
      "- **详情** 持仓变化", "- **事件时间** 2026/12/14 08:00:00（北京时间）", "", "[查看完整持仓与图表](" + link + ")",
    ].join("\n")}},
    {msg_type:"text",content:{text:content + "\n持仓观察"}},
    {token,channel:"wechat",template:"txt",title,content:body + "\n" + link},
    {content,allowed_mentions:{parse:[]},flags:4},
    {device_key:"nysrshcqielvoxsa",title,body,url:link,group:siteName},
  ]);
});
