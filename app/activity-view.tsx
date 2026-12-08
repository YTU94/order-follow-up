import { useEffect, useState } from "react";
import { ArrowDown, ArrowUpRight, AudioLines, Bird, CalendarDays, ChevronRight, MessagesSquare, Radio, RadioTower, UsersRound } from "lucide-react";
import { channels, type Channel } from "../lib/catalog";
import type { Activity, ActivitySnapshot } from "../lib/model";
import { useFeed } from "../lib/use-feed";
import { OriginLink, Refresh, Status, statusOf, timeText } from "./feed-ui";
import { ActivityImages } from "./activity-images";
import "./activity.css";

const eagle = channels.filter(channel => channel.kind !== "signal");
const traders = channels.filter(channel => channel.kind === "signal");
const dayFormat = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "long", day: "numeric" });
const timeFormat = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function mergeActivity(previous: ActivitySnapshot, page: ActivitySnapshot): ActivitySnapshot {
  const items = new Map(previous.items.map(item => [item.id, item]));
  for (const item of page.items) items.set(item.id, item);
  return { ...page, updatedAt: previous.updatedAt, items: [...items.values()] };
}

function ChannelIcon({ channel }: { channel: Channel }) {
  if (channel.kind === "post") return <span className="x-glyph" aria-hidden="true">𝕏</span>;
  const Icon = channel.kind === "signal" ? RadioTower : channel.kind === "broadcast" ? AudioLines : channel.key === "mute" ? UsersRound : MessagesSquare;
  return <Icon size={17} strokeWidth={1.8} aria-hidden="true" />;
}

function Clock({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()} title={timeText(at)}>{timeFormat.format(at)}</time>;
}

function ReportedAmount({ value }: { value: string }) {
  const [amount, unit] = value.split(" ");
  const [integer, fraction] = amount.split(".");
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return <>{grouped}{fraction && `.${fraction}`} <small>{unit}</small></>;
}

function FeedEntry({ item, channel, continued }: { item: Activity; channel: Channel; continued: boolean }) {
  if (channel.kind === "chat") return <li className={continued ? "chat-entry continued" : "chat-entry"}>
    {!continued && <span className="chat-avatar" aria-hidden="true">{channel.key === "mute" ? <UsersRound size={17} /> : <Bird size={18} />}</span>}
    <div className="chat-message">
      {!continued && <span className="chat-author">{item.author}</span>}
      <div className="bubble">{item.preview && <p>{item.preview}</p>}<ActivityImages item={item} /><Clock at={item.postedAt} /></div>
      {!!item.context?.length && <details className="chat-context"><summary>查看发言上下文</summary>
        <ul>{item.context.map((line, index) => <li key={index}><strong>{line.author}</strong> {line.text}</li>)}</ul>
      </details>}
    </div>
  </li>;

  if (channel.kind === "broadcast") {
    const summary = item.bulletin;
    return <li className="bulletin">
      <header><span className="bulletin-mark"><AudioLines size={18} /></span><h4>{summary ? "持仓快照" : "仓位播报"}</h4><Clock at={item.postedAt} /></header>
      {summary ? <dl className="bulletin-metrics">
        {summary.count !== null && <div><dt>持仓数量</dt><dd>{summary.count}<small> 笔</small></dd></div>}
        {summary.margin && <div><dt>总保证金</dt><dd><ReportedAmount value={summary.margin} /></dd></div>}
        {summary.pnl && <div><dt>总浮动收益</dt><dd className={Number.parseFloat(summary.pnl) < 0 ? "negative" : Number.parseFloat(summary.pnl) > 0 ? "positive" : undefined}><ReportedAmount value={summary.pnl} /></dd></div>}
      </dl> : item.preview && <p>{item.preview}</p>}
      <ActivityImages item={item} />
      {!!summary?.holdings?.length && <details className="bulletin-detail"><summary>持仓明细（{summary.holdings.length}）</summary>
        <ul>{summary.holdings.map((holding, index) => <li key={index}><strong>{holding.symbol}</strong><span className={holding.side === "做多" ? "positive" : "negative"}>{holding.side}</span></li>)}</ul>
      </details>}
      <footer><span>{item.author}</span><OriginLink href={item.url}>查看原栏目 <ArrowUpRight size={14} /></OriginLink></footer>
    </li>;
  }

  const post = channel.kind === "post";
  return <li className={post ? "social-entry" : "signal-entry"}>
    <span className={post ? "post-avatar" : "signal-mark"} aria-hidden="true">{post ? "鹰" : <RadioTower size={17} />}</span>
    <div className="entry-copy">
      <div className="entry-byline"><strong>{post ? "熬鹰" : item.author}</strong>{post && <span>{item.author}</span>}<Clock at={item.postedAt} /></div>
      {item.preview && <p>{item.preview}</p>}
      <ActivityImages item={item} />
      <OriginLink className="entry-link" href={item.url}>{post ? "在 X 查看原帖" : "查看原栏目"} <ArrowUpRight size={14} /></OriginLink>
    </div>
  </li>;
}

export function ActivityView({ channel }: { channel: Channel }) {
  const signal = channel.kind === "signal";
  const [last, setLast] = useState({ eagle: eagle[0].key as Channel["key"], trader: traders[0].key as Channel["key"] });
  useEffect(() => {
    const group = signal ? "trader" : "eagle";
    setLast(previous => previous[group] === channel.key ? previous : { ...previous, [group]: channel.key });
  }, [signal, channel.key]);

  const { reading, busy, load, pagingError } = useFeed<ActivitySnapshot>(`/api/activity?channel=${channel.key}`, 120_000, mergeActivity);
  const snapshot = reading?.snapshot;
  const days = new Map<string, Activity[]>();
  for (const item of [...(snapshot?.items ?? [])].sort((a, b) => b.postedAt - a.postedAt)) {
    const date = dayFormat.format(item.postedAt);
    const group = days.get(date);
    if (group) group.push(item);
    else days.set(date, [item]);
  }
  const dates = [...days.keys()];
  const groupName = signal ? "交易员信号" : "熬鹰";
  function jump(date: string) {
    const heading = document.getElementById(`feed-date-${date}`);
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "start" });
  }

  return <section className="activity-view" aria-labelledby="activity-title">
    <header className="activity-titlebar">
      <h1 id="activity-title">公开动态</h1>
      <div className="top-actions"><span role="status"><Status {...statusOf(reading?.state)} /></span><Refresh busy={busy} onClick={() => void load()} /></div>
    </header>

    <nav className="source-switch" aria-label="动态分类">
      <a href={`#activity/${last.eagle}`} aria-current={!signal ? "true" : undefined}>
        <span className="switch-icon eagle-icon"><Bird size={24} /></span><span><strong>熬鹰</strong><small>{eagle.length} 个频道</small></span><ChevronRight size={16} />
      </a>
      <a href={`#activity/${last.trader}`} aria-current={signal ? "true" : undefined}>
        <span className="switch-icon trader-icon"><RadioTower size={23} /></span><span><strong>交易员信号</strong><small>{traders.length} 位交易员</small></span><ChevronRight size={16} />
      </a>
    </nav>

    <nav className="channel-strip" aria-label={signal ? "交易员列表" : "熬鹰频道"}>
      {(signal ? traders : eagle).map(item => <a href={`#activity/${item.key}`} key={item.key} aria-current={item.key === channel.key ? "page" : undefined}>
        {!signal && <ChannelIcon channel={item} />}{item.name}
      </a>)}
    </nav>

    <div className="activity-layout">
      <section className={`feed-pane feed-${channel.kind} channel-${channel.key}`} aria-labelledby="feed-title">
        <header className="feed-heading"><span className="channel-emblem"><ChannelIcon channel={channel} /></span>
          <div><h2 id="feed-title">{channel.name}</h2><span>{channel.kind === "post" ? "@thankUcrypto" : signal ? "交易员信号帖" : channel.kind === "broadcast" ? "熬鹰仓位更新" : "熬鹰公开消息"}</span></div>
          <span className="ordering"><ArrowDown size={13} />最新在前</span>
        </header>
        {dates.length > 0 ? <>
          <label className="mobile-days"><CalendarDays size={15} />跳转日期
            <select aria-label="跳转日期" value="" onChange={event => jump(event.target.value)}><option value="" disabled>选择日期</option>{dates.map(date => <option key={date}>{date}</option>)}</select>
          </label>
          {Array.from(days, ([date, items]) => <section className="feed-day" key={date} aria-labelledby={`feed-date-${date}`}>
            <h3 tabIndex={-1} id={`feed-date-${date}`}><span>{date}</span></h3>
            <ul>{items.map((item, index) => <FeedEntry key={item.id} item={item} channel={channel} continued={index > 0 && items[index - 1].author === item.author && items[index - 1].postedAt - item.postedAt <= 5 * 60_000} />)}</ul>
          </section>)}
        </> : <div className="empty" role="status"><span className="empty-icon"><ChannelIcon channel={channel} /></span>
          <h3>{snapshot ? "暂无公开动态" : reading ? "暂时无法读取频道" : "正在读取频道"}</h3>
          {reading && <OriginLink className="text-link" href={channel.source}>打开来源</OriginLink>}</div>}
        {snapshot?.nextCursor && <div className="panel-bottom"><button type="button" className="button" disabled={busy} onClick={() => void load(snapshot.nextCursor)}><ArrowDown size={15} />加载更早动态</button></div>}
        {pagingError && <div className="stale-note" role="status">更早动态暂不可用，可以重试。</div>}
      </section>

      <aside className="feed-rail" aria-label="频道信息">
        <section className="source-note"><h2><Radio size={17} />频道来源</h2>
          <dl><div><dt>所属分类</dt><dd>{groupName}</dd></div><div><dt>来源同步</dt><dd>{snapshot ? timeText(snapshot.updatedAt) : "—"}</dd></div></dl>
          <OriginLink href={channel.source}>{channel.kind === "post" ? "打开 X 主页" : "打开原栏目"}<ArrowUpRight size={15} /></OriginLink>
        </section>
        {dates.length > 0 && <nav className="date-index" aria-label="按日期跳转"><h2><CalendarDays size={16} />日期索引</h2>
          <ul>{Array.from(days, ([date, items]) => <li key={date}><button type="button" onClick={() => jump(date)}>{date}<small>{items.length} 条</small></button></li>)}</ul>
        </nav>}
      </aside>
    </div>
  </section>;
}
