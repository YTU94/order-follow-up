"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Copy, X } from "lucide-react";
import { trackEvent } from "../lib/analytics/client";
import type { Consensus, ConsensusTrader } from "../lib/consensus";
import { consensusDetailView, costPrice } from "../lib/consensus-view";
import { calcEntryPriceDeviation } from "../lib/model";
import { money, percentagePoints, sharePercent } from "../lib/numbers";
import type { Report } from "../lib/report-image";
import { traderHref } from "../lib/site";
import { findTopic, topicPath } from "../lib/topics";
import { marketValue, timeText } from "./feed-ui";
import { useLanguage } from "./language";
import { ReportButton } from "./report-button";

function TraderTable({ traders, onClose }: { traders: ConsensusTrader[]; onClose: () => void }) {
  const { language, t } = useLanguage();
  return <div className="table-scroll consensus-positions">
    <table className="positions-table" aria-label={t("持仓交易员明细")}>
      <thead><tr>
        <th scope="col">{t("交易员名称")}</th><th scope="col">{t("方向")}</th>
        <th scope="col" className="numeric-cell">{t("开仓均价")}</th>
        <th scope="col" className="numeric-cell">{t("较均价偏离")}</th>
        <th scope="col" className="numeric-cell">{t("资金占比")}</th>
        <th scope="col" className="numeric-cell">{t("浮盈估算")}</th>
        <th scope="col">{t("开仓 / 更新")}</th>
      </tr></thead>
      <tbody>{traders.map((row, i) => {
        const deviation = calcEntryPriceDeviation(row.side, row.entryPrice, row.markPrice);
        const pnl = row.unrealizedPnl;
        return <tr key={row.accountKey + i}>
          <th scope="row">
            <Link prefetch={false} href={traderHref(row.accountKey)} onNavigate={onClose}>
              {t(row.traderName)}<small>{t(row.exchange)}</small>
            </Link>
          </th>
          <td><span className={`direction ${row.side}`}>{t(row.side === "long" ? "做多" : "做空")}</span></td>
          <td className="numeric-cell" data-label={t("开仓均价")}>{costPrice(row.entryPrice)}
            {row.isEstimated && <small className="cell-meta">{t("成交推算")}</small>}
          </td>
          <td className="numeric-cell" data-label={t("较均价偏离")}>
            {deviation ? percentagePoints.format(deviation.advantagePct) + "%" : "—"}
            {row.markPrice != null && <small className="cell-meta">{t("标记价格")} {costPrice(row.markPrice)}</small>}
          </td>
          <td className="numeric-cell" data-label={t("资金占比")}>
            {row.positionRatio == null ? "—" : (row.ratioEstimated ? "≈" : "") + sharePercent.format(row.positionRatio)}
          </td>
          <td className="numeric-cell pnl-cell" data-label={t("浮盈估算")}>
            <span className={!pnl ? "" : pnl > 0 ? "positive" : "negative"}>{marketValue(pnl, money, true)}</span>
            {pnl != null && <small className="cell-meta">{row.currency}</small>}
          </td>
          <td className="time-cell" data-label={t("开仓 / 更新")}>{timeText(row.openedAt, language)}
            <small className="cell-meta">{timeText(row.updatedAt, language)}</small>
          </td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

export function ConsensusDialog({ item, kind, report, partial, refreshFailed, onClose }: {
  item: Consensus["current"]["instruments"][number]; kind: string; report: Report; partial: boolean;
  refreshFailed?: boolean; onClose: () => void;
}) {
  const { t, language } = useLanguage();
  const en = language === "en";
  const dialog = useRef<HTMLDialogElement>(null);
  const [copy, setCopy] = useState<"done" | "manual">();
  useEffect(() => { dialog.current?.showModal(); }, []);
  const { instrument, traders = [] } = item;
  const yesterday = report.consensus?.yesterday;
  const { bands, latest, counts, caption } = consensusDetailView(item, report, en, t);
  const topic = findTopic(["watch", instrument.toLowerCase()]);
  const aligned = item.kind === "long" || item.kind === "short";
  const mix = aligned ? (item.long + item.short) + (en ? " traders" : " 人") : counts;
  const flat = item.kind === "flat";
  function close() {
    dialog.current?.close();
    onClose();
  }
  async function copySummary() {
    trackEvent({ event: "copy_consensus_summary", symbol: instrument });
    try {
      await navigator.clipboard.writeText(caption);
      setCopy("done");
    } catch {
      setCopy("manual");
    }
  }

  return <dialog ref={dialog} className="report-dialog consensus-dialog" aria-labelledby="consensus-title" onCancel={close}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="consensus-content">
      <header className="report-heading">
        <h2 id="consensus-title">{instrument} {t("多空共识明细")}</h2>
        <button type="button" autoFocus aria-label={t("关闭")} onClick={close}><X size={20} /></button>
      </header>
      <div className="consensus-overview">
        <strong className={`direction ${item.kind}`}>{kind}{!flat && " · " + mix}</strong>
        {latest && <span>{t(yesterday ? "昨日标记价" : "最新标记价")} <b>{costPrice(latest.markPrice)}</b></span>}
        <span>{t(yesterday ? "昨日" : "当前")} · {timeText(report.at, language)} UTC+8</span>
      </div>
      {refreshFailed && <p className="consensus-warning">{t("刷新失败，正在显示上次汇总。")}</p>}
      {traders.length > 0 && <>
        <h3>{t("高手开仓成本带")}</h3>
        <dl className="cost-bands">{bands.map(band => <div key={band.side}>
          <dt className={band.side === "long" ? "positive" : "negative"}>{band.label}</dt>
          <dd><strong>{band.range}</strong>{band.mean && <span>{band.mean}</span>}</dd>
          <dd>{band.samples}{band.estimate && " · " + band.estimate}</dd>
        </div>)}</dl>
        <p className="consensus-meta">{t("人数跨平台去重，均值按有开仓价的仓位等权计算。")}</p>
        <h3>{t("持仓交易员明细")}</h3>
        <TraderTable traders={traders} onClose={onClose} />
        <p className="consensus-meta">{t("偏离按各仓位的标记价计算，正值表示做多价更低或做空价更高。")}</p>
      </>}
      {flat && <p className="consensus-meta">{report.consensus?.column} · {report.consensus?.rows.find(row => row.name === instrument)?.note}</p>}
      {partial ? <p className="consensus-meta">{t("昨日快照仅统计方向与人数变化")}</p> :
        !flat && !traders.length && <p className="consensus-meta">{t("暂无仓位明细")}</p>}
      <footer className="report-actions">
        <button type="button" className="button" onClick={copySummary}><Copy size={15} aria-hidden="true" />
          <span role="status">{t(copy === "done" ? "已复制" : "复制共识摘要")}</span>
        </button>
        {topic && <Link className="report-trigger" prefetch={false} href={topicPath(topic)}>{t("查看专题页")}<ArrowRight size={15} /></Link>}
        {!refreshFailed && <ReportButton context={{ location: "consensus_modal", symbol: instrument }}
          report={report} label={t(yesterday ? "生成昨日战报" : "生成今日战报")} />}
      </footer>
      {copy === "manual" && <div className="report-caption">
        <span role="status">{t("可选中下方文案手动复制。")}</span>
        <textarea readOnly rows={5} aria-label={t("复制共识摘要")} value={caption} onFocus={event => event.target.select()} />
      </div>}
    </div>
  </dialog>;
}
