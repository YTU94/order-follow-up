import assert from "node:assert/strict";
import { testD1 } from "./d1-fixture.mjs";
import { answerInlineQuery } from "../lib/telegram/inline.ts";

const observedAt = "2026-12-10T10:40:00.000Z";
const checkedAt = "2026-12-10T10:44:00.000Z";
const now = () => Date.parse("2026-12-10T10:45:00.000Z");
const reading = (source, instruments, state = "fresh") => ({
  state, snapshot: { source, updatedAt: observedAt, performance: { rate: 1 }, positions: instruments.map(instrument => ({
    instrument, side: "long", quantity: 12, unit: "张", leverage: 5, entry: 12345,
  })) },
});
const content = card => card.input_message_content.message_text;
const progress = [
  ["aoying-okx", { checkedAt, current: reading("OKX 公开接口", ["BTC-USDT-SWAP", "ETH-USDT-SWAP", "SOL-USDT-SWAP", "XRP-USDT-SWAP"]) }],
  ["aoying-binance", { checkedAt, current: reading("币安公开组合", ["BTCUSDT"], "stale") }],
  ["btc_xingchen", { checkedAt, current: reading("币安公开组合", []) }],
  ["liuyuan", { checkedAt, current: reading("公开监测快照", ["CLUSDT"]) }],
  ["chaodi_jiedao", { checkedAt, current: { state: "unsupported", snapshot: null } }],
];
testD1("inline queries only read saved data and share the snapshot cache", async (t, { client, feed }) => {
  t.mock.property(process, "env", { ...process.env, SITE_URL: "https://example.com" });
  t.mock.method(globalThis, "fetch", () => assert.fail("Inline queries may only read saved data"));
  for (const [key, packet] of progress) feed("job/trader-position-archive/" + key, packet);
  const queries = t.mock.method(client, "query");
  const cache = new Map();

  const deps = { now, cache: {
    get: async key => cache.get(key) ?? null,
    set: async (key, value, options) => {
      assert.equal(options.ttl, 45);
      const serialized = JSON.stringify(value);
      assert.doesNotMatch(serialized, /performance|inline-fixture/);
      cache.set(key, value);
    },
  } };
  const query = (text, offset = "") => answerInlineQuery({ id: "inline-fixture", query: text, offset }, deps);


  assert.equal(await answerInlineQuery({ id: "bot", from: { is_bot: true } }, deps), undefined);
  assert.deepEqual((await query("???")).results, []);
  assert.deepEqual((await query("BTC", "next")).results, []);
  assert.equal(queries.mock.callCount(), 0);

  const initial = await query("");
  assert.equal(initial.method, "answerInlineQuery");
  assert.equal(initial.inline_query_id, "inline-fixture");
  assert.equal(initial.is_personal, false);
  assert.ok(initial.cache_time <= 60);
  assert.equal(initial.results.length, 5);
  const [okx, binance, xingchen, liuyuan, eth] = initial.results;
  assert.match(content(okx), /来源 OKX 公开接口\n快照时间 .*18:40.*北京时间/);
  assert.match(content(okx), /另有 1 笔/);
  assert.doesNotMatch(content(okx), /XRP/);
  assert.match(content(binance), /数据延迟/);
  assert.match(content(xingchen), /快照中无公开仓位/);
  assert.match(content(liuyuan), /来源 公开监测快照/);
  assert.match(content(eth), /仓位查询暂不受支持/);
  assert.match(okx.reply_markup.inline_keyboard[0][0].url, /example\.com\/trader\/aoying\?platform=okx$/);
  assert.match(okx.reply_markup.inline_keyboard[0][1].url, /^https:\/\/www\.okx\.com\//);
  assert.equal(queries.mock.callCount(), 1);

  assert.deepEqual((await query("熬鹰")).results.map(card => card.id), ["aoying-okx", "aoying-binance"]);
  assert.deepEqual((await query("熬鹰 ＯＫＸ")).results.map(card => card.id), ["aoying-okx"]);
  assert.deepEqual((await query("OKX")).results.map(card => card.id), ["aoying-okx"]);
  assert.deepEqual((await query("星辰")).results.map(card => card.id), ["btc_xingchen"]);
  assert.deepEqual((await query("鎏渊")).results.map(card => card.id), ["liuyuan"]);
  const btc = await query("BTC");
  assert.match(content(btc.results[0]), /BTC-USDT-SWAP/);
  assert.doesNotMatch(content(btc.results[0]), /ETH-USDT-SWAP/);
  assert.match(content(btc.results[2]), /快照中无 BTC 公开仓位/);
  assert.equal(queries.mock.callCount(), 1);
  assert.equal(cache.size, 1);
  for (const symbols of [["ANTUSDT"], []]) {
    const sample = { ...reading("币安成交推算", symbols).snapshot, checkedAt, state: "fresh" };
    const replay = await answerInlineQuery({ id: "test", query: "智能操作星1号" }, {
      now, cache: { get: async () => ({ smartstar1:sample }) },
    });
    assert.match(content(replay.results[0]), symbols.length ? /推算仓位 1 笔/ : /无法确认空仓/);
  }

  const expired = await answerInlineQuery({ id: "old", query: "OKX" }, { ...deps, now: () => now() + 6 * 60_000 });
  assert.match(content(expired.results[0]), /数据延迟.*上次快照/);
  assert.match(content(expired.results[0]), /18:40/);
  const expiredEmpty = await answerInlineQuery({ id: "old-empty", query: "星辰" }, { ...deps, now: () => now() + 6 * 60_000 });
  assert.match(content(expiredEmpty.results[0]), /数据延迟 · 上次快照\n快照中无公开仓位/);

});

testD1("inline queries show an unavailable snapshot on database failure", async (t, { client }) => {
  t.mock.method(client, "query", async () => { throw Error("offline"); });
  const unavailable = await answerInlineQuery({ id: "no-db", query: "OKX" }, {
    now, cache: { get: async () => null, set: async () => assert.fail("Do not cache a total outage") },
  });
  assert.match(content(unavailable.results[0]), /暂无可用仓位快照/);
});
