"use client";

import Link from "next/link";
import type { Profile } from "../lib/catalog";
import { assetOf, type Position, type Snapshot } from "../lib/model";
import { money, percent, valueText } from "../lib/numbers";
import { reportHref } from "../lib/site";
import { findTopic, topicPath } from "../lib/topics";
import { timeText } from "./feed-ui";
import { useLanguage } from "./language";
import { ReportButton } from "./report-button";

export function PositionsTable({ rows, history, snapshot, profile, stale }: { rows: Position[]; history: boolean; snapshot: Snapshot; profile: Profile; stale: boolean }) {
  const { source, estimated } = snapshot;
  const { t, language } = useLanguage();
  const detected = source === "qwer22 平仓监测";
  const signal = source === "qwer22 平仓信号";
  const priceLabel = signal ? "平仓时标记价" : detected ? "平仓前标记价" : history ? "平仓均价" : "标记价格";
  const pnlLabel = detected ? "平仓前浮盈" : history ? "已实现盈亏" : estimated ? "浮盈估算" : "未实现盈亏";
  return <div className="table-scroll" tabIndex={0} role="region" aria-label={history ? t("历史仓位表") : t("当前仓位表")}>
    <table>
      <thead><tr>
        <th scope="col">{t("合约")}</th><th scope="col">{t("方向")}</th><th scope="col">{t("数量")}</th><th scope="col">{t("开仓均价")}</th>
        <th scope="col">{t(priceLabel)}</th><th scope="col">{t(pnlLabel)}</th>
        <th scope="col">{signal ? t("平仓信号时间") : detected ? t("平仓检测时间") : history ? t("平仓时间") : t("开仓时间")}</th>
      </tr></thead>
      <tbody>{rows.map((row) => {
        const coin = assetOf(row.instrument);
        const asset = findTopic(["watch", coin.toLowerCase()]);
        const profit = row.pnl === null ? "" : row.pnl > 0 ? "positive" : row.pnl < 0 ? "negative" : "";
        return <tr key={row.id}>
          <th scope="row"><span className="instrument"><span className="coin" aria-hidden="true">{coin.slice(0, 2)}</span>
            <span><strong>{asset ? <Link prefetch={false} href={topicPath(asset)}>{coin}</Link> : coin}</strong><small>{row.instrument}</small></span></span></th>
          <td><span className={`direction ${row.side ?? ""}`}>{row.side === "long" ? t("做多") : row.side === "short" ? t("做空") : "—"}</span>
            {row.leverage !== null && <small className="cell-meta">{valueText(row.leverage)}×</small>}</td>
          <td>{valueText(row.quantity)}{row.quantity !== null && row.unit ? ` ${t(row.unit)}` : ""}</td><td>{valueText(row.entry)}</td><td>{valueText(row.price)}</td>
          <td><span className={profit}>{valueText(row.pnl, money, true)}{row.pnl !== null && row.currency ? ` ${row.currency}` : ""}</span>
            {row.roi !== null && <small className={`cell-meta ${profit}`}>{percent.format(row.roi)}</small>}</td>
          <td className="time-cell">{timeText(history ? row.closedAt : row.openedAt, language)}
            <ReportButton report={{ account: `${t(profile.name)} · ${t(profile.platform)}`, title: [row.instrument, row.side && t(row.side === "long" ? "多仓" : "空仓")].filter(Boolean).join(" · "),
              label: t(row.pnl === null ? "数量" : pnlLabel), value: row.pnl === null ? `${valueText(row.quantity)} ${t(row.unit)}` : `${valueText(row.pnl, money, true)} ${row.currency}`,
              detail: `${t("开仓均价")} ${valueText(row.entry)}   /   ${t(priceLabel)} ${valueText(row.price)}`, source: [t(source), stale && t("上次快照")].filter(Boolean).join(" · "),
              timeLabel: t(history && row.closedAt ? signal ? "平仓信号时间" : detected ? "平仓检测时间" : "平仓时间" : "快照时间"),
              at: history && row.closedAt ? row.closedAt : snapshot.updatedAt, href: reportHref(profile.key, row.instrument, history ? "history" : "current"),
              tone: row.pnl === null || row.pnl === 0 ? undefined : row.pnl > 0 ? "gain" : "loss" }} /></td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}
