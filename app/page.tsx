"use client";

import { LanguageSwitch, useLanguage } from "./language";
import { useEffect, useState } from "react";
import {
  Activity, Check, ChevronDown, CircleDollarSign, Clock3, Database, History,
  Layers, LayoutGrid, Search, Send, Sparkles, TrendingUp, Wallet, type LucideIcon,
} from "lucide-react";
import { channels, okxDocs, originPage, profiles, xProfile, type Channel, type Profile } from "../lib/catalog";
import type { ChangesPage, Feed, Position, Snapshot } from "../lib/model";
import { useFeed } from "../lib/use-feed";
import { OriginLink, Refresh, Status, statusOf, timeText } from "./feed-ui";
import { PositionChanges, mergeChanges } from "./position-changes";
import { ActivityView } from "./activity-view";

const nav = [
  { key: "overview", label: "仓位概览", icon: LayoutGrid },
  { key: "history", label: "历史记录", icon: History },
  { key: "activity", label: "公开动态", icon: Activity },
  { key: "sources", label: "数据来源", icon: Database },
] as const;
type View = typeof nav[number]["key"];
const aoyingBinance = profiles.find(profile => profile.key === "aoying-binance")!;

const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 });
const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2, signDisplay: "exceptZero" });
function valueText(value: number | null, format = number, signed = false) {
  if (value === null) return "—";
  return `${signed && value > 0 ? "+" : ""}${format.format(Object.is(value, -0) ? 0 : value)}`;
}

function sumOf(rows: Position[], key: "pnl" | "margin") {
  const currency = rows[0]?.currency;
  if (rows.length === 0 || !currency || rows.some((row) => row.currency !== currency || row[key] === null)) {
    return { value: null, currency: "" };
  }
  const value = rows.reduce((total, row) => total + (row[key] ?? 0), 0);
  return { value: Number.isFinite(value) ? value : null, currency };
}

function Metric({ icon: Icon, label, value, unit, tone, detail }: {
  icon: LucideIcon; label: string; value: string; unit?: string; tone: string; detail: string;
}) {
  return <section className="metric">
    <div className="metric-label"><span className={`icon-tile ${tone}`}><Icon size={17} /></span><h2>{label}</h2></div>
    <div className="metric-number">{value}{unit && <span>{unit}</span>}</div>
    <p>{detail}</p>
  </section>;
}

function PositionsTable({ rows, history, source, estimated }: { rows: Position[]; history: boolean; source: Snapshot["source"]; estimated?: boolean }) {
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
        const coin = row.instrument.replace(/-?(USDT|USDC)(-SWAP)?$/, "");
        const profit = row.pnl === null ? "" : row.pnl > 0 ? "positive" : row.pnl < 0 ? "negative" : "";
        return <tr key={row.id}>
          <th scope="row"><span className="instrument"><span className="coin" aria-hidden="true">{coin.slice(0, 2)}</span>
            <span><strong>{coin}</strong><small>{row.instrument}</small></span></span></th>
          <td><span className={`direction ${row.side ?? ""}`}>{row.side === "long" ? t("做多") : row.side === "short" ? t("做空") : "—"}</span>
            {row.leverage !== null && <small className="cell-meta">{valueText(row.leverage)}×</small>}</td>
          <td>{valueText(row.quantity)}{row.quantity !== null && row.unit ? ` ${t(row.unit)}` : ""}</td><td>{valueText(row.entry)}</td><td>{valueText(row.price)}</td>
          <td><span className={profit}>{valueText(row.pnl, money, true)}{row.pnl !== null && row.currency ? ` ${row.currency}` : ""}</span>
            {row.roi !== null && <small className={`cell-meta ${profit}`}>{percent.format(row.roi)}</small>}</td>
          <td className="time-cell">{timeText(history ? row.closedAt : row.openedAt, language)}</td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

function Sources() {
  const { t } = useLanguage();
  return <section className="source-view" aria-labelledby="source-title">
    <div className="section-heading"><h2 id="source-title">{t("数据来源")}</h2></div>
    <div className="panel source-matrix">
      <article><span className="icon-tile violet"><Database size={18} /></span><div>
        <h3>{t("OKX 公开带单接口")}</h3><p>{t("用于补充交易所公开持仓与已结算平仓记录。每次读取均显示实际返回数据的来源。")}</p>
        <div className="source-links"><OriginLink href={okxDocs}>{t("接口文档")}</OriginLink></div>
      </div><Status tone="blue" text={t("交易所直连")} /></article>
      <article><span className="icon-tile blue"><Layers size={18} /></span><div>
        <h3>{t("qwer22 仓位与收益")}</h3><p>{t("熬鹰币安的仓位变动来自原始交易信号。信号暂缺时显示相邻完整快照的净变化。历史监测按平仓检测时间显示，保留当时记录的标记价与浮盈。")}</p>
        <div className="source-links"><OriginLink href={originPage}>{t("查看原站")}</OriginLink></div>
      </div><Status tone="blue" text={t("公开页面数据")} /></article>
      <article><span className="icon-tile rose"><Activity size={18} /></span><div>
        <h3>{t("公开动态与信号")}</h3><p>{t("动态显示作者、时间、短摘录和原帖配图。点击配图可放大，长文可打开来源查看。交易员信号来自原站公开栏目。")}</p>
        <div className="source-links"><OriginLink href={xProfile}>{t("熬鹰 X 主页")}</OriginLink><OriginLink href={`${originPage}#trader-signals`}>{t("原站信号")}</OriginLink></div>
      </div><Status tone="blue" text={t("原帖索引")} /></article>
    </div>
  </section>;
}

function mergeHistory(previous: Snapshot, page: Snapshot): Snapshot {
  if (previous.source !== page.source) return page;
  const known = new Map(previous.positions.map(row => [row.id, row]));
  for (const row of page.positions) known.set(row.id, row);
  return { ...page, positions: [...known.values()] };
}

export default function Home() {
  const { t, language } = useLanguage();
  const [view, setView] = useState<View>("overview");
  const [selected, setSelected] = useState<Profile>(aoyingBinance);
  const [channel, setChannel] = useState<Channel>(channels[0]);
  const [query, setQuery] = useState("");
  const [direction, setDirection] = useState("all");
  const [days, setDays] = useState(30);
  const [limit, setLimit] = useState(15);
  const history = view === "history";
  const isPosition = view === "overview" || history;
  const feed: Feed = history ? "history" : "current";
  const url = isPosition ? `/api/positions?account=${selected.key}&feed=${feed}` : null;
  const { reading, busy, load, pagingError } = useFeed<Snapshot>(url, history ? 120_000 : 60_000, mergeHistory);
  const showChanges = view === "overview" && (selected.key === "aoying-binance" || selected.key === "aoying-okx");
  const changes = useFeed<ChangesPage>(showChanges ? `/api/positions?account=${selected.key}&feed=changes` : null, 60_000, mergeChanges);
  const snapshot = reading?.snapshot ?? null;
  const updatedAt = snapshot?.updatedAt ?? null;
  const rows = snapshot?.positions ?? [];
  const performance = snapshot?.performance;
  const detected = snapshot?.source === "qwer22 平仓监测";
  const unsupported = reading?.state === "unsupported";

  useEffect(() => {
    const account = new URLSearchParams(window.location.search).get("account");
    const target = profiles.find(profile => profile.key === account);
    if (target) setSelected(target);
    function readLocation() {
      if (window.location.hash === "#content") return;
      const [section, subject] = window.location.hash.slice(1).split("/");
      if (section === "activity" && subject === "position") {
        const url = new URL(window.location.href);
        url.searchParams.set("account", aoyingBinance.key);
        url.hash = "overview";
        window.history.replaceState(null, "", url);
        setSelected(aoyingBinance);
        setView("overview");
        setQuery("");
        setDirection("all");
        setLimit(15);
        return;
      }
      const targetView = nav.find(item => item.key === section);
      setView(targetView?.key ?? "overview");
      setChannel(channels.find(item => item.key === subject) ?? channels[0]);
      setLimit(15);
    }
    readLocation();
    window.addEventListener("hashchange", readLocation);
    return () => window.removeEventListener("hashchange", readLocation);
  }, []);

  function selectProfile(profile: Profile) {
    const location = new URL(window.location.href);
    location.searchParams.set("account", profile.key);
    window.history.replaceState(null, "", location);
    setSelected(profile);
    setQuery("");
    setDirection("all");
    setLimit(15);
  }

  const signalHistory = history && selected.key === "aoying-binance";
  const periods = detected || signalHistory ? [7, 30] : [7, 30, 90];
  const period = Math.min(days, periods[periods.length - 1]);
  const daysAgo = Date.now() - period * 86_400_000;
  const term = query.trim().toUpperCase();
  const filtered = rows.filter(row => (!history || (row.closedAt ?? 0) >= daysAgo) &&
    (direction === "all" || row.side === direction) && row.instrument.includes(term))
    .sort((a, b) => (history ? b.closedAt ?? 0 : b.openedAt ?? 0) - (history ? a.closedAt ?? 0 : a.openedAt ?? 0));
  const margin = sumOf(rows, "margin");
  const pnl = sumOf(rows, "pnl");
  const label = nav.find((entry) => entry.key === view)?.label;
  const empty = !snapshot ? (unsupported ? "原始来源未提供结构化记录" : reading ? "暂时无法读取此账户" : "正在读取仓位") :
    rows.length === 0 ? (history ? snapshot.nextCursor ? "当前页暂无平仓记录" : "暂无公开平仓记录" : reading?.state === "fresh" ? "当前空仓" : "上次快照为空仓") : "没有符合条件的记录";
  const more = history ? snapshot?.nextCursor : undefined;
  const moreVisible = filtered.length > limit;

  return <div className="app-shell">
    <a className="skip-link" href="#content">{t("跳到主要内容")}</a>
    <aside className="sidebar">
      <a href="#overview" className="brand" aria-label={t("仓位观察首页")}>
        <span className="brand-mark"><Sparkles size={22} strokeWidth={1.8} /></span><span>{t("仓位观察")}<small>{t("交易员监控台")}</small></span>
      </a>
      <nav className="navigation" aria-label={t("主导航")}>
        {nav.map(({ key, label: title, icon: Icon }) => <a key={key} href={`#${key}`} aria-current={view === key ? "page" : undefined}>
          <Icon size={19} strokeWidth={1.85} />{t(title)}
        </a>)}
      </nav>
      <nav className="owner-links" aria-label={t("站长联系方式")}>
        <OriginLink href="https://x.com/y_jianking"><span className="owner-icon" aria-hidden="true">𝕏</span><span>{t("关注我的 X")}<small>@y_jianking</small></span></OriginLink>
        <OriginLink href="https://t.me/linyi017"><span className="owner-icon" aria-hidden="true"><Send size={15} /></span><span>{t("Telegram 联系我")}<small>@linyi017</small></span></OriginLink>
      </nav>
      <OriginLink className="side-footer" href={originPage}><Database size={14} /><span>{t("参考站点 qwer22.com")}</span></OriginLink>
    </aside>

    <main id="content" className="main" tabIndex={-1}>
      <header className="top-bar">
        <div className="breadcrumb"><span>{t("监控台")}</span><span className="divider">/</span><strong>{t(label ?? "")}</strong></div>
        <div className="top-actions"><LanguageSwitch />{isPosition && <><div className="top-status" aria-live="polite"><Status {...statusOf(reading?.state)} /></div>
          {!unsupported && <Refresh busy={busy || changes.busy} onClick={() => { void load(); if (showChanges) void changes.load(); }} />}</>}</div>
      </header>

      <div className={view === "activity" ? "content activity-content" : "content"}>
        {view !== "activity" && <section className="hero" aria-labelledby="title">
          <div className="hero-copy"><h1 id="title">{t("熬鹰仓位观察")}</h1><p>{t("持仓方向、浮动盈亏与平仓历史，一处查看。")}</p></div>
          <div className="hero-art" aria-hidden="true"><i className="orbit orbit-1" /><i className="orbit orbit-2" /><i className="orbit orbit-3" /><i className="orbit orbit-4" /><i className="spark spark-1" /><i className="spark spark-2" /></div>
        </section>}

        {view === "sources" ? <Sources /> : view === "activity" ? <ActivityView channel={channel} /> : <>
          <section className="profile-section" aria-labelledby="profile-title">
            <div className="section-heading compact"><h2 id="profile-title">{t("关注账户")}</h2></div>
            <div className="profiles" role="group" aria-label={t("关注账户")}>
              {profiles.map(profile => <button key={profile.key} type="button" className="profile" aria-pressed={profile === selected} onClick={() => selectProfile(profile)}>
                <span className={`profile-avatar ${profile.color}`} aria-hidden="true">{language === "en" ? t(profile.name).slice(0, 1) : profile.mark}</span>
                <span><strong>{t(profile.name)}</strong><small>{t(profile.platform)}</small></span>
                {profile === selected && <Check size={15} className="profile-check" />}
              </button>)}
            </div>
          </section>

          {!history && <div className={`metrics${performance ? " with-performance" : ""}`}>
            <Metric icon={Layers} label={t("当前公开仓位")} value={snapshot ? number.format(rows.length) : "—"} unit={snapshot && language === "zh-CN" ? "笔" : undefined} tone="violet" detail={t("合约仓位")} />
            <Metric icon={Wallet} label={t("持仓保证金")} value={valueText(margin.value, money)} unit={margin.currency} tone="blue" detail={snapshot?.estimated ? t("按标记价和杠杆估算") : t("同币种公开仓位合计")} />
            <Metric icon={CircleDollarSign} label={t("未实现盈亏")} value={valueText(pnl.value, money, true)} unit={pnl.currency} tone="mint" detail={snapshot?.estimated ? t("按标记价格估算") : t("同币种公开仓位合计")} />
            {performance && <Metric icon={TrendingUp} label={performance.days === 0 ? t("累计收益率") : language === "en" ? `${performance.days}-day return` : `${performance.days} 天收益率`} value={percent.format(performance.rate)} tone="rose" detail={`${t(performance.state === "stale" ? "上次快照" : "收益更新")} ${timeText(performance.updatedAt, language)}`} />}
          </div>}

          <div className="workspace">
            <section className="panel positions-panel" aria-labelledby="positions-title">
              <div className="panel-heading"><div><h2 id="positions-title">{history ? t("已平仓记录") : t("当前仓位")}</h2>
                <p>{t(selected.name)} · {t(selected.platform)} · {signalHistory ? t("平仓信号 · 来源保留近 7 天") : detected ? t("平仓监测记录") : t("永续合约")}</p></div>
                {snapshot && <span className="count">{filtered.length} {language === "en" && filtered.length === 1 ? "position" : t("笔")}</span>}</div>
              {!unsupported && <div className="filters">
                {history && <div className="segments" role="group" aria-label={t("平仓时间范围")}>{periods.map(day =>
                  <button type="button" key={day} aria-pressed={period === day} onClick={() => { setDays(day); setLimit(15); }}>{day} {t("天")}</button>
                )}</div>}
                <label className="search"><Search size={17} /><input value={query} onChange={event => { setQuery(event.target.value); setLimit(15); }} placeholder={t("搜索合约")} aria-label={t("搜索合约")} /></label>
                <label className="select"><select value={direction} onChange={event => { setDirection(event.target.value); setLimit(15); }} aria-label={t("仓位方向")}>
                  <option value="all">{t("全部方向")}</option><option value="long">{t("做多")}</option><option value="short">{t("做空")}</option>
                </select><ChevronDown size={15} aria-hidden="true" /></label>
              </div>}
              {snapshot && filtered.length > 0 ? <PositionsTable rows={filtered.slice(0, limit)} history={history} source={snapshot.source} estimated={snapshot.estimated} /> :
                <div className="empty" role="status"><span className="empty-icon"><Layers size={24} strokeWidth={1.6} /></span><h3>{t(empty)}</h3>
                  <p>{snapshot && rows.length ? t("可以更换搜索词、方向或时间范围。") : unsupported ? t("可从来源页面查看该账户。") : !snapshot && reading ? t("可以重试或打开来源页面。") : ""}</p>
                  {unsupported ? <OriginLink href={selected.url} className="button">{t("查看平台账户")}</OriginLink> : !snapshot && reading &&
                    <button className="button" type="button" onClick={() => void load()} disabled={busy}>{t("重试")}</button>}
                </div>}
              {(moreVisible || more) && <div className="panel-bottom"><button type="button" className="button" disabled={busy} onClick={() => {
                if (moreVisible) setLimit(limit + 15);
                else if (more) { setLimit(limit + 15); void load(more); }
              }}>{moreVisible ? t("加载更多") : t("加载更早记录")}</button></div>}
              {pagingError && <div className="stale-note" role="status">{t("更早记录暂不可用，已保留当前结果。")}</div>}
              {reading?.state === "stale" && <div className="stale-note" role="status">{t("来源同步有延迟，当前显示上次读取的快照。")}</div>}
              {showChanges && <PositionChanges key={selected.key} binance={selected.key === "aoying-binance"} current={reading?.state === "fresh" ? snapshot : null}
                page={changes.reading?.snapshot} state={changes.reading?.state} busy={changes.busy} load={changes.load} pagingError={changes.pagingError} term={term} direction={direction} />}
            </section>

            <aside className="companion" aria-label={t("同步信息和公开动态")}>
              <section className="panel companion-card">
                <div className="companion-heading"><span className="icon-tile violet"><Database size={17} /></span><h2>{t("同步信息")}</h2></div>
                <dl><div><dt>{t("数据渠道")}</dt><dd>{t(snapshot?.source ?? (unsupported ? "原页查看" : "等待数据"))}</dd></div>
                  <div><dt>{t("最后成功读取")}</dt><dd><time dateTime={updatedAt ?? undefined}>{timeText(updatedAt, language)}</time></dd></div>
                  {!unsupported && <div><dt>{t("刷新频率")}</dt><dd>{t(history ? "约 2 分钟" : "约 60 秒")}</dd></div>}
                </dl>
                <OriginLink className="text-link" href={selected.url}>{t("查看平台账户")}</OriginLink>
              </section>
              <section className="panel companion-card activity-card">
                <div className="companion-heading"><span className="icon-tile blue"><Activity size={17} /></span><h2>{t("公开动态")}</h2></div>
                <a className="post-link" href="#activity"><span><strong>@thankUcrypto</strong><small>{t("浏览发言与交易员信号")}</small></span><span className="x-mark" aria-hidden="true">X</span></a>
              </section>
            </aside>
          </div>
        </>}
        <footer className="footer"><span><Clock3 size={15} /> {t("时间为北京时间")}</span><a href="#sources">{t("数据来源")}</a></footer>
      </div>
    </main>
  </div>;
}
