"use client";
import Link from "next/link";
import { Star } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { profiles, type Profile } from "../lib/catalog";
import type { ChangesPage } from "../lib/model";
import { pageHref } from "../lib/site";
import { advance, afterVisit, boundary, pageMissing, visitChanges, type Visit } from "../lib/return-visit";
import { switchTrader } from "../lib/analytics/client";
import { useLanguage } from "./language";
import { PositionChanges } from "./position-changes";
import "./return-visit.css";

const prefix="pw.watch.";
const valid=(key:string)=>profiles.some(p=>p.key===key);
function read<T>(name:string, fallback:T):T {
  try {return JSON.parse(localStorage.getItem(prefix+name)??"null")??fallback;}catch{return fallback;}
}
function write(name:string,value:unknown) {
  try{localStorage.setItem(prefix+name,JSON.stringify(value));return true;}catch{return false;}
}
export function rememberAccount(account:string) {
  if(process.env.NEXT_PUBLIC_RETURN_VISITS!=="off" && valid(account))write("last",account);
}
export function useLastTrader(){
  const [account,setAccount]=useState<string>();
  useEffect(()=>{
    if(process.env.NEXT_PUBLIC_RETURN_VISITS==="off")return;
    function sync(){const key=read("last","");setAccount(valid(key)?key:undefined);}
    sync();
    window.addEventListener("storage",sync);
    return ()=>window.removeEventListener("storage",sync);
  },[]);
  return account;
}

export function AccountTools({profile,history}:{profile:Profile;history:boolean}) {
  const {language,t}=useLanguage();
  const en=language==="en";
  const [favorites,setFavorites]=useState<string[]>([]);
  const [resume,setResume]=useState("");
  const [unavailable,setUnavailable]=useState(false);
  const selected=favorites.includes(profile.key);
  useEffect(()=>{
    const root=location.pathname==="/" && !location.search && !location.hash;
    function sync(){
      const keys=read<unknown>("stars",[]);
      setFavorites(Array.isArray(keys)?keys.filter(valid):[]);
      const last=read("last","");
      setResume(root && valid(last) && last!==profile.key?last:"");
    }
    sync();
    if(!root || !valid(read("last","")))write("last",profile.key);
    window.addEventListener("storage",sync);
    return ()=>window.removeEventListener("storage",sync);
  },[profile.key]);
  function favorite(){
    const next=selected?favorites.filter(k=>k!==profile.key):[...favorites,profile.key];
    setUnavailable(!write("stars",next));setFavorites(next);
  }
  function clear(){
    try{
      for(const key of ["last","stars",...profiles.map(p=>"visit."+p.key)])localStorage.removeItem(prefix+key);
      setFavorites([]);setResume("");window.dispatchEvent(new Event("watch-reset"));
    }catch{setUnavailable(true);}
  }
  return <div className="account-tools">
    <button type="button" className="star-account" aria-pressed={selected} onClick={favorite}>
      <Star size={15} fill={selected?"currentColor":"none"}/>{selected?(en?"Saved":"已收藏"):(en?"Save":"收藏")}
    </button>
    {(favorites.length>0 || resume) && <div className="saved-accounts">
      {profiles.filter(p=>p.key!==profile.key && (p.key===resume || favorites.includes(p.key))).sort((a,b)=>Number(b.key===resume)-Number(a.key===resume)).map(p=>
        <Link prefetch={false} key={p.key} href={pageHref(history?"history":"overview",p.key)}
          onNavigate={()=>{write("last",p.key);switchTrader(p.key,p.key===resume);}}>
          {p.key===resume?(en?"Continue · ":"继续查看 · "):"★ "}{t(p.name)} · {t(p.platform)}
        </Link>)}
    </div>}
    <details><summary>{en?"Preferences":"偏好"}</summary>
      <p>{en?"Saved in this browser only. Favorites do not subscribe you to alerts.":"仅保存在本机，收藏不会自动订阅通知。"}</p>
      <button type="button" onClick={clear}>{en?"Clear favorites, recent account and read status":"清除收藏、最近账户和已读记录"}</button>
    </details>
    {unavailable && <small>{en?"Local storage unavailable":"本机存储不可用"}</small>}
  </div>;
}

function getVisit(name:string) {
  const v=read<Visit|null>(name,null);
  return v && [v.last,v.read].every(b=>b && Number.isFinite(b.at) && Number.isFinite(b.seen) && Array.isArray(b.ids))?v:null;
}
export function VisitSummary({profile,page,state,busy,pagingError,load}:{
  profile:Profile;page?:ChangesPage|null;state?:string;busy:boolean;pagingError:boolean;load:(cursor?:string)=>void;
}){
  const {language,t}=useLanguage(),en=language==="en";
  const name="visit."+profile.key;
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
      if(!write(name,{...old,last:advance(old.last,latest)}))return;
      started.current=true;
      setVisit(old);
    }
    enter();
    window.addEventListener("storage",sync);
    window.addEventListener("watch-reset",sync);
    document.addEventListener("visibilitychange",enter);
    return ()=>{
      window.removeEventListener("storage",sync);
      window.removeEventListener("watch-reset",sync);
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
    if(write(name,{...previous,read})){setVisit(v=>v && {...v,read});setExpanded(false);}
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
