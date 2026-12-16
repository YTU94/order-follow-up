"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Profile } from "../lib/catalog";
import type { ChangesPage } from "../lib/model";
import { advance, afterVisit, boundary, pageMissing, visitChanges, type Visit } from "../lib/return-visit";
import { useLanguage } from "./language";
import { PositionChanges } from "./position-changes";
import "./return-visit.css";

function getVisit(key:string) {
  try {
    const visit=JSON.parse(localStorage.getItem(key)??"null") as Visit|null;
    return visit && [visit.last,visit.read].every(b=>b && Number.isFinite(b.at) && Number.isFinite(b.seen) && Array.isArray(b.ids)) ? visit : null;
  } catch { return null; }
}

function saveVisit(key:string,value:Visit) {
  try { localStorage.setItem(key,JSON.stringify(value)); return true; } catch { return false; }
}

export function VisitSummary({profile,page,state,busy,pagingError,load}:{
  profile:Profile;page?:ChangesPage|null;state?:string;busy:boolean;pagingError:boolean;load:(cursor?:string)=>void;
}){
  const {language,t}=useLanguage(),en=language==="en";
  const name="pw.watch.visit."+profile.key;
  const [visit,setVisit]=useState<Visit|null>(null);
  const [expanded,setExpanded]=useState(false);
  const started=useRef(false);
  const rows=useMemo(()=>page?visitChanges(page):[],[page]);
  const latest=useMemo(()=>page?boundary(page,rows):null,[page,rows]);
  const ready=!!latest?.at && state==="fresh" && !pagingError && !busy;
  useEffect(()=>{
    function sync(){
      const value=getVisit(name);
      setVisit(old=>old && value ? {...old,read:value.read}:null);
    }
    function enter(){
      if(started.current || document.hidden || !ready || !latest)return;
      const old=getVisit(name)??{last:latest,read:latest};
      if(!saveVisit(name,{...old,last:advance(old.last,latest)}))return;
      started.current=true;
      setVisit(old);
    }
    enter();
    window.addEventListener("storage",sync);
    document.addEventListener("visibilitychange",enter);
    return ()=>{
      window.removeEventListener("storage",sync);
      document.removeEventListener("visibilitychange",enter);
    };
  },[name,ready,latest]);
  if(!visit || !page || !latest)return null;
  const unread=afterVisit(rows,visit.read),recent=afterVisit(rows,visit.last);
  const missing=pageMissing(page,visit.read);
  if(!unread.length && !recent.length && !missing)return null;
  const count=(n:number,limited:boolean)=>(limited?(en?"≥":"至少 "):"")+n;
  const kinds={open:"开仓",add:"加仓",reduce:"减仓",close:"平仓"} as const;
  function markRead(){
    const previous=getVisit(name);
    if(!ready || !previous || !latest || missing)return;
    const read=advance(previous.read,latest);
    if(saveVisit(name,{...previous,read})){setVisit(v=>v && {...v,read});setExpanded(false);}
  }
  return <section className="visit-summary">
    <div><strong>{en?"Since last visit ":"上次访问后 "}{count(recent.length,pageMissing(page,visit.last))}</strong>
      {Object.entries(kinds).map(([kind,label])=>{
        const n=recent.filter(c=>c.kind===kind).length;
        return n?<span key={kind}>{t(label)} {n}</span>:null;
      })}
      {(unread.length>0 || missing) && <button type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
        {en?"Unread ":"未读 "}{count(unread.length,missing)} {expanded?"↑":"↓"}
      </button>}
    </div>
    {expanded && <><PositionChanges profile={profile} page={{...page,trades:undefined,changes:unread,nextCursor:missing?page.nextCursor:undefined}}
      state={state} busy={busy} load={load} pagingError={pagingError} term="" direction="all" embedded/>
      <button type="button" disabled={!ready || missing} onClick={markRead}>
        {missing?(en?"Load older changes before marking read":"加载更早变动后可标记已读"):(en?"Mark as read":"标记已读")}
      </button></>}
  </section>;
}
