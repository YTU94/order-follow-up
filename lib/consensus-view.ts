import type { Consensus, ConsensusTrader } from "./consensus.ts";
import type { Recommendation } from "./consensus-recommendation.ts";
import type { Report } from "./report-image.ts";
import { beijingDate } from "./beijing-day.ts";
import { defaultProfile, siteUrl } from "./site.ts";
import { profiles } from "./catalog.ts";
import { fullNumber } from "./numbers.ts";

type Summary = Consensus["current"];
type Instrument = Summary["instruments"][number];
type Counts = Pick<Instrument, "long" | "short" | "both">;

export function preferredProfile(accounts: Summary["accounts"]) {
  const active = accounts.filter(account => (account.openCount ?? 0) > 0);
  const first = active.find(account => account.state === "fresh") ?? active[0];
  return profiles.find(profile => profile.key === first?.key) ?? defaultProfile;
}

export function summarizeConsensusCost(traders: readonly Pick<ConsensusTrader, "side" | "entryPrice">[]) {
  function cost(side: ConsensusTrader["side"]) {
    const prices = traders.flatMap(row => row.side === side && row.entryPrice != null &&
      Number.isFinite(row.entryPrice) && row.entryPrice > 0 ? [row.entryPrice] : []);
    const count = prices.length;
    return {
      count, min: count ? Math.min(...prices) : null, max: count ? Math.max(...prices) : null,
      average: count ? prices.reduce((sum, price) => sum + price, 0) / count : null,
    };
  }
  return { long: cost("long"), short: cost("short") };
}

export function reachedLevel(r: Recommendation, key: "tp" | "sl") {
  const level = r[key];
  if (!level || r.markPrice == null) return false;
  const rises = r.action.endsWith("_long") === (key === "tp");
  return rises ? r.markPrice >= level.price : r.markPrice <= level.price;
}

const smallPrice = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 7 });
export function costPrice(price: number | null) {
  if (price == null || !Number.isFinite(price) || price <= 0) return "—";
  return (price < 100 ? smallPrice : fullNumber).format(price);
}

export function missingConsensusDetails({ traders = [], long, short, both }: Instrument) {
  return new Set(traders.map(row => row.accountSlug)).size < long + short + both ||
    traders.some(row => row.entryPrice == null && row.markPrice == null && row.unrealizedPnl == null && row.positionRatio == null);
}

export function consensusDetailView(item: Instrument, report: Report, en: boolean, t: (text: string) => string) {
  const { instrument, traders = [], long, short, both } = item;
  const costs = summarizeConsensusCost(traders);
  const bands = (["long", "short"] as const).filter(side => item[side] || both).map(side => {
    const { count, min, max, average } = costs[side];
    const label = t(side === "long" ? "多头成本区间" : "空头成本区间");
    const range = min === max ? costPrice(min) : costPrice(min) + " – " + costPrice(max);
    const mean = count > 1 ? t("均值") + " " + costPrice(average) : "";
    const estimate = traders.some(row => row.side === side && row.isEstimated) ? t("含成交推算") : "";
    const samples = en ? `${count} valid ${count === 1 ? "entry" : "entries"}` : `${count} 笔有效`;
    return { side, label, range, mean, estimate, samples };
  });
  let latest: ConsensusTrader | undefined;
  for (const trader of traders) {
    if (trader.markPrice != null && trader.markPrice > 0 && Number.isFinite(trader.markPrice) &&
      (!latest || Date.parse(trader.updatedAt) > Date.parse(latest.updatedAt))) latest = trader;
  }
  const counts = en ? `${long} long · ${short} short` + (both ? ` · ${both} both sides` : "") :
    `${long} 多 · ${short} 空` + (both ? ` · ${both} 双向` : "");
  const url = new URL(report.href, siteUrl);
  url.searchParams.set("asset", instrument);
  const caption = [
    `${instrument} ${t("多空共识")} · ${beijingDate(Number(report.at))}`, counts,
    ...bands.map(band => [band.label + " " + band.range, band.mean, band.estimate].filter(Boolean).join(" · ")),
    url.href, "TG @poswatch_live",
  ].join("\n");
  return { bands, latest, counts, caption };
}

export function consensusView(data: Summary, yesterday: boolean, en: boolean,
  t: (text: string) => string, time: (at: number) => string) {
  const { included, accounts, traders, unknown, compared, oldest, newest, asOf, totals } = data;
  const title = t("多空共识汇总");
  const period = t(yesterday ? "昨日战报" : "今日战报");
  const timeLabel = t(yesterday ? "统计截止" : "汇总时间");
  const coverage = en ? `${traders} ${traders === 1 ? "trader" : "traders"} · ${included}/${accounts.length} accounts` :
    `${traders} 名交易员 · ${included}/${accounts.length} 个账户`;
  const detail = [coverage, unknown ? `${t("方向或标的未披露")} ${unknown}` : ""].filter(Boolean).join(" · ");
  const range = oldest === null || newest === null ? "" :
    `${t("快照时间")} ${oldest === newest ? time(newest) : time(oldest) + " – " + time(newest)} UTC+8`;
  const baseline = t(yesterday ? "较前日" : "较昨日");
  const comparison = compared ? (en ? `${baseline} · ${compared} comparable ${compared === 1 ? "account" : "accounts"}` : `${baseline} · ${compared} 个可比账户`)
    : t(yesterday ? "前日可比数据不足" : "昨日可比数据不足");
  const empty = !included ? t(yesterday ? "缺少昨日有效的日末快照，暂无法生成昨日战报。" : "暂无符合时效的公开快照")
    : t(unknown ? "暂无已披露方向的仓位" : "暂无公开持仓");
  const kinds = {
    long: t("同向做多"), short: t("同向做空"), split: t("多空分歧"), both: t("含双向持仓"),
    single: t("单人持仓"), flat: t("无持仓"),
  };
  const metrics = [
    { label: kinds.long, count: totals.long, tone: "positive" },
    { label: kinds.short, count: totals.short, tone: "negative" },
    { label: kinds.split, count: totals.split, tone: "split" },
  ];
  if (totals.both) metrics.push({ label: kinds.both, count: totals.both, tone: "both" });
  const summary = metrics.map(m => m.label + " " + m.count).join(" · ");
  const sides = ["long", "short", "both"] as const;
  const labels = { long: t("做多"), short: t("做空"), both: t("双向") };
  function mix(counts: Counts) {
    return sides.filter(side => counts[side]).map(side =>
      en ? counts[side] + " " + labels[side] : `${counts[side]} 人${labels[side]}`
    ).join(" / ") || t("无持仓");
  }
  function change(delta: Counts | null) {
    if (!delta) return "—";
    return sides.filter(side => delta[side]).map(side =>
      labels[side] + " " + (delta[side] > 0 ? "+" : "−") + Math.abs(delta[side])
    ).join(" / ") || t("人数不变");
  }
  const column = compared ? baseline : t("共识类型");
  const rows = data.instruments.map(item => ({
    name: item.instrument, kind: item.kind, mix: mix(item), note: compared ? change(item.delta) : kinds[item.kind],
  }));
  const source = [t("数据来源"), ...new Set(accounts.flatMap(account =>
    account.source && account.state === "fresh" ? [t(account.source)] : []))].join(" · ");
  const href = yesterday ? "/?consensus=" + beijingDate(asOf) + "#position-consensus" : "/#position-consensus";
  const url = new URL(href, siteUrl);
  url.searchParams.set("utm_source", "consensus_report");
  url.searchParams.set("utm_medium", "social");
  const scope = t("按标的统计交易员人数，跨平台去重");
  const value = rows.length ? summary : empty;
  const caption = [
    `${period}｜${title} · ${beijingDate(asOf)}`, value, detail, comparison,
    ...rows.map(row => [row.name, row.mix, row.note].join("  ")),
    scope, source, range, `${timeLabel} ${time(asOf)} UTC+8`, url.href,
  ].filter(Boolean).join("\n");
  const report: Report = {
    account: period, title, label: scope, value, detail, source, timeLabel, at: asOf, href, caption,
    consensus: { yesterday, rows, range, comparison, column, metrics },
  };
  return { title, metrics, detail, range, comparison, column, empty, rows, report, kinds };
}
