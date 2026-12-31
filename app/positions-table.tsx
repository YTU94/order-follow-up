"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useId, useRef, useState } from "react";
import { ChartNoAxesCombined } from "lucide-react";
import { traderSlug, type Profile } from "../lib/catalog";
import { assetOf, binanceReplaySource, calcEntryPriceDeviation, marginShare, type Position, type Snapshot, type Source } from "../lib/model";
import { money, percent, sharePercent, valueText } from "../lib/numbers";
import { followTarget } from "../lib/position-follow";
import { myFollowsHref, reportHref } from "../lib/site";
import { findTopic, topicPath } from "../lib/topics";
import { ExchangeLink } from "./exchange-referrals";
import { marketValue, timeText } from "./feed-ui";
import { useLanguage } from "./language";
import { ReportButton } from "./report-button";

const LifecycleDialog = dynamic(() => import("./position-lifecycle"), { ssr: false });

const sizeLabels = {
  verified: "成交可核", peak: "峰值暂估", cost: "均价反推", window: "净增暂估", unknown: "期初待核", pending: "等待对账",
  realized: "减仓反推", range: "区间中值",
};
const sizeFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 });
const deviationLabels = { near: "接近均价", better: "优于均价", moved: "已偏离", chasing: "已走出" };
const deviationAmount = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function EntryDeviation({ row }: { row: Position }) {
  const { t } = useLanguage();
  const id = useId();
  const tip = useRef<HTMLSpanElement>(null);
  const deviation = calcEntryPriceDeviation(row.side, row.entry, row.price);
  if (!deviation) return null;
  const { status, advantagePct } = deviation;
  return <span className="entry-deviation" onPointerLeave={event => {
    if (event.pointerType === "mouse") tip.current?.hidePopover?.();
  }}>
    <button type="button" className={status} aria-describedby={id} popoverTarget={id} popoverTargetAction="show"
      onPointerEnter={event => { if (event.pointerType === "mouse") tip.current?.showPopover?.(); }}
      onFocus={event => { if (event.currentTarget.matches(":focus-visible")) tip.current?.showPopover?.(); }}
      onBlur={() => tip.current?.hidePopover?.()}>
      {t(deviationLabels[status])}
      {status !== "near" && ` ${status === "better" ? "+" : ""}${deviationAmount.format(Math.abs(advantagePct))}%`}
      {status === "chasing" && <> ·&nbsp;{t("慎追")}</>}
    </button>
    <span ref={tip} id={id} role="tooltip" popover="auto">
      {t("偏离度 = 快照标记价与交易员开仓均价的差额 ÷ 开仓均价。做多时价低更优，做空时价高更优。仅作点位参考，不构成投资建议。")}
    </span>
  </span>;
}

function fieldLabels(source: Source, history: boolean, estimated?: boolean) {
  const detected = source === "监测平仓记录";
  const signal = source === "公开平仓信号";
  if (source === "公开历史归档") return { price: "记录价格", pnl: "记录盈亏", time: "记录时间" };
  return {
    price: signal ? "平仓时标记价" : detected ? "平仓前标记价" : history ? "平仓均价" : "标记价格",
    pnl: detected ? "平仓前浮盈" : history ? "已实现盈亏" : estimated ? "浮盈估算" : "未实现盈亏",
    time: signal ? "平仓信号时间" : detected ? "平仓检测时间" : history ? "平仓时间" : "开仓时间",
  };
}

export function PositionsTable({ rows, history, snapshot, profile, stale, canFollow, marginExplained }: {
  rows: Position[]; history: boolean; snapshot: Snapshot; profile: Profile; stale: boolean; canFollow: boolean; marginExplained?: boolean;
}) {
  const { source, estimated, account } = snapshot;
  const { t, language } = useLanguage();
  const [selected, setSelected] = useState<{ row: Position; url: string } | null>(null);
  const labels = fieldLabels(source, history, estimated);
  const monitored = source !== "币安公开组合";
  const basis = !history && <p className="margin-basis">{account ? <>
    <span>{t("资金占比 = 单仓保证金 ÷ 合约账户权益")} <bdi>{marketValue(account.equity, money)} {account.currency}</bdi></span>
    {!marginExplained && rows.some(row => (marginShare(row.margin, row.currency, account) ?? 0) > 1) &&
      <span>{t("全仓、未实现浮亏或估算差异可能使占比超过 100%。")}</span>}
    {(monitored || rows.some(row => row.marginEstimated)) && <span>{t("≈ 表示估算")}</span>}
  </> : t("未获取合约账户权益，暂无法计算资金占比。")}</p>;
  return <>{basis}<div className="table-scroll" tabIndex={0} role="region" aria-label={history ? t("历史仓位表") : t("当前仓位表")}>
    <table className={history ? "positions-table" : "positions-table open-positions"}>
      <thead><tr>
        <th scope="col">{t("合约")}</th><th scope="col">{t("方向")}</th>
        <th scope="col" className="numeric-cell">{t("数量")}</th>
        {!history && <th scope="col" className="numeric-cell">{t("资金占比")}</th>}
        <th scope="col" className="numeric-cell">{t("开仓均价")}</th>
        <th scope="col" className="numeric-cell">{t(labels.price)}</th>
        <th scope="col" className="numeric-cell">{t(labels.pnl)}</th>
        <th scope="col">{t(labels.time)}</th><th scope="col" className="actions-cell">{t("操作")}</th>
      </tr></thead>
      <tbody>{rows.map((row) => {
        const coin = assetOf(row.instrument);
        const asset = findTopic(["watch", coin.toLowerCase()]);
        const profit = row.pnl === null ? "" : row.pnl > 0 ? "positive" : row.pnl < 0 ? "negative" : "";
        const origin = row.source ?? source;
        const record = origin === source ? labels : fieldLabels(origin, history, estimated);
        const target = history ? null : followTarget(profile.platform, row);
        const share = history ? null : marginShare(row.margin, row.currency, account);
        const entryLabel = row.entryEvidence === "average" ? t("累计均价暂估") : row.entryEvidence ? t("减仓反推") : null;
        return <tr key={origin + ":" + row.id}>
          <th scope="row"><strong className="instrument">
            {asset ? <Link prefetch={false} href={topicPath(asset)}>{coin}</Link> : coin}
          </strong></th>
          <td><span className={`direction ${row.side ?? ""}`}>
            {row.side === "long" ? t("做多") : row.side === "short" ? t("做空") : "—"}
            {row.leverage !== null && <> {marketValue(row.leverage)}×</>}
            {row.estimatedLeverage && <> ≈{marketValue(row.estimatedLeverage)}×</>}
          </span></td>
          <td className="numeric-cell" data-label={t("数量")}>{origin === binanceReplaySource && row.quantity !== null && "≈"}{row.sizeEvidence && row.quantity !== null ? sizeFormat.format(row.quantity) : marketValue(row.quantity)}{row.quantity !== null && row.unit === "张" ? ` ${t(row.unit)}` : ""}
            {row.sizeEvidence && <small className="cell-meta">{t(sizeLabels[row.sizeEvidence])}</small>}
            {row.sizeRange && <small className="cell-meta">{row.sizeRange.map(n => sizeFormat.format(n)).join("–")}</small>}
          </td>
          {!history && <td className="numeric-cell margin-cell" data-label={t("资金占比")}>
            {share === null ? "—" : <strong>{(monitored || row.marginEstimated) && "≈"}{sharePercent.format(share)}</strong>}
            {row.margin !== null && row.margin > 0 && row.currency && <small className="cell-meta">{marketValue(row.margin, money)} {row.currency}</small>}
          </td>}
          <td className="numeric-cell" data-label={t("开仓均价")}>{entryLabel && "≈"}{marketValue(row.entry)}
            {entryLabel && <small className="cell-meta">{entryLabel}</small>}
          </td>
          <td className="numeric-cell" data-label={t(record.price)}>
            {marketValue(row.price)}
            {!history && row.entryEvidence !== "average" && <EntryDeviation row={row} />}
          </td>
          <td className="numeric-cell pnl-cell" data-label={t(record.pnl)}>
            <span className={`pnl-value ${profit}`}>{marketValue(row.pnl, money, true)}</span>
            {row.pnl !== null && row.currency && <small className="pnl-currency">{` ${row.currency}`}</small>}
            {row.roi !== null && <small className={`cell-meta ${profit}`}>{percent.format(row.roi)}</small>}
          </td>
          <td className="time-cell" data-label={t(record.time)}>{!history && !row.openedAt && !row.firstIncreaseAt ? t("暂无开仓记录") : timeText(history ? row.closedAt : row.openedAt ?? row.firstIncreaseAt ?? null, language)}
            {!history && !row.openedAt && row.firstIncreaseAt && <small className="cell-meta">{t("首笔可见增仓")}</small>}
            {!history && row.openingSource && <small className="cell-meta">{t(row.openingSource)}{row.openingSource === "币安最新交易记录" && t("（推算）")}</small>}
            {origin !== source && <small className="cell-meta">{t(origin)}</small>}
          </td>
          <td className="actions-cell">
            <div className="position-actions">
              <button type="button" className="report-trigger" title={t("持仓过程")} aria-haspopup="dialog" aria-label={`${t("持仓过程")} · ${row.instrument}`}
                onClick={() => setSelected({ row, url: "/api/positions/lifecycle?" + new URLSearchParams({
                  account: profile.key, feed: history ? "history" : "current", instrument: row.instrument,
                  side: row.side ?? "unknown", id: row.id, source: origin,
                }) })}><ChartNoAxesCombined size={14} aria-hidden="true" />{t("持仓过程")}</button>
              <ReportButton context={{ location: "position_row", trader: traderSlug(profile), symbol: coin }} report={{
                account: `${t(profile.name)} · ${t(profile.platform)}`, title: [row.instrument, row.side && t(row.side === "long" ? "多仓" : "空仓")].filter(Boolean).join(" · "),
                label: t(row.pnl === null ? "数量" : record.pnl), value: row.pnl === null ? `${valueText(row.quantity)} ${t(row.unit)}` : `${valueText(row.pnl, money, true)} ${row.currency}`,
                detail: `${entryLabel ?? t("开仓均价")} ${valueText(row.entry)}   /   ${t(record.price)} ${valueText(row.price)}`, source: [t(origin), row.sizeEvidence && t(sizeLabels[row.sizeEvidence]), stale && t("上次快照")].filter(Boolean).join(" · "),
                timeLabel: t(history && row.closedAt ? record.time : "快照时间"),
                at: history && row.closedAt ? row.closedAt : snapshot.updatedAt, href: reportHref(profile.key, row.instrument, history ? "history" : "current"),
                tone: row.pnl === null || row.pnl === 0 ? undefined : row.pnl > 0 ? "gain" : "loss",
              }} />
              {!history && <ExchangeLink row trader={traderSlug(profile)} className="report-trigger exchange-trade"
                exchange={profile.platform === "OKX" ? "okx" : "binance"} instrument={row.instrument} />}
              {target && <Link prefetch={false} className="follow-trigger" data-account={profile.key} data-eligible={canFollow && (Number(row.price)>0 || Number(row.entry)>0)} href={myFollowsHref(profile.key, target.ref)}>{t("我跟了")}</Link>}
            </div>
          </td>
        </tr>;
      })}</tbody>
    </table>
    {selected && <LifecycleDialog {...selected} profile={profile} onClose={() => setSelected(null)} />}
  </div></>;
}
