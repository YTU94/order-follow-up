import { Select } from "./select";
import dynamic from "next/dynamic";
import Link from "next/link";
import { pageHref } from "../lib/site";
import { PostText, usePostTranslator } from "./post-translation";
import { useLanguage } from "./language";
import { useState } from "react";
import { ArrowDown, ArrowUpRight, Bird, CalendarDays, MessagesSquare, Radio, UsersRound } from "lucide-react";
import { channels, traderSlug, type Channel, type Profile } from "../lib/catalog";
import type { Activity, ActivityReading, ActivitySnapshot } from "../lib/model";
import { useFeed } from "../lib/use-feed";
import { OriginLink, Refresh, Status, statusOf, timeText } from "./feed-ui";
import { ActivityImages } from "./activity-images";
import "./activity.css";

import type { PositionRef, TimelinePage } from "../lib/trader-timeline";
const PositionButton=dynamic(()=>import("./trader-timeline").then(m=>m.PositionButton),{ssr:false});
const TraderTimeline = dynamic(() => import("./trader-timeline"));
const dayOptions: Intl.DateTimeFormatOptions = { timeZone: "Asia/Shanghai", year: "numeric", month: "long", day: "numeric" };
const dayKey = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });
const dayFormats = { en: new Intl.DateTimeFormat("en-US", dayOptions), "zh-CN": new Intl.DateTimeFormat("zh-CN", dayOptions) };
const timeFormat = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function mergeActivity(previous: ActivitySnapshot, page: ActivitySnapshot, refresh: boolean): ActivitySnapshot {
  const items = new Map(previous.items.map(item => [item.id, item]));
  for (const item of page.items) items.set(item.id, item);
  return { ...page, updatedAt: refresh ? page.updatedAt : previous.updatedAt, items: [...items.values()] };
}

function ChannelIcon({ channel }: { channel: Channel }) {
  if (channel.kind === "post") return <span className="x-glyph" aria-hidden="true">𝕏</span>;
  const Icon = channel.key === "mute" ? UsersRound : MessagesSquare;
  return <Icon size={17} strokeWidth={1.8} aria-hidden="true" />;
}

function Clock({ at }: { at: number }) {
  const { language } = useLanguage();
  return <time dateTime={new Date(at).toISOString()} title={timeText(at, language)}>{timeFormat.format(at)}</time>;
}

function FeedEntry({ item, channel, continued, translator, positions }: { positions?: PositionRef[]; item: Activity; channel: Channel; continued: boolean; translator: ReturnType<typeof usePostTranslator>["translator"] }) {
  const { t, language } = useLanguage();
  const related=positions?.map(p=><PositionButton key={p.account+p.id} position={p}/>);
  if (channel.kind === "chat") return <li className={continued ? "chat-entry continued" : "chat-entry"}>
    {!continued && <>
      <span className="chat-avatar" aria-hidden="true">{channel.key === "mute" ? <UsersRound size={14} /> : <Bird size={15} />}</span>
      <span className="chat-author">{t(item.author)}</span>
    </>}
    <div className="chat-message">
      <div className="bubble">
        {item.preview && <p><PostText text={item.preview} language={language} translator={translator} /></p>}
        <ActivityImages item={item} />
        <Clock at={item.postedAt} />
      </div>
      {related}
      {!!item.context?.length && <details className="chat-context">
        <summary aria-label={t("上下文")}><span>{t("上下文")}</span></summary>
        <ul>{item.context.map((line, index) => <li key={index}><strong>{t(line.author)}</strong> <PostText text={line.text} language={language} translator={translator} /></li>)}</ul>
      </details>}
    </div>
  </li>;

  return <li className="social-entry">
    <span className="post-avatar" aria-hidden="true">{channel.key === "btc7875" ? t("星") : t("鹰")}</span>
    <div className="entry-copy">
      <div className="entry-byline"><strong>{t(channel.trader)}</strong><span>{t(item.author)}</span><Clock at={item.postedAt} /></div>
      {item.preview && <p><PostText text={item.preview} language={language} translator={translator} /></p>}
      <ActivityImages item={item} />
      {related}
      <OriginLink className="entry-link" href={item.url}>{t("在 X 查看原帖")} <ArrowUpRight size={14} /></OriginLink>
    </div>
  </li>;
}

export function ActivityView({ channel, profile, initial }: { channel?: Channel; profile: Profile; initial?: ActivityReading }) {
  const { t } = useLanguage();
  const feed = useFeed<ActivitySnapshot>(channel ? `/api/activity?channel=${channel.key}` : null,
    channel?.kind === "post" ? 60_000 : 120_000, mergeActivity, initial);
  const account = profile.key;
  const timelineAccount = channel?.key === "btc7875" ? "btc_xingchen" : channel ? "aoying-binance" : account;
  const publicChannel = channel?.key ?? (account === "btc_xingchen" ? "btc7875" : "x");

  return <section className="activity-view" aria-labelledby="activity-title">
    <header className="activity-titlebar">
      <h1 id="activity-title">{t("公开动态")}</h1>
      {channel && <div className="top-actions">
        <span role="status"><Status {...statusOf(feed.reading?.state)} /></span>
        <Refresh busy={feed.refreshing} onClick={() => void feed.load()} />
      </div>}
    </header>
    {process.env.NEXT_PUBLIC_TRADER_TIMELINE !== "off" && <nav className="segments timeline-mode" aria-label={t("动态分类")}>
      <Link prefetch={false} href={pageHref("activity", timelineAccount)} aria-current={!channel ? "location" : undefined}>{t("发言与仓位时间轴")}</Link>
      <Link prefetch={false} href={pageHref("activity", account, publicChannel)} aria-current={channel ? "location" : undefined}>{t("公开频道")}</Link>
    </nav>}
    {channel ? <ChannelFeed channel={channel} account={account} feed={feed} /> : <TraderTimeline initial={traderSlug(profile)} />}
  </section>;
}

function ChannelFeed({ channel, account, feed }: { channel: Channel; account: string; feed: ReturnType<typeof useFeed<ActivitySnapshot>> }) {
  const { t, language } = useLanguage();
  const translation = usePostTranslator(language);
  const { reading, busy, load, pagingError } = feed;
  const [related,setRelated]=useState<Map<string,PositionRef[]>>();
  const [lookup,setLookup]=useState("");
  const linkable=["x","statements","btc7875"].includes(channel.key);
  async function lookupLinks(){
    setLookup("loading");
    try{
      const trader=channel.key==="btc7875"?"btc_xingchen":"aoying";
      const r=await fetch("/api/trader-timeline?trader="+trader+"&kind=post&days=90&links="+channel.key);
      if(!r.ok)throw Error();
      const {links}=await r.json() as TimelinePage;
      setRelated(new Map(links));setLookup("ready");
    }catch{setLookup("error");}
  }
  const snapshot = reading?.snapshot;
  const days = new Map<string, Activity[]>();
  for (const item of [...(snapshot?.items ?? [])].sort((a, b) => b.postedAt - a.postedAt)) {
    const date = dayKey.format(item.postedAt);
    const group = days.get(date);
    if (group) group.push(item);
    else days.set(date, [item]);
  }
  const dates = [...days.keys()];
  const dayLabel = (date: string) => dayFormats[language].format(days.get(date)![0].postedAt);
  function jump(date: string) {
    const heading = document.getElementById(`feed-date-${date}`);
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "start" });
  }

  return <>
    <nav className="channel-strip" aria-label={t("公开频道")}>
      {channels.map(item => <Link prefetch={false} href={pageHref("activity", account, item.key)} key={item.key} aria-current={item.key === channel.key ? "page" : undefined}>
        <ChannelIcon channel={item} />{t(item.kind === "post" ? item.trader : item.name)}
      </Link>)}
    </nav>

    {linkable && process.env.NEXT_PUBLIC_TRADER_TIMELINE!=="off" &&
      <div className="channel-links">
        <button className="button" type="button" disabled={lookup==="loading"} onClick={()=>related?setRelated(undefined):void lookupLinks()}>
          {related?(language==="en"?"Hide links":"收起关联"):(language==="en"?"Related positions":"查看关联仓位")}
        </button>
        {lookup==="error" && (language==="en"?"Unavailable · Retry":"暂不可用，请重试")}
        {related && !snapshot?.items.some(i=>related.has(i.id)) && (language==="en"?"No confirmed matches on this page":"本页暂无可确认的关联")}
      </div>}
    <div className="activity-layout">
      <section className={`feed-pane feed-${channel.kind} channel-${channel.key}`} aria-labelledby="feed-title">
        <header className="feed-heading"><span className="channel-emblem"><ChannelIcon channel={channel} /></span>
          <div><h2 id="feed-title">{t(channel.name)}</h2><span>{channel.kind === "post" ? "@" + channel.handle : t("熬鹰公开消息")}</span></div>
          <span className="ordering"><ArrowDown size={13} />{t("最新在前")}</span>
        </header>
        {translation.downloadable && <button className="button" type="button" onClick={translation.enable}>{language === "en" ? "Enable on-device post translation" : "启用设备端动态翻译"}</button>}
        {dates.length > 0 ? <>
          <label className="mobile-days"><CalendarDays size={15} />{t("跳转日期")}
            <Select variant="filter" aria-label={t("跳转日期")} value="" onChange={event => jump(event.target.value)}><option value="" disabled>{t("选择日期")}</option>{dates.map(date => <option key={date} value={date}>{dayLabel(date)}</option>)}</Select>
          </label>
          {Array.from(days, ([date, items]) => <section className="feed-day" key={date} aria-labelledby={`feed-date-${date}`}>
            <h3 tabIndex={-1} id={`feed-date-${date}`}><span>{dayLabel(date)}</span></h3>
            <ul>{items.map((item, index) => <FeedEntry key={item.id} positions={related?.get(item.id)} translator={translation.translator} item={item} channel={channel} continued={index > 0 && items[index - 1].author === item.author && items[index - 1].postedAt - item.postedAt <= 5 * 60_000} />)}</ul>
          </section>)}
        </> : !reading ? <div className="list-skeleton" role="status">{t("正在读取频道")}</div> :
        <div className="empty" role="status"><span className="empty-icon" aria-hidden="true"><ChannelIcon channel={channel} /></span>
          <h3>{snapshot ? t("暂无公开动态") : t("暂时无法读取频道")}</h3>
          {reading && <OriginLink className="text-link" href={channel.source}>{t("打开来源")}</OriginLink>}</div>}
        {snapshot?.nextCursor && <div className="panel-bottom"><button type="button" className="button" disabled={busy} onClick={() => void load(snapshot.nextCursor)}><ArrowDown size={15} />{t("加载更早动态")}</button></div>}
        {pagingError && <div className="stale-note" role="status">{t("更早动态暂不可用，可以重试。")}</div>}
      </section>

      <aside className="feed-rail" aria-label={t("频道信息")}>
        <section className="source-note"><h2><Radio size={17} />{t("频道来源")}</h2>
          <dl>
            <div><dt>{t(channel.kind === "post" ? "采集频率" : "刷新频率")}</dt><dd>{t("约 2 分钟")}</dd></div>
            {snapshot?.checkedAt && <div><dt>{t("最近检查")}</dt><dd>{timeText(snapshot.checkedAt, language)}</dd></div>}
            <div><dt>{t("来源同步")}</dt><dd>{snapshot ? timeText(snapshot.updatedAt, language) : "—"}</dd></div>
          </dl>
          <OriginLink href={channel.source}>{channel.kind === "post" ? t("打开 X 主页") : t("打开原栏目")}<ArrowUpRight size={15} /></OriginLink>
        </section>
        {dates.length > 0 && <nav className="date-index" aria-label={t("按日期跳转")}><h2><CalendarDays size={16} />{t("日期索引")}</h2>
          <ul>{Array.from(days, ([date, items]) => <li key={date}><button type="button" onClick={() => jump(date)}>{dayLabel(date)}<small>{items.length} {language === "en" && items.length === 1 ? "post" : t("条")}</small></button></li>)}</ul>
        </nav>}
      </aside>
    </div>
  </>;
}
