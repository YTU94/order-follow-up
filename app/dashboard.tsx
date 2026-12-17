"use client";

import { PrivacyButton } from "./analytics-preferences";
import { Select } from "./select";
import { switchTrader } from "../lib/analytics/client";
import { VisitSummary } from "./return-visit";
import { MobileNav } from "./mobile-nav";
import Link from "next/link";
import { PositionsTable } from "./positions-table";
import { traderSlug } from "../lib/topics";
import { SubscribeLink } from "./subscribe-link";
import { TopicLinks } from "./topic-links";
import { ReportButton } from "./report-button";
import { ConsensusCard } from "./consensus-card";
import type { Consensus } from "../lib/consensus";
import type { Packet } from "../lib/feed-page";
import { number, money, percent, valueText } from "../lib/numbers";
import { defaultProfile, hasChanges, myFollowsPath, pageHref, pageTitle, type View } from "../lib/site";
import { LanguageSwitch, useLanguage } from "./language";
import { useEffect, useState } from "react";
import {
  Activity, Bell, Check, ChevronDown, CircleDollarSign, Clock3, Database, History,
  Layers, LayoutGrid, Plus, Search, Send, Sparkles, TrendingUp, Wallet, type LucideIcon,
} from "lucide-react";
import { channels, okxDocs, originPage, profiles, xChannel, starChannel, xProfile, type Channel, type Profile } from "../lib/catalog";
import type { ActivityReading, ChangesPage, Feed, Position, Reading, Snapshot } from "../lib/model";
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

function sumOf(rows: Position[], key: "pnl" | "margin") {
  const currency = rows[0]?.currency;
  if (rows.length === 0 || !currency || rows.some((row) => row.currency !== currency || row[key] === null)) {
    return { value: null, currency: "" };
  }
  const value = rows.reduce((total, row) => total + (row[key] ?? 0), 0);
  return { value: Number.isFinite(value) ? value : null, currency };
}

function Metric({ icon: Icon, label, value, unit, tone, detail, children }: {
  icon: LucideIcon; label: string; value: string; unit?: string; tone: string; detail: string; children?: React.ReactNode;
}) {
  return <section className="metric">
    <div className="metric-label"><span className={`icon-tile ${tone}`}><Icon size={17} /></span><h2>{label}</h2></div>
    <div className="metric-number">{value}{unit && <span>{unit}</span>}</div>
    <p>{detail}</p>{children}
  </section>;
}

function Sources() {
  const { t } = useLanguage();
  return <section className="source-view" aria-labelledby="source-title">
    <div className="section-heading"><h2 id="source-title">{t("数据来源")}</h2></div>
    <div className="panel source-matrix">
      <article><span className="icon-tile blue"><History size={18} /></span><div>
        <h3>{t("跟单 · 最新交易记录")}</h3><p>{t("优先使用交易平台公开的跟单记录。开仓时间优先取平台仓位历史，其次用成交数量与持仓核对。无法确认时保留缺失标记。")}</p>
        <div className="source-links">{profiles.map(profile => <OriginLink key={profile.key} href={profile.url}>
          {t(profile.name)} · {t(profile.platform)}
        </OriginLink>)}</div>
      </div><Status tone="blue" text={t("优先来源")} /></article>
      <article><span className="icon-tile violet"><Database size={18} /></span><div>
        <h3>{t("OKX 公开带单接口")}</h3><p>{t("优先读取 OKX 官方带单持仓与已结算记录。带单栏目为空时，另行发布的监测记录会标明口径。")}</p>
        <div className="source-links"><OriginLink href={okxDocs}>{t("接口文档")}</OriginLink></div>
      </div><Status tone="blue" text={t("交易所直连")} /></article>
      <article><span className="icon-tile blue"><Layers size={18} /></span><div>
        <h3>{t("币安公开组合")}</h3><p>{t("读取币安公开组合的收益、最新交易记录和仓位历史。交易员公开持仓时，优先使用币安仓位。")}</p>
        <div className="source-links"><OriginLink href={defaultProfile.url}>{t("查看平台账户")}</OriginLink></div>
      </div><Status tone="blue" text={t("交易所直连")} /></article>
      <article><span className="icon-tile violet"><Layers size={18} /></span><div><h3>{t("公开监测与收益")}</h3><p>{t("币安未公开持仓时，使用可用的公开监测快照。熬鹰币安另有公开交易信号。快照变化按同源数据计算，监测平仓显示检测时间、标记价和浮盈。")}</p>
        <div className="source-links"><OriginLink href={originPage}>qwer22 · {t("参考来源")}</OriginLink></div>
      </div><Status tone="blue" text={t("公开页面数据")} /></article>
      <article><span className="icon-tile rose"><Activity size={18} /></span><div>
        <h3>{t("公开动态与信号")}</h3><p>{t("动态显示作者、时间、短摘录和原帖配图。点击配图可放大，长文可打开来源查看。交易员信号来自原站公开栏目。")}</p>
        <div className="source-links"><OriginLink href={xProfile}>{t("熬鹰 X 主页")}</OriginLink><OriginLink href={starChannel.source}>{t("btc星辰 X 主页")}</OriginLink></div>
      </div><Status tone="blue" text={t("原帖索引")} /></article>
    </div>
  </section>;
}

function mergeHistory(previous: Snapshot, page: Snapshot): Snapshot {
  if (previous.source !== page.source) return page;
  const key = (row: Position) => (row.source ?? page.source) + ":" + row.id;
  const known = new Map(previous.positions.map(row => [key(row), row]));
  for (const row of page.positions) known.set(key(row), row);
  return { ...page, positions: [...known.values()] };
}

export default function Dashboard({ view, selected, channel, position, activity, consensus, initialQuery }: {
  view: View; selected: Profile; channel: Channel; initialQuery: string; position?: Reading; activity?: ActivityReading; consensus?: Packet<Consensus>;
}) {
  const { t, language } = useLanguage();
  const [showAll,setShowAll] = useState(false);
  useEffect(() => {
    const active=document.querySelector<HTMLElement>('.profiles [aria-current="page"]');
    const list=active?.parentElement;
    if(active && list && matchMedia("(max-width:635px)").matches) {
      list.scrollLeft += active.getBoundingClientRect().left-list.getBoundingClientRect().left-(list.clientWidth-active.offsetWidth)/2;
    }
  },[selected.key,showAll]);
  const [query, setQuery] = useState(initialQuery);
  const [direction, setDirection] = useState("all");
  const [days, setDays] = useState(30);
  const [limit, setLimit] = useState(15);
  const history = view === "history";
  const isPosition = view === "overview" || history;
  const feed: Feed = history ? "history" : "current";
  const url = isPosition ? `/api/positions?account=${selected.key}&feed=${feed}` : null;
  const { reading, busy, load, pagingError } = useFeed<Snapshot>(url, history ? 120_000 : 60_000, mergeHistory, position);
  const showChanges = view === "overview" && hasChanges(selected);
  const changes = useFeed<ChangesPage>(showChanges ? `/api/positions?account=${selected.key}&feed=changes` : null, 120_000, mergeChanges);
  const summary = useFeed<Consensus>(consensus ? "/api/consensus" : null, 60_000, undefined, consensus);
  const snapshot = reading?.snapshot ?? null;
  const updatedAt = snapshot?.updatedAt ?? null;
  const rows = snapshot?.positions ?? [];
  const performance = snapshot?.performance;
  const detected = snapshot?.source === "监测平仓记录";
  const archivedHistory = history && snapshot?.storage === "neon";
  const unsupported = reading?.state === "unsupported";
  const hiddenCurrent = !history && unsupported && selected.source === "binance";

  useEffect(() => {
    // Discard the retired account shortcuts without touching per-account unread markers.
    try {
      localStorage.removeItem("pw.watch.stars");
      localStorage.removeItem("pw.watch.last");
    } catch {}
    function openLegacyLink() {
      if (window.location.hash === "#my-follows") {
        window.location.replace(myFollowsPath);
        return;
      }
      const [section, subject] = window.location.hash.slice(1).split("/");
      if (!nav.some(item => item.key === section)) return;
      const destination = section === "activity" && subject === "position" ? pageHref("overview", defaultProfile.key) :
        pageHref(section as View, selected.key, channels.find(item => item.key === subject)?.key);
      window.location.replace(destination);
    }
    openLegacyLink();
    window.addEventListener("hashchange", openLegacyLink);
    return () => window.removeEventListener("hashchange", openLegacyLink);
  }, [selected.key]);

  const signalHistory = history && selected.key === "aoying-binance";
  const periods = !archivedHistory && (detected || signalHistory) ? [7, 30] : [7, 30, 90];
  const period = Math.min(days, periods[periods.length - 1]);
  const daysAgo = Date.now() - period * 86_400_000;
  const term = query.trim().toUpperCase();
  const filtered = rows.filter(row => (!history || (row.closedAt ?? 0) >= daysAgo) &&
    (direction === "all" || row.side === direction) && (initialQuery && query === initialQuery ? row.instrument === term : row.instrument.includes(term)))
    .sort((a, b) => (history ? b.closedAt ?? 0 : b.openedAt ?? 0) - (history ? a.closedAt ?? 0 : a.openedAt ?? 0));
  const margin = sumOf(rows, "margin");
  const pnl = sumOf(rows, "pnl");
  const returnLabel = performance?.days === 0 ? t("累计收益率") : language === "en" ? `${performance?.days}-day return` : `${performance?.days} 天收益率`;
  const label = nav.find((entry) => entry.key === view)?.label;
  const empty = hiddenCurrent ? "当前持仓未公开" : !snapshot ? (unsupported ? "原始来源未提供结构化记录" : reading ? "暂时无法读取此账户" : "正在读取仓位") :
    rows.length === 0 ? (history ? snapshot.nextCursor ? "当前页暂无平仓记录" : "暂无公开平仓记录" : reading?.state === "stale" ? "上次快照为空仓" : (snapshot.source === "OKX 公开接口" || snapshot.source === "币安公开组合" ? "当前无公开带单仓位" : "当前空仓")) : "没有符合条件的记录";
  const more = history ? snapshot?.nextCursor : undefined;
  const moreVisible = filtered.length > limit;

  const hero = view !== "activity" && <section className="hero" aria-labelledby="title">
    <div className="hero-copy">
      <h1 id="title">{view === "sources" ? t("数据来源") : history ? `${t(selected.name)} · ${t(selected.platform)} · ${t("已平仓记录")}` :
        selected.key === defaultProfile.key ? t("熬鹰仓位观察") : `${t(selected.name)} · ${t(selected.platform)} · ${t("仓位概览")}`}</h1>
      <p>{t(view === "sources" ? "公开数据的来源、更新时间与统计口径。" : view === "overview" && selected.key === defaultProfile.key ?
        "查询币安和 OKX 交易员的公开持仓、加减仓变化与平仓记录。" : "持仓方向、浮动盈亏与平仓历史，一处查看。")}</p>
      {isPosition && <SubscribeLink targetId={traderSlug(selected)} />}
    </div>
    <div className="hero-art" aria-hidden="true"><i className="orbit orbit-1" /><i className="orbit orbit-2" /><i className="orbit orbit-3" /><i className="orbit orbit-4" /><i className="spark spark-1" /><i className="spark spark-2" /></div>
  </section>;

  return <div className="app-shell">
    <title>{pageTitle(view, selected, channel, t)}</title>
    <a className="skip-link" href="#content">{t("跳到主要内容")}</a>
    <aside className="sidebar">
      <Link prefetch={false} href={pageHref("overview", selected.key)} className="brand" aria-label={t("仓位观察首页")}>
        <span className="brand-mark"><Sparkles size={22} strokeWidth={1.8} /></span><span>{t("仓位观察")}<small>{t("交易员监控台")}</small></span>
      </Link>
      <nav className="navigation" aria-label={t("主导航")}>
        {nav.map(({ key, label: title, icon: Icon }) => <Link prefetch={false} key={key} href={pageHref(key, selected.key)} aria-current={view === key ? "page" : undefined}>
          <Icon size={19} strokeWidth={1.85} />{t(title)}
        </Link>)}
        <Link prefetch={false} href="/notifications">
          <Bell size={19} strokeWidth={1.85} aria-hidden="true" />{language === "en" ? "Alerts" : "通知渠道"}
        </Link>
        <Link prefetch={false} href={myFollowsPath}>
          <Wallet size={19} strokeWidth={1.85} aria-hidden="true" />{t("我的跟单")}
        </Link>
      </nav>
      <nav className="owner-links" aria-label={t("站长联系方式")}>
        <OriginLink href="https://x.com/y_jianking"><span className="owner-icon" aria-hidden="true">𝕏</span><span>{t("关注我的 X")}<small>@y_jianking</small></span></OriginLink>
        <OriginLink href="https://t.me/linyi017"><span className="owner-icon" aria-hidden="true"><Send size={15} /></span><span>{t("Telegram 联系我")}<small>@linyi017</small></span></OriginLink>
      </nav>
      <Link className="side-footer" href="/sources"><Database size={14} /><span>{t("数据来源与口径")}</span></Link>
    </aside>

    <main id="content" className="main" tabIndex={-1}>
      <header className="top-bar">
        <details className="mobile-more"><summary>{language==="en"?"Menu":"更多"} <ChevronDown size={14}/></summary>
          <nav>
            <Link prefetch={false} href="/notifications">{language==="en"?"Alerts":"通知渠道"}</Link>
            <Link prefetch={false} href={pageHref("sources",selected.key)}>{t("数据来源")}</Link>
            <OriginLink href="https://x.com/y_jianking">{t("关注我的 X")}</OriginLink>
            <OriginLink href="https://t.me/linyi017">{t("Telegram 联系我")}</OriginLink>
          </nav>
        </details>
        <div className="breadcrumb"><span>{t("监控台")}</span><span className="divider">/</span><strong>{t(label ?? "")}</strong></div>
        <div className="top-actions"><LanguageSwitch />{isPosition && <><div className="top-status" aria-live="polite"><Status {...statusOf(reading?.state)} /></div>
          {(!unsupported || consensus) && <Refresh busy={busy || changes.busy || summary.busy} onClick={() => {
            void load();
            if (showChanges) void changes.load();
            if (consensus) void summary.load();
          }} />}</>}</div>
      </header>

      <div className={view === "activity" ? "content activity-content" : "content"}>
        {summary.reading?.snapshot ? <div className="overview-intro">{hero}
          <ConsensusCard data={summary.reading.snapshot} refreshFailed={summary.reading.refreshFailed} />
        </div> : hero}
        {view === "sources" ? <Sources /> : view === "activity" ? <ActivityView channel={channel} account={selected.key} initial={activity} /> : <>
          <section className="profile-section" aria-labelledby="profile-title">
            <div className="section-heading compact profile-heading">
              <h2 id="profile-title">{t("关注账户")}</h2>
              <button className="mobile-toggle" type="button" aria-label={language==="en"?"All accounts":undefined} aria-expanded={showAll} aria-controls="accounts" onClick={()=>setShowAll(!showAll)}>
                {showAll?(language==="en"?"Collapse":"收起"):(language==="en"?"All":"全部账户")+" ("+profiles.length+")"}<ChevronDown size={15}/>
              </button>
              <Link prefetch={false} href="/request-trader" className="profile-request-link">
                <Plus size={15} aria-hidden="true" />{language==="en"?"Request trader":t("申请追踪交易员")}
              </Link>
            </div>
            <div className="profiles" id="accounts" data-all={showAll} role="group" aria-label={t("关注账户")}>
              {profiles.map(profile => <Link prefetch={false} key={profile.key} href={pageHref(view, profile.key)} scroll={false} onNavigate={() => { if (profile.key !== selected.key) switchTrader(profile.key); }} className="profile" aria-current={profile.key === selected.key ? "page" : undefined}>
                <span className={`profile-avatar ${profile.color}`} aria-hidden="true">{language === "en" ? t(profile.name).slice(0, 1) : profile.mark}</span>
                <span><strong>{t(profile.name)}</strong><small>{t(profile.platform)}</small></span>
                {profile.key === selected.key && <Check size={15} className="profile-check" />}
              </Link>)}
            </div>
          </section>

          {!history && <div className={`metrics${performance ? " with-performance" : ""}`}>
            <Metric icon={Layers} label={t("当前公开仓位")} value={snapshot ? number.format(rows.length) : "—"} unit={snapshot && language === "zh-CN" ? "笔" : undefined} tone="violet" detail={t("合约仓位")} />
            <Metric icon={Wallet} label={t("持仓保证金")} value={valueText(margin.value, money)} unit={margin.currency} tone="blue" detail={snapshot?.estimated ? t("按标记价和杠杆估算") : t("同币种公开仓位合计")} />
            <Metric icon={CircleDollarSign} label={t("未实现盈亏")} value={valueText(pnl.value, money, true)} unit={pnl.currency} tone="mint" detail={snapshot?.estimated ? t("按标记价格估算") : t("同币种公开仓位合计")}>
              {snapshot && pnl.value !== null && <ReportButton report={{ account: `${t(selected.name)} · ${t(selected.platform)}`, title: t("账户持仓战报"),
                label: t(snapshot.estimated ? "浮盈估算" : "未实现盈亏"), value: `${valueText(pnl.value, money, true)} ${pnl.currency}`, detail: t("同币种公开仓位合计"),
                source: [t(snapshot.source), reading?.state === "stale" && t("上次快照")].filter(Boolean).join(" · "), at: snapshot.updatedAt,
                href: pageHref("overview", selected.key), timeLabel: t("快照时间"), tone: pnl.value > 0 ? "gain" : pnl.value < 0 ? "loss" : undefined }} />}
            </Metric>
            {performance && <Metric icon={TrendingUp} label={returnLabel} value={percent.format(performance.rate)} tone="rose" detail={`${t(performance.state === "stale" ? "上次快照" : "收益更新")} ${timeText(performance.updatedAt, language)}`}>
              <ReportButton report={{ account: `${t(selected.name)} · ${t(selected.platform)}`, title: t("账户收益战报"), label: returnLabel, value: percent.format(performance.rate),
                detail: t(performance.state === "stale" ? "上次快照" : "收益更新"), source: t(performance.source ?? "公开收益快照"), at: performance.updatedAt, timeLabel: t("收益更新"), href: pageHref("overview", selected.key),
                tone: performance.rate > 0 ? "gain" : performance.rate < 0 ? "loss" : undefined }} />
            </Metric>}
          </div>}

          <div className="workspace">
            <section className="panel positions-panel" aria-labelledby="positions-title">
              {showChanges && process.env.NEXT_PUBLIC_RETURN_VISITS!=="off" && <VisitSummary key={selected.key} profile={selected}
                page={changes.reading?.refreshFailed ? null : changes.reading?.snapshot} state={changes.reading?.state} busy={changes.busy} load={changes.load} pagingError={changes.pagingError}/>}
              <div className="panel-heading"><div><h2 id="positions-title">{history ? t("已平仓记录") : t("当前仓位")}</h2>
                <p>{t(selected.name)} · {t(selected.platform)} · {signalHistory ? t(archivedHistory ? "公开平仓信号" : "平仓信号 · 来源保留近 7 天") : detected ? t("平仓监测记录") : t("永续合约")}</p></div>
                {snapshot && <span className="count">{filtered.length} {language === "en" && filtered.length === 1 ? "position" : t("笔")}</span>}</div>
              {!unsupported && <div className="filters">
                {history && <div className="segments" role="group" aria-label={t("平仓时间范围")}>{periods.map(day =>
                  <button type="button" key={day} aria-pressed={period === day} onClick={() => { setDays(day); setLimit(15); }}>{day} {t("天")}</button>
                )}</div>}
                <label className="search"><Search size={17} /><input value={query} onChange={event => { setQuery(event.target.value); setLimit(15); }} placeholder={t("搜索合约")} aria-label={t("搜索合约")} /></label>
                <Select variant="filter" value={direction} onChange={event => { setDirection(event.target.value); setLimit(15); }} aria-label={t("仓位方向")}>
                  <option value="all">{t("全部方向")}</option><option value="long">{t("做多")}</option><option value="short">{t("做空")}</option>
                </Select>
              </div>}
              {snapshot && filtered.length > 0 ? <PositionsTable rows={filtered.slice(0, limit)} history={history} snapshot={snapshot} profile={selected}
                canFollow={reading?.state==="fresh"} stale={reading?.state === "stale"} /> :
                <div className="empty" role="status"><span className="empty-icon"><Layers size={24} strokeWidth={1.6} /></span><h3>{t(empty)}</h3>
                  {!hiddenCurrent && <p>{snapshot && rows.length ? t("可以更换搜索词、方向或时间范围。") : unsupported ? t("可从来源页面查看该账户。") : !snapshot && reading ? t("可以重试或打开来源页面。") : ""}</p>}
                  {hiddenCurrent ? <Link prefetch={false} href={pageHref("history", selected.key)} className="button">{t("已平仓记录")}</Link> :
                    unsupported ? <OriginLink href={selected.url} className="button">{t("查看平台账户")}</OriginLink> : !snapshot && reading &&
                    <button className="button" type="button" onClick={() => void load()} disabled={busy}>{t("重试")}</button>}
                </div>}
              {(moreVisible || more) && <div className="panel-bottom"><button type="button" className="button" disabled={busy} onClick={() => {
                if (moreVisible) setLimit(limit + 15);
                else if (more) { setLimit(limit + 15); void load(more); }
              }}>{moreVisible ? t("加载更多") : t("加载更早记录")}</button></div>}
              {pagingError && <div className="stale-note" role="status">{t("更早记录暂不可用，已保留当前结果。")}</div>}
              {reading?.state === "stale" && <div className="stale-note" role="status">{t("来源同步有延迟，当前显示上次读取的快照。")}</div>}
              {showChanges && <PositionChanges key={selected.key} profile={selected}
                refreshFailed={changes.reading?.refreshFailed}
                page={changes.reading?.snapshot} state={changes.reading?.state} busy={changes.busy} load={changes.load} pagingError={changes.pagingError} term={term} direction={direction} />}
            </section>

            <aside className="companion" aria-label={t("同步信息和公开动态")}>
              <section className="panel companion-card">
                <div className="companion-heading"><span className="icon-tile violet"><Database size={17} /></span><h2>{t("同步信息")}</h2></div>
                <dl><div><dt>{t("数据渠道")}</dt><dd>{t(snapshot?.source ?? (unsupported ? "原页查看" : "等待数据"))}</dd></div>
                  {!!changes.reading?.snapshot?.trades?.length && <div><dt>{t("最新交易记录")}</dt>
                    <dd>{t(selected.platform === "OKX" ? "OKX 公开接口" : "币安最新交易记录")}</dd></div>}
                  <div><dt>{t("最后成功读取")}</dt><dd><time dateTime={updatedAt ?? undefined}>{timeText(updatedAt, language)}</time></dd></div>
                  {!unsupported && <div><dt>{t("刷新频率")}</dt><dd>{t(history ? "约 2 分钟" : "约 60 秒")}</dd></div>}
                </dl>
                <div className="source-links">
                  <Link prefetch={false} href={`/trader/${traderSlug(selected)}`}>{t("交易员介绍")}</Link>
                  <OriginLink href={selected.url}>{t("查看平台账户")}</OriginLink>
                </div>
              </section>
              <section className="panel companion-card activity-card">
                <div className="companion-heading"><span className="icon-tile blue"><Activity size={17} /></span><h2>{t("公开动态")}</h2></div>
                {[xChannel, starChannel].map(post => <Link key={post.key} prefetch={false} className="post-link" href={pageHref("activity", selected.key, post.key)}>
                  <span><strong>@{post.handle}</strong><small>{t(post.name)}</small></span><span className="x-mark" aria-hidden="true">X</span>
                </Link>)}
              </section>
            </aside>
          </div>
        </>}
        {view === "overview" && <TopicLinks />}
        <footer className="footer"><span><Clock3 size={15} /> {t("时间为北京时间")}</span><div className="footer-links"><Link prefetch={false} href={pageHref("sources", selected.key)}>{t("数据来源")}</Link><PrivacyButton /></div></footer>
      </div>
    </main>
    <MobileNav view={view} account={selected.key}/>
  </div>;
}
