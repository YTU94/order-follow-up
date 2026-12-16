"use client";
import { restoreMarketData } from "../lib/market-storage";
import { Select } from "./select";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { profiles } from "../lib/catalog";
import { topics, traderSlug } from "../lib/topics";
import { number } from "../lib/numbers";
import { record } from "../lib/analytics/client";
import type { PositionRef, TimelinePage } from "../lib/trader-timeline";
import { timeText } from "./feed-ui";
import { useLanguage } from "./language";
import "./timeline.css";

const Lifecycle=dynamic(()=>import("./position-lifecycle"),{ssr:false});
const actions={open:"开仓",add:"加仓",reduce:"减仓",close:"平仓"};
const traders=topics.filter(t=>t.kind==="trader");

export function PositionButton({position}:{position:PositionRef}) {
  const {language,t}=useLanguage();
  const [open,setOpen]=useState(false);
  const {account,instrument,id,closedAt,side,source}=position;
  const profile=profiles.find(p=>p.key===account)!;
  const url="/api/positions/lifecycle?"+new URLSearchParams({account,instrument,id,source,side:side??"unknown",feed:closedAt?"history":"current"});
  return <>
    <button type="button" className="timeline-action" onClick={()=>{
      record("related_position","timeline",{account,entry:"timeline"});setOpen(true);
    }}>{language==="en"?"Mentioned during position":"持仓期间提及"} · {t(profile.platform)} {instrument} · {t("持仓过程")} →</button>
    {open && <Lifecycle profile={profile} row={position} url={url} onClose={()=>setOpen(false)}/>}
  </>;
}

function Results({query,related=false}:{query:string;related?:boolean}) {
  const {language,t}=useLanguage();
  const en=language==="en";
  const [page,setPage]=useState<TimelinePage>();
  const [cursor,setCursor]=useState("");
  const [attempt,setAttempt]=useState(0);
  const [status,setStatus]=useState("loading");
  useEffect(()=>{
    const controller=new AbortController();
    setStatus("loading");
    fetch("/api/trader-timeline?"+query+(cursor?"&cursor="+encodeURIComponent(cursor):""),{signal:controller.signal})
      .then(async r=>{
        if(!r.ok)throw Error();
        const data:TimelinePage=restoreMarketData(await r.json());
        if(controller.signal.aborted)return;
        setPage(old=>old && cursor?{...data,items:[...new Map([...old.items,...data.items].map(i=>[i.id,i])).values()]}:data);
        setStatus("ready");
      }).catch(()=>{if(!controller.signal.aborted)setStatus("error");});
    return ()=>controller.abort();
  },[query,cursor,attempt]);

  return <div className="timeline-results">
    {page && !related && <p>{en?"Available records since":"可用记录起点"} {timeText(page.since,language)} · UTC+8
      {en?" · Source coverage varies. Times do not imply trading intent.":" · 各来源覆盖范围不同，时间相邻不代表交易动机。"}</p>}
    {page?.partial && <p>{en?"Partial archive. Some links may be unavailable.":"归档不完整，部分关联可能不可用。"}</p>}
    {page?.items.length===0 && <p>{related?(en?"No unambiguous mentions in 90 days.":"近 90 天暂无可确认的关联发言。"):(en?"No matching public records.":"暂无符合条件的公开记录。")}</p>}
    {page?.items.map(item=>{
      const post=item.kind==="post"?item.post:null;
      const change=item.kind!=="post"?item.change:null;
      const profile=item.kind!=="post"?profiles.find(p=>p.key===item.account):undefined;
      const clock=post?(en?"Published":"发布时间"):change?.source==="币安最新交易记录"?t("成交更新时间"):
        change?.observed?t("观测时间"):change?.source==="监测平仓记录"?t("平仓检测时间"):change?.source==="OKX 公开接口"?t("操作时间"):t("信号时间");
      return <article key={item.id}>
        <header><strong>{item.kind==="post"?item.post.author:t(actions[item.kind])+" · "+item.change.instrument+" "+t(item.change.side==="long"?"做多":"做空")}</strong>
          <time dateTime={new Date(item.at).toISOString()}>{clock} {timeText(item.at,language)}</time></header>
        {item.kind==="post"?<>
          <p>{item.post.body} {item.post.excerpt && (en?"[Excerpt]":"[摘录]")}</p>
          <a href={item.post.url} target="_blank" rel="noopener noreferrer">{item.post.channel==="statements"?t("查看原栏目"):t("在 X 查看原帖")} ↗</a>
          {!related && item.related.map(r=><PositionButton key={r.account+r.id} position={r}/>)}
        </>:<>
          <p>{t(profile!.platform)} · {number.format(item.change.before)} → {number.format(item.change.after)} {t(item.change.unit)}
          {" · "}<a href={profile!.url} target="_blank" rel="noopener noreferrer">{t(item.change.source??"公开监测快照")} ↗</a></p>
          {item.evidence?.length && <details>
            <summary>{en?"Matching reports":"对应播报"} · {item.evidence.length}</summary>
            {item.evidence.map(c=><small key={c.source+":"+c.id} style={{display:"block"}}>
              {t(c.source??"公开监测快照")} · {timeText(c.at,language)} · {number.format(c.before)} → {number.format(c.after)} {t(c.unit)}
              {" · "}{en?"Archived":"本站入库"} {timeText(c.recordedAt??null,language)}
            </small>)}
          </details>}
          {item.observation && <small>{t("观测时间")} {timeText(item.observation,language)} · {t("数量一致")}</small>}
        </>}
        <small>{post?(en?"First seen":"首次监测"):(en?"Archived":"本站入库")} {timeText(item.seen,language)}</small>
      </article>;
    })}
    {status==="loading"?<p role="status">{en?"Loading…":"正在读取…"}</p>:status==="error"?
      <button type="button" className="timeline-action" onClick={()=>setAttempt(attempt+1)}>{en?"Unavailable · Retry":"暂不可用 · 重试"}</button>:
      page?.next && <button type="button" className="timeline-action" onClick={()=>setCursor(page.next!)}>{t("加载更多")}</button>}
  </div>;
}

export function RelatedStatements({url,account}:{url:string;account:string}) {
  const {language}=useLanguage();
  const trader=traderSlug(profiles.find(p=>p.key===account)!);
  if(!["aoying","btc_xingchen"].includes(trader))return null;
  const query=url.split("?")[1]+"&trader="+trader+"&days=90&kind=post";
  return <section className="related-statements">
    <h3>{language==="en"?"Public mentions during this position":"持仓期间提及"}</h3>
    <Results query={query} key={query} related/>
  </section>;
}

export default function TraderTimeline({initial}:{initial:string}) {
  const {language,t}=useLanguage();
  const en=language==="en";
  const [trader,setTrader]=useState(initial);
  const [kind,setKind]=useState("all");
  const [days,setDays]=useState("7");
  const [symbol,setSymbol]=useState("");
  const query=new URLSearchParams({trader,kind,days,symbol}).toString();
  return <section className="panel trader-timeline">
    <form onSubmit={e=>{e.preventDefault();setSymbol(String(new FormData(e.currentTarget).get("symbol")??"").trim().toUpperCase());}}>
      <Select variant="filter" aria-label={en?"Trader":"交易员"} value={trader} onChange={e=>{
        setTrader(e.target.value);
        record("trader_switch","timeline",{target:e.target.value,entry:"manual"});
        record("view","timeline",{target:e.target.value,entry:"manual"});
      }}>
        {traders.map(p=><option key={p.slug} value={p.slug}>{t(p.name)}</option>)}
      </Select>
      <Select variant="filter" aria-label={en?"Type":"类型"} value={kind} onChange={e=>setKind(e.target.value)}>
        <option value="all">{en?"All events":"全部动态"}</option>
        {Object.entries(actions).map(([k,label])=><option key={k} value={k}>{t(label)}</option>)}
        <option value="post">{en?"Public posts":"公开发言"}</option>
      </Select>
      <Select variant="filter" aria-label={en?"Period":"时间范围"} value={days} onChange={e=>setDays(e.target.value)}>
        {[7,30,90].map(d=><option key={d} value={d}>{d} {t("天")}</option>)}
      </Select>
      <input name="symbol" aria-label={t("搜索合约")} placeholder={en?"e.g. BTC":"标的，如 BTC"} maxLength={48} pattern={"[A-Za-z0-9_\\-]*"} type="search"
        onChange={e=>{if(!e.target.value)setSymbol("");}}/>
      <button type="submit" className="button">{en?"Filter":"筛选"}</button>
    </form>
    <Results key={query} query={query}/>
  </section>;
}
