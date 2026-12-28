import assert from "node:assert/strict";
import { test } from "node:test";
import { neonConfig } from "@neondatabase/serverless";
import { beijingDate, beijingMidnight, dayMs } from "../lib/beijing-day.ts";
import { summarizePositions } from "../lib/consensus.ts";
import { consensusDetailView, consensusView, missingConsensusDetails, summarizeConsensusCost } from "../lib/consensus-view.ts";
import { siteUrl } from "../lib/site.ts";
import { savedCloses } from "../lib/saved-positions.ts";
import { closeKey, consensusCloseDay } from "../lib/trader-archive.ts";
import { renderReport } from "../lib/report-image.ts";
import { english } from "../lib/english.ts";
import { binanceReplaySource } from "../lib/model.ts";

const now = Date.parse("2026-12-13T23:35:00Z");
const midnight = Date.parse("2026-12-13T16:00:00Z");
const iso = at => new Date(at).toISOString();
const position = (instrument, side) => ({ instrument, side, quantity: 1, unit: "张", leverage: null });
const snapshot = (positions, at = now, overrides = {}) => ({
  state: "fresh", source: "公开监测快照", positions, updatedAt: iso(at - 90_000), checkedAt: iso(at - 30_000), ...overrides,
});
const btc = position("BTCUSDT", "long");
const eth = position("ETHUSDC", "short");
const okx = { source: "OKX 公开接口" };
const view = (data, yesterday = false, en = false) =>
  consensusView(data, yesterday, en, text => en ? english[text] ?? text : text, at => iso(at));
const counts = ({ traders: _traders, ...row }) => row;

test("consensus costs separate sides, give each valid entry equal weight and preserve single prices", () => {
  const none = { count: 0, min: null, max: null, average: null };
  const long = { side: "long", entryPrice: 0.000015 };
  const single = { count: 1, min: long.entryPrice, max: long.entryPrice, average: long.entryPrice };
  const shorts = [48800, 49413, 49000].map(entryPrice => ({ side: "short", entryPrice }));
  const multiple = { count: 3, min: 48800, max: 49413, average: 49071 };
  assert.deepEqual(summarizeConsensusCost([]), { long: none, short: none });
  assert.deepEqual(summarizeConsensusCost([long]), { long: single, short: none });
  assert.deepEqual(summarizeConsensusCost(shorts), { long: none, short: multiple });
  const missing = [null, undefined, 0, -1, NaN, Infinity, "100"].map(entryPrice => ({ side: "short", entryPrice }));
  assert.deepEqual(summarizeConsensusCost(missing), { long: none, short: none });
  assert.deepEqual(summarizeConsensusCost([long, ...missing, ...shorts]), { long: single, short: multiple });
});

test("consensus details and share links use the selected snapshot, per-account ratios and latest valid mark", () => {
  const short = { ...position("BTCUSDT", "short"), entry: 48800, price: 49000, currency: "USDT",
    margin: 25, pnl: -200, openedAt: now - 120_000 };
  const account = { equity: 200, currency: "USDT" };
  const { current, yesterday } = summarizePositions({
    "aoying-okx": snapshot([short], now, { ...okx, account }),
    liuyuan: snapshot([{ ...short, entry: 49413, price: 49001, source: binanceReplaySource }], now,
      { account: { ...account, currency: "USDC" }, updatedAt: iso(now - 60_000) }),
    btc_xingchen: snapshot([{ ...btc, entry: 0, price: -1 }], now, { updatedAt: iso(now - 50_000) }),
  }, now, { liuyuan: snapshot([{ ...btc, entry: 40000, price: 41000 }], midnight) });
  const item = current.instruments[0];
  assert.deepEqual(item.traders[0], {
    accountSlug: "aoying", accountKey: "aoying-okx", traderName: "熬鹰", exchange: "OKX", side: "short",
    entryPrice: 48800, markPrice: 49000, currency: "USDT", unrealizedPnl: -200, positionRatio: .125,
    ratioEstimated: true, isEstimated: false, openedAt: short.openedAt, updatedAt: iso(now - 90_000),
  });
  assert.equal(item.traders[1].entryPrice, null);
  assert.equal(item.traders[2].positionRatio, null);
  const detail = consensusDetailView(item, view(current).report, false, s => s);
  assert.equal(detail.latest.markPrice, 49001);
  assert.equal(detail.caption, [
    "BTC 多空共识 · 2026-12-14", "1 多 · 2 空", "多头成本区间 —", "空头成本区间 48,800 – 49,413 · 均值 49,106.5 · 含成交推算",
    siteUrl + "/?asset=BTC#position-consensus", "TG @poswatch_live",
  ].join("\n"));
  const old = yesterday.instruments[0];
  const report = view(yesterday, true, true).report;
  const prior = consensusDetailView(old, report, true, s => english[s] ?? s);
  assert.equal(prior.latest.markPrice, 41000);
  assert.equal(prior.bands.length, 1);
  assert.match(prior.caption, /Long entry range 40,000\n.*\?consensus=2026-12-13&asset=BTC#position-consensus/);
  assert.doesNotMatch(prior.caption, /[\p{Script=Han}]|49,106|Mean/u);
  const legacy = consensusDetailView(counts(old), report, true, s => english[s] ?? s);
  assert.equal(missingConsensusDetails(counts(old)), true);
  assert.equal(missingConsensusDetails(old), false);
  assert.equal(legacy.latest, undefined);
  assert.equal(legacy.bands[0].range, "—");
});

test("one vote per trader per asset, including repeated subpositions and cross-platform hedges", () => {
  const { current } = summarizePositions({
    "aoying-okx": snapshot([position("BTC-USDT-SWAP", "long"), btc, position("ETH-USDT-SWAP", "long")], now, okx),
    "aoying-binance": snapshot([btc, eth, position("NVDAUSDT", null)], now, { updatedAt: iso(now - 80_000) }),
    btc_xingchen: snapshot([]),
    liuyuan: snapshot([btc, eth, eth, { ...position("ZECUSDT", "long"), quantity: 0 }]),
  }, now);
  assert.deepEqual([current.included, current.traders, current.unknown], [4, 3, 1]);
  assert.equal(current.accounts.length, 8);
  assert.equal(current.accounts.find(account => account.key === "btc_xingchen").flat, true);
  assert.deepEqual(current.instruments.map(row => row.traders.length), [4, 4]);
  assert.deepEqual(current.instruments.map(counts), [
    { instrument: "BTC", long: 2, short: 0, both: 0, kind: "long", delta: null },
    { instrument: "ETH", long: 0, short: 1, both: 1, kind: "both", delta: null },
  ]);
  assert.equal(current.oldest, now - 90_000);
  assert.equal(current.newest, now - 80_000);
  assert.equal(current.totals.short, 0);
});

test("counts assets with two or more aligned traders, separates disagreement, single traders and hedges", () => {
  const { current } = summarizePositions({
    liuyuan: snapshot([btc, eth, position("CLUSDT", "long"), position("ANTUSDT", "long"), position("XRPUSDT", "long")]),
    btc_xingchen: snapshot([position("BTCUSDC", "short"), eth, position("CLUSDT", "long"), position("ANTUSDT", "long")]),
    chaodi_jiedao: snapshot([position("ANTUSDT", "short"), position("ANTUSDT", "long")]),
  }, now);
  assert.deepEqual(current.totals, { long: 1, short: 1, split: 1, single: 1, both: 1, flat: 0 });
  assert.equal(current.instruments.length, 5);
  assert.equal(current.instruments[0].kind, "both");
  assert.equal(current.instruments.at(-1).kind, "single");
});

test("excludes delayed, expired and reconstructed positions while preserving source attribution", () => {
  const { current, yesterday } = summarizePositions({
    "aoying-okx": snapshot([btc], now, { state: "stale", ...okx }),
    "aoying-binance": snapshot([btc], now, { updatedAt: iso(now - 4 * 60_000) }),
    liuyuan: snapshot([btc], now, { checkedAt: iso(now - 6 * 60_000) }),
    chaodi_jiedao: snapshot([btc], now, { updatedAt: iso(now + 60_001) }),
    sky: snapshot([btc], now, { source: binanceReplaySource }),
    smartstar1: snapshot([eth], now, { source: binanceReplaySource }),
  }, now);
  assert.equal(current.included, 0);
  assert.equal(current.oldest, null);
  assert.equal(current.newest, null);
  assert.equal(current.accounts[0].source, okx.source);
  assert.equal(current.accounts.find(a => a.key === "sky").source, binanceReplaySource);
  assert.equal(current.accounts.find(a => a.key === "smartstar1").source, binanceReplaySource);
  assert.deepEqual(current.accounts.map(a => a.state), ["stale", "stale", "unavailable", "stale", "unavailable", "unavailable", "unavailable", "unavailable"]);
  assert.equal(yesterday.included, 0);
  assert.match(view(yesterday, true).empty, /缺少昨日/);
});

test("Beijing date boundaries only admit fresh observations checked before midnight", () => {
  assert.equal(beijingMidnight(now), midnight);
  assert.equal(beijingDate(midnight - 1), "2026-12-13");
  assert.equal(beijingDate(midnight), "2026-12-14");
  const closing = ({ state, checkedAt, ...snapshot }) => consensusCloseDay({ checkedAt, current: { state, snapshot } });
  assert.equal(closing(snapshot([], midnight)), "2026-12-13");
  assert.equal(closing(snapshot([btc], midnight, { state: "stale" })), null);
  assert.equal(closing(snapshot([btc], midnight, { checkedAt: iso(midnight) })), null);
  assert.equal(closing(snapshot([btc], midnight, { updatedAt: iso(midnight) })), null);
  assert.equal(closing(snapshot([btc], midnight, { updatedAt: iso(midnight - 240_000) })), null);
  assert.equal(closing(snapshot([btc], midnight, { ...okx, updatedAt: iso(midnight - 240_000) })), "2026-12-13");
  assert.equal(closing(snapshot([btc], midnight, { ...okx, updatedAt: iso(midnight - 360_000) })), null);
  assert.equal(closing(snapshot([btc], midnight, { nextCursor: "more" })), null);
  const future = { liuyuan: snapshot([btc], midnight, { updatedAt: iso(midnight) }) };
  assert.equal(summarizePositions({}, midnight, future).yesterday.included, 0);
  const expired = { liuyuan: snapshot([btc], midnight, { updatedAt: iso(midnight - 240_000) }) };
  assert.equal(summarizePositions({}, midnight, expired).yesterday.included, 0);
});

test("compares both periods on common accounts and retains symbols that have gone flat", () => {
  const { current, yesterday } = summarizePositions({
    "aoying-okx": snapshot([btc], now, okx),
    "aoying-binance": snapshot([btc]), liuyuan: snapshot([]), btc_xingchen: snapshot([btc]),
  }, now, {
    "aoying-okx": snapshot([btc], midnight, okx),
    "aoying-binance": snapshot([position("BTCUSDT", "short")], midnight),
    liuyuan: snapshot([eth], midnight), chaodi_jiedao: snapshot([position("ANTUSDT", "long")], midnight),
  }, { liuyuan: snapshot([], midnight - dayMs) });
  assert.deepEqual([current.compared, yesterday.compared], [3, 1]);
  assert.deepEqual(current.instruments[1].traders, []);
  assert.deepEqual(current.instruments.map(counts), [
    { instrument: "BTC", long: 2, short: 0, both: 0, kind: "long", delta: { long: 1, short: 0, both: -1 } },
    { instrument: "ETH", long: 0, short: 0, both: 0, kind: "flat", delta: { long: 0, short: -1, both: 0 } },
  ]);
  assert.equal(yesterday.asOf, midnight - 1);
  assert.equal(yesterday.instruments.find(row => row.instrument === "ETH").delta.short, 1);
  assert.equal(yesterday.instruments.find(row => row.instrument === "ANT").delta, null);
  assert.equal(view(current).rows[0].note, "做多 +1 / 双向 −1");
  assert.equal(view(yesterday, true).comparison, "较前日 · 1 个可比账户");
});

test("no false change after source switches, missing sides or loss of coverage", () => {
  const { current } = summarizePositions({
    liuyuan: snapshot([position("BTCUSDT", null)]), btc_xingchen: snapshot([eth], now, { source: "币安公开组合" }),
    chaodi_jiedao: snapshot([btc], now, { state: "stale" }),
  }, now, {
    liuyuan: snapshot([btc], midnight), btc_xingchen: snapshot([], midnight), chaodi_jiedao: snapshot([btc], midnight),
  });
  assert.equal(current.compared, 0);
  assert.equal(current.instruments.length, 1);
  assert.equal(current.instruments[0].delta, null);
  assert.equal(view(current).comparison, "昨日可比数据不足");
  assert.equal(view(current).rows[0].note, "单人持仓");
  assert.equal(view(current, false, true).comparison, "No comparable snapshot for yesterday");
});

test("closing cache changes at Beijing midnight, reads only the last two days and keeps empty positions", async t => {
  const originalUrl = process.env.DATABASE_URL, originalFetch = neonConfig.fetchFunction;
  process.env.DATABASE_URL = "postgresql://fixture:fixture@neon.invalid/fixture";
  t.after(() => {
    neonConfig.fetchFunction = originalFetch;
    if (originalUrl) process.env.DATABASE_URL = originalUrl; else delete process.env.DATABASE_URL;
  });
  const queries = [];
  neonConfig.fetchFunction = async (_, { body }) => {
    const { query, params } = JSON.parse(body);
    assert.match(query, /FROM watch_daily/);
    assert.match(params[1], /consensus\/close\/aoying-okx/);
    queries.push(params[0]);
    const { state, checkedAt, ...sample } = snapshot([], midnight);
    const packet = { checkedAt, current: { state, snapshot: sample } };
    const detail = { ...sample, account: { equity: 100, currency: "USDT" },
      positions: [{ ...btc, entry: .012345, price: .023456, pnl: 5, margin: 1.25, currency: "USDT" }] };
    return Response.json({
      fields: ["day", "feed_key", "packet"].map(name => ({ name, dataTypeID: name === "packet" ? 3802 : 25 })),
      rows: [["2026-12-13", closeKey("liuyuan"), JSON.stringify(packet)],
        ["2026-12-13", closeKey("btc_xingchen"), JSON.stringify({ checkedAt, current: { state, snapshot: detail } })]],
    });
  };
  const entries = new Map();
  const cache = { get: async key => entries.get(key), set: async (key, value) => entries.set(key, value) };
  assert.deepEqual((await savedCloses(now, cache)).yesterday.liuyuan.positions, []);
  const cached = await savedCloses(now, cache);
  const [trader] = summarizePositions({}, now, cached.yesterday).yesterday.instruments[0].traders;
  assert.deepEqual([trader.entryPrice, trader.markPrice, trader.positionRatio, trader.unrealizedPnl], [.012345, .023456, .0125, 5]);
  assert.deepEqual((await savedCloses(midnight + dayMs, cache)).previous.liuyuan.positions, []);
  assert.equal(queries.length, 2);
  assert.match(queries[0], /2026-12-13.*2026-12-12/);
  assert.match(queries[1], /2026-12-14.*2026-12-13/);
});

test("today and yesterday reports share counts, coverage, changes, sources and Beijing date with their captions", async t => {
  const text = [];
  const original = globalThis.document;
  t.after(() => { if (original === undefined) delete globalThis.document; else globalThis.document = original; });
  globalThis.document = { createElement: () => ({
    getContext: () => ({
      createLinearGradient: () => ({ addColorStop() {} }), fillRect() {}, fillText: value => text.push(value),
    }),
    toBlob: callback => callback(new Blob(["image"], { type: "image/png" })),
  }) };
  const saved = at => ({ "aoying-okx": snapshot([btc], at, okx), liuyuan: snapshot([btc], at) });
  const { current, yesterday } = summarizePositions(saved(now), now, saved(midnight), { liuyuan: snapshot([], midnight - dayMs) });
  for (const prior of [false, true]) {
    text.length = 0;
    const { report } = view(prior ? yesterday : current, prior);
    const file = await renderReport(report, "zh-CN");
    assert.equal(file.name, prior ? "position-consensus-yesterday-2026-12-13.png" : "position-consensus-today-2026-12-14.png");
    assert.equal(file.type, "image/png");
    for (const expected of ["多空共识汇总", "BTC", "2 人做多", "2 名交易员 · 2/8 个账户",
      "数据来源 · OKX 公开接口 · 公开监测快照", prior ? "昨日战报" : "今日战报", prior ? "做多 +1" : "人数不变"]) {
      assert.ok(text.includes(expected), expected);
      assert.ok(report.caption.includes(expected), expected);
    }
    assert.ok(text.some(line => line.startsWith("快照时间")));
    assert.ok(text.some(line => line.includes(prior ? "23:59:59" : "07:35:00")));
    if (prior) assert.match(report.href, /consensus=2026-12-13/);
  }
});
