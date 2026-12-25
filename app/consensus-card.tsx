"use client";

import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { Consensus } from "../lib/consensus";
import { beijingDate } from "../lib/beijing-day";
import { consensusView } from "../lib/consensus-view";
import { binanceReplaySource } from "../lib/model";
import { timeText } from "./feed-ui";
import { useLanguage } from "./language";
import { ReportButton } from "./report-button";
import "./consensus-card.css";

const previewRows = 4;

export function ConsensusCard({ data, refreshFailed, defaultOpen = false }: { data: Consensus; refreshFailed?: boolean; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const [yesterday, setYesterday] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const { t, language } = useLanguage();
  const en = language === "en";
  const summary = yesterday ? data.yesterday : data.current;
  const { included, accounts, asOf } = summary;
  const { title, metrics, detail, range, comparison, column, empty, rows, report } =
    consensusView(summary, yesterday, en, t, at => timeText(at, language));
  const yesterdayDate = beijingDate(data.yesterday.asOf);
  useEffect(() => {
    if (location.hash !== "#position-consensus") return;
    setOpen(true);
    if (new URLSearchParams(location.search).get("consensus") === yesterdayDate) setYesterday(true);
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
          onClick={() => { setYesterday(day); setExpanded(false); }}>{t(day ? "昨日" : "当前")}</button>)}
      </div>
      {!!included && !refreshFailed &&
        <ReportButton label={t(yesterday ? "生成昨日战报" : "生成今日战报")} report={report} />}
    </div>
    {refreshFailed && <p role="status" className="consensus-warning">{t("刷新失败，正在显示上次汇总。")}</p>}
    {rows.length ? <>
      <div className="consensus-metrics">
        {metrics.map(metric => <span key={metric.label} className={metric.tone}>
          {metric.label} <strong>{metric.count}</strong>{!en && " 个"}
        </span>)}
      </div>
      <table className="consensus-assets" aria-label={title}>
        <thead><tr><th scope="col">{t("标的")}</th><th scope="col">{t("持仓人数")}</th>
          <th scope="col">{column}</th></tr></thead>
        <tbody>{(expanded ? rows : rows.slice(0, previewRows)).map(row =>
          <tr key={row.name}><th scope="row">{row.name}</th>
            <td className={row.kind === "long" ? "positive" : row.kind === "short" ? "negative" : row.kind}>{row.mix}</td>
            <td>{row.note}</td></tr>)}</tbody>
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
    <details className="consensus-sources">
      <summary>{t("数据来源与口径")}</summary>
      {range && <p>{range}</p>}
      <p>{t("同一交易员在同一标的只计一次，跨平台合并。至少两人同向且无反向持仓才计为共识。双向持仓单列，空仓和未披露方向不计入多空人数。")}</p>
      <p>{t("按北京时间取午夜前最后一份有效快照。仅比较两期均有效、来源一致且方向完整的账户。变化为持仓人数之差。")}</p>
      <ul>{accounts.map(account => <li key={account.key}>
        <strong>{t(account.name)} · {t(account.platform)}</strong>
        <span>{t(account.state === "fresh" ? account.flat ? "无持仓" : "已同步" :
          account.state === "stale" ? "同步延迟" : account.source === binanceReplaySource ? "推算仓位" : "数据暂不可用")}{account.unknown > 0 && ` · ${t("方向或标的未披露")} ${account.unknown}`}
          {account.source && ` · ${t(account.source)}`}{account.updatedAt && ` · ${timeText(account.updatedAt, language)} UTC+8`}</span>
      </li>)}</ul>
    </details>
  </section>;
}
