"use client";

import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { trackEvent } from "../lib/analytics/client";
import type { Consensus } from "../lib/consensus";
import { beijingDate } from "../lib/beijing-day";
import { consensusView, missingConsensusDetails } from "../lib/consensus-view";
import { binanceReplaySource } from "../lib/model";
import { tgChannelHandle, tgChannelUrl } from "../lib/site-config";
import { OriginLink, timeText } from "./feed-ui";
import { useLanguage } from "./language";
import { ReportButton } from "./report-button";
import { ConsensusDialog } from "./consensus-dialog";
import { ConsensusTracking } from "./consensus-tracking";
import { ConsensusStrategy } from "./consensus-strategy";
import "./consensus-card.css";

const previewRows = 4;

export function ConsensusCard({ data, refreshFailed, defaultOpen = false }: { data: Consensus; refreshFailed?: boolean; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const [yesterday, setYesterday] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const { t, language } = useLanguage();
  const en = language === "en";
  const summary = yesterday ? data.yesterday : data.current;
  const { included, accounts, asOf } = summary;
  const { title, metrics, detail, range, comparison, column, empty, rows, report, kinds } =
    consensusView(summary, yesterday, en, t, at => timeText(at, language));
  const item = summary.instruments.find(row => row.instrument === selected);
  const prior = yesterday ? item : item?.kind === "flat" ? data.yesterday.instruments.find(row => row.instrument === selected) : undefined;
  const yesterdayDate = beijingDate(data.yesterday.asOf);
  function compact(item: Consensus["current"]["instruments"][number], delta: boolean) {
    const counts = delta ? item.delta : item;
    if (!counts) return "—";
    const tags = { long: t("多"), short: t("空"), both: en ? "B" : "双" };
    return (["long", "short", "both"] as const).filter(side => counts[side]).map(side =>
      tags[side] + (delta && counts[side] > 0 ? "+" : "") + counts[side]).join(" ") || (delta ? t("不变") : "—");
  }
  useEffect(() => {
    if (location.hash !== "#position-consensus") return;
    setOpen(true);
    const params = new URLSearchParams(location.search);
    const date = params.get("consensus");
    if (date && date !== yesterdayDate) return;
    setYesterday(date === yesterdayDate);
    const asset = params.get("asset");
    if (asset) {
      setExpanded(true);
      setSelected(asset);
    }
  }, [yesterdayDate]);

  return <section className="consensus" id="position-consensus" aria-label={title}>
    <button className="mobile-toggle" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      {title}
      <span>{yesterday && t("昨日") + " "}{refreshFailed ? t("同步延迟") : included ? <>
        <b className="positive">{t("多")} {summary.totals.long}</b> / <b className="negative">{t("空")} {summary.totals.short}</b>
        {" / "}{t("分歧")} {summary.totals.split}
      </> : t("数据暂不可用")}</span><ChevronDown size={16}/>
    </button>
    <div className="consensus-heading">
      <h2>{title}</h2>
      <div role="group" className="segments" aria-label={t("汇总日期")}>
        {[false, true].map(day => <button key={String(day)} type="button" aria-pressed={yesterday === day}
          onClick={() => { setYesterday(day); setExpanded(false); setSelected(null); }}>{t(day ? "昨日" : "当前")}</button>)}
      </div>
      {!!included && !refreshFailed &&
        <ReportButton context={{ location: "consensus_card" }} label={t(yesterday ? "生成昨日战报" : "生成今日战报")} report={report} />}
    </div>
    {refreshFailed && <p role="status" className="consensus-warning">{t("刷新失败，正在显示上次汇总。")}</p>}
    {rows.length ? <>
      <div className="consensus-metrics">
        {metrics.map(metric => <span key={metric.label} className={metric.tone}>
          {metric.label} <strong>{metric.count}</strong>{!en && " 个"}
        </span>)}
      </div>
      <table className="consensus-assets" aria-label={title}>
        <thead><tr><th scope="col">{t("标的")}</th><th scope="col" aria-label={t("持仓人数")}>
            <span className="wide">{t("持仓人数")}</span><span className="compact">{en ? "Side" : "人数"}</span></th>
          <th scope="col" aria-label={column}><span className="wide">{column}</span>
            <span className="compact">{summary.compared ? (en ? "Δ" : "变化") : t("类型")}</span></th>
          <th scope="col" aria-label={t("推荐操作")}><span className="wide">{t("推荐操作")}</span>
            <span className="compact">{en ? "Action" : "推荐操作"}</span></th></tr></thead>
        <tbody>{(expanded ? rows : rows.slice(0, previewRows)).map((row, i) =>
          <tr key={row.name}><th scope="row">
            <button type="button" aria-haspopup="dialog" onClick={() => {
              trackEvent({ event: "consensus_drilldown", symbol: row.name });
              setSelected(row.name);
            }}
              aria-label={row.name + " " + t("多空共识明细")}><span>{row.name}</span><ChevronRight size={14} aria-hidden="true" /></button>
          </th>
            <td className={row.kind === "long" ? "positive" : row.kind === "short" ? "negative" : row.kind} aria-label={row.mix}>
              <span className="wide">{row.mix}</span><span className="compact">{compact(summary.instruments[i], false)}</span></td>
            <td aria-label={row.note} title={row.note}><span className="wide">{row.note}</span>
              <span className="compact">{summary.compared ? compact(summary.instruments[i], true) :
                ({ long: t("做多"), short: t("做空"), split: t("分歧"), both: t("双向"), single: en ? "Solo" : "单人", flat: "—" })[row.kind]}</span></td>
            <td><ConsensusStrategy name={row.name} mix={row.mix} recommendation={summary.recommendations?.[row.name]}
              yesterday={yesterday}/></td></tr>)}</tbody>
      </table>
      {rows.length > previewRows && <button type="button" className="consensus-more" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{expanded ? t("收起标的") :
          en ? `Show all ${rows.length} assets` : `查看全部 ${rows.length} 个标的`}<ChevronDown size={14}/></button>}
    </> : <p className="consensus-empty">{empty}</p>}
    <div className="consensus-meta">
      {!!included && <span>{detail}</span>}
      <span>{report.timeLabel} {timeText(asOf, language)} UTC+8</span>
      {!!included && <span>{comparison}</span>}
    </div>
    {!yesterday && <ConsensusTracking/>}
    <details className="consensus-sources">
      <summary>{t("数据来源与口径")}</summary>
      {range && <p>{range}</p>}
      <p>{t("同一交易员在同一标的只计一次，跨平台合并。至少两人同向且无反向持仓才计为共识。双向持仓单列，空仓和未披露方向不计入多空人数。")}</p>
      <p>{t("按北京时间取午夜前最后一份有效快照。仅比较两期均有效、来源一致且方向完整的账户。变化为持仓人数之差。")}</p>
      <p>{t("共识置信评分采用近 30 日可核实的平仓记录，按样本量、来源和资金占比加权，再降低同向信号的重复影响。监测浮盈不计入。")}</p>
      <ul>{accounts.map(account => <li key={account.key}>
        <strong>{t(account.name)} · {t(account.platform)}</strong>
        <span>{t(account.state === "fresh" ? account.flat ? "无持仓" : "已同步" :
          account.state === "stale" ? "同步延迟" : account.source === binanceReplaySource ? "推算仓位" : "数据暂不可用")}{account.unknown > 0 && ` · ${t("方向或标的未披露")} ${account.unknown}`}
          {account.source && ` · ${t(account.source)}`}{account.updatedAt && ` · ${timeText(account.updatedAt, language)} UTC+8`}</span>
      </li>)}</ul>
    </details>
    {tgChannelUrl && <OriginLink className="consensus-channel text-link" href={tgChannelUrl}
      onClick={() => trackEvent({ event: "tg_subscribe_click", location: "consensus_card" })}>
      {en ? `Join ${tgChannelHandle} for strong consensus alerts and daily reports\u00a0→` :
        `订阅 ${tgChannelHandle}，实时接收高分共振与每日战报\u00a0→`}
    </OriginLink>}
    {item && <ConsensusDialog item={item} kind={kinds[item.kind]} report={report} partial={!!prior && missingConsensusDetails(prior)}
      refreshFailed={refreshFailed} onClose={() => setSelected(null)} />}
  </section>;
}
