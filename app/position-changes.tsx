import { number as quantity } from "../lib/numbers";
import { useLanguage } from "./language";
import { useMemo } from "react";
import { visitChanges } from "../lib/return-visit";
import { changeKey } from "../lib/feed-page";
import { assetOf, type ChangesPage, type Position } from "../lib/model";
import type { useFeed } from "../lib/use-feed";
import { traderSlug, type Profile } from "../lib/catalog";
import { ReportButton } from "./report-button";
import { reportHref } from "../lib/site";
import { marketValue, timeText } from "./feed-ui";

const labels = { open: "开仓", add: "加仓", reduce: "减仓", close: "平仓", leverage: "杠杆调整" };

export function PositionChanges({ profile, tab, feed, matches }: {
  profile: Profile; tab: "trades" | "changes"; feed: ReturnType<typeof useFeed<ChangesPage>>;
  matches: (row: Pick<Position, "instrument" | "side">) => boolean;
}) {
  const { t, language } = useLanguage();
  const { reading, busy, load, pagingError } = feed;
  const page = reading?.snapshot;
  const state = reading?.state;
  const failed = reading?.refreshFailed || state === "unavailable";
  const trades = tab === "trades";
  const all = useMemo(() => {
    if (!page) return [];
    if (trades) return page.trades ?? [];
    // Match the bell's reconciled orders, plus leverage changes that do not trigger notifications.
    return [...visitChanges(page), ...page.changes.filter(row => row.kind === "leverage")].sort((a, b) => b.at - a.at);
  }, [page, trades]);
  const rows = all.filter(matches);
  const showPrice = rows.some(row => ("increase" in row ? row.price : row.executionPrice) != null);
  const amountLabel = t(trades ? "成交数量" : "仓位变化");
  const exchange = profile.platform === "OKX" ? "OKX 公开接口" : "币安最新交易记录";
  const tradeTime = profile.platform === "OKX" ? "操作时间" : "成交更新时间";
  const empty = trades ?
    !page ? "正在读取" : all.length ? "没有符合条件的记录" : "暂无可用的公开交易记录" :
    !page ? "正在读取仓位变动" : all.length ? "没有符合筛选条件的变动" : page.incomplete ? "当前记录不足以确认变动" : "当前记录中暂无仓位变动";
  return <div className="position-changes">
    {failed && <div className="changes-message" role="status">
      {t(trades ? "最近交易暂时无法刷新。" : all.length ? "仓位变动读取失败，已保留上次记录。" : "仓位变动暂时无法读取")}
      {" "}<button type="button" className="button" disabled={busy} onClick={() => load()}>{t("重试")}</button>
    </div>}
    <p className="changes-caption">{trades ? <>
      <a href={profile.url} target="_blank" rel="noopener noreferrer">{t(exchange)} ↗</a>
      {(page?.tradesStale || state === "stale") && " · " + t("上次快照")}
    </> : t(showPrice ? "均价取自交易所平仓记录或匹配的成交。多笔成交按数量加权，无法核实时显示 —。" :
      "按公开成交、交易信号和持仓快照核对仓位变化。")}</p>
    {rows.length > 0 ? <table className="positions-table changes-table" aria-label={t(trades ? "最新交易记录" : "仓位变动记录")}>
      <thead><tr>
        <th scope="col">{t("合约")}</th><th scope="col">{t("方向")}</th><th scope="col">{t("类型")}</th>
        <th scope="col" className="numeric-cell">{amountLabel}</th>
        {showPrice && <th scope="col" className="numeric-cell">{t("成交均价")}</th>}
        <th scope="col">{t(trades ? tradeTime : "时间与来源")}</th>
        {!trades && <th scope="col" className="change-report">{t("操作")}</th>}
      </tr></thead>
      <tbody>{rows.map((row, index) => {
        const trade = "increase" in row;
        const kind = trade ? row.increase ? "add" : "reduce" : row.kind;
        const action = trade ? row.increase ? "开/加仓" : "减/平仓" : labels[row.kind];
        const leverage = kind === "leverage";
        const time = <time dateTime={new Date(row.at).toISOString()}>{timeText(row.at, language)}</time>;
        const cells = <>
          <th scope="row"><strong className="instrument">{row.instrument}</strong></th>
          <td><span className={`direction ${row.side}`}>{t(row.side === "long" ? "做多" : "做空")}</span></td>
          <td><strong className={`change-tag change-${kind}`}>{t(action)}</strong></td>
          <td className="numeric-cell change-size" data-label={amountLabel}>
            {!trade && <span className="previous-size">{marketValue(row.before)}{leverage && "×"} → </span>}
            <span className="current-size"><strong>{marketValue(trade ? row.quantity : row.after)}</strong>{leverage ? "×" : " " + t(row.unit)}</span>
          </td>
          {showPrice && <td className="numeric-cell" data-label={t("成交均价")}>{marketValue(trade ? row.price : row.executionPrice ?? null)}</td>}
        </>;
        if (trade) return <tr key={row.at + ":" + index}>{cells}<td className="time-cell" data-label={t(tradeTime)}>{time}</td></tr>;

        const confirmed = row.source === "币安最新交易记录";
        const observed = !confirmed && (row.observed || page?.basis === "snapshots");
        const signal = row.source === "公开平仓信号" || (!confirmed && page?.basis === "signal");
        const source = observed ? "相邻持仓快照" : signal ? "公开交易信号" : row.source ?? page?.source ?? "监测平仓记录";
        const timeLabel = confirmed ? "成交更新时间" : observed ? "观测时间" : signal ? "信号时间" : source === "监测平仓记录" ? "平仓检测时间" : "平仓时间";
        const side = t(row.side === "long" ? "多仓" : "空仓");
        const value = quantity.format(row.before) + " → " + quantity.format(row.after);
        return <tr key={row.instrument + "/" + row.side + "/" + changeKey(row)}>
          {cells}
          <td className="time-cell" title={t(timeLabel)}>{time}
            <small className="cell-meta">{t("observation" in row && row.observation ? "信号与快照一致" : observed ? "快照推算" : source)}</small>
          </td>
          <td className="change-report">
            <ReportButton context={{ location: "change_row", trader: traderSlug(profile), symbol: assetOf(row.instrument) }}
              report={{ account: t(profile.name) + " · " + t(profile.platform), title: row.instrument + " · " + t(action),
              label: side + " · " + t(leverage ? "杠杆" : "数量"), value,
              detail: leverage ? t("杠杆调整") : t("数量单位") + " · " + t(row.unit),
              source: [t(source), state === "stale" && t("上次快照")].filter(Boolean).join(" · "),
              timeLabel: t(timeLabel), at: row.at, href: reportHref(profile.key, row.instrument, "changes") }} /></td>
        </tr>;
      })}</tbody>
    </table> : !failed && <p className={page ? "changes-message" : "list-skeleton"} role="status">{t(empty)}</p>}
    {!trades && !failed && <>
      {page?.incomplete && rows.length > 0 && <p className="changes-message">{t("部分来源记录不完整，仅显示可确认的变动。")}</p>}
      {state === "stale" && <p className="changes-message">{t("来源同步有延迟，显示上次快照。")}</p>}
      {pagingError && <p className="changes-message" role="status">{t("更早变动读取失败，已保留当前记录。")}</p>}
      {page?.nextCursor && <button type="button" className="button" disabled={busy} onClick={() => load(page.nextCursor)}>
        {t("加载更早变动")}</button>}
    </>}
  </div>;
}
