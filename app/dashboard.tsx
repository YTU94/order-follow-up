"use client";

import { DashboardHero, DashboardLayout } from "./dashboard-layout";
import { dashboardNav } from "./dashboard-nav";
import { Select } from "./select";
import { trackEvent } from "../lib/analytics/client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { PositionsTable } from "./positions-table";
import { developerTelegram, officialX, tgChannelUrl } from "../lib/site-config";
import { traderSlug, topicText, type Topic } from "../lib/topics";
import { SubscribeLink } from "./subscribe-link";
import { TopicLinks } from "./topic-links";
import { TopicDetails } from "./topic-view";
import type { TraderStats } from "../lib/topic-data";
import { ReportButton } from "./report-button";
import { ConsensusCard } from "./consensus-card";
import type { Consensus } from "../lib/consensus";
import { preferredProfile } from "../lib/consensus-view";
import { mergeChanges, type Packet } from "../lib/feed-page";
import { money, percent, sharePercent, valueText } from "../lib/numbers";
import { dashboardMetadata, defaultProfile, hasHistory, historyHref, historyTab, myFollowsPath, pageHref, pageTitle, positionLabel, siteName, siteNameEn, siteUrl, traderHref, type View } from "../lib/site";
import { useLanguage } from "./language";
import { useEffect, useMemo, useState, useTransition } from "react";
import {
  Activity, Check, ChevronDown, CircleDollarSign, Clock3, Database, History, ShieldCheck,
  Layers, Plus, Search, TrendingUp, Wallet, type LucideIcon,
} from "lucide-react";
import { channels, okxDocs, originPage, profiles, usesBinanceHistory, xChannel, starChannel, xProfile, type Channel, type Profile } from "../lib/catalog";
import { positionSymbol, binanceReplaySource, positionCoverage, marginShare, type ActivityReading, type ChangesPage, type Position, type Reading, type Snapshot } from "../lib/model";
import { fetchFeed, useFeed } from "../lib/use-feed";
import { marketValue, OriginLink, Refresh, Status, statusOf, timeText } from "./feed-ui";
import { PositionChanges } from "./position-changes";
import { ActivityView } from "./activity-view";
import { ExchangeReferrals } from "./exchange-referrals";

function sumOf(rows: Position[], key: "pnl" | "margin") {
  const currency = rows[0]?.currency;
  if (rows.length === 0 || !currency || rows.some((row) => row.currency !== currency || row[key] === null)) {
    return { value: null, currency: "" };
  }
  const value = rows.reduce((total, row) => total + (row[key] ?? 0), 0);
  return { value: Number.isFinite(value) ? value : null, currency };
}

function Metric({ icon: Icon, label, value, unit, tone, detail, children }: {
  icon: LucideIcon; label: string; value: React.ReactNode; unit?: string; tone: string; detail: string; children?: React.ReactNode;
}) {
  return <section className="metric">
    <div className="metric-label"><span className={`icon-tile ${tone}`}><Icon size={17} /></span><h2>{label}</h2></div>
    <div className="metric-number">{value}{unit && <span>{unit}</span>}</div>
    <p>{detail}</p>{children}
  </section>;
}

function Sources() {
  const { t } = useLanguage();
  return <section className="dashboard-section" aria-labelledby="source-title">
    <div className="section-heading"><h2 id="source-title">{t("数据来源与口径")}</h2></div>
    <div className="panel source-matrix">
      <article><span className="icon-tile blue"><Clock3 size={18} /></span><div>
        <h3>{t("更新频率")}</h3>
        <p>{t("通常每分钟检查一次仓位，每 4 分钟检查一次交易历史，每 2 分钟检查一次 X 动态。来源或缓存可能延迟，请以各账户的更新时间为准。")}</p>
        <p>{t("读取失败时会标明快照已过期或数据暂不可用。未公开或缺失的数据不代表空仓。")}</p>
      </div></article>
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
        <p>{t("推算仓位依据公开成交和仓位历史还原。两次快照之间的交易可能遗漏，估算盈亏可能与实际结算不同。")}</p>
        <div className="source-links"><OriginLink href={originPage}>qwer22 · {t("参考来源")}</OriginLink></div>
      </div><Status tone="blue" text={t("公开页面数据")} /></article>
      <article><span className="icon-tile rose"><Activity size={18} /></span><div>
        <h3>{t("公开动态")}</h3><p>{t("按时间对照实盘交易员的公开发言和仓位变化。公开频道收录熬鹰和 btc星辰的 X 原帖，以及熬鹰发言和禁言群消息。")}</p>
        <div className="source-links"><OriginLink href={xProfile}>{t("熬鹰 X 主页")}</OriginLink><OriginLink href={starChannel.source}>{t("btc星辰 X 主页")}</OriginLink></div>
      </div><Status tone="blue" text={t("原帖索引")} /></article>
      <article><span className="icon-tile violet"><ShieldCheck size={18} /></span><div>
        <h3>{t("风险提示与官方入口")}</h3>
        <p>{t("本站仅整理公开信息，不构成投资建议。历史表现不代表未来收益。")}</p>
        <div className="source-links">
          <OriginLink href={officialX}>{t("官方 X")} · @y_jianking</OriginLink>
          {tgChannelUrl && <OriginLink href={tgChannelUrl} onClick={() => trackEvent({ event: "tg_subscribe_click", location: "sources" })}>{t("官方 Telegram 频道")}</OriginLink>}
          <OriginLink href={developerTelegram}>{t("联系开发者")} · @linyi017</OriginLink>
        </div>
      </div></article>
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

const historyTabs = [
  { key: "closed", label: "平仓记录" },
  { key: "trades", label: "最近交易" },
  { key: "changes", label: "仓位变动" },
] as const;

function DashboardSeo({ view, profile, channel }: { view: View; profile: Profile; channel?: Channel }) {
  const { title, description, canonical } = dashboardMetadata(view, profile, channel);
  const noindex = view === "history" && !hasHistory(profile);
  const website = { "@type": "WebSite", "@id": siteUrl + "/#website", url: siteUrl + "/", name: siteName, alternateName: siteNameEn };
  const webpage = { "@type": view === "sources" ? "AboutPage" : "CollectionPage", url: canonical, name: title, description,
    inLanguage: "zh-CN", isPartOf: { "@id": website["@id"] }, ...(channel ? { isBasedOn: channel.source } : {}) };
  return <>{noindex && <meta name="robots" content="noindex, follow" />}
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({ "@context": "https://schema.org", "@graph": [website, webpage] }).replace(/</g, "\\u003c") }} /></>;
}

function overviewLoader(account: string, onStats?: (stats: TraderStats) => void) {
  type Overview = { current: Reading; changes: Packet<ChangesPage>; stats?: TraderStats };
  const url = `/api/positions?account=${account}&feed=overview`;
  const initialUrl = onStats ? url + "&stats=1" : url;
  let pending: Promise<Overview> | undefined;
  let owner: AbortSignal;
  function read(signal: AbortSignal) {
    if (!pending || owner.aborted) {
      owner = signal;
      pending = fetchFeed<Overview>(onStats ? initialUrl : url, signal)
        .then(data => {
          if (onStats && data.stats && !signal.aborted) {
            onStats(data.stats);
            onStats = undefined;
          }
          return data;
        })
        .finally(() => { if (owner === signal) pending = undefined; });
    }
    return pending;
  }
  return { initialUrl, current: async (signal: AbortSignal) => (await read(signal)).current,
    changes: async (signal: AbortSignal) => (await read(signal)).changes };
}

export default function Dashboard({ view, initialProfile, channel, position, initialChanges, activity, consensus, trader, stats }: {
  trader?: Topic; stats?: TraderStats;
  view: View; initialProfile: Profile; channel?: Channel; position?: Reading; initialChanges?: Packet<ChangesPage>; activity?: ActivityReading; consensus?: Packet<Consensus>;
}) {
  const { t, language } = useLanguage();
  const params = useSearchParams();
  const router = useRouter();
  const [updatingTopic, refreshTopic] = useTransition();
  const topic = trader && topicText(trader, t, language === "en");
  const symbols = params.getAll("symbol");
  const initialQuery = symbols.length === 1 && positionSymbol.test(symbols[0]) ? symbols[0] : "";
  const history = view === "history";
  const isPosition = view === "overview" || history;
  const summary = useFeed<Consensus>(isPosition ? "/api/consensus" : null, 60_000, undefined, consensus);
  const accounts = summary.reading?.state === "fresh" ? summary.reading.snapshot?.current.accounts : undefined;
  const home = view === "overview" && !trader;
  const auto = home && !position && !params.has("account") && !initialQuery;
  // Choose once for the static home shell. Polling must not move the user to another account.
  const [landing, setLanding] = useState<Profile>();
  if (auto && summary.reading && !landing) setLanding(accounts ? preferredProfile(accounts) : initialProfile);
  if (!auto && landing) setLanding(undefined);
  const choosing = auto && !landing;
  const selected = auto && landing ? landing : initialProfile;
  const pageProfile = home ? defaultProfile : selected;
  const [showAll,setShowAll] = useState(false);
  useEffect(() => {
    if (showAll || !matchMedia("(max-width:635px)").matches) return;
    const frame = requestAnimationFrame(() => {
      const active = document.querySelector<HTMLElement>('.profiles [aria-current="page"]');
      const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
      const options = { inline: "center", block: "nearest", container: "nearest", behavior } as const;
      active?.scrollIntoView(options);
    });
    return () => cancelAnimationFrame(frame);
  }, [selected.key, showAll, view]);
  const [query, setQuery] = useState(initialQuery);
  const [direction, setDirection] = useState("all");
  const [days, setDays] = useState(30);
  const [limit, setLimit] = useState(15);
  const scope = view + "/" + selected.key + "/" + initialQuery;
  const [filterScope, setFilterScope] = useState(scope);
  if (filterScope !== scope) {
    setFilterScope(scope);
    setQuery(initialQuery);
    setDirection("all");
    setDays(30);
    setLimit(15);
  }
  const tabs = params.getAll("tab");
  const requestedTab = tabs.length === 1 ? tabs[0] : undefined;
  const tab = history ? historyTab(selected, requestedTab) : undefined;
  const details = tab === "trades" || tab === "changes";
  const url = isPosition && !details ? `/api/positions?account=${selected.key}&feed=${history ? "history" : "current"}` : null;
  // The bell and both event views share the same account snapshot and one archive read.
  const [loadedStats, setLoadedStats] = useState<TraderStats>();
  const initialLoad = view === "overview" && !position;
  const loadStats = initialLoad && !!trader;
  const overview = useMemo(() => view === "overview" || details ? overviewLoader(selected.key, loadStats ? setLoadedStats : undefined) :
    undefined, [view, details, selected.key, loadStats]);
  const { reading: positions, busy, refreshing, load, pagingError } = useFeed<Snapshot>(url, history ? 120_000 : 60_000, mergeHistory,
    position, overview?.current);
  const reading = choosing ? null : positions;
  const changes = useFeed<ChangesPage>(overview ? `/api/positions?account=${selected.key}&feed=changes` : null, 120_000,
    mergeChanges, initialChanges, overview?.changes);
  const snapshot = reading?.snapshot ?? null;
  const events = changes.reading?.snapshot;
  const trades = tab === "trades";
  const activeState = trades && events?.tradesStale ? "stale" : details ? changes.reading?.state : reading?.state;
  const updatedAt = trades ? events?.trades?.[0]?.at : details ? events?.checkedAt : snapshot?.updatedAt;
  const source = trades ? selected.platform === "OKX" ? "OKX 公开接口" : "币安最新交易记录" :
    details && events ? events.source ?? "公开仓位与交易信号" : snapshot?.source;
  const rows = snapshot?.positions ?? [];
  const performance = snapshot?.performance;
  const closed30d = snapshot?.closed30d;
  const officialWins = performance?.winOrders;
  const binanceHistory = usesBinanceHistory(selected);
  const reconstructed = snapshot?.source === binanceReplaySource;
  const replay = snapshot?.replay;
  const truncated = reconstructed && (!replay?.completeOrders || !replay.completePeriods);
  const noEstimate = reconstructed && !rows.length;
  const settled = !history && !rows.length && reading?.state === "fresh" && snapshot?.lastSettlement;
  const activeCount = !history && reading?.state === "fresh" && snapshot && (!noEstimate || settled) ? rows.length : null;
  const coverage = positionCoverage(rows);
  const sizeSummary = language === "en"
    ? `${coverage.verified} verified · ${coverage.estimated} estimated · ${coverage.unknown} unknown`
    : `可核 ${coverage.verified} · 暂估 ${coverage.estimated} · 待核 ${coverage.unknown}`;
  const detected = snapshot?.source === "监测平仓记录";
  const archivedHistory = history && Boolean(snapshot?.storage);
  const unsupported = reading?.state === "unsupported";
  const hiddenCurrent = !history && unsupported && selected.source === "binance";

  useEffect(() => {
    // Discard the retired account shortcuts without touching per-account unread markers.
    try {
      localStorage.removeItem("pw.watch.stars");
      localStorage.removeItem("pw.watch.last");
    } catch {}
    function openLegacyLink() {
      if (trader && !initialQuery) {
        let asset;
        try { asset = decodeURIComponent(window.location.hash.slice(1)); } catch { return; }
        if (/^[A-Z0-9_\p{Script=Han}-]{1,48}$/u.test(asset)) {
          setQuery(asset);
          return;
        }
      }
      if (view === "overview" && window.location.hash === "#changes") {
        window.location.replace(traderHref(selected.key, "changes", initialQuery) + "#changes");
        return;
      }
      if (window.location.hash === "#my-follows") {
        window.location.replace(myFollowsPath);
        return;
      }
      const [section, subject] = window.location.hash.slice(1).split("/");
      const item = dashboardNav.find(entry => entry.key === section);
      const legacyView = section === "sources" ? section : item && !("href" in item) ? item.key : null;
      if (!legacyView) return;
      const destination = section === "activity" && subject === "position" ? pageHref("overview", defaultProfile.key) :
        pageHref(legacyView, selected.key, channels.find(item => item.key === subject)?.key);
      window.location.replace(destination);
    }
    openLegacyLink();
    window.addEventListener("hashchange", openLegacyLink);
    return () => window.removeEventListener("hashchange", openLegacyLink);
  }, [selected.key, view, initialQuery, trader]);

  const signalHistory = history && selected.key === "aoying-binance";
  const periods = binanceHistory ? [7, 30, 90, 0] : !archivedHistory && (detected || signalHistory) ? [7, 30] : [7, 30, 90];
  const period = periods.includes(days) ? days : 30;
  const daysAgo = period === 0 ? 0 : Date.now() - period * 86_400_000;
  const term = query.trim().toUpperCase();
  const matches = (row: Pick<Position, "instrument" | "side">) => (direction === "all" || row.side === direction) &&
    (initialQuery && query === initialQuery ? row.instrument === term : row.instrument.includes(term));
  const filtered = rows.filter(row => (!history || (row.closedAt ?? 0) >= daysAgo) && matches(row))
    .sort((a, b) => (history ? b.closedAt ?? 0 : b.openedAt ?? b.firstIncreaseAt ?? 0) - (history ? a.closedAt ?? 0 : a.openedAt ?? a.firstIncreaseAt ?? 0));
  const available = (field: "margin" | "pnl") => truncated ? [] : reconstructed
    ? rows.filter(r => r[field] !== null) : rows;
  const subtotal = (n: number) => language === "en"
    ? `Estimated subtotal · ${n}/${rows.length} positions` : `估算小计 · 覆盖 ${n}/${rows.length} 笔`;
  const margin = sumOf(available("margin"), "margin");
  const share = rows.every(row => row.margin !== null && row.margin > 0)
    ? marginShare(margin.value, margin.currency, snapshot?.account) : null;
  const estimatedMargin = rows.some(row => row.marginEstimated) || snapshot?.estimated;
  const assumedLeverage = rows.some(row => row.estimatedLeverage);
  const proxyValuation = rows.some(row => row.sizeRange || row.entryEvidence === "average");
  const pnl = sumOf(available("pnl"), "pnl");
  const returnLabel = performance?.days === 0 ? t("累计收益率") : language === "en" ? `${performance?.days}-day return` : `${performance?.days} 天收益率`;
  const empty = settled ? "最近一轮已全平，未见后续开仓" : hiddenCurrent ? "当前持仓未公开" : !snapshot ? (unsupported ? "原始来源未提供结构化记录" : reading ? "暂时无法读取此账户" : "正在读取仓位") :
    rows.length === 0 ? (history ? snapshot.nextCursor ? "当前页暂无平仓记录" : "暂无公开平仓记录" : truncated ? "历史覆盖不足，无法判断当前持仓" : reconstructed ? "暂无可推算仓位" : reading?.state === "stale" ? "上次快照为空仓" : (snapshot.source === "OKX 公开接口" || snapshot.source === "币安公开组合" ? "当前无公开带单仓位" : "当前空仓")) : "没有符合条件的记录";
  const more = history ? snapshot?.nextCursor : undefined;
  const moreVisible = filtered.length > limit;

  const hero = view !== "activity" && <DashboardHero
    title={trader && !history ? `${positionLabel(trader.name, t)} · ${t(selected.platform)}` : view === "sources" ? t("数据来源") : history ? `${t(selected.name)} · ${t(selected.platform)} · ${t("交易历史")}` :
      t(siteName)}
    description={topic && !history ? <>{topic.description} <a className="text-link" href="#trader-profile">{t("交易员介绍")} ↓</a></> : home ? <>
      {t("查询币安和 OKX 交易员的公开持仓、加减仓变化与平仓记录。")}
      <Link prefetch={false} className="text-link hero-trader" href={traderHref(defaultProfile.key)}>{positionLabel(defaultProfile.name, t)}</Link>
    </> : t(view === "sources" ? "公开数据的来源、更新时间与统计口径。" : history ?
      "按合约和方向核对交易时间、仓位变化与平仓结果。" : "持仓方向、浮动盈亏与平仓历史，一处查看。")}>
    {isPosition && <SubscribeLink targetId={traderSlug(selected)} />}
  </DashboardHero>;

  return <DashboardLayout view={view} account={selected.key} visitFeed={overview && !choosing ? changes : undefined} actions={isPosition && (
    history && unsupported ? <span role="status"><Status {...statusOf(activeState)} /></span> :
    <Refresh status={statusOf(activeState)} busy={updatingTopic || refreshing || changes.refreshing || summary.refreshing} onClick={() => {
      if (trader) {
        refreshTopic(() => router.refresh());
        return;
      }
      if (!details) void load();
      if (overview) void changes.load();
      void summary.load();
    }} />
  )}>
    <title>{topic ? topic.title + " | " + t(siteName) : pageTitle(view, pageProfile, channel, t)}</title>
    {initialLoad && <>
      <link rel="preload" as="fetch" crossOrigin="anonymous" href={overview?.initialUrl} />
      <link rel="preload" as="fetch" crossOrigin="anonymous" href="/api/consensus" />
      <noscript><meta httpEquiv="refresh" content={`0;url=${trader ? traderHref(selected.key) : "/"}${params.size ? "&" : "?"}render=1`} /></noscript>
    </>}
    {!topic && <DashboardSeo view={view} profile={pageProfile} channel={channel} />}
    {view === "overview" ? <div className="overview-intro">{hero}
      {summary.reading?.snapshot ?
        <ConsensusCard defaultOpen={!!trader} data={summary.reading.snapshot} refreshFailed={summary.reading.refreshFailed} /> :
        <section className="consensus" id="position-consensus" role="status">
          <h2>{t("多空共识汇总")}</h2><p>{t(summary.reading ? "数据暂不可用" : "正在读取")}</p>
        </section>}
    </div> : hero}
    {view === "sources" ? <Sources /> : view === "activity" ? <ActivityView key={channel?.key ?? selected.key} channel={channel} profile={selected} initial={activity} /> : <>
      <section className="profile-section" aria-labelledby="profile-title">
        <div className="section-heading compact profile-heading">
          <h2 id="profile-title">{t("关注账户")}</h2>
          <button className="mobile-toggle" type="button" aria-label={language==="en"?"All accounts":undefined} aria-expanded={showAll} aria-controls="accounts" onClick={()=>setShowAll(!showAll)}>
            {showAll?(language==="en"?"Collapse":"收起"):(language==="en"?"All":"全部账户")+" ("+profiles.length+")"}<ChevronDown size={15}/>
          </button>
          {trader && <a className="mobile-toggle" href="#trader-profile">{language === "en" ? "Profile" : "交易员介绍"} ↓</a>}
          <Link href="/request-trader" className="profile-request-link">
            <Plus size={15} aria-hidden="true" />{language==="en"?"Request trader":t("申请追踪交易员")}
          </Link>
        </div>
        <div className="profiles" id="accounts" data-all={showAll} role="group" aria-label={t("关注账户")}>
          {profiles.map(profile => {
            const account = accounts?.find(item => item.key === profile.key);
            const current = !history && profile.key === selected.key && reading;
            const count = current ? activeCount : account?.openCount;
            const estimated = (current ? reconstructed : account?.source === binanceReplaySource) && !!count;
            const en = language === "en";
            return <Link prefetch={false} key={profile.key} href={traderHref(profile.key, tab)} scroll={false} onNavigate={() => {
              if (profile.key !== selected.key) trackEvent({ event: "switch_trader", trader: traderSlug(profile),
                exchange: profile.platform === "OKX" ? "okx" : "binance" });
            }} className="profile" aria-current={profile.key === selected.key ? "page" : undefined}>
              <span className={`profile-avatar ${profile.color}`} aria-hidden="true">{language === "en" ? t(profile.name).slice(0, 1) : profile.mark}</span>
              <span className="profile-info"><strong>{t(profile.name)}</strong><small>{t(profile.platform)}
                <span className="profile-status" data-open={!!count} title={estimated ? t("推算仓位") : undefined}>
                  {count == null ? "—" : count ? `${estimated ? "≈" : ""}${count} ${en ? "open" : "仓"}` : en ? "Flat" : "空仓"}
                </span>
                {profile.key === selected.key && <Check size={15} className="profile-check" aria-hidden="true" />}
              </small></span>
            </Link>;
          })}
        </div>
      </section>

      {!history && <div className={`metrics${performance || binanceHistory ? " with-performance" : ""}${performance && binanceHistory ? " with-win-rate" : ""}`}>
        <Metric icon={Layers} label={t(reconstructed ? "推算仓位" : "当前公开仓位")} value={snapshot && !noEstimate ? marketValue(rows.length) : "—"}
          unit={snapshot && !noEstimate && language === "zh-CN" ? "笔" : undefined} tone="violet"
          detail={reconstructed && rows.length ? sizeSummary : t(reconstructed ? binanceReplaySource : "合约仓位")} />
        <Metric icon={Wallet} label={t(reconstructed && margin.value !== null ? "持仓保证金估算" : "持仓保证金")} value={marketValue(margin.value, money)} unit={margin.currency} tone="blue"
          detail={reconstructed && rows.length && !truncated && coverage.withMargin < rows.length
            ? margin.value !== null ? subtotal(coverage.withMargin) : t("缺少数量、杠杆或标记价")
            : share !== null ? `${t("占合约账户权益")} ${estimatedMargin || snapshot?.source !== "币安公开组合" ? "≈" : ""}${sharePercent.format(share)}` +
              (share > 1 ? " · " + t("全仓、未实现浮亏或估算差异可能使占比超过 100%。") : "")
            : estimatedMargin ? t("按标记价和杠杆估算") : t("同币种公开仓位合计")} />
        <Metric icon={CircleDollarSign} label={t("未实现盈亏")} value={marketValue(pnl.value, money, true)} unit={pnl.currency} tone="mint" detail={reconstructed && rows.length && !truncated && coverage.withPnl < rows.length
            ? pnl.value !== null ? subtotal(coverage.withPnl) : t("缺少数量、持仓成本或标记价")
            : proxyValuation ? t("含区间或累计均价暂估") : snapshot?.estimated ? t("按标记价格估算") : t("同币种公开仓位合计")}>
          {snapshot && pnl.value !== null && coverage.withPnl === rows.length && <ReportButton context={{ location: "account_positions", trader: traderSlug(selected) }}
            report={{ account: `${t(selected.name)} · ${t(selected.platform)}`, title: t("账户持仓战报"),
            label: t(snapshot.estimated ? "浮盈估算" : "未实现盈亏"), value: `${valueText(pnl.value, money, true)} ${pnl.currency}`, detail: t(proxyValuation ? "含区间或累计均价暂估" : reconstructed ? "按标记价格估算" : "同币种公开仓位合计"),
            source: [t(snapshot.source), reading?.state === "stale" && t("上次快照")].filter(Boolean).join(" · "), at: snapshot.updatedAt,
            href: pageHref("overview", selected.key), timeLabel: t("快照时间"), tone: pnl.value > 0 ? "gain" : pnl.value < 0 ? "loss" : undefined }} />}
        </Metric>
        {binanceHistory && <Metric icon={History} label={t("近 30 天平仓胜率")}
          value={closed30d?.total ? sharePercent.format(closed30d.wins / closed30d.total) : "—"} tone="blue"
          detail={!closed30d ? t(reading ? "完整平仓数据暂缺" : "正在读取") : closed30d.total ? (language === "en"
            ? `${closed30d.wins} profitable / ${closed30d.total} fully closed`
            : `盈利 ${closed30d.wins} 笔 / 完整平仓 ${closed30d.total} 笔`) : t("近 30 天无完整平仓")}>
          {closed30d && <p>{t("统计截至")} {timeText(closed30d.updatedAt, language)}</p>}
          {officialWins && officialWins.total > 0 && <p>{t("币安公布胜率")} {sharePercent.format(officialWins.wins / officialWins.total)} ({officialWins.wins}/{officialWins.total})</p>}
        </Metric>}
        {performance && <Metric icon={TrendingUp} label={returnLabel} value={percent.format(performance.rate)} tone="rose" detail={`${t(performance.state === "stale" ? "上次快照" : "收益更新")} ${timeText(performance.updatedAt, language)}`}>
          <ReportButton context={{ location: "account_performance", trader: traderSlug(selected) }}
            report={{ account: `${t(selected.name)} · ${t(selected.platform)}`, title: t("账户收益战报"), label: returnLabel, value: percent.format(performance.rate),
            detail: t(performance.state === "stale" ? "上次快照" : "收益更新"), source: t(performance.source ?? "公开收益快照"), at: performance.updatedAt, timeLabel: t("收益更新"), href: pageHref("overview", selected.key),
            tone: performance.rate > 0 ? "gain" : performance.rate < 0 ? "loss" : undefined }} />
        </Metric>}
      </div>}

      <div className="workspace">
        <section className="panel positions-panel" id={tab === "changes" ? "changes" : undefined}
          aria-labelledby={history ? "active-history-tab" : "positions-title"} data-account={selected.key} data-feed-state={activeState}>
          {tab && <nav id="positions-title" className="history-tabs" aria-label={t("交易历史")}>
            {historyTabs.map(item => {
              if (item.key === "closed" && !hasHistory(selected)) return null;
              const active = tab === item.key;
              const href = (trader ? traderHref : historyHref)(selected.key, item.key, initialQuery);
              return <Link key={item.key} href={href} prefetch={false} scroll={false}
                id={active ? "active-history-tab" : undefined} aria-current={active ? "location" : undefined}
                onNavigate={event => {
                  if (trader) return;
                  event.preventDefault();
                  if (!active) window.history.pushState(null, "", href);
                }}>{t(item.label)}</Link>;
            })}
          </nav>}
          {!details && <div className="panel-heading"><div>{!history && <h2 id="positions-title">{t("当前仓位")}</h2>}
            <p>{t(selected.name)} · {t(selected.platform)} · {signalHistory ? t(archivedHistory ? "公开平仓信号" : "平仓信号 · 来源保留近 7 天") : detected ? t("平仓监测记录") : t("永续合约")}</p></div>
            {snapshot && !noEstimate && <span className="count">{filtered.length} {language === "en" && filtered.length === 1 ? "position" : t("笔")}</span>}</div>}
          {reconstructed && !!rows.length && <p className="stale-note">
            {t("币安未公开当前持仓。净增暂估按期初零仓计算，首笔可见增仓可能晚于实际开仓。")}
            {assumedLeverage && <> {t("带 ≈ 的杠杆采用该账户常用倍数，保证金和资金占比会随本轮数据更新。")}</>}
            {proxyValuation && <> {t("标注区间的仓位按中值估算。累计均价可能偏离剩余持仓成本。")}</>}
          </p>}
          {truncated && !noEstimate && <p className="stale-note">{t("历史覆盖不足，仅展示可推算的部分仓位。")}</p>}
          {!!replay?.pending && <p className="stale-note">{t("部分减仓仍待仓位历史确认，暂不显示剩余数量。")}</p>}
          {!!replay?.missingPrices && <p className="stale-note">{t("部分标记价暂缺，相关盈亏暂不可用。")}</p>}
          {!unsupported && <div className="filters">
            {tab === "closed" && <div className="segments" role="group" aria-label={t("平仓时间范围")}>{periods.map(day =>
              <button type="button" key={day} aria-pressed={period === day} onClick={() => { setDays(day); setLimit(15); }}>{day ? `${day} ${t("天")}` : t("全部")}</button>
            )}</div>}
            <label className="search"><Search size={17} /><input value={query} onChange={event => { setQuery(event.target.value); setLimit(15); }} placeholder={t("搜索合约")} aria-label={t("搜索合约")} /></label>
            <Select variant="filter" value={direction} onChange={event => { setDirection(event.target.value); setLimit(15); }} aria-label={t("仓位方向")}>
              <option value="all">{t("全部方向")}</option><option value="long">{t("做多")}</option><option value="short">{t("做空")}</option>
            </Select>
          </div>}
          {details ? <PositionChanges profile={selected} tab={tab} matches={matches} feed={changes} /> :
          snapshot && filtered.length > 0 ? <PositionsTable key={view + selected.key} rows={filtered.slice(0, limit)} history={history} snapshot={snapshot} profile={selected}
            marginExplained={share !== null && share > 1} canFollow={reading?.state==="fresh"} stale={reading?.state === "stale"} /> :
            !reading ? <div className="list-skeleton" role="status">{t(empty)}</div> :
            <div className="empty" role="status"><span className="empty-icon" aria-hidden="true"><Layers size={24} strokeWidth={1.6} /></span><h3>{t(empty)}</h3>
              {settled && <p>{settled.instrument} · {t(settled.side === "short" ? "做空" : "做多")} · {timeText(settled.at, language)}</p>}
              {activeCount === 0 && tgChannelUrl && <p className="empty-channel">
                {language === "en" ? `${t(selected.name)} is flat. Get the next opening alert.` : `${t(selected.name)} 当前空仓，下次开仓第一时间通知我`}
                <OriginLink className="text-link" href={tgChannelUrl}
                  onClick={() => trackEvent({ event: "tg_subscribe_click", location: "empty_position", trader: traderSlug(selected) })}>
                  {language === "en" ? "Subscribe on TG →" : "订阅 TG 频道 →"}
                </OriginLink>
              </p>}
              {!hiddenCurrent && !settled && activeCount !== 0 && <p>{snapshot && rows.length ? t("可以更换搜索词、方向或时间范围。") : unsupported ? t("可从来源页面查看该账户。") : !snapshot && reading ? t("可以重试或打开来源页面。") : ""}</p>}
              {unsupported ? !hiddenCurrent && <OriginLink href={selected.url} className="button">{t("查看平台账户")}</OriginLink> : !snapshot && reading &&
                <button className="button" type="button" onClick={() => void load()} disabled={busy}>{t("重试")}</button>}
            </div>}
          {(moreVisible || more) && <div className="panel-bottom"><button type="button" className="button" disabled={busy} onClick={() => {
            if (moreVisible) setLimit(limit + 15);
            else if (more) { setLimit(limit + 15); void load(more); }
          }}>{moreVisible ? t("加载更多") : t("加载更早记录")}</button></div>}
          {pagingError && <div className="stale-note" role="status">{t("更早记录暂不可用，已保留当前结果。")}</div>}
          {reading?.state === "stale" && <div className="stale-note" role="status">{t("来源同步有延迟，当前显示上次读取的快照。")}</div>}
          {!history && <div className="panel-bottom history-links">
            {!hiddenCurrent && hasHistory(selected) && <Link className="history-link" prefetch={false} href={historyHref(selected.key, "changes")}>
              <History size={16} aria-hidden="true" />{t("查看仓位变动")}
            </Link>}
            {(trader || hiddenCurrent) && <Link className="history-link" prefetch={false} href={pageHref("history", selected.key)}>
              {t("查看完整交易历史")} →
            </Link>}
          </div>}
        </section>

        <aside className="companion" aria-label={t("同步信息和公开动态")}>
          <section className="panel companion-card">
            <div className="companion-heading"><span className="icon-tile violet"><Database size={17} /></span><h2>{t("同步信息")}</h2></div>
            <dl><div><dt>{t("数据渠道")}</dt><dd>{t(source ?? (unsupported ? "原页查看" : "等待数据"))}</dd></div>
              <div><dt>{t(trades ? "最近交易时间" : "最后成功读取")}</dt>
                <dd><time dateTime={typeof updatedAt === "number" ? new Date(updatedAt).toISOString() : updatedAt}>{timeText(updatedAt ?? null, language)}</time></dd></div>
              {!unsupported && <div><dt>{t("刷新频率")}</dt><dd>{t(history ? "约 2 分钟" : "约 60 秒")}</dd></div>}
            </dl>
            <div className="source-links">
              <Link prefetch={false} href={topic ? "#trader-profile" : traderHref(selected.key) + "#trader-profile"}>{t("交易员介绍")}</Link>
              <OriginLink href={selected.url}>{t("查看平台账户")}</OriginLink>
            </div>
          </section>
          <section className="panel companion-card activity-card">
            <div className="companion-heading"><span className="icon-tile blue"><Activity size={17} /></span><h2>{t("公开动态")}</h2></div>
            {[xChannel, starChannel].map(post => <Link key={post.key} prefetch={false} className="post-link" href={pageHref("activity", selected.key, post.key)}>
              <span><strong>@{post.handle}</strong><small>{t(post.name)}</small></span><span className="x-mark" aria-hidden="true">X</span>
            </Link>)}
          </section>
          <ExchangeReferrals trader={traderSlug(selected)} />
        </aside>
      </div>
    </>}
    {trader && <TopicDetails topic={trader} stats={stats ?? loadedStats ?? (reading ? null : undefined)} />}
    {(view === "overview" || trader) && <TopicLinks />}
  </DashboardLayout>;
}
