"use client";

import { useState } from "react";
import { firstTouch, horizons, signalReturn, signalStats, type TrackedSignal } from "../lib/consensus-tracking";
import { costPrice } from "../lib/consensus-view";
import { percent, sharePercent } from "../lib/numbers";
import { useFeed } from "../lib/use-feed";
import { useLanguage } from "./language";
import { Select } from "./select";
import { timeText } from "./feed-ui";
import { labels } from "./consensus-strategy";

type Archive = { updated: string | null; rows: TrackedSignal[] };

function Signal({ row }: { row: TrackedSignal }) {
  const { t, language } = useLanguage();
  const en = language === "en";
  const { progress: p } = row;
  const first = firstTouch(row);
  const time = (at: number) => timeText(at, language);
  const pending = row.status === "incomplete" ? (en ? "Missing bars" : "行情缺失") : (en ? "Pending" : "跟踪中");
  return <li>
    <div><b>{row.asset} · {t(labels[row.action])} · {row.score}{t("分")}</b> <span>{time(row.issued_at)}</span></div>
    <div><span>{en ? "Entry" : "入场"} {p.entry ? costPrice(p.entry) : pending}</span>
      <span>{p.entry && (en ? "Through " : "已跟踪至 ") + time(row.next_at)}</span></div>
    <div>{horizons.map(h => {
      const value = signalReturn(row,h);
      return <span key={h}>{h}h <b className={!value ? "" : value > 0 ? "positive" : "negative"}>
        {value == null ? "—" : percent.format(value)}</b></span>;
    })}</div>
    {(["tp","sl"] as const).map(key => {
      const touch = p[key];
      const hit = first === key.toUpperCase() ? (en ? "First hit " : "先触及 ") : (en ? "Hit " : "触及 ");
      const state = row[key] == null ? "—" : touch === "passed" ? (en ? "Already reached" : "已越过，未计入") :
        touch ? hit + time(touch.at).slice(0, -3) :
        row.status === "complete" ? (en ? "Not hit" : "未触及") : pending;
      return <div key={key}><span>{key.toUpperCase()} {costPrice(row[key])}</span>
        <span>{state}</span></div>;
    })}
    {first === "both" && <p>{en ? "Both levels touched in one minute. Order unknown." : "同一分钟触及两档，先后未知。"}</p>}
  </li>;
}

export function ConsensusTracking() {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const { language, t } = useLanguage();
  const en = language === "en";
  const { reading, load, busy } = useFeed<Archive>(open ? "/api/consensus?tracking=1" : null, 60_000);
  const archive = reading?.snapshot;
  const stats = archive && reading.state === "fresh" ? signalStats(archive.rows, 4) : null;
  const samples = stats?.samples ?? 0;
  const rows = archive?.rows.filter(r => r.action.split("_").includes(filter) || !filter) ?? [];
  return <details className="consensus-sources signal-log" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{archive && reading.state === "fresh" && samples < 15
      ? t("信号跟踪 · 已收录 {n} 次样本（积累中）").replace("{n}", String(samples))
      : <>{t("信号跟踪 · 近 30 日回测")}
        {stats && <span>{en ? `4h win rate ${sharePercent.format(stats.winRate)} · n=${samples}` :
          `4h 胜率 ${sharePercent.format(stats.winRate)} · 共 ${samples} 次`}</span>}</>}
    </summary>
    {open && (!reading ? <p className="list-skeleton" role="status">{t("正在读取")}</p> : !archive ?
      <p role="alert">{en ? "Archive unavailable" : "归档暂不可用"}{" "}
        <button className="button" type="button" disabled={busy} onClick={() => load()}>{t("重试")}</button></p> : <>
      <div className="signal-filter">
        <span>{reading.state !== "fresh" && (en ? "Delayed · " : "同步延迟 · ")}
          {timeText(archive.updated,language)} UTC+8</span>
        <Select variant="filter" value={filter} onChange={e=>setFilter(e.target.value)} aria-label={en ? "Filter signals" : "筛选信号"}>
          <option value="">{en ? "All signals" : "全部信号"}</option>
          <option value="strong">{en ? "Strong" : "强信号"}</option>
          <option value="mild">{en ? "Light" : "轻信号"}</option>
          <option value="long">{en ? "Long" : "做多"}</option>
          <option value="short">{en ? "Short" : "做空"}</option>
        </Select>
      </div>
      {rows.length ? <>
        <table><thead><tr><th scope="col">{en ? "Hold" : "持有"}</th><th scope="col">{en ? "Samples" : "样本"}</th>
          <th scope="col">{en ? "Win rate" : "胜率"}</th><th scope="col">{en ? "Avg return" : "平均收益"}</th></tr></thead>
          <tbody>{horizons.map(h => {
            const result = signalStats(rows, h);
            return <tr key={h}><td>{h}h</td><td>{result?.samples ?? 0} / {rows.length}</td>
              <td>{result ? sharePercent.format(result.winRate) : "—"}</td>
              <td>{result ? percent.format(result.average) : "—"}</td></tr>;
          })}</tbody>
        </table>
        <ul>{rows.map(row=><Signal key={row.issued_at + row.asset} row={row}/>)}</ul>
      </> : <p>{en ? "No signals in this group yet." : "这组暂无信号。"}</p>}
      <p>{en ? "One sample per continuous direction, at most once per asset and side in 24h. Entry uses the next 1m Binance mark open. Returns use fixed horizons at 1× before costs. Only observed returns count." :
        "连续同向只计首次，同标的同方向 24 小时内最多一次。按下一分钟币安标记开盘价模拟入场，固定持有期按 1 倍、不计成本，胜率只计已有收益的样本。"}</p>
      <p>{en ? "TP and SL use the original levels and 24h mark highs and lows. Touch times are minute buckets, not fills. Missing bars stay unscored." :
        "按原定 TP、SL 和 24 小时内标记价高低点分别记录触价分钟。触价不代表成交，行情缺失不计胜负。"}</p>
    </>)}
  </details>;
}
