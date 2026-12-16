import { useLanguage } from "./language";
import { useMemo, useState } from "react";
import { dedupeChanges } from "../lib/position-lifecycle";
import type { ChangesPage } from "../lib/model";
import { liuyuanSource, type Profile } from "../lib/catalog";
import { ReportButton } from "./report-button";
import { reportHref } from "../lib/site";
import { timeText } from "./feed-ui";

const labels = { open: "开仓", add: "加仓", reduce: "减仓", close: "平仓", leverage: "杠杆调整" };
const quantity = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 15 });
const changeKey = (row: ChangesPage["changes"][number]) => (row.source ?? "") + ":" + row.id;

export function mergeChanges(previous: ChangesPage, page: ChangesPage): ChangesPage {
  if (previous.basis !== page.basis || previous.source !== page.source) return page;
  const known = new Map(previous.changes.map(change => [changeKey(change), change]));
  for (const change of page.changes) known.set(changeKey(change), change);
  return { ...page, checkedAt:previous.checkedAt,confirmed:page.confirmed??previous.confirmed, trades: page.trades ?? previous.trades, tradesStale: page.tradesStale ?? previous.tradesStale, incomplete: previous.incomplete || page.incomplete, changes: [...known.values()] };
}

export function PositionChanges({ profile, page, state, busy, load, pagingError, term, direction, embedded }: {
  embedded?: boolean; profile: Profile; page?: ChangesPage | null; state?: string;
  busy: boolean; load: (cursor?: string) => void; pagingError: boolean; term: string; direction: string;
}) {
  const { t, language } = useLanguage();
  const [showReports, setShowReports] = useState(false);
  const telegram = profile.source === "telegram";
  const all = useMemo(() => dedupeChanges(page?.changes ?? []), [page?.changes]);
  const rows = all.filter(row => row.instrument.includes(term) && (direction === "all" || row.side === direction)).sort((a, b) => b.at - a.at);

  const hasTrades = Boolean(page?.trades?.length);
  const trades = page?.trades?.filter(row => row.instrument.includes(term) && (direction === "all" || row.side === direction));
  const exchange = profile.platform === "OKX" ? "OKX 公开接口" : "币安最新交易记录";
  return <div className="position-changes" id={embedded?undefined:"changes"}>
    {hasTrades ? <div className="segments" role="group" aria-label={t("仓位变动记录")}>
      <button type="button" aria-pressed={!showReports} onClick={() => setShowReports(false)}>{t("最新交易记录")}</button>
      <button type="button" aria-pressed={showReports} onClick={() => setShowReports(true)}>{t("最近仓位变动")}</button>
    </div> : <h3>{t("最近仓位变动")}</h3>}
    {hasTrades && !showReports ? <>
      <p className="changes-caption"><a href={profile.url} target="_blank" rel="noopener noreferrer">{t(exchange)} ↗</a>
        {" · "}{t(profile.platform === "OKX" ? "操作时间" : "成交更新时间")}{page?.tradesStale && " · " + t("上次快照")}</p>
      {trades?.length ? <ul aria-label={t("最新交易记录")}>{trades.map((trade, index) =>
        <li key={trade.at + ":" + index}>
          <strong className={"change-tag " + (trade.increase ? "change-add" : "change-reduce")}>{t(trade.increase ? "开/加仓" : "减/平仓")}</strong>
          <div><strong>{trade.instrument}</strong><span className="change-side">{t(trade.side === "long" ? "多仓" : "空仓")}</span>
            <p>{quantity.format(trade.quantity)} {t(trade.unit)}{trade.price != null && " · " + t("成交均价") + " " + quantity.format(trade.price)}</p></div>
          <time dateTime={new Date(trade.at).toISOString()}>{timeText(trade.at, language)}</time>
        </li>)}</ul> : <p className="changes-message">{t("没有符合筛选条件的变动")}</p>}
    </> : <>
    <p className="changes-caption">{telegram ? t("显示 Telegram 频道记录的变动时间和前后持仓量。") : t("汇总公开播报、平仓记录和同源持仓快照。")}</p>
    {rows.length > 0 ? <ul aria-label={t("仓位变动记录")}>{rows.map(row => {
      const observed = row.observed || page?.basis === "snapshots";
      const signal = row.source === "公开平仓信号" || page?.basis === "signal";
      const source = telegram ? liuyuanSource : observed ? "相邻持仓快照" : signal ? "公开交易信号" : row.source ?? page?.source ?? "监测平仓记录";
      const timeLabel = observed ? "观测时间" : signal ? "信号时间" : source === "监测平仓记录" ? "平仓检测时间" : "平仓时间";
      const leverage = row.kind === "leverage";
      const side = t(row.side === "long" ? "多仓" : "空仓");
      const value = quantity.format(row.before) + " → " + quantity.format(row.after);
      return <li key={changeKey(row)}>
        <strong className={'change-tag change-' + row.kind}>{t(labels[row.kind])}</strong>
        <div><strong>{row.instrument}</strong><span className="change-side">{side}</span>
          {observed && <span className="change-side">{t("快照推算")}</span>}
          {row.observation && <span className="change-side">{t("信号与快照一致")}</span>}
          <p>{value} {t(row.unit)}</p></div>
        <div className="change-action"><time dateTime={new Date(row.at).toISOString()}>{timeText(row.at, language)}</time>
          <ReportButton report={{ account: t(profile.name) + " · " + t(profile.platform), title: row.instrument + " · " + t(labels[row.kind]),
            label: side + " · " + t(leverage ? "杠杆" : "数量"), value,
            detail: leverage ? t("杠杆调整") : t("数量单位") + " · " + t(row.unit),
            source: [t(source), state === "stale" && t("上次快照")].filter(Boolean).join(" · "),
            timeLabel: t(timeLabel), at: row.at, href: reportHref(profile.key, row.instrument, "changes") }} /></div>
      </li>;
    })}</ul> : <p className="changes-message" role="status">{!page ? state ? t("仓位变动暂时无法读取") : t("正在读取仓位变动") :
      all.length ? t("没有符合筛选条件的变动") : page.incomplete ? t("当前记录不足以确认变动") : t("当前记录中暂无仓位变动")}</p>}
    {page?.incomplete && rows.length > 0 && <p className="changes-message">{t("部分来源记录不完整，仅显示可确认的变动。")}</p>}
    {state === "stale" && <p className="changes-message">{t("来源同步有延迟，显示上次快照。")}</p>}
    {pagingError && <p className="changes-message" role="status">{t("更早变动读取失败，已保留当前记录。")}</p>}
    {(page?.nextCursor || state === "unavailable") && <button type="button" className="button" disabled={busy} onClick={() => load(page?.nextCursor)}>
      {page?.nextCursor ? t("加载更早变动") : t("重试仓位变动")}</button>}
    </>}
  </div>;
}
