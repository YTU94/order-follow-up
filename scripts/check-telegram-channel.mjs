import { addOkx } from "./okx-fixture.mjs";
import { testD1 } from "./d1-fixture.mjs";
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
import { boardMessage } from "../lib/telegram/channel-board.ts";
import { escapeHtml } from "../lib/telegram/events.ts";
import { hashtag, positionMessage, sendChannelMessage } from "../lib/telegram/channel-message.ts";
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
  const settings = channelSettings({ ...env, TG_PINNED_BOARD_ENABLED: "false", TG_CHANNEL_DAILY_REPORT_CRON: "0 21 * * *", ...options });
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
  const direct = diffs => withD1(sql, () => channelTick(settings, time, time, diffs));
  const saved = () => JSON.parse(db.prepare("SELECT packet FROM watch_feed WHERE feed_key LIKE 'job/telegram-channel/%'").get().packet);
  return { tick, calls, responses, db, member, saved, direct };
}

test("opt-in, channel id, daily Beijing schedule and dry-run", () => {
  for (const change of [{ TG_CHANNEL_ENABLED: "false" }, { TG_CHANNEL_ENABLED: undefined }, { TG_CHANNEL_ID: "12345" },
    { TG_CHANNEL_ID: "" }, { TELEGRAM_BOT_TOKEN: "" }]) assert.equal(channelSettings({ ...env, ...change }), undefined);
  assert.equal(channelSettings({ ...env, TG_CHANNEL_ENABLED: true, TG_CHANNEL_ID: String(id) }).cooldown, 120000);
  assert.equal(reportDue("0 9,21 * * *", start), false);
  assert.equal(reportDue("0 9,21 * * *", start + 60000), true);
  assert.equal(reportDue("0 9,21 * * *", start + 721 * 60000), true);
  const preview = JSON.parse(execFileSync(process.execPath, ["scripts/telegram-channel.mjs", "--dry-run"], { encoding: "utf8" }));
  assert.equal(preview.length, 2);
  for (const message of preview) assert.equal(new URL(message.reply_markup.inline_keyboard[0][0].url).origin, process.env.SITE_URL);
  assert.match(preview[1].text, /SOL 1\(-1\) \/ 1\(\+1\)/);
  assert.ok(preview.every(p => p.text.startsWith("【模拟测试】") && p.reply_markup.inline_keyboard.flat().length === 2));
});

testD1("private channel referral opens existing target links without changing group behavior", async () => {
  const update = type => ({ update_id: 101, message: { chat: { id: 11, type }, from: { id: 11 }, text: "/start from_channel" } });
  assert.deepEqual(await processUpdate(update("group")), {});
  const buttons = (await processUpdate(update("private"))).reply.reply_markup.inline_keyboard.flat();
  assert.ok(buttons.some(b => b.url.endsWith("?start=sub_btc")));
  assert.ok(buttons.some(b => b.url.endsWith("?start=sub_aoying")));
});

test("HTML escaping and channel-only delivery", async t => {
  const body = positionMessage([{ action: "开仓", at: new Date(start).toISOString(), symbol: "<A&B>USDT", side: "short",
    traderId: "sky", targetName: "<Sky & Co>", changePct: 100, summary: "a < b" }], { source: binanceReplaySource });
  assert.match(body.text, /&lt;A&amp;B&gt;.*&lt;Sky &amp; Co&gt;[\s\S]*<i>推算<\/i>/);
  assert.deepEqual(body.link_preview_options, { is_disabled: true });
  assert.equal(escapeHtml(`<"a&b'>`), "&lt;&quot;a&amp;b&#39;&gt;");
  assert.equal(hashtag(" 鎏 渊（公域）💰<a>&[]"), "#鎏渊公域a");
  assert.equal(hashtag(" #()+ "), "");
  assert.match(body.text, /#AB #SkyCo #币安/);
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
  assert.deepEqual(sent, [{ method: "sendMessage", chat_id: id, parse_mode: "HTML", link_preview_options: { is_disabled: true }, text: "自检" }]);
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
  await Promise.all([tick(1, 120), tick(1, 120)]);
  assert.equal(calls.length, 1);
  assert.match(calls[0].text, /加仓做多 · BTC/);
  assert.equal(calls[0].chat_id, id);
  assert.deepEqual(calls[0].reply_markup.inline_keyboard.flat().map(b => b.url),
    ["https://example.com/trader/aoying#BTC", "https://example.com/notifications?trader=aoying"]);
  await tick(2, 150);
  assert.equal(calls.length, 1);
  await tick(3, 150);
  assert.match(calls[1].text, /120 → 150/);
  await tick(4, 20);
  assert.match(calls[2].text, /⚠️ <b>减仓做多/);
  await tick(5, 0);
  assert.match(calls[3].text, /平仓前标价/);
  await tick(6, 110);
  assert.match(calls[4].text, /新开头仓/);
  await tick(7, 55, { side: "short" });
  assert.match(calls[5].text, /⚡ <b>反手做空/);
  await tick(8, 55, { side: "short" });
  assert.equal(calls.length, 6);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM telegram_deliveries").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM site_watch_feed WHERE feed_key LIKE 'job/telegram-channel/%'").get().n, 0);
});

test("small changes accumulate in a cooling window and the write gate stops dispatch", async t => {
  const { tick, calls, db } = fixture(t);
  await tick(0, 0);
  await tick(1, 100);
  for (let minute = 2; minute <= 6; minute++) await tick(minute, 100 + (minute - 1) * 5);
  assert.equal(calls.length, 2);
  assert.match(calls[1].text, /100 → 120/);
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
  assert.match(calls[0].text, /新开头仓做多 · BTC[\s\S]*20x · 推算/);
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

test("retired accounts cannot retry a queued position or vote on the pinned board", async t => {
  const { tick, db, calls, responses, saved } = fixture(t, { TG_PINNED_BOARD_ENABLED:"true" });
  responses.push({ ok:true, result:{ message_id:74 } });
  tick(0, 1, { account:"aoying-okx", saveOnly:true });
  await tick(0, 1);
  assert.match(calls[0].text, /覆盖 1\/8 个监控账户/);
  const state = saved();
  state.pending.old = { key:"old", event:{ traderId:"aoying-okx" }, since:start, attempts:0 };
  db.prepare("UPDATE watch_feed SET packet=? WHERE feed_key LIKE 'job/telegram-channel/%'").run(JSON.stringify(state));
  await tick(1, 1);
  assert.deepEqual(calls.map(c => c.method), ["sendMessage","pinChatMessage"]);
  assert.deepEqual(saved().pending, {});
});

test("admin channel status distinguishes confirmed sends from reservations and failed delivery", async t => {
  const { tick, responses, saved } = fixture(t, { TG_CHANNEL_COOLDOWN_SECONDS: "0" });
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
  assert.match(calls[0].text, /全部平仓 · ANT[\s\S]*推算/);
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

const cardSnapshot = { source: "币安公开组合", performance: { days: 30, state: "fresh", rate: .1212, winOrders: { wins: 16, total: 25 } } };
function cardEvent(action, margin, side = "long") {
  const before = action === "开仓" ? 0 : 100;
  const after = action === "平仓" ? 0 : action === "减仓" ? 75 : 125;
  return { action, at: new Date(start).toISOString(), symbol: "BTCUSDT", side, traderId: "liuyuan",
    changePct: before ? 100 * (after - before) / before : 100, position: { accountName: "鎏渊（公域）", platform: "币安", before, after,
      unit: "BTC", snapshot: { currency: "USDT", entry: 80100.12, price: 80000, leverage: 5, margin, marginEstimated: true,
        pnl: 26000, roi: .0133 } } };
}

const lone = { long: 1, short: 0, both: 0, longSize: 1000, shortSize: 0 };
const split = { ...lone, short: 1, shortSize: 50000 };
test("5 actions × 3 size tiers, both directions, HTML, links and silent tags", () => {
  for (const [action, icon, title] of [["开仓","🚨","新开头仓"],["反手","⚡","反手"],["平仓","🏁","全部平仓"],
    ["加仓","🟢","加仓"],["减仓","⚠️","减仓"]]) {
    for (const [size, tag] of [[50000, "🔥 重仓异动"], [5000, "📌 常规异动"], [4999, "小仓试探"]]) {
      for (const side of ["long", "short"]) {
        const body = positionMessage([cardEvent(action, size, side)], cardSnapshot, lone);
        const silent = ["加仓", "减仓"].includes(action) && size < 50000;
        const direction = action === "平仓" ? "" : side === "long" ? "做多" : "做空";
        const emoji = action === "加仓" && side === "short" ? "🔴" : icon;
        assert.ok(body.text.startsWith(`${emoji} <b>${title}${direction} · BTC</b>  |  <b>鎏渊（公域）</b>（币安）`));
        assert.equal(body.disable_notification, silent);
        assert.equal(body.text.includes("🔕"), silent);
        assert.equal(body.text.includes("🧪"), size < 5000 && !silent);
        assert.ok(body.text.includes(tag));
        assert.equal(body.parse_mode, "HTML");
        assert.deepEqual(body.link_preview_options, { is_disabled: true });
        assert.match(body.text, /<blockquote>变动：[\s\S]*<\/blockquote>\n\n📊 <b>近30天<\/b>：胜率 <code>64%<\/code> · 收益 <code>\+12.12%/);
        assert.doesNotMatch(body.text, /方向|🟩|∞|NaN|undefined/);
        assert.match(body.text, /#BTC #鎏渊公域 #币安 · 12\/24 08:59/);
        assert.deepEqual(body.reply_markup.inline_keyboard, [[
          { text: "📊 仓位与历史 ↗", url: "https://example.com/trader/liuyuan#BTC" },
          { text: "🔔 定制提醒 ↗", url: "https://example.com/notifications?trader=liuyuan" },
        ]]);
        if (action === "开仓") assert.match(body.text, /变动：新开 <code>125 BTC<\/code>\n/);
        if (action === "平仓") assert.match(body.text, /变动：清仓 <code>100 → 0 BTC<\/code>\n/);
        if (action === "反手") assert.match(body.text, /空转多|多转空/);
      }
    }
  }
});

test("compact amounts, quantity precision, missing data and consensus priority", () => {
  const event = cardEvent("加仓", 1955000.92);
  const render = context => positionMessage([event], cardSnapshot, context);
  const p = event.position;
  assert.match(render(lone).text, /\$195.5万.*估算保证金[\s\S]*\+\$2.60万/);
  p.snapshot.margin = 1076.49;
  p.snapshot.pnl = -420.12;
  p.before = .000012345;
  p.after = .000015431;
  assert.match(render(lone).text, /0.00001235 → 0.00001543 BTC[\s\S]*\$1,076[\s\S]*-\$420/);
  assert.match(render(lone).text, /当前仅此 1 位持仓/);
  assert.equal(render({ ...split, shortSize: 49999.99 }).disable_notification, true);
  assert.equal(render(split).disable_notification, false);
  assert.match(render(split).text, /1 多 vs 1 空（多空分歧）/);
  const same = { ...lone, long: 2 };
  assert.match(render(same).text, /2 人同向做多/);
  assert.equal(render(same).disable_notification, false);
  assert.equal(render({ ...same, long: 0, short: 2 }).disable_notification, false);
  p.snapshot.margin = 49999.99;
  assert.equal(render().disable_notification, true);
  p.snapshot.margin = null;
  p.after = 1;
  assert.match(render().text, /重仓异动[\s\S]*仓位价值/);
  p.unit = "张";
  assert.match(render().text, /📌 常规异动 🔕/);
  assert.doesNotMatch(render().text, /规模：/);
  p.snapshot.pnl = 4.2;
  p.snapshot.roi = .000001;
  assert.match(render().text, /\+\$4.20.*&lt;0.01%/);
});

test("three complete HTML channel previews", () => {
  for (const card of [
    positionMessage([cardEvent("开仓", 1955000.92)], cardSnapshot, { ...lone, long: 3 }),
    positionMessage([cardEvent("减仓", 1076, "short")], { ...cardSnapshot, source: binanceReplaySource }, { ...split, shortSize: 4000 }),
    positionMessage([cardEvent("平仓", 8400)], cardSnapshot, lone, { currency: "USDT", pnl: -420, roi: -.05 }),
  ]) console.log("\n" + card.text + "\n" + JSON.stringify(card.reply_markup) + " disable_notification=" + card.disable_notification);
});

test("board hash ignores the clock and hidden rows, ranks up to six assets, no directional call for splits", () => {
  const instruments = Array.from({length: 7}, (_, i) => ({ instrument: "COIN" + i, long: i === 1 ? 0 : 2,
    short: i === 1 ? 3 : i === 2 ? 1 : 0, kind: ["long","short","split"][i] ?? "long" }));
  const summary = { accounts: Array(9), included: 4, instruments, asOf: start };
  const { hash, body } = boardMessage(summary);
  assert.match(body.text, /覆盖 4\/9[\s\S]*2 人做多.*看多[\s\S]*3 人做空.*看空[\s\S]*2 多 vs 1 空.*多空分歧/);
  assert.doesNotMatch(body.text, /COIN6|多空分歧.*推荐/);
  assert.equal((body.text.match(/COIN/g) ?? []).length, 6);
  assert.deepEqual(body.reply_markup.inline_keyboard[0].map(b => b.url), ["https://example.com/", "https://example.com/notifications"]);
  instruments[6].long = 3;
  assert.equal(boardMessage({ ...summary, asOf: start + 900000 }).hash, hash);
  instruments[0].long = 3;
  assert.notEqual(boardMessage(summary).hash, hash);
});

test("one channel row, silent first pin, 15 min throttle, content edit, heartbeat and deletion recovery", async t => {
  const { tick, responses, calls, saved, db } = fixture(t, { TG_PINNED_BOARD_ENABLED: undefined });
  const sent = message_id => ({ ok: true, result: { message_id } });
  responses.push(sent(42));
  await Promise.all([tick(0, 1), tick(0, 1)]);
  assert.deepEqual(calls.map(c => c.method), ["sendMessage","pinChatMessage"]);
  assert.equal(calls[0].disable_notification, true);
  assert.deepEqual(calls[1], { method:"pinChatMessage", chat_id:id, message_id:42, disable_notification:true });
  assert.equal(saved().board.tg_pinned_consensus_message_id, 42);
  const initial = saved().board.tg_pinned_consensus_hash;
  await tick(14, 1);
  await tick(15, 1);
  assert.equal(calls.length, 2);
  assert.equal(saved().board.tg_pinned_consensus_hash, initial);
  await tick(30, 1);
  assert.equal(calls[2].method, "editMessageText");
  assert.equal(calls[2].message_id, 42);
  assert.equal(calls[2].parse_mode, "HTML");
  assert.deepEqual(calls[2].link_preview_options, {is_disabled:true});
  assert.equal(saved().board.tg_pinned_consensus_hash, initial);
  const second = { account:"liuyuan", saveOnly:true };
  tick(45, 1, second);
  await tick(45, 1);
  assert.equal(calls[3].method, "editMessageText");
  assert.match(calls[3].text, /2 人做多/);
  assert.notEqual(saved().board.tg_pinned_consensus_hash, initial);
  responses.push({ ok:false, error_code:400, description:"Bad Request: message to edit not found" }, sent(43));
  await tick(60, 1);
  assert.deepEqual(calls.slice(4).map(c => c.method), ["editMessageText","sendMessage","pinChatMessage"]);
  assert.equal(calls[5].disable_notification, true);
  assert.equal(calls[6].message_id, 43);
  assert.equal(saved().board.tg_pinned_consensus_message_id, 43);
  assert.equal(db.prepare("SELECT count(*) n FROM watch_feed WHERE feed_key LIKE 'job/telegram-channel/%'").get().n, 1);
});

test("pin permission failure never republishes or stops alerts, failed edits retain the message", async t => {
  const { tick, responses, calls, saved } = fixture(t, { TG_PINNED_BOARD_ENABLED:"true" });
  const warn = t.mock.method(console, "warn", () => {});
  responses.push({ok:true,result:{message_id:88}}, {ok:false,error_code:403});
  await tick(0, 0);
  assert.equal(saved().board.error,"pin_403");
  assert.equal(warn.mock.calls[0].arguments[0].required, "can_edit_messages");
  await tick(1, 1);
  assert.match(calls[2].text,/新开头仓做多/);
  assert.equal(calls[2].disable_notification,false);
  await tick(15, 1);
  assert.equal(calls[3].method,"pinChatMessage");
  assert.equal(calls[3].message_id,88);
  assert.equal(saved().board.error,undefined);
  responses.push({ok:false,error_code:400,description:"Bad Request: can't edit this message"});
  await tick(30, 1);
  assert.equal(saved().board.error,"edit_400");
  responses.push({ok:false,error_code:400,description:"Bad Request: message is not modified"});
  await tick(45, 1);
  assert.equal(saved().board.error,undefined);
  assert.deepEqual(calls.slice(4).map(c=>c.method),["editMessageText","editMessageText"]);
  assert.equal(saved().board.tg_pinned_consensus_message_id,88);
});

test("immediate RPC uses the full batch, deduplicates traders and excludes replay, stale and dual votes", async t => {
  const { tick, direct, calls } = fixture(t);
  const source = "币安公开组合";
  const sample = (minute, quantity, margin, side = "long") => ({
    updatedAt:new Date(start + minute * 60000).toISOString(), source, positions:[{ instrument:"BTCUSDT", side, unit:"BTC",
      quantity, id:"a", currency:"USDT", margin, price:100, entry:100, closedAt:null }],
  });
  tick(0, 1, { account:addOkx(t).key, saveOnly:true });
  tick(0, 1, { account:"sky", source:binanceReplaySource, saveOnly:true });
  tick(0, 1, { account:"chaodi_jiedao", state:"stale", saveOnly:true });
  await tick(0, 1);
  await direct([
    { account:"aoying-binance", before:sample(0,1,1000), after:sample(1,2,2000) },
    { account:"liuyuan", before:sample(0,1,1000,"short"), after:sample(1,2,50000,"short") },
  ]);
  assert.equal(calls.length, 2);
  for (const body of calls) {
    assert.match(body.text,/1 多 vs 1 空（多空分歧）/);
    assert.equal(body.disable_notification, false);
  }
});

test("close cards show realized P&L only for a unique exchange settlement from the same cycle", async t => {
  const { tick, db, calls } = fixture(t);
  const openedAt = start - 120000;
  const row = { id:"1", side:"long", instrument:"BTCUSDT", openedAt, unit:"BTC", currency:"USDT", quantity:1,
    pnl:1200, price:60000, entry:58800, margin:5000, roi:.24 };
  await tick(0,1,{ snapshot:{ updatedAt:new Date(start).toISOString(), source:"币安公开组合", positions:[row] } });
  const insert = db.prepare("INSERT INTO position_events(account_key,source,source_event_id,kind,event_at,event) VALUES('aoying-binance',?,?,'close',?,?)");
  const at = new Date(start+30000).toISOString();
  for (const [id, source, opened, pnl] of [["1","监测平仓记录",openedAt,1200],["2","币安仓位历史",openedAt-50000,999],["3","币安仓位历史",openedAt,-420]]) {
    insert.run(source,id,at,marketJson({close:{...row,openedAt:opened,closedAt:start+30000,pnl,roi:-.084}}));
  }
  await tick(1,0);
  assert.match(calls[0].text,/已实现盈亏：<b>-\$420<\/b> <code>\(-8.4%\)<\/code>/);
  assert.doesNotMatch(calls[0].text,/浮盈|999/);
});

test("unchanged consensus stays visible without ringing again for a small adjustment", async t => {
  const { tick, calls } = fixture(t);
  tick(0, 1, { account:"liuyuan", saveOnly:true });
  await tick(0, 1);
  await tick(1, 2);
  assert.equal(calls.length, 1);
  assert.match(calls[0].text,/2 人同向做多/);
  assert.equal(calls[0].disable_notification,true);
});

test("public Binance leader uses only the matching settled period, never a monitor's last floating mark", async t => {
  const { tick, db, calls } = fixture(t);
  const account = "liuyuan";
  const row = { id:"1", side:"long", instrument:"BTCUSDT", openedAt:start-60000,
    unit:"BTC", currency:"USDT", quantity:1, pnl:50, price:60000, entry:59950, margin:5000 };
  await tick(0,1,{ account, snapshot:{ updatedAt:new Date(start).toISOString(), source:"币安公开组合", positions:[row] } });
  const periods = [{ ...row, closedAt:start+20000, pnl:101, roi:.0202 }, { ...row, openedAt:start-900000, closedAt:start+10000, pnl:999 }];
  db.prepare("INSERT INTO watch_feed(feed_key,packet) VALUES(?,?)")
    .run("copy-trades/"+account, marketJson({state:"fresh",snapshot:{periods}}));
  await tick(1,0,{ account });
  assert.match(calls[0].text,/已实现盈亏：<b>\+\$101<\/b>/);
});

test("board opt-out and no usable snapshot do not publish a placeholder", async t => {
  const { tick, calls, saved } = fixture(t, {TG_PINNED_BOARD_ENABLED:"true"});
  await tick(0,1,{state:"stale"});
  assert.equal(calls.length,0);
  assert.equal(saved().board.error,"no_fresh_accounts");
  assert.equal(channelSettings({...env,TG_PINNED_BOARD_ENABLED:"false"}).board,false);
  assert.equal(channelSettings(env).board,true);
});
