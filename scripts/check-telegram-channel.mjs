import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { withD1 } from "../lib/d1.ts";
import { binanceReconstructedPositions } from "../lib/binance.ts";
import { binanceReplaySource } from "../lib/model.ts";
import { marketJson } from "../lib/market-storage.ts";
import { channelSettings, channelTick, reportDue } from "../lib/telegram/channel.ts";
import { positionMessage, sendChannelMessage } from "../lib/telegram/channel-message.ts";
import { processUpdate } from "../lib/telegram/webhook.ts";

process.env.SITE_URL = "https://example.com";
process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME = "example_bot";
const env = { TG_CHANNEL_ENABLED: "true", TG_CHANNEL_ID: "@test_channel", TELEGRAM_BOT_TOKEN: "fixture" };
const start = Date.parse("2026-12-24T00:59:00Z");
const id = -1001234567890;
const channel = { ok: true, result: { id, type: "channel" } };

function fixture(t, options = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../cloudflare/database/schema.sql", import.meta.url), "utf8"));
  db.exec("UPDATE d1_cutover SET accepting_writes=1");
  t.after(() => db.close());
  const sql = { query: async ({ text, params }) => db.prepare(text).all(...params) };
  const settings = channelSettings({ ...env, TG_CHANNEL_DAILY_REPORT_CRON: "0 21 * * *", ...options });
  const calls = [], responses = [];
  const member = { status: "administrator", can_post_messages: true };
  t.mock.method(globalThis, "fetch", async (url, { body }) => {
    if (url.endsWith("/getMe")) return Response.json({ ok: true, result: { id: 123, username: "example_bot" } });
    if (url.endsWith("/getChatMember")) {
      assert.deepEqual(JSON.parse(body), { chat_id: env.TG_CHANNEL_ID, user_id: 123 });
      return Response.json({ ok: true, result: member });
    }
    if (url.endsWith("/getChat")) return Response.json(channel);
    calls.push({ method: url.split("/").pop(), ...JSON.parse(body) });
    const reply = responses.shift();
    if (reply instanceof Error) throw reply;
    return Response.json(reply ?? { ok: true });
  });
  let time = start;
  t.mock.method(Date, "now", () => time);
  function tick(minute, quantity, { account = "aoying-binance", side = "long", source = "币安公开组合", state = "fresh", snapshot, saveOnly = false } = {}) {
    time = start + minute * 60000;
    const updatedAt = new Date(time).toISOString();
    const positions = quantity === 0 ? [] : [{ instrument: "BTCUSDT", unit: "BTC", side, quantity, id: "1", currency: "USDT",
      price: 90000, entry: 80000, pnl: 500, margin: 1000, leverage: 20, closedAt: null, openedAt: null, roi: .5 }];
    const current = { state, snapshot: snapshot ?? { updatedAt, source, positions } };
    db.prepare("INSERT OR REPLACE INTO watch_feed(feed_key,packet) VALUES(?,?)")
      .run("job/trader-position-archive/" + account, marketJson({ checkedAt: updatedAt, current }));
    if (!saveOnly) return withD1(sql, () => channelTick(settings, time));
  }
  return { tick, calls, responses, db, member };
}

test("opt-in, channel id, daily Beijing schedule and dry-run", () => {
  for (const change of [{ TG_CHANNEL_ENABLED: "false" }, { TG_CHANNEL_ENABLED: undefined }, { TG_CHANNEL_ID: "12345" },
    { TG_CHANNEL_ID: "" }, { TELEGRAM_BOT_TOKEN: "" }]) assert.equal(channelSettings({ ...env, ...change }), undefined);
  assert.equal(channelSettings({ ...env, TG_CHANNEL_ENABLED: true, TG_CHANNEL_ID: String(id) }).cooldown, 300000);
  assert.equal(reportDue("0 9,21 * * *", start), false);
  assert.equal(reportDue("0 9,21 * * *", start + 60000), true);
  assert.equal(reportDue("0 9,21 * * *", start + 721 * 60000), true);
  const preview = JSON.parse(execFileSync(process.execPath, ["scripts/telegram-channel.mjs", "--dry-run"], { encoding: "utf8" }));
  assert.equal(preview.length, 2);
  for (const message of preview) assert.equal(new URL(message.reply_markup.inline_keyboard[0][0].url).origin, process.env.SITE_URL);
  assert.match(preview[1].text, /SOL 1\(-1\) \/ 1\(\+1\)/);
  assert.ok(preview.every(p => p.text.startsWith("【模拟测试】") && p.reply_markup.inline_keyboard.flat().length === 2));
});

test("private channel referral opens existing target links without changing group behavior", async () => {
  const update = type => ({ update_id: 101, message: { chat: { id: 11, type }, from: { id: 11 }, text: "/start from_channel" } });
  assert.deepEqual(await processUpdate(update("group")), {});
  const buttons = (await processUpdate(update("private"))).reply.reply_markup.inline_keyboard.flat();
  assert.ok(buttons.some(b => b.url.endsWith("?start=sub_btc")));
  assert.ok(buttons.some(b => b.url.endsWith("?start=sub_aoying")));
});

test("HTML escaping and channel-only delivery", async t => {
  const body = positionMessage([{ action: "开仓", at: new Date(start).toISOString(), symbol: "<A&B>USDT", side: "short",
    traderId: "sky", targetName: "<Sky & Co>", changePct: 100, summary: "a < b" }], { source: binanceReplaySource });
  assert.match(body.text, /&lt;Sky &amp; Co&gt;.*&lt;A&amp;B&gt;（推算）/);
  assert.equal(body.disable_web_page_preview, true);
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true, result: { type: "supergroup", id } }));
  await assert.rejects(sendChannelMessage("fixture", String(id), body), /Expected a channel/);
  assert.equal(fetch.mock.callCount(), 1);
  fetch.mock.mockImplementation(async () => Response.json(channel));
  await assert.rejects(sendChannelMessage("fixture", "@test_channel", body, String(id)), /matches production/);
  assert.equal(fetch.mock.callCount(), 2);
  const sent = [];
  fetch.mock.mockImplementation(async (url, options) => {
    if (url.endsWith("/getChat")) return Response.json(channel);
    sent.push({ method: url.split("/").pop(), ...JSON.parse(options.body) });
    return Response.json({ ok: true });
  });
  await sendChannelMessage("fixture", "@test_channel", { text: "自检" }, "@production");
  assert.deepEqual(sent, [{ method: "sendMessage", chat_id: id, text: "自检" }]);
});

test("a channel without posting permission waits and establishes a silent baseline after access is granted", async t => {
  const { tick, calls, db, member } = fixture(t);
  const access = () => db.prepare("SELECT packet->>'access' AS status FROM watch_feed WHERE feed_key LIKE 'job/telegram-channel/%'").get().status;
  member.can_post_messages = false;
  await tick(0, 0);
  assert.equal(access(), "cannot_post");
  member.can_post_messages = true;
  await tick(1, 100);
  assert.equal(access(), "ready");
  assert.equal(calls.length, 0);
  await tick(2, 0);
  assert.equal(calls.length, 1);
});

test("D1 lease, exact threshold, cooling net change, reversal and no repeated polls", async t => {
  const { tick, calls, db } = fixture(t);
  await tick(0, 100);
  await tick(1, 120);
  assert.equal(calls.length, 0);
  await Promise.all([tick(2, 150), tick(2, 150)]);
  assert.equal(calls.length, 1);
  assert.match(calls[0].text, /加仓 BTC/);
  assert.equal(calls[0].chat_id, id);
  assert.deepEqual(calls[0].reply_markup.inline_keyboard.flat().map(b => b.url),
    ["https://example.com/trader/aoying", "https://t.me/example_bot?start=from_channel"]);
  await tick(3, 20);
  await tick(4, 100);
  await tick(6, 110);
  assert.equal(calls.length, 1);
  await tick(7, 110);
  assert.match(calls[1].text, /150 → 110/);
  await tick(8, 0);
  await tick(9, 110);
  await tick(12, 110);
  assert.equal(calls.length, 2);
  await tick(13, 55, { side: "short" });
  assert.match(calls[2].text, /反向开空仓/);
  await tick(18, 0);
  assert.match(calls[3].text, /平仓前标记价/);
  await tick(19, 0);
  assert.equal(calls.length, 4);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM telegram_deliveries").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM site_watch_feed WHERE feed_key LIKE 'job/telegram-channel/%'").get().n, 0);
});

test("small changes accumulate in a cooling window and the write gate stops dispatch", async t => {
  const { tick, calls, db } = fixture(t);
  await tick(0, 0);
  await tick(1, 100);
  for (let minute = 2; minute <= 6; minute++) await tick(minute, 100 + (minute - 1) * 5);
  assert.equal(calls.length, 2);
  assert.match(calls[1].text, /100 → 125/);
  db.exec("UPDATE d1_cutover SET accepting_writes=0");
  await tick(11, 0);
  assert.equal(calls.length, 2);
});

test("unknown, stale and source changes do not become trades, replay is explicit", async t => {
  const { tick, calls } = fixture(t);
  await tick(0, 1);
  await tick(1, 0, { state: "stale" });
  await tick(2, 1);
  const replay = { source: binanceReplaySource };
  await tick(3, 20, replay);
  await tick(4, null, replay);
  await tick(5, 0, replay);
  assert.equal(calls.length, 0);
  await tick(6, 1, replay);
  assert.equal(calls.length, 0);
  await tick(7, 0);
  await tick(8, 0, replay);
  await tick(9, 1, replay);
  assert.match(calls[0].text, /新开多仓 BTC（推算）/);
});

test("consensus forms, changes and dissolves only with stable coverage", async t => {
  const { tick, calls } = fixture(t);
  const second = { account: "btc_xingchen", saveOnly: true };
  const third = { account: "liuyuan", saveOnly: true };
  for (let i = 0; i < 8; i++) {
    tick(i, i >= 1 && i < 6 ? 1 : 0, second);
    tick(i, i >= 3 && i < 6 ? 1 : 0, third);
    await tick(i, 1);
  }
  assert.deepEqual(calls.filter(c => c.text.includes("共识变化")).map(c => c.text.match(/做多 . → . 人/)[0]),
    ["做多 1 → 2 人", "做多 2 → 1 人"]);
});

test("daily report once per slot, photo 400 falls back to identical text", async t => {
  const { tick, calls, responses } = fixture(t, { TG_CHANNEL_DAILY_REPORT_CRON: "0 9 * * *" });
  responses.push({ ok: false, error_code: 400 });
  await tick(0, 1);
  await tick(1, 1);
  await tick(1, 1);
  assert.deepEqual(calls.map(c => c.method), ["sendPhoto", "sendMessage"]);
  assert.equal(new URL(calls[0].photo).origin, process.env.SITE_URL);
  assert.match(calls[0].photo, /\/cards\/consensus\/[a-f0-9]{20}$/);
  assert.match(calls[0].caption, /每日多空共识战报/);
  assert.equal(calls[1].text, calls[0].caption);
});

test("429 respects retry_after across ticks, stops after two retries, never repeats a timeout", async t => {
  const { tick, calls, responses } = fixture(t, { TG_CHANNEL_COOLDOWN_SECONDS: "0" });
  responses.push(...Array(3).fill({ ok: false, error_code: 429, parameters: { retry_after: 90 } }), Error("unknown"));
  await tick(0, 0);
  for (let minute = 1; minute <= 8; minute++) {
    await tick(minute, 100);
    assert.equal(calls.length, Math.min(3, Math.ceil(minute / 2)));
  }
  await tick(9, 0);
  await tick(10, 0);
  assert.equal(calls.length, 4);
});

test("admin channel status distinguishes confirmed sends from reservations and failed delivery", async t => {
  const { tick, responses, db } = fixture(t, { TG_CHANNEL_COOLDOWN_SECONDS: "0" });
  const saved = () => JSON.parse(db.prepare("SELECT packet FROM watch_feed WHERE feed_key LIKE 'job/telegram-channel/%'").get().packet);
  await tick(0, 1);
  responses.push(Error("unknown"));
  await tick(1, 2);
  assert.equal(saved().lastPushAt, undefined);
  assert.equal(saved().lastError, "delivery_unconfirmed");
  await tick(2, 3);
  assert.equal(saved().lastError, undefined);
  const confirmed = new Date(start + 120000).toISOString();
  assert.equal(saved().lastPushAt, confirmed);
  responses.push({ok:false,error_code:429});
  await tick(3, 4);
  assert.equal(saved().lastError, "telegram_429");
  assert.equal(saved().lastPushAt, confirmed);
});

test("replay waits for the same cycle to settle and never opens again on recovery", async t => {
  const { tick, calls } = fixture(t, { TG_CHANNEL_COOLDOWN_SECONDS: "0" });
  const row = { instrument: "ANTUSDT", side: "short", unit: "ANT" };
  const openedAt = start - 10000;
  const opening = { ...row, at: openedAt, increase: true, quantity: 12, price: 160 };
  const prior = { ...row, openedAt: start - 50000, closedAt: start - 30000 };
  const older = { ...opening, at: start - 40000 };
  const reduction = { ...opening, at: start + 50000, increase: false, quantity: 1 };
  const partial = { ...row, openedAt, updatedAt: reduction.at, closedVolume: 1, closedAt: null };
  const closed = { ...partial, closedAt: start + 200000, closedVolume: 12 };
  async function observe(minute, trades, periods = []) {
    const checkedAt = start + minute * 60000;
    const { snapshot } = binanceReconstructedPositions({
      checkedAt, trades: [...trades, opening, older], periods: [...periods, prior], completePeriods: true,
    }, undefined, [{ symbol: row.instrument, markPrice: 153, time: checkedAt }]);
    await tick(minute, 0, { snapshot });
    return snapshot.positions[0];
  }
  assert.equal((await observe(0, [])).quantity, 12);
  assert.equal((await observe(1, [reduction])).quantity, null);
  assert.equal((await observe(2, [reduction], [partial])).quantity, 11);
  const final = [{ ...reduction, quantity: 11, at: closed.closedAt }, reduction];
  assert.equal((await observe(4, final)).quantity, null);
  assert.equal(calls.length, 0);
  await observe(5, final, [closed]);
  await observe(6, final, [closed]);
  assert.equal(calls.length, 1);
  assert.match(calls[0].text, /平仓 ANT（推算）/);
});

test("a disappearing replay symbol without matching settlement is neither a close nor a new open", async t => {
  const { tick, calls } = fixture(t);
  const replay = { source: binanceReplaySource };
  await tick(0, 12, replay);
  await tick(1, 0, replay);
  await tick(2, 0, replay);
  await tick(3, 12, replay);
  assert.deepEqual(calls, []);
});

test("replay ignores settlement of a different cycle on the same side", async t => {
  const { tick, calls } = fixture(t);
  const source = binanceReplaySource;
  const row = { instrument:"BTCUSDT",id:"1",side:"long",unit:"BTC",quantity:2,openedAt:start-20000,closedAt:null };
  const snapshot = (minute,positions) => ({ source,positions,updatedAt:new Date(start+minute*60000).toISOString(),
    replay:{ settled:{ "BTCUSDT:long":start-40000 } } });
  await tick(0,2,{snapshot:snapshot(0,[row])});
  await tick(1,0,{snapshot:snapshot(1,[])});
  await tick(2,2,{snapshot:snapshot(2,[row])});
  assert.deepEqual(calls,[]);
});

test("provisional sizes, a correction and its recovery cannot publish a trade", async t => {
  const {tick,calls}=fixture(t,{TG_CHANNEL_COOLDOWN_SECONDS:"0"});
  const row={id:"BTCUSDT:short",instrument:"BTCUSDT",side:"short",unit:"BTC",closedAt:null};
  for(const [minute,sizeEvidence,quantity,corrected] of [
    [0,"verified",2],[1,"window",20],[2,"peak",13],[3,"cost",12],[4,"range",15],[5,"realized",11],[6,"verified",9,true],[7,"verified",9],
  ]) await tick(minute,0,{snapshot:{updatedAt:new Date(start+minute*60000).toISOString(),
    source:binanceReplaySource,positions:[{...row,sizeEvidence,quantity,corrected}]}});
  assert.equal(calls.length,0);
});
