import assert from "node:assert/strict";
import { test } from "node:test";
import { neonConfig } from "@neondatabase/serverless";
import { beijingDate, beijingMidnight, dayMs } from "../lib/beijing-day.ts";
import { consensusHistory, consensusRecommendation } from "../lib/consensus-recommendation.ts";
import { readConsensus, summarizePositions } from "../lib/consensus.ts";
import { consensusDetailView, consensusView, missingConsensusDetails, preferredProfile, reachedLevel, summarizeConsensusCost } from "../lib/consensus-view.ts";
import { signalStats } from "../lib/consensus-tracking.ts";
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
    contract: "BTCUSDT", entryPrice: 48800, markPrice: 49000, currency: "USDT", unrealizedPnl: -200, positionRatio: .125,
    leverage: null, takeProfitPrice: null, stopLossPrice: null,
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

test("account counts keep reconstructed positions out of voting and distinguish unknown from flat", () => {
  const replay = { source: binanceReplaySource };
  const saved = {
    "aoying-okx": snapshot([], now, okx),
    "aoying-binance": snapshot([btc], now, { state: "stale" }),
    btc_xingchen: snapshot([btc, eth, { ...btc, quantity: 0 }, { ...eth, closedAt: now }]),
    liuyuan: snapshot([btc]),
    sky: snapshot([eth], now, replay),
    smartstar1: snapshot([], now, replay),
    shuangfantian: snapshot([], now, { ...replay, settled: true }),
  };
  const { accounts, included } = summarizePositions(saved, now).current;
  assert.equal(included, 3);
  assert.deepEqual(accounts.map(a => a.openCount), [0, null, 2, 1, null, 0, 1, null, null]);
  assert.equal(preferredProfile(accounts).key, "btc_xingchen");
  assert.equal(preferredProfile(summarizePositions({ sky: saved.sky }, now).current.accounts).key, "sky");
  assert.equal(preferredProfile(summarizePositions({ liuyuan: snapshot([]) }, now).current.accounts).key, "aoying-binance");
});

test("the backtest summary only counts observed returns at the displayed horizon", () => {
  const rows = ["long", "short"].map(side => ({ action: "strong_" + side, progress: { entry: 100, prices: { 4: 110 } } }));
  rows.push({ action: "mild_long", progress: {} });
  assert.deepEqual(signalStats(rows, 4), { samples: 2, winRate: .5, average: 0 });
  assert.equal(signalStats(rows, 24), null);
  assert.equal(signalStats(rows.slice(1), 4).winRate, 0);
});

test("one vote per trader per asset, including repeated subpositions and cross-platform hedges", () => {
  const { current } = summarizePositions({
    "aoying-okx": snapshot([position("BTC-USDT-SWAP", "long"), btc, position("ETH-USDT-SWAP", "long")], now, okx),
    "aoying-binance": snapshot([btc, eth, position("NVDAUSDT", null)], now, { updatedAt: iso(now - 80_000) }),
    btc_xingchen: snapshot([]),
    liuyuan: snapshot([btc, eth, eth, { ...position("ZECUSDT", "long"), quantity: 0 }]),
  }, now);
  assert.deepEqual([current.included, current.traders, current.unknown], [4, 3, 1]);
  assert.equal(current.accounts.length, 9);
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
    xingchen_yiqin: snapshot([btc], now, { source: binanceReplaySource }),
    smartstar1: snapshot([eth], now, { source: binanceReplaySource }),
  }, now);
  assert.equal(current.included, 0);
  assert.equal(current.oldest, null);
  assert.equal(current.newest, null);
  assert.equal(current.accounts[0].source, okx.source);
  assert.equal(current.accounts.find(a => a.key === "sky").source, binanceReplaySource);
  assert.equal(current.accounts.find(a => a.key === "smartstar1").source, binanceReplaySource);
  assert.deepEqual(current.accounts.map(a => a.state), ["stale", "stale", "unavailable", "stale", "unavailable", "unavailable", "unavailable", "unavailable", "unavailable"]);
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
    for (const expected of ["多空共识汇总", "BTC", "2 人做多", "2 名交易员 · 2/9 个账户",
      "数据来源 · OKX 公开接口 · 公开监测快照", prior ? "昨日战报" : "今日战报", prior ? "做多 +1" : "人数不变"]) {
      assert.ok(text.includes(expected), expected);
      assert.ok(report.caption.includes(expected), expected);
    }
    assert.ok(text.some(line => line.startsWith("快照时间")));
    assert.ok(text.some(line => line.includes(prior ? "23:59:59" : "07:35:00")));
    if (prior) assert.match(report.href, /consensus=2026-12-13/);
  }
});

const sampleStats = { wins: 14, total: 20, profits: [.03], losses: [.02, .03], leverage: 8 };
const voters = (side, overrides) => ["a", "b"].map(accountSlug => ({
  accountSlug, side, entryPrice: 100, markPrice: 100, updatedAt: iso(now), positionRatio: .05, leverage: 5, ...overrides,
}));
const signal = (side, rows, a = sampleStats, b = a) => consensusRecommendation({
  long: 0, short: 0, both: 0, [side]: 2, traders: rows,
}, { a, b });

test("independent size weights, neutral missing ratios, estimated discount and one vote per trader", () => {
  const score = (positionRatio, isEstimated = false) => signal("long", voters("long", { positionRatio, isEstimated }));
  const tiny = score(.019), normal = score(.02), large = score(.101), missing = score(null);
  assert.deepEqual([tiny.confidenceScore, normal.confidenceScore, large.confidenceScore], [62, 67, 70]);
  assert.equal(score(.10).confidenceScore, normal.confidenceScore);
  assert.equal(missing.confidenceScore, normal.confidenceScore);
  assert.equal(missing.hasMissingPositionRatio, true);
  assert.equal(missing.avgPositionRatio, null);
  assert.equal(large.hasMissingPositionRatio, false);
  assert.equal(large.avgPositionRatio, .101);
  assert.equal(score(.05, true).confidenceScore, tiny.confidenceScore);
  const rows = voters("long");
  assert.deepEqual(signal("long", [...rows, rows[0]]), signal("long", rows));
  assert.equal(signal("long", [rows[0], rows[0]]).action, "insufficient");
  const conflict = consensusRecommendation({ long: 1, short: 0, both: 1, traders: [...rows, { ...rows[0], side: "short" }] },
    { a: sampleStats, b: sampleStats });
  assert.deepEqual([conflict.action, conflict.suggestedPosition, conflict.suggestedLeverage, conflict.tp, conflict.sl],
    ["conflict_watch", "空仓观望", null, null, null]);
});

test("risk downgrades cap high-confidence signals below the strong ceiling on both sides", () => {
  const history = { ...sampleStats, wins: 48, total: 49 };
  for (const side of ["long", "short"]) {
    const strong = signal(side, voters(side), history);
    assert.deepEqual([strong.action, strong.confidenceScore], ["strong_" + side, 82]);
    for (const risk of [{ leverage: 20 }, { markPrice: side === "long" ? 110 : 90 }]) {
      const mild = signal(side, voters(side, risk), history);
      assert.deepEqual([mild.action, mild.confidenceScore], ["mild_" + side, 75]);
    }
  }
});

test("leverage uses current values then 30-day medians, caps at 20× and downgrades chasing on either side", () => {
  for (const side of ["long", "short"]) {
    const rows = voters(side, { leverage: 19.9 });
    const strong = signal(side, rows);
    assert.deepEqual([strong.action, strong.highLeverageWarning, strong.suggestedLeverage, strong.suggestedPosition],
      ["strong_" + side, false, 5, "常规 3–8%"]);
    const high = signal(side, [{ ...rows[0], leverage: 32 }, { ...rows[1], leverage: null }]);
    assert.deepEqual([high.traderLeverageRange, high.avgLeverage, high.historicalLeverage], [[8, 32], 20, true]);
    assert.deepEqual([high.action, high.highLeverageWarning, high.suggestedLeverage, high.suggestedPosition],
      ["mild_" + side, true, 3, "轻仓试探 1–3%"]);
    const chase = signal(side, voters(side, { markPrice: side === "long" ? 105 : 95, leverage: 1 }));
    assert.deepEqual([chase.action, chase.chasing, chase.suggestedLeverage], ["mild_" + side, true, 1]);
    assert.equal(signal(side, voters(side, { leverage: 1 })).suggestedLeverage, 2);
    assert.equal(signal(side, voters(side, { leverage: null }), { ...sampleStats, leverage: null }).suggestedLeverage, null);
  }
});

test("only realized 30-day settlements count, prices precede ROE and leverage is per close", () => {
  const settled = { source: "币安仓位历史", closedAt: now, leverage: 10, roi: .9, pnl: 2, entry: 100, price: 103 };
  const rows = [settled, { ...settled, closedAt: now - 30 * dayMs, price: null, leverage: 5, roi: .25 },
    { ...settled, source: "公开平仓信号", price: 500, leverage: 4, pnl: -1, roi: -.08 },
    { ...settled, price: null, leverage: null }, { ...settled, source: "监测平仓记录", leverage: 20 },
    { ...settled, closedAt: now - 30 * dayMs - 1 }, { ...settled, closedAt: now + 1 }];
  const stats = consensusHistory(rows, now);
  assert.deepEqual(stats, { wins: 3, total: 4, leverage: 7.5, profits: [.03, .05], losses: [.02] });
  assert.equal(consensusHistory(rows, now - 1).total, 2);
  assert.equal(signal("long", voters("long"), stats).tp.pct, .04);
});

test("TP and SL use independent public triggers first, otherwise bounded P50 moves with mirrored prices", () => {
  for (const side of ["long", "short"]) {
    const sign = side === "long" ? 1 : -1;
    const rows = voters(side);
    const result = signal(side, rows);
    assert.deepEqual(result.tp, { source: "history", price: 100 + sign * 3, pct: sign * .03 });
    assert.deepEqual(result.sl, { source: "history", price: 100 - sign * 2.5, pct: -sign * .025 });
    assert.equal(result.holdRiskWarning, false);
    for (const [profit, loss, tp, sl] of [[.001, .001, .015, .01], [.8, .8, .15, .06]]) {
      const capped = signal(side, rows, { ...sampleStats, profits: [profit], losses: [loss, loss] });
      assert.deepEqual([capped.tp.pct, capped.sl.pct], [sign * tp, -sign * sl]);
    }
    rows[0].takeProfitPrice = 100 + sign * 19;
    assert.equal(signal(side, rows).sl.source, "history");
    rows[1].stopLossPrice = 100 - sign * 9;
    const direct = signal(side, rows);
    assert.deepEqual(direct.tp, { source: "exchange_public", price: rows[0].takeProfitPrice, pct: sign * .19 });
    assert.deepEqual(direct.sl, { source: "exchange_public", price: rows[1].stopLossPrice, pct: -sign * .09 });
    assert.equal(direct.holdRiskWarning, false);
  }
});

test("flag only the level already reached by the snapshot mark for either direction", () => {
  for (const side of ["long", "short"]) {
    const sign = side === "long" ? 1 : -1;
    for (const [move, tp, sl] of [[3, true, false], [4, true, false], [-2.5, false, true], [-3, false, true], [0, false, false], [null, false, false]]) {
      const r = signal(side, voters(side, { markPrice: move == null ? null : 100 + sign * move }));
      assert.deepEqual([reachedLevel(r, "tp"), reachedLevel(r, "sl")], [tp, sl]);
    }
  }
});

test("few losses trigger a bounded hard stop without inventing missing targets or yesterday details", () => {
  const stats = { ...sampleStats, wins: 48, total: 49, losses: [.08] };
  for (const [gain, stop] of [[.01, .015], [.03, .02], [.12, .03]]) {
    for (const side of ["long", "short"]) {
      const result = signal(side, voters(side), { ...stats, profits: [gain] });
      assert.equal(result.confidenceScore, 82);
      assert.equal(result.holdRiskWarning, true);
      assert.equal(result.sl.source, "hard_stop");
      assert.equal(result.sl.price, 100 + (side === "long" ? -stop : stop) * 100);
    }
  }
  const missing = signal("long", voters("long"), { ...stats, profits: [] });
  const noEntry = signal("long", voters("long", { entryPrice: null }));
  const legacy = consensusRecommendation({ long: 2, short: 0, both: 0 });
  for (const row of [missing, noEntry, legacy]) assert.deepEqual([row.tp, row.sl, row.holdRiskWarning], [null, null, false]);
  assert.deepEqual([legacy.action, legacy.suggestedLeverage, legacy.confidenceScore], ["insufficient", null, null]);
});

test("archive to strategy card uses public settlements once, keeps yesterday independent and returns no raw history", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const { readFileSync } = await import("node:fs");
  const { withD1, d1Timestamp } = await import("../lib/d1.ts");
  const { archiveReader } = await import("../lib/d1-public.ts");
  const { binancePeriods, tradeBookKey } = await import("../lib/copy-trades.ts");
  const { marketJson } = await import("../lib/market-storage.ts");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(readFileSync(new URL("../cloudflare/database/schema.sql", import.meta.url), "utf8"));
  const client = archiveReader({ async query({ text, params }) { return db.prepare(text).all(...params); } });
  const time = Date.now(), end = beijingMidnight(time);
  const feed = db.prepare("INSERT INTO watch_feed(feed_key,packet) VALUES(?,?)");
  for (const key of ["aoying-okx", "liuyuan"]) {
    const current = at => {
      const { state, checkedAt, ...data } = snapshot([{ ...btc, entry: 100, price: 100, leverage: null,
        takeProfitPrice: at === time ? 106.12345 : null }], at, key === "aoying-okx" ? okx : {});
      return marketJson({ checkedAt, current: { state, snapshot: data } });
    };
    feed.run("job/trader-position-archive/" + key, current(time));
    db.prepare("INSERT INTO watch_daily(day,feed_key,packet) VALUES(?,?,?)").run(beijingDate(end - 1), closeKey(key), current(end));
  }
  const periods = binancePeriods({ code: "000000", data: { list: [
    { symbol: "BTCUSDT", positionId: "123", side: "Long", status: "All Closed", opened: end - dayMs,
      closed: time, avgCost: "100", avgClosePrice: "105", closingPnl: "5", leverage: "10" },
  ] } });
  feed.run(tradeBookKey("liuyuan"), marketJson({ state: "fresh", snapshot: { periods, completePeriods: true, checkedAt: time } }));
  const insert = db.prepare("INSERT INTO position_events(account_key,source,source_event_id,kind,event_at,recorded_at,event) VALUES(?,?,?,'close',?,?,?)");
  for (let i = 1; i <= 15; i++) {
    const close = { closedAt: end - i, pnl: 10, leverage: 6, roi: .18 };
    insert.run("aoying-okx", okx.source, String(i), d1Timestamp(iso(close.closedAt)), d1Timestamp(iso(close.closedAt)), marketJson({ close }));
  }
  const { snapshot: result } = await withD1(client, () => readConsensus(time));
  const current = result.current.recommendations.BTC, previous = result.yesterday.recommendations.BTC;
  assert.deepEqual([current.wins, current.total, current.traderLeverageRange], [16, 16, [6, 10]]);
  assert.deepEqual([current.tp.price, current.tp.source, current.sl.price], [106.12345, "exchange_public", 97]);
  assert.deepEqual([previous.total, previous.traderLeverageRange, previous.tp.price], [15, [6, 6], 103]);
  assert.doesNotMatch(JSON.stringify(result), /"profits"|"losses"|"periods"/);
});

test("65 is the confidence cutoff, and late reports cannot change a past signal", () => {
  const rows = voters("long");
  for (const [wins, total, score, action] of [[8,11,64,"mild_long"],[10,14,65,"strong_long"]]) {
    const r = signal("long", rows, {...sampleStats,wins,total});
    assert.deepEqual([r.confidenceScore,r.action],[score,action]);
    assert.ok(!("expectedWinRate" in r));
  }
  const late = {source:"币安仓位历史", closedAt:now-1000, seenAt:now+1, leverage:20, pnl:1, entry:100, price:101};
  assert.deepEqual(consensusHistory([late],now),consensusHistory([],now));
  assert.equal(consensusHistory([late],now+1).total,1);
});

test("closed minute bars give independent TP and SL timestamps and fixed horizon returns", async () => {
  const {closedBars,advanceSignal,signalReturn,firstTouch,minute} = await import("../lib/consensus-tracking.ts");
  const start = Math.floor(now/minute)*minute;
  const minuteBar = (t, high="101",low="99",close="100")=>[t,"100",high,low,close,"0",t+minute-1];
  const finish = start+minute;
  for(const rows of [[],[minuteBar(start+minute)],[minuteBar(start,"0")],[minuteBar(start,"101","102")],
    [minuteBar(start,"NaN")],[[...minuteBar(start).slice(0,6),finish]]])
    assert.throws(()=>closedBars(rows,start,finish,finish));
  assert.throws(()=>closedBars([minuteBar(start)],start,finish,finish-1));
  assert.throws(()=>closedBars([minuteBar(start),minuteBar(start)],start,finish+minute,finish+minute));
  for(const sign of [1,-1]){
    const r={action:sign>0?"strong_long":"mild_short",entry_at:start,next_at:start,tp:100+sign*3,sl:100-sign*3,progress:{}};
    const single=closedBars([minuteBar(start,"103","97")],start,finish,finish);
    assert.equal(firstTouch({progress:advanceSignal(r,100,single)}),"both");
    assert.equal(advanceSignal(r,r.tp,single).tp,"passed");
    assert.equal(advanceSignal({...r,tp:100},null,single).tp,"passed");
    assert.equal(advanceSignal({...r,sl:null},100,single).sl,undefined);
    for(let n=0;n<1440;n+=240){
      const raw=Array.from({length:240},(_,i)=>{
        const t=start+(n+i)*minute;
        return n+i===10?minuteBar(t,"103"):n+i===23?minuteBar(t,"101","97"):
          minuteBar(t,"101","99",i===239?(n===480?"99":"101"):"100");
      });
      const end=r.next_at+240*minute;
      r.progress=advanceSignal(r,100,closedBars(raw,r.next_at,end,end));
      r.next_at=end;
      assert.equal(firstTouch(r),sign>0?"TP":"SL");
      assert.equal(r.progress.tp.at,start+(sign>0?10:23)*minute);
      assert.equal(r.progress.sl.at,start+(sign>0?23:10)*minute);
      for(const h of [4,12,24]){
        if(n+240<h*60)assert.equal(signalReturn(r,h),null);
        else assert.ok(Math.abs(signalReturn(r,h)-sign*(h===12?-.01:.01))<1e-10);
      }
    }
  }
});

test("simultaneous snapshot misses share one read per key and release failed reads", async () => {
  const { savedPositions } = await import("../lib/saved-positions.ts");
  const { withD1 } = await import("../lib/d1.ts");
  const cache = { get: async () => null, set: async () => {} };
  const reads = [];
  let fail = false;
  await withD1({ async query(stmt) {
    reads.push(stmt);
    if (fail) throw Error("fixture");
    return [];
  } }, async () => {
    await Promise.all(Array.from({ length: 12 }, () => Promise.all([
      savedPositions(cache), savedCloses(now, cache), savedCloses(now + dayMs, cache),
    ])));
    assert.equal(reads.filter(q => q.text.includes("watch_feed")).length, 1);
    assert.deepEqual(reads.filter(q => q.text.includes("watch_daily")).map(q => q.params[0]), ["2026-12-13", "2026-12-14"]);
    fail = true;
    await assert.rejects(savedCloses(now, cache), /fixture/);
    fail = false;
    await Promise.all([savedCloses(now, cache), savedPositions(cache)]);
    assert.equal(reads.length, 6);
  });
});
