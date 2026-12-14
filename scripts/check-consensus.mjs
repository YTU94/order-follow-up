import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizePositions } from "../lib/consensus.ts";
import { renderReport } from "../lib/report-image.ts";

const now = Date.parse("2026-12-14T08:00:00Z");
const iso = offset => new Date(now + offset).toISOString();
const position = (instrument, side) => ({ instrument, side, quantity: 1, unit: "张", leverage: null });
const snapshot = (positions, { observed = -90_000, checked = -30_000, state = "fresh", source = "公开监测快照" } = {}) => ({
  state, source, positions, updatedAt: iso(observed), checkedAt: iso(checked),
});

test("counts disclosed positions across saved accounts and groups the same asset across exchanges", () => {
  const saved = {
    "aoying-okx": snapshot([position("BTC-USDT-SWAP", "long"), position("NVDA-USDT-SWAP", null)], { source: "OKX 公开接口" }),
    "aoying-binance": snapshot([position("BTCUSDT", "short"), position("ETHUSDC", "short")], { observed: -80_000 }),
    btc_xingchen: snapshot([]),
    liuyuan: snapshot([position("ETHUSDT", "long"), position("ETHUSDT", "short")], { state: "quiet", observed: -3_600_000 }),
  };
  const consensus = summarizePositions(saved, now);
  assert.equal(consensus.included, 4);
  assert.equal(consensus.accounts.length, 5);
  assert.equal(consensus.accounts.find(account => account.key === "liuyuan").state, "quiet");
  assert.equal(consensus.accounts.find(account => account.key === "chaodi_jiedao").state, "unavailable");
  assert.deepEqual([consensus.long, consensus.short, consensus.unknown], [2, 3, 1]);
  assert.deepEqual(consensus.instruments, [
    { instrument: "ETH", long: 1, short: 2 }, { instrument: "BTC", long: 1, short: 1 },
  ]);
  assert.equal(consensus.oldest, now - 3_600_000);
  assert.equal(consensus.newest, now - 80_000);
});

test("excludes delayed and expired observations while preserving source attribution", () => {
  const holding = [position("BTCUSDT", "long")];
  const consensus = summarizePositions({
    "aoying-okx": snapshot(holding, { state: "stale", source: "OKX 公开接口" }),
    "aoying-binance": snapshot(holding, { observed: -24 * 60 * 60_000 }),
    liuyuan: snapshot(holding, { checked: -6 * 60_000, state: "quiet" }),
    chaodi_jiedao: snapshot(holding, { observed: 60_001 }),
  }, now);
  assert.deepEqual([consensus.long, consensus.short, consensus.included], [0, 0, 0]);
  assert.equal(consensus.oldest, null);
  assert.equal(consensus.newest, null);
  assert.equal(consensus.accounts[0].source, "OKX 公开接口");
  assert.deepEqual(consensus.accounts.map(account => account.state), ["stale", "stale", "unavailable", "stale", "unavailable"]);
});

test("selects the Beijing reporting session at 16:00", () => {
  assert.equal(summarizePositions({}, now - 1).evening, false);
  assert.equal(summarizePositions({}, now).evening, true);
});

test("places consensus, sources, sample range and Beijing reporting date on the share report", async () => {
  const text = [];
  const previous = globalThis.document;
  globalThis.document = { createElement: () => ({
    getContext: () => ({
      createLinearGradient: () => ({ addColorStop() {} }),
      fillRect() {},
      fillText: value => text.push(value),
    }),
    toBlob: callback => callback(new Blob(["image"], { type: "image/png" })),
  }) };
  try {
    const file = await renderReport({
      title: "多空共识汇总", account: "早盘情绪图", label: "按公开仓位笔数统计",
      value: "多头 2 / 空头 1", detail: "覆盖 2/5 个关注账户",
      source: "数据来源 · OKX 公开接口 · 公开监测快照", timeLabel: "汇总时间",
      href: "/#position-consensus", at: Date.parse("2026-12-13T23:35:00Z"),
      consensus: {
        long: 2, short: 1, longLabel: "多头 2", shortLabel: "空头 1", evening: false,
        instruments: [{ name: "BTC", mix: "多 2 / 空 1" }], range: "快照时间 07:34 UTC+8", empty: "暂无已披露方向的仓位",
      },
    }, "zh-CN");
    assert.equal(file.name, "position-consensus-am-2026-12-14.png");
    assert.equal(file.type, "image/png");
    for (const expected of ["多空共识汇总", "多头 2", "空头 1", "BTC", "多 2 / 空 1", "覆盖 2/5 个关注账户",
      "数据来源 · OKX 公开接口 · 公开监测快照", "快照时间 07:34 UTC+8"]) assert.ok(text.includes(expected), expected);
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});
