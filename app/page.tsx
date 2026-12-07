"use client";

import { useEffect, useState } from "react";
import {
  Activity, Check, ChevronDown, CircleDollarSign, Clock3, Database, History,
  Layers, LayoutGrid, RefreshCw, Search, Sparkles, TrendingUp, Wallet, type LucideIcon,
} from "lucide-react";
import { channels, okxDocs, originPage, profiles, xProfile, type Channel, type Profile } from "../lib/catalog";
import type { ActivitySnapshot, Feed, Position, Snapshot } from "../lib/model";
import { useFeed } from "../lib/use-feed";

const nav = [
  { key: "overview", label: "仓位概览", icon: LayoutGrid },
  { key: "history", label: "历史记录", icon: History },
  { key: "activity", label: "公开动态", icon: Activity },
  { key: "sources", label: "数据来源", icon: Database },
] as const;
type View = typeof nav[number]["key"];

const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 });
const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2, signDisplay: "exceptZero" });
const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

function valueText(value: number | null, format = number, signed = false) {
  if (value === null) return "—";
  return `${signed && value > 0 ? "+" : ""}${format.format(Object.is(value, -0) ? 0 : value)}`;
}

function timeText(value: number | string | null) {
  if (value === null) return "—";
  const time = new Date(value);
  return Number.isFinite(time.getTime()) ? clock.format(time) : "—";
}

function sumOf(rows: Position[], key: "pnl" | "margin") {
  const currency = rows[0]?.currency;
  if (rows.length === 0 || !currency || rows.some((row) => row.currency !== currency || row[key] === null)) {
    return { value: null, currency: "" };
  }
  const value = rows.reduce((total, row) => total + (row[key] ?? 0), 0);
  return { value: Number.isFinite(value) ? value : null, currency };
}

function statusOf(state?: string) {
  if (state === "fresh") return { tone: "green", text: "已同步" };
  if (state === "stale") return { tone: "amber", text: "上次快照" };
  if (state === "unavailable") return { tone: "amber", text: "数据暂不可用" };
  if (state === "unsupported") return { tone: "neutral", text: "原页查看" };
  return { tone: "blue", text: "正在读取" };
}

function Status({ tone, text }: { tone: string; text: string }) {
  return <span className={`status ${tone}`}><span className="status-dot" />{text}</span>;
}

function Refresh({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  return <button type="button" className="button refresh" onClick={onClick} disabled={busy} aria-label="手动刷新">
    <RefreshCw size={16} className={busy ? "spin" : undefined} />刷新
  </button>;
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

function PositionsTable({ rows, history, detected, estimated }: { rows: Position[]; history: boolean; detected: boolean; estimated?: boolean }) {
  const priceLabel = detected ? "平仓前标记价" : history ? "平仓均价" : "标记价格";
  const pnlLabel = detected ? "平仓前浮盈" : history ? "已实现盈亏" : estimated ? "浮盈估算" : "未实现盈亏";
  return <div className="table-scroll" tabIndex={0} role="region" aria-label={history ? "历史仓位表" : "当前仓位表"}>
    <table>
      <thead><tr>
        <th scope="col">合约</th><th scope="col">方向</th><th scope="col">数量</th><th scope="col">开仓均价</th>
        <th scope="col">{priceLabel}</th><th scope="col">{pnlLabel}</th>
        <th scope="col">{detected ? "平仓检测时间" : history ? "平仓时间" : "开仓时间"}</th>
      </tr></thead>
      <tbody>{rows.map((row) => {
        const coin = row.instrument.replace(/-?(USDT|USDC)(-SWAP)?$/, "");
        const profit = row.pnl === null ? "" : row.pnl > 0 ? "positive" : row.pnl < 0 ? "negative" : "";
        return <tr key={row.id}>
          <th scope="row"><span className="instrument"><span className="coin" aria-hidden="true">{coin.slice(0, 2)}</span>
            <span><strong>{coin}</strong><small>{row.instrument}</small></span></span></th>
          <td><span className={`direction ${row.side ?? ""}`}>{row.side === "long" ? "做多" : row.side === "short" ? "做空" : "—"}</span>
            {row.leverage !== null && <small className="cell-meta">{valueText(row.leverage)}×</small>}</td>
          <td>{valueText(row.quantity)}{row.quantity !== null && row.unit ? ` ${row.unit}` : ""}</td><td>{valueText(row.entry)}</td><td>{valueText(row.price)}</td>
          <td><span className={profit}>{valueText(row.pnl, money, true)}{row.pnl !== null && row.currency ? ` ${row.currency}` : ""}</span>
            {row.roi !== null && <small className={`cell-meta ${profit}`}>{percent.format(row.roi)}</small>}</td>
          <td className="time-cell">{timeText(history ? row.closedAt : row.openedAt)}</td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

function OriginLink({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" className={className}>{children}</a>;
}

function Sources() {
  return <section className="source-view" aria-labelledby="source-title">
    <div className="section-heading"><h2 id="source-title">数据来源</h2></div>
    <div className="panel source-matrix">
      <article><span className="icon-tile violet"><Database size={18} /></span><div>
        <h3>OKX 公开带单接口</h3><p>用于补充交易所公开持仓与已结算平仓记录。每次读取均显示实际返回数据的来源。</p>
        <div className="source-links"><OriginLink href={okxDocs}>接口文档</OriginLink></div>
      </div><Status tone="blue" text="交易所直连" /></article>
      <article><span className="icon-tile blue"><Layers size={18} /></span><div>
        <h3>qwer22 仓位与收益</h3><p>读取原页面公开请求里的仓位快照、收益和历史监测。历史监测按平仓检测时间显示，保留当时记录的标记价与浮盈。</p>
        <div className="source-links"><OriginLink href={originPage}>查看原站</OriginLink></div>
      </div><Status tone="blue" text="公开页面数据" /></article>
      <article><span className="icon-tile rose"><Activity size={18} /></span><div>
        <h3>公开动态与信号</h3><p>动态保留作者、时间和短摘录，长文及图片可打开原页查看。交易员信号来自原站公开栏目。</p>
        <div className="source-links"><OriginLink href={xProfile}>熬鹰 X 主页</OriginLink><OriginLink href={`${originPage}#trader-signals`}>原站信号</OriginLink></div>
      </div><Status tone="blue" text="原帖索引" /></article>
    </div>
  </section>;
}

function mergeActivity(previous: ActivitySnapshot, page: ActivitySnapshot): ActivitySnapshot {
  const items = new Map(previous.items.map(item => [item.id, item]));
  for (const item of page.items) items.set(item.id, item);
  return { ...page, items: [...items.values()] };
}

function ActivityView({ channel }: { channel: Channel }) {
  const { reading, busy, load, pagingError } = useFeed<ActivitySnapshot>(`/api/activity?channel=${channel.key}`, 120_000, mergeActivity);
  const snapshot = reading?.snapshot;
  return <section className="source-view" aria-labelledby="activity-title">
    <div className="section-heading"><h2 id="activity-title">公开动态</h2></div>
    <nav className="activity-channels" aria-label="动态频道">
      {channels.map(item => <a href={`#activity/${item.key}`} aria-current={channel.key === item.key ? "page" : undefined} key={item.key}>{item.name}</a>)}
    </nav>
    <section className="panel activity-panel" aria-label={channel.name}>
      <div className="panel-heading"><div><h2>{channel.name}</h2><p>{snapshot ? `来源同步 ${timeText(snapshot.updatedAt)}` : "公开页面数据"}</p></div>
        <div className="top-actions"><Status {...statusOf(reading?.state)} /><Refresh busy={busy} onClick={() => void load()} /></div></div>
      {snapshot?.items.length ? <ul className="activity-list">{snapshot.items.map((item) =>
        <li key={item.id}><div className="activity-byline"><strong>{item.author}</strong><time dateTime={new Date(item.postedAt).toISOString()}>{timeText(item.postedAt)}</time></div>
          {item.preview && <p>{item.preview}</p>}
          <OriginLink className="text-link" href={item.url}>{channel.key === "x" ? "查看原帖" : "查看原栏目"}</OriginLink>
        </li>)}
      </ul> : <div className="empty" role="status"><span className="empty-icon"><Activity size={24} /></span>
        <h3>{snapshot ? "暂无可显示的更新" : reading ? "暂时无法读取此频道" : "正在读取频道"}</h3>
        <OriginLink className="text-link" href={channel.source}>打开原页</OriginLink></div>}
      {snapshot?.nextCursor && <div className="panel-bottom"><button className="button" type="button" disabled={busy} onClick={() => void load(snapshot.nextCursor)}>加载更早动态</button></div>}
      {pagingError && <div className="stale-note" role="status">更早动态暂不可用，已保留当前结果。</div>}
    </section>
  </section>;
}

function mergeHistory(previous: Snapshot, page: Snapshot): Snapshot {
  if (previous.source !== page.source) return page;
  const known = new Map(previous.positions.map(row => [row.id, row]));
  for (const row of page.positions) known.set(row.id, row);
  return { ...page, positions: [...known.values()] };
}

export default function Home() {
  const [view, setView] = useState<View>("overview");
  const [selected, setSelected] = useState<Profile>(profiles[0]);
  const [channel, setChannel] = useState<Channel>(channels[0]);
  const [query, setQuery] = useState("");
  const [direction, setDirection] = useState("all");
  const [days, setDays] = useState(30);
  const [limit, setLimit] = useState(15);
  const history = view === "history";
  const isPosition = view === "overview" || history;
  const feed: Feed = history ? "history" : "current";
  const url = isPosition ? `/api/positions?account=${selected.key}&feed=${feed}` : null;
  const { reading, busy, load, pagingError } = useFeed<Snapshot>(url, history ? 0 : 60_000, mergeHistory);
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

  const periods = detected ? [7, 30] : [7, 30, 90];
  const period = detected ? Math.min(days, 30) : days;
  const daysAgo = Date.now() - period * 86_400_000;
  const term = query.trim().toUpperCase();
  const filtered = rows.filter(row => (!history || (row.closedAt ?? 0) >= daysAgo) &&
    (direction === "all" || row.side === direction) && row.instrument.includes(term))
    .sort((a, b) => (history ? b.closedAt ?? 0 : b.openedAt ?? 0) - (history ? a.closedAt ?? 0 : a.openedAt ?? 0));
  const margin = sumOf(rows, "margin");
  const pnl = sumOf(rows, "pnl");
  const label = nav.find((entry) => entry.key === view)?.label;
  const empty = !snapshot ? (unsupported ? "原始来源未提供结构化记录" : reading ? "暂时无法读取此账户" : "正在读取仓位") :
    rows.length === 0 ? (history ? "暂无公开平仓记录" : "暂无公开仓位") : "没有符合条件的记录";
  const more = history ? snapshot?.nextCursor : undefined;
  const moreVisible = filtered.length > limit;

  return <div className="app-shell">
    <a className="skip-link" href="#content">跳到主要内容</a>
    <aside className="sidebar">
      <a href="#overview" className="brand" aria-label="仓位观察首页">
        <span className="brand-mark"><Sparkles size={22} strokeWidth={1.8} /></span><span>仓位观察<small>交易员监控台</small></span>
      </a>
      <nav className="navigation" aria-label="主导航">
        {nav.map(({ key, label: title, icon: Icon }) => <a key={key} href={`#${key}`} aria-current={view === key ? "page" : undefined}>
          <Icon size={19} strokeWidth={1.85} />{title}
        </a>)}
      </nav>
      <OriginLink className="side-footer" href={originPage}><Database size={14} /><span>参考站点 qwer22.com</span></OriginLink>
    </aside>

    <main id="content" className="main" tabIndex={-1}>
      <header className="top-bar">
        <div className="breadcrumb"><span>监控台</span><span className="divider">/</span><strong>{label}</strong></div>
        {isPosition && <div className="top-actions"><div className="top-status" aria-live="polite"><Status {...statusOf(reading?.state)} /></div>
          {!unsupported && <Refresh busy={busy} onClick={() => void load()} />}</div>}
      </header>

      <div className="content">
        <section className="hero" aria-labelledby="title">
          <div className="hero-copy"><h1 id="title">熬鹰仓位观察</h1><p>持仓方向、浮动盈亏与平仓历史，一处查看。</p></div>
          <div className="hero-art" aria-hidden="true"><i className="orbit orbit-1" /><i className="orbit orbit-2" /><i className="orbit orbit-3" /><i className="orbit orbit-4" /><i className="spark spark-1" /><i className="spark spark-2" /></div>
        </section>

        {view === "sources" ? <Sources /> : view === "activity" ? <ActivityView channel={channel} /> : <>
          <section className="profile-section" aria-labelledby="profile-title">
            <div className="section-heading compact"><h2 id="profile-title">关注账户</h2></div>
            <div className="profiles" role="group" aria-label="关注账户">
              {profiles.map(profile => <button key={profile.key} type="button" className="profile" aria-pressed={profile === selected} onClick={() => selectProfile(profile)}>
                <span className={`profile-avatar ${profile.color}`} aria-hidden="true">{profile.mark}</span>
                <span><strong>{profile.name}</strong><small>{profile.platform}</small></span>
                {profile === selected && <Check size={15} className="profile-check" />}
              </button>)}
            </div>
          </section>

          {!history && <div className={`metrics${performance ? " with-performance" : ""}`}>
            <Metric icon={Layers} label="当前公开仓位" value={snapshot ? number.format(rows.length) : "—"} unit={snapshot ? "笔" : undefined} tone="violet" detail="合约仓位" />
            <Metric icon={Wallet} label="持仓保证金" value={valueText(margin.value, money)} unit={margin.currency} tone="blue" detail={snapshot?.estimated ? "按标记价和杠杆估算" : "同币种公开仓位合计"} />
            <Metric icon={CircleDollarSign} label="未实现盈亏" value={valueText(pnl.value, money, true)} unit={pnl.currency} tone="mint" detail={snapshot?.estimated ? "按标记价格估算" : "同币种公开仓位合计"} />
            {performance && <Metric icon={TrendingUp} label={performance.days === 0 ? "累计收益率" : `${performance.days} 天收益率`} value={percent.format(performance.rate)} tone="rose" detail={performance.state === "stale" ? `上次快照 ${timeText(performance.updatedAt)}` : `收益更新 ${timeText(performance.updatedAt)}`} />}
          </div>}

          <div className="workspace">
            <section className="panel positions-panel" aria-labelledby="positions-title">
              <div className="panel-heading"><div><h2 id="positions-title">{history ? "已平仓记录" : "当前仓位"}</h2>
                <p>{selected.name} · {selected.platform} · {detected ? "平仓监测记录" : "永续合约"}</p></div>
                {snapshot && <span className="count">{filtered.length} 笔</span>}</div>
              {!unsupported && <div className="filters">
                {history && <div className="segments" role="group" aria-label="平仓时间范围">{periods.map(day =>
                  <button type="button" key={day} aria-pressed={period === day} onClick={() => { setDays(day); setLimit(15); }}>{day} 天</button>
                )}</div>}
                <label className="search"><Search size={17} /><input value={query} onChange={event => { setQuery(event.target.value); setLimit(15); }} placeholder="搜索合约" aria-label="搜索合约" /></label>
                <label className="select"><select value={direction} onChange={event => { setDirection(event.target.value); setLimit(15); }} aria-label="仓位方向">
                  <option value="all">全部方向</option><option value="long">做多</option><option value="short">做空</option>
                </select><ChevronDown size={15} aria-hidden="true" /></label>
              </div>}
              {snapshot && filtered.length > 0 ? <PositionsTable rows={filtered.slice(0, limit)} history={history} detected={detected} estimated={snapshot.estimated} /> :
                <div className="empty" role="status"><span className="empty-icon"><Layers size={24} strokeWidth={1.6} /></span><h3>{empty}</h3>
                  <p>{snapshot && rows.length ? "可以更换搜索词、方向或时间范围。" : unsupported ? "可从来源页面查看该账户。" : !snapshot && reading ? "可以重试或打开来源页面。" : ""}</p>
                  {unsupported ? selected.key === "aoying-binance" && history ? <a className="button" href="#activity/position">查看仓位播报</a> :
                    <OriginLink href={selected.url} className="button">查看平台账户</OriginLink> : !snapshot && reading &&
                    <button className="button" type="button" onClick={() => void load()} disabled={busy}>重试</button>}
                </div>}
              {(moreVisible || more) && <div className="panel-bottom"><button type="button" className="button" disabled={busy} onClick={() => {
                if (moreVisible) setLimit(limit + 15);
                else if (more) { setLimit(limit + 15); void load(more); }
              }}>{moreVisible ? "加载更多" : "加载更早记录"}</button></div>}
              {pagingError && <div className="stale-note" role="status">更早记录暂不可用，已保留当前结果。</div>}
              {reading?.state === "stale" && <div className="stale-note" role="status">来源同步有延迟，当前显示上次读取的快照。</div>}
            </section>

            <aside className="companion" aria-label="同步信息和公开动态">
              <section className="panel companion-card">
                <div className="companion-heading"><span className="icon-tile violet"><Database size={17} /></span><h2>同步信息</h2></div>
                <dl><div><dt>数据渠道</dt><dd>{snapshot?.source ?? (unsupported ? "原页查看" : "等待数据")}</dd></div>
                  <div><dt>最后成功读取</dt><dd><time dateTime={updatedAt ?? undefined}>{timeText(updatedAt)}</time></dd></div>
                  {!history && <div><dt>刷新频率</dt><dd>约 60 秒</dd></div>}
                </dl>
                <OriginLink className="text-link" href={selected.url}>查看平台账户</OriginLink>
              </section>
              <section className="panel companion-card activity-card">
                <div className="companion-heading"><span className="icon-tile blue"><Activity size={17} /></span><h2>公开动态</h2></div>
                <a className="post-link" href="#activity"><span><strong>@thankUcrypto</strong><small>浏览发言与交易员信号</small></span><span className="x-mark" aria-hidden="true">X</span></a>
              </section>
            </aside>
          </div>
        </>}
        <footer className="footer"><span><Clock3 size={15} /> 时间为北京时间</span><a href="#sources">数据来源</a></footer>
      </div>
    </main>
  </div>;
}
