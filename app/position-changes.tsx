import { useLanguage } from "./language";
import { useEffect, useRef, useState } from "react";
import { compareHoldings, type HoldingsReport } from "../lib/position-changes";
import type { ChangesPage, Holding, PositionChange, Snapshot } from "../lib/model";
import { liuyuanSource, type Profile } from "../lib/catalog";
import { ReportButton } from "./report-button";
import { reportHref } from "../lib/site";
import { timeText } from "./feed-ui";

const labels = { open: "开仓", add: "加仓", reduce: "减仓", close: "平仓" };
const quantity = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 15 });

export function mergeChanges(previous: ChangesPage, page: ChangesPage): ChangesPage {
  if (previous.basis !== page.basis || previous.source !== page.source) return page;
  const known = new Map(previous.changes.map(change => [change.id, change]));
  for (const change of page.changes) known.set(change.id, change);
  return { ...page, incomplete: previous.incomplete || page.incomplete, changes: [...known.values()] };
}

export function PositionChanges({ profile, current, page, state, busy, load, pagingError, term, direction }: {
  profile: Profile; current: Snapshot | null; page?: ChangesPage | null; state?: string;
  busy: boolean; load: (cursor?: string) => void; pagingError: boolean; term: string; direction: string;
}) {
  const { t, language } = useLanguage();
  const telegram = profile.source === "telegram";
  const binance = profile.key === "aoying-binance";
  const suppliedChanges = telegram || binance;
  const previous = useRef<(HoldingsReport & { source: Snapshot["source"] }) | null>(null);
  const [observed, setObserved] = useState<PositionChange[]>([]);
  useEffect(() => {
    if (suppliedChanges) return;
    if (!current) { previous.current = null; return; }
    const holdings: Holding[] = [];
    const seen = new Set<string>();
    for (const row of current.positions) {
      const key = row.instrument + ":" + row.side;
      if (!row.side || !row.unit || row.quantity === null || row.quantity <= 0 || seen.has(key)) { previous.current = null; return; }
      seen.add(key);
      holdings.push({ instrument: row.instrument, side: row.side, unit: row.unit, quantity: row.quantity });
    }
    const report = { source: current.source, id: current.updatedAt, at: Date.parse(current.updatedAt), holdings };
    const last = previous.current;
    if (last?.source === report.source && last.at >= report.at) return;
    previous.current = report;
    if (!last || last.source !== report.source) return;
    // OKX archives closed positions separately. Live like-for-like size changes supplement that history.
    const changed = compareHoldings(last, report).filter(change => change.kind === "add" || change.kind === "reduce");
    if (changed.length) setObserved(items => [...changed, ...items].slice(0, 100));
  }, [suppliedChanges, current]);
  const all = [...observed, ...(page?.changes ?? [])];
  const rows = all.filter(row => row.instrument.includes(term) && (direction === "all" || row.side === direction)).sort((a, b) => b.at - a.at);

  return <div className="position-changes" id="changes">
    <h3>{t("最近仓位变动")}</h3>
    <p className="changes-caption">{telegram ? t("显示 Telegram 频道记录的变动时间和前后持仓量。") : binance ? (page?.basis === "snapshots" ? t("原始信号暂缺，按相邻完整快照的数量变化显示。时间为快照观测时间。") : t("币安仓位信号，显示变动前后的数量及来源记录时间。")) : t("平仓来自此账户的公开历史，加减仓按本次浏览期间的同源连续快照显示。")}</p>
    {rows.length > 0 ? <ul aria-label={t("仓位变动记录")}>{rows.map(row => <li key={row.id}>
      <strong className={'change-tag change-' + row.kind}>{t(labels[row.kind])}</strong>
      <div><strong>{row.instrument}</strong><span className="change-side">{row.side === "long" ? t("多仓") : t("空仓")}</span>
        <p>{quantity.format(row.before)} → {quantity.format(row.after)} {t(row.unit)}</p></div>
      <div className="change-action"><time dateTime={new Date(row.at).toISOString()}>{timeText(row.at, language)}</time>
        <ReportButton report={{ account: t(profile.name) + " · " + t(profile.platform), title: row.instrument + " · " + t(labels[row.kind]),
          label: t(row.side === "long" ? "多仓" : "空仓") + " · " + t("数量"), value: `${quantity.format(row.before)} → ${quantity.format(row.after)}`,
          detail: t("数量单位") + " · " + t(row.unit), source: [t(telegram ? liuyuanSource : binance && page?.basis === "signal" ? "公开交易信号" :
            !binance && row.kind === "close" ? page?.source ?? "监测平仓记录" : "相邻持仓快照"), state === "stale" && t("上次快照")].filter(Boolean).join(" · "),
          timeLabel: t(suppliedChanges && page?.basis === "signal" ? "信号时间" : "观测时间"), at: row.at, href: reportHref(profile.key, row.instrument, "changes") }} /></div>
    </li>)}</ul> : <p className="changes-message" role="status">{!page ? state ? t("仓位变动暂时无法读取") : t("正在读取仓位变动") :
      all.length ? t("没有符合筛选条件的变动") : page.incomplete ? t("当前记录不足以确认变动") : t("当前记录中暂无仓位变动")}</p>}
    {page?.incomplete && rows.length > 0 && <p className="changes-message">{t("部分来源记录不完整，仅显示可确认的变动。")}</p>}
    {state === "stale" && <p className="changes-message">{t("来源同步有延迟，显示上次快照。")}</p>}
    {pagingError && <p className="changes-message" role="status">{t("更早变动读取失败，已保留当前记录。")}</p>}
    {(page?.nextCursor || state === "unavailable") && <button type="button" className="button" disabled={busy} onClick={() => load(page?.nextCursor)}>
      {page?.nextCursor ? t("加载更早变动") : t("重试仓位变动")}</button>}
  </div>;
}
