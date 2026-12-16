"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import type { Consensus } from "../lib/consensus";
import { siteUrl } from "../lib/site";
import { timeText } from "./feed-ui";
import { useLanguage } from "./language";
import { ReportButton } from "./report-button";
import "./consensus-card.css";

export function ConsensusCard({ data }: { data: Consensus }) {
  const [open,setOpen]=useState(false);
  const { t, language } = useLanguage();
  const { included, accounts, long, short, unknown, instruments, oldest, newest, evening, asOf } = data;
  const title = t("多空共识汇总");
  const period = t(evening ? "晚盘情绪图" : "早盘情绪图");
  const longLabel = `${t("多头")} ${long}`;
  const shortLabel = `${t("空头")} ${short}`;
  const mix = `${longLabel} / ${shortLabel}`;
  const count = long + short;
  const coverage = language === "en" ? `${included}/${accounts.length} tracked accounts` : `覆盖 ${included}/${accounts.length} 个关注账户`;
  const detail = [coverage, unknown > 0 ? `${t("方向未披露")} ${unknown}` : ""].filter(Boolean).join(" · ");
  const snapshotRange = oldest === newest ? timeText(newest, language) : `${timeText(oldest, language)} – ${timeText(newest, language)}`;
  const range = newest === null ? "" : `${t("快照时间")} ${snapshotRange} UTC+8`;
  const scope = t("按公开仓位笔数统计");
  const empty = t(included ? "暂无已披露方向的仓位" : "暂无符合时效的公开快照");
  const assetLabels = instruments.map(item => ({ name: item.instrument, mix: `${t("多")} ${item.long} / ${t("空")} ${item.short}` }));
  const sources = [...new Set(accounts.flatMap(account =>
    account.source && (account.state === "fresh" || account.state === "quiet") ? [t(account.source)] : []))];
  const captionUrl = new URL("/?utm_source=consensus_report&utm_medium=social#position-consensus", siteUrl).href;
  const caption = [
    `${period}｜${count ? mix : empty}`, detail,
    assetLabels.map(item => `${item.name} ${item.mix}`).join(" · "), range, scope, captionUrl,
  ].filter(Boolean).join("\n");

  return <section className="consensus panel" id="position-consensus" aria-labelledby="consensus-title">
    <button className="mobile-toggle" type="button" aria-expanded={open} onClick={()=>setOpen(!open)}>
      {title} <span>{count ? <><b className="positive">{longLabel}</b> / <b className="negative">{shortLabel}</b></> : empty}</span><ChevronDown size={16}/>
    </button>
    <div className="consensus-heading">
      <div><h2 id="consensus-title">{title}</h2><p>{detail}{range && ` · ${range}`}</p></div>
      {included > 0 && <ReportButton label={t(evening ? "生成晚盘战报" : "生成早盘战报")} report={{
        account: period, title, label: scope, value: count ? mix : empty, detail,
        source: [t("数据来源"), ...sources].join(" · "),
        timeLabel: t("汇总时间"), at: asOf, href: "/#position-consensus", caption,
        consensus: { long, short, longLabel, shortLabel, instruments: assetLabels, range, empty, evening },
      }} />}
    </div>
    <div className="consensus-grid">
      {count ? <div className="consensus-mix">
        <div><span className="positive">{longLabel}</span><span className="negative">{shortLabel}</span></div>
        <div className="consensus-bar" aria-hidden="true"><i style={{ width: `${long / count * 100}%` }} /></div>
      </div> : <p className="consensus-empty">{empty}</p>}
      {assetLabels.length > 0 && <ul className="consensus-assets" aria-label={t("公开仓位最多的标的")}>
        {assetLabels.map(item => <li key={item.name}><strong>{item.name}</strong><span>{item.mix}</span></li>)}
      </ul>}
    </div>
    <details className="consensus-sources">
      <summary>{t("数据来源与口径")}</summary>
      <p>{t("统计最近 24 小时的公开快照，延迟和缺失的账户不计入。同一交易员的跨平台账户分别统计。")}</p>
      <ul>{accounts.map(account => <li key={account.key}>
        <strong>{t(account.name)} · {t(account.platform)}</strong>
        <span>{t(account.state === "fresh" ? "已同步" : account.state === "quiet" ? "频道暂无更新" :
          account.state === "stale" ? "同步延迟" : "数据暂不可用")}{account.source && ` · ${t(account.source)}`}
          {account.updatedAt && ` · ${timeText(account.updatedAt, language)} UTC+8`}</span>
      </li>)}</ul>
    </details>
  </section>;
}
