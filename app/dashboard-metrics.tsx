import { traderSlug } from "../lib/topics";
import { ReportButton } from "./report-button";
import { type Packet } from "../lib/feed-page";
import { money, percent, sharePercent, valueText } from "../lib/numbers";
import { pageHref } from "../lib/site";
import { useLanguage } from "./language";
import { CircleDollarSign, History, Layers, TrendingUp, Wallet, type LucideIcon } from "lucide-react";
import { usesBinanceHistory, type Profile } from "../lib/catalog";
import { binanceReplaySource, positionCoverage, marginShare, type Position, type Snapshot } from "../lib/model";
import { marketValue, timeText } from "./feed-ui";

function sumOf(rows: Position[], key: "pnl" | "margin") {
  const currency = rows[0]?.currency;
  if (rows.length === 0 || !currency || rows.some((row) => row.currency !== currency || row[key] === null)) {
    return { value: null, currency: "" };
  }
  const value = rows.reduce((total, row) => total + (row[key] ?? 0), 0);
  return { value: Number.isFinite(value) ? value : null, currency };
}

function Metric({ icon: Icon, label, value, unit, tone, detail, children }: {
  icon: LucideIcon; label: string; value: React.ReactNode; unit?: string; tone: string; detail: string; children?: React.ReactNode;
}) {
  return <section className="metric">
    <div className="metric-label"><span className={`icon-tile ${tone}`}><Icon size={17} /></span><h2>{label}</h2></div>
    <div className="metric-number">{value}{unit && <span>{unit}</span>}</div>
    <p>{detail}</p>{children}
  </section>;
}

export function accountMetrics(snapshot: Snapshot | null) {
  const rows = snapshot?.positions ?? [];
  const reconstructed = snapshot?.source === binanceReplaySource;
  const replay = snapshot?.replay;
  const truncated = reconstructed && (!replay?.completeOrders || !replay.completePeriods);
  const proxyValuation = rows.some(row => row.sizeRange || row.entryEvidence === "average");
  const available = (field: "margin" | "pnl") => truncated ? [] : reconstructed
    ? rows.filter(r => r[field] !== null) : rows;
  const margin = sumOf(available("margin"), "margin");
  const share = rows.every(row => row.margin !== null && row.margin > 0)
    ? marginShare(margin.value, margin.currency, snapshot?.account) : null;
  const estimatedMargin = rows.some(row => row.marginEstimated) || snapshot?.estimated;
  const pnl = sumOf(available("pnl"), "pnl");
  return { margin, share, pnl, estimatedMargin, reconstructed, truncated, proxyValuation };
}

export function DashboardMetrics({ selected, reading, metrics }: {
  selected: Profile; reading?: Packet<Snapshot> | null; metrics: ReturnType<typeof accountMetrics>;
}) {
  const { t, language } = useLanguage();
  const { margin, share, pnl, estimatedMargin, reconstructed, truncated, proxyValuation } = metrics;
  const snapshot = reading?.snapshot ?? null;
  const rows = snapshot?.positions ?? [];
  const performance = snapshot?.performance;
  const closed30d = snapshot?.closed30d;
  const officialWins = performance?.winOrders;
  const binanceHistory = usesBinanceHistory(selected);
  const noEstimate = reconstructed && !rows.length;
  const coverage = positionCoverage(rows);
  const sizeSummary = language === "en"
    ? `${coverage.verified} verified · ${coverage.estimated} estimated · ${coverage.unknown} unknown`
    : `可核 ${coverage.verified} · 暂估 ${coverage.estimated} · 待核 ${coverage.unknown}`;
  const subtotal = (n: number) => language === "en"
    ? `Estimated subtotal · ${n}/${rows.length} positions` : `估算小计 · 覆盖 ${n}/${rows.length} 笔`;
  const returnLabel = performance?.days === 0 ? t("累计收益率") : language === "en" ? `${performance?.days}-day return` : `${performance?.days} 天收益率`;
  return <div className={`metrics${performance || binanceHistory ? " with-performance" : ""}${performance && binanceHistory ? " with-win-rate" : ""}`}>
    <Metric icon={Layers} label={t(reconstructed ? "推算仓位" : "当前公开仓位")} value={snapshot && !noEstimate ? marketValue(rows.length) : "—"}
      unit={snapshot && !noEstimate && language === "zh-CN" ? "笔" : undefined} tone="violet"
      detail={reconstructed && rows.length ? sizeSummary : t(reconstructed ? binanceReplaySource : "合约仓位")} />
    <Metric icon={Wallet} label={t(reconstructed && margin.value !== null ? "持仓保证金估算" : "持仓保证金")} value={marketValue(margin.value, money)} unit={margin.currency} tone="blue"
      detail={reconstructed && rows.length && !truncated && coverage.withMargin < rows.length
        ? margin.value !== null ? subtotal(coverage.withMargin) : t("缺少数量、杠杆或标记价")
        : share !== null ? `${t("占合约账户权益")} ${estimatedMargin || snapshot?.source !== "币安公开组合" ? "≈" : ""}${sharePercent.format(share)}` +
          (share > 1 ? " · " + t("全仓、未实现浮亏或估算差异可能使占比超过 100%。") : "")
        : estimatedMargin ? t("按标记价和杠杆估算") : t("同币种公开仓位合计")} />
    <Metric icon={CircleDollarSign} label={t("未实现盈亏")} value={marketValue(pnl.value, money, true)} unit={pnl.currency} tone="mint" detail={reconstructed && rows.length && !truncated && coverage.withPnl < rows.length
        ? pnl.value !== null ? subtotal(coverage.withPnl) : t("缺少数量、持仓成本或标记价")
        : proxyValuation ? t("含区间或累计均价暂估") : snapshot?.estimated ? t("按标记价格估算") : t("同币种公开仓位合计")}>
      {snapshot && pnl.value !== null && coverage.withPnl === rows.length && <ReportButton context={{ location: "account_positions", trader: traderSlug(selected) }}
        report={{ account: `${t(selected.name)} · ${t(selected.platform)}`, title: t("账户持仓战报"),
        label: t(snapshot.estimated ? "浮盈估算" : "未实现盈亏"), value: `${valueText(pnl.value, money, true)} ${pnl.currency}`, detail: t(proxyValuation ? "含区间或累计均价暂估" : reconstructed ? "按标记价格估算" : "同币种公开仓位合计"),
        source: [t(snapshot.source), reading?.state === "stale" && t("上次快照")].filter(Boolean).join(" · "), at: snapshot.updatedAt,
        href: pageHref("overview", selected.key), timeLabel: t("快照时间"), tone: pnl.value > 0 ? "gain" : pnl.value < 0 ? "loss" : undefined }} />}
    </Metric>
    {binanceHistory && <Metric icon={History} label={t("近 30 天平仓胜率")}
      value={closed30d?.total ? sharePercent.format(closed30d.wins / closed30d.total) : "—"} tone="blue"
      detail={!closed30d ? t(reading ? "完整平仓数据暂缺" : "正在读取") : closed30d.total ? (language === "en"
        ? `${closed30d.wins} profitable / ${closed30d.total} fully closed`
        : `盈利 ${closed30d.wins} 笔 / 完整平仓 ${closed30d.total} 笔`) : t("近 30 天无完整平仓")}>
      {closed30d && <p>{t("统计截至")} {timeText(closed30d.updatedAt, language)}</p>}
      {officialWins && officialWins.total > 0 && <p>{t("币安公布胜率")} {sharePercent.format(officialWins.wins / officialWins.total)} ({officialWins.wins}/{officialWins.total})</p>}
    </Metric>}
    {performance && <Metric icon={TrendingUp} label={returnLabel} value={percent.format(performance.rate)} tone="rose" detail={`${t(performance.state === "stale" ? "上次快照" : "收益更新")} ${timeText(performance.updatedAt, language)}`}>
      <ReportButton context={{ location: "account_performance", trader: traderSlug(selected) }}
        report={{ account: `${t(selected.name)} · ${t(selected.platform)}`, title: t("账户收益战报"), label: returnLabel, value: percent.format(performance.rate),
        detail: t(performance.state === "stale" ? "上次快照" : "收益更新"), source: t(performance.source ?? "公开收益快照"), at: performance.updatedAt, timeLabel: t("收益更新"), href: pageHref("overview", selected.key),
        tone: performance.rate > 0 ? "gain" : performance.rate < 0 ? "loss" : undefined }} />
    </Metric>}
  </div>;
}
