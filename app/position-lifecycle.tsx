"use client";

import { restoreMarketData } from "../lib/market-storage";
import { RelatedStatements } from "./trader-timeline";
import { record } from "../lib/analytics/client";
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { Profile } from "../lib/catalog";
import type { Position } from "../lib/model";
import type { PositionLifecycle } from "../lib/position-lifecycle";
import { fullNumber, number } from "../lib/numbers";
import { ExchangeFooter } from "./exchange-referrals";
import { marketValue, Status, timeText } from "./feed-ui";
import { useLanguage, type Language } from "./language";
import "./position-lifecycle.css";

const actions = { open: "开仓", add: "加仓", reduce: "减仓", close: "平仓" };
const coverage = { complete: ["green", "记录完整"], partial: ["amber", "部分历史"], snapshot: ["neutral", "仅持仓快照"] };

function duration(ms: number | null, language: Language) {
  if (ms === null) return "—";
  const seconds = Math.floor(ms / 1000);
  const parts = [Math.floor(seconds / 86400), Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60];
  const labels = language === "en" ? ["d", "h", "m", "s"] : ["天", "小时", "分", "秒"];
  return parts.map((n, i) => n || (!seconds && i === 3) ? n + labels[i] : "").filter(Boolean).join(" ");
}

function SizeChart({ data }: { data: PositionLifecycle }) {
  const { t, language } = useLanguage();
  const { changes, maximum, final, at } = data;
  if (!changes.length || !maximum) return null;
  const first = changes[0], last = changes[changes.length - 1];
  // Use the event range so a long idle period doesn't squeeze consecutive trades together.
  const separateEnd = final !== null && final !== last.after;
  const end = separateEnd || changes.length === 1 ? at : last.at;
  const x = (time: number) => end === first.at ? 250 : 5 + 490 * (time - first.at) / (end - first.at);
  const y = (n: number) => 115 - n / maximum * 108;
  let path = "";
  for (const c of changes) {
    path += !path || c.gap ? `M${x(c.at)} ${y(c.before)}` : `H${x(c.at)}`;
    path += "V" + y(c.after);
  }
  if (!separateEnd && end > last.at) path += "H" + x(end);
  return <figure className="lifecycle-chart">
    <figcaption>{t("持仓数量变化")} <small>{t(data.unit)}</small></figcaption>
    <div className="size-axis"><div><span>{marketValue(maximum)}</span><span>0</span></div>
      <svg viewBox="0 0 500 122" role="img" aria-label={t("持仓数量变化")} preserveAspectRatio="none">
        {[7, 61, 115].map(line => <path key={line} d={`M5 ${line}H495`} stroke="var(--line)" strokeDasharray={line === 115 ? undefined : "4 4"} />)}
        <path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        {changes.map(c => <path key={c.source + ":" + c.id} d={`M${x(c.at)} ${y(c.after)}h.01`}
          stroke="currentColor" strokeLinecap="round" strokeWidth="6" vectorEffect="non-scaling-stroke">
          <title>{timeText(c.at, language)} · {fullNumber.format(c.after)}</title></path>)}
        {separateEnd && <path d={`M${x(at)} ${y(final)}h.01`} stroke="currentColor" strokeLinecap="round" strokeWidth="7" vectorEffect="non-scaling-stroke">
          <title>{timeText(at, language)} · {fullNumber.format(final)}</title></path>}
      </svg>
      <div className="size-dates"><span>{timeText(first.at, language)}</span>{end !== first.at && <span>{timeText(end, language)}</span>}</div>
    </div>
  </figure>;
}

function Details({ data }: { data: PositionLifecycle }) {
  const { t, language } = useLanguage();
  const { changes, unit, closed } = data;
  const [tone, text] = coverage[data.coverage];
  const partial = data.coverage !== "complete";
  const metrics = [
    ["初始仓位", marketValue(data.initial)], [partial ? "已知最大仓位" : "最大仓位", marketValue(data.maximum)],
    [closed ? "最终仓位" : "当前数量", marketValue(data.final)], ["持仓时长", duration(data.durationMs, language)],
    ["加仓次数", changes.length ? String(data.adds) : "—"], ["减仓次数", changes.length ? String(data.reductions) : "—"],
  ] as const;
  const cutoff = !closed ? "快照时间" : data.source === "监测平仓记录" ? "平仓检测时间" :
    data.source === "OKX 公开接口" || data.source === "币安仓位历史" || data.source === "币安最新交易记录" ? "平仓时间" : "平仓信号时间";
  return <>
    <div className="lifecycle-asof"><Status tone={tone} text={text} />
      <span>{t(cutoff)} {timeText(data.at, language)} · UTC+8</span></div>
    <div className="lifecycle-asof"><span>{t("开仓时间")} {data.openedAt ? timeText(data.openedAt, language) : t("暂无开仓记录")}</span>
      {data.openingSource && <span>{t(data.openingSource === "公开平仓信号" ? "公开交易信号" : data.openingSource)}
        {data.openingSource === "币安最新交易记录" && t("（推算）")}</span>}</div>
    {partial && <p className="lifecycle-note">{data.initial === null && t(data.openedAt ? "初始数量未披露。" : "缺少开仓记录。")}
      {changes.length > 0 && changes.at(-1)?.after !== data.final && t("最新数量与末次变动不一致。")}
      {data.incomplete && t("来源同步有延迟或有未解析的记录。")}
      {t("仅统计可确认的变动。")}</p>}
    <dl className="lifecycle-metrics">{metrics.map(([label, value], i) => <div key={label}>
      <dt>{t(label)}</dt><dd>{value}{i < 3 && value !== "—" && <small> {t(unit)}</small>}</dd>
    </div>)}</dl>
    <SizeChart data={data} />
    <h3>{t("操作时间轴")} <small>{t("最新在前")}</small></h3>
    {!!data.later?.length && <div className="lifecycle-note">
      <strong>{t("快照后成交，未计入上述仓位")}</strong>
      {data.later.map((trade, i) => <div className="lifecycle-evidence" key={i}>
        <span>{timeText(trade.at, language)} · {t("币安最新交易记录")}</span>
        <span>{marketValue(trade.increase ? trade.quantity : -trade.quantity, number, true)} {t(unit)} · {t("成交均价")} {marketValue(trade.price)}</span>
      </div>)}
    </div>}
    {!changes.length && <p className="lifecycle-note">{t("暂无可确认的操作，已显示可用的仓位数据。")}</p>}
    <ol className="lifecycle-events">{changes.slice().reverse().map(c => {
      const detected = c.source === "监测平仓记录";
      const label = c.source === "币安最新交易记录" ? "成交更新时间" : c.observed ? "观测时间" : detected ? "平仓检测时间" : c.source === "OKX 公开接口" ? "操作时间" : "信号时间";
      const source = c.source === "公开平仓信号" ? "公开交易信号" : c.source ?? data.source;
      return <li key={c.source + ":" + c.id}>
        <div className="lifecycle-operation">
          <strong className={"change-tag change-" + c.kind}>{t(actions[c.kind])}</strong>
          <strong className={c.after > c.before ? "positive" : "negative"}>{marketValue(c.after - c.before, number, true)} {t(unit)}</strong>
          <span>{marketValue(c.before)} → {marketValue(c.after)} {t(unit)}</span>
        </div>
        <div className="lifecycle-evidence">
          <time dateTime={new Date(c.at).toISOString()}>{t(label)} {timeText(c.at, language)}</time>
          <span>{c.observed ? t("快照推算") + " · " : ""}{t(source)}</span>
        </div>
        {c.executionPrice != null && <div className="lifecycle-evidence">{t("成交均价")} {marketValue(c.executionPrice)}</div>}
        {c.observation && <div className="lifecycle-evidence">
          <time dateTime={new Date(c.observation.at).toISOString()}>{t("观测时间")} {timeText(c.observation.at, language)}</time>
          <span>{t(c.observation.source ?? "公开监测快照")} · {t("数量一致")}</span>
        </div>}
        {c.gap && <span className="lifecycle-gap">{t("前后数量不连续，中间记录缺失。")}</span>}
      </li>;
    })}</ol>
    <p className="lifecycle-note">{t("时长按可用的开仓时间与平仓或快照时间计算。信号和监测时间可能与实际成交时间不同。")}</p>
  </>;
}

export default function LifecycleDialog({ row, url, profile, onClose }: {
  row: Pick<Position,"instrument"|"side"|"closedAt">; url: string; profile: Profile; onClose: () => void;
}) {
  const { t } = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<PositionLifecycle | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    const controller = new AbortController();
    fetch(url, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error(String(response.status));
      return restoreMarketData(await response.json()) as PositionLifecycle;
    }).then(value => {
      if (!controller.signal.aborted) {
        setData(value);
        record("lifecycle",row.closedAt?"history":"overview",{account:profile.key,entry:row.closedAt?"history":"current"});
      }
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason.message === "404" ? "仓位已更新，请刷新列表。" : "暂时无法读取持仓过程。");
    });
    return () => controller.abort();
  }, [url, attempt, row.closedAt, profile.key]);
  return <dialog ref={dialog} className="report-dialog lifecycle" onClose={onClose} aria-label={t("持仓过程")}>
    <div className="report-heading">
      <div><small>{t(profile.name)} · {t(profile.platform)} / {t("持仓过程")}</small>
        <h2>{row.instrument} {row.side && <span className={"direction " + row.side}>{t(row.side === "long" ? "多仓" : "空仓")}</span>}
          <span>{t(row.closedAt ? "已平仓" : "持仓中")}</span></h2></div>
      <button type="button" autoFocus aria-label={t("关闭")} onClick={() => dialog.current?.close()}><X size={20} /></button>
    </div>
    {data ? <Details data={data} /> : <p role="status">{t(error || "正在读取持仓过程…")} {error && <button className="button" type="button"
      onClick={() => { setError(""); setAttempt(n => n + 1); }}>{t("重试")}</button>}</p>}
    {data && process.env.NEXT_PUBLIC_TRADER_TIMELINE!=="off" && <RelatedStatements url={url} account={profile.key}/>}
    {data && !row.closedAt && <ExchangeFooter account={profile.key} exchange={profile.platform === "OKX" ? "okx" : "binance"} />}
  </dialog>;
}
