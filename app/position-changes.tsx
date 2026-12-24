import { number as quantity } from "../lib/numbers";
import { useLanguage } from "./language";
import { useMemo } from "react";
import { visitChanges } from "../lib/return-visit";
import { changeKey } from "../lib/feed-page";
import type { ChangesPage, Position } from "../lib/model";
import type { useFeed } from "../lib/use-feed";
import type { Profile } from "../lib/catalog";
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
  const all = useMemo(() => {
    if (!page || tab !== "changes") return [];
    // Match the bell's reconciled orders, plus leverage changes that do not trigger notifications.
    return [...visitChanges(page), ...page.changes.filter(row => row.kind === "leverage")].sort((a, b) => b.at - a.at);
  }, [page, tab]);
  const rows = all.filter(matches);
  const trades = page?.trades?.filter(matches);
  const exchange = profile.platform === "OKX" ? "OKX 公开接口" : "币安最新交易记录";
  return <div className="position-changes">
    {failed && <div className="changes-message" role="status">
      {t(tab === "trades" ? "最近交易暂时无法刷新。" : all.length ? "仓位变动读取失败，已保留上次记录。" : "仓位变动暂时无法读取")}
      {" "}<button type="button" className="button" disabled={busy} onClick={() => load()}>{t("重试")}</button>
    </div>}
    {tab === "trades" ? <>
      <p className="changes-caption"><a href={profile.url} target="_blank" rel="noopener noreferrer">{t(exchange)} ↗</a>
        {" · "}{t(profile.platform === "OKX" ? "操作时间" : "成交更新时间")}
        {(page?.tradesStale || state === "stale") && " · " + t("上次快照")}</p>
      {trades?.length ? <ul aria-label={t("最新交易记录")}>{trades.map((trade, index) =>
        <li key={trade.at + ":" + index}>
          <strong className={"change-tag " + (trade.increase ? "change-add" : "change-reduce")}>{t(trade.increase ? "开/加仓" : "减/平仓")}</strong>
          <div><strong>{trade.instrument}</strong><span className="change-side">{t(trade.side === "long" ? "多仓" : "空仓")}</span>
            <p>{marketValue(trade.quantity)} {t(trade.unit)}{trade.price != null && <> · {t("成交均价")} {marketValue(trade.price)}</>}</p></div>
          <time dateTime={new Date(trade.at).toISOString()}>{timeText(trade.at, language)}</time>
        </li>)}</ul> : !failed && <p className="changes-message" role="status">{t(!page ? "正在读取" :
          page.trades?.length ? "没有符合条件的记录" : "暂无可用的公开交易记录")}</p>}
    </> : <>
    <p className="changes-caption">{t("按公开成交、交易信号和持仓快照核对仓位变化。")}</p>
    {rows.length > 0 ? <ul aria-label={t("仓位变动记录")}>{rows.map(row => {
      const confirmed = row.source === "币安最新交易记录";
      const observed = !confirmed && (row.observed || page?.basis === "snapshots");
      const signal = row.source === "公开平仓信号" || (!confirmed && page?.basis === "signal");
      const source = observed ? "相邻持仓快照" : signal ? "公开交易信号" : row.source ?? page?.source ?? "监测平仓记录";
      const timeLabel = confirmed ? "成交更新时间" : observed ? "观测时间" : signal ? "信号时间" : source === "监测平仓记录" ? "平仓检测时间" : "平仓时间";
      const leverage = row.kind === "leverage";
      const side = t(row.side === "long" ? "多仓" : "空仓");
      const value = quantity.format(row.before) + " → " + quantity.format(row.after);
      return <li key={row.instrument + "/" + row.side + "/" + changeKey(row)}>
        <strong className={'change-tag change-' + row.kind}>{t(labels[row.kind])}</strong>
        <div><strong>{row.instrument}</strong><span className="change-side">{side}</span>
          {observed && <span className="change-side">{t("快照推算")}</span>}
          {confirmed && <span className="change-side">{t("币安最新交易记录")}</span>}
          {"observation" in row && row.observation && <span className="change-side">{t("信号与快照一致")}</span>}
          <p>{marketValue(row.before)} → {marketValue(row.after)} {t(row.unit)}</p></div>
        <div className="change-action"><time dateTime={new Date(row.at).toISOString()}>{timeText(row.at, language)}</time>
          <ReportButton report={{ account: t(profile.name) + " · " + t(profile.platform), title: row.instrument + " · " + t(labels[row.kind]),
            label: side + " · " + t(leverage ? "杠杆" : "数量"), value,
            detail: leverage ? t("杠杆调整") : t("数量单位") + " · " + t(row.unit),
            source: [t(source), state === "stale" && t("上次快照")].filter(Boolean).join(" · "),
            timeLabel: t(timeLabel), at: row.at, href: reportHref(profile.key, row.instrument, "changes") }} /></div>
      </li>;
    })}</ul> : failed ? null : <p className="changes-message" role="status">{!page ? t("正在读取仓位变动") :
      all.length ? t("没有符合筛选条件的变动") : page.incomplete ? t("当前记录不足以确认变动") : t("当前记录中暂无仓位变动")}</p>}
    {!failed && <>
      {page?.incomplete && rows.length > 0 && <p className="changes-message">{t("部分来源记录不完整，仅显示可确认的变动。")}</p>}
      {state === "stale" && <p className="changes-message">{t("来源同步有延迟，显示上次快照。")}</p>}
      {pagingError && <p className="changes-message" role="status">{t("更早变动读取失败，已保留当前记录。")}</p>}
      {page?.nextCursor && <button type="button" className="button" disabled={busy} onClick={() => load(page.nextCursor)}>
        {t("加载更早变动")}</button>}
    </>}
    </>}
  </div>;
}
