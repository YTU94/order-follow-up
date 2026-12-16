import type { Consensus } from "./consensus.ts";
import type { Report } from "./report-image.ts";
import { beijingDate } from "./beijing-day.ts";
import { siteUrl } from "./site.ts";

type Summary = Consensus["current"];
type Counts = Pick<Summary["instruments"][number], "long" | "short" | "both">;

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
  return { title, metrics, detail, range, comparison, column, empty, rows, report };
}
