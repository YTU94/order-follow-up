"use client";
import { createContext, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import Script from "next/script";
import { profiles, channels, traderProfile, traderSlug } from "../lib/catalog";
import { defaultProfile, siteUrl } from "../lib/site";
import { choice, choiceKey, flush, record, setActive } from "../lib/analytics/client";
import { closeDialog, ModalDialog } from "./modal-dialog";
import { useLanguage } from "./language";

function Visits() {
  const path=usePathname(), query=useSearchParams();
  const [,part,slug]=path.split("/");
  const profile = (part === "trader" ? traderProfile(slug, query.get("platform")) :
    profiles.find(p=>p.key===query.get("account"))) ?? defaultProfile;
  const account = profile.key;
  const last = useRef("");
  const editor=profiles.find(p=>p.key===query.get("trader"))?.key;
  const position=query.get("position");
  const defaultLanding=path==="/" && !query.has("account") && !query.has("symbol");
  useEffect(()=>{
    const page = !part ? "overview" : part==="my-follows" ? "follows" : part==="request-trader" ? "request" : part;
    const positions=page==="overview" || page==="history" || page==="trader";
    const timeline = page === "activity" && !slug && process.env.NEXT_PUBLIC_TRADER_TIMELINE !== "off";
    const channel = page === "activity" && !timeline ? channels.find(c => c.key === (slug || "x"))?.key : undefined;
    if(!["overview","activity","history","sources","follows","notifications","request","trader","watch","strategy"].includes(page)) return;
    const panel = positions ? document.querySelector<HTMLElement>(".positions-panel") : null;
    const activeAccount = () => defaultLanding && panel?.dataset.account || account;
    function view() {
      if (defaultLanding && !panel?.dataset.feedState) return;
      const account = activeAccount();
      const route = path+(positions || timeline?account:page==="follows" && editor?editor+position:"");
      if(document.hidden || last.current===route) return;
      last.current=route;
      const fields={account:positions?account:undefined,channel,target:page==="trader"?slug:undefined};
      record("view",page,{...fields,entry:defaultLanding?"default":document.referrer?"link":"direct"});
      if(page==="follows" && editor && position && document.querySelector(".follow-editor .follow-primary:enabled"))record("follow_start","follows",{account:editor});
      if(channel) record("activity",page,{channel});
      if (timeline) {
        const target = traderSlug(profile);
        record("activity", "timeline", {target, entry:"timeline"});
        record("view", "timeline", {target, entry:"timeline"});
      }
    }
    view();
    document.addEventListener("visibilitychange",view);
    const exposed=new Set<string>();
    const eligible = '.follow-trigger[data-eligible="true"]';
    const existing = document.querySelectorAll(eligible);
    const observer=page==="overview" || existing.length?new IntersectionObserver(entries=>{
      for(const entry of entries) {
        const key=entry.target.getAttribute("data-account");
        if(!entry.isIntersecting || document.hidden || !key || (positions && key!==activeAccount()) || exposed.has(key))continue;
        exposed.add(key);
        record("follow_visible",page,{account:key});
      }
    }):null;
    existing.forEach(a => observer?.observe(a));
    let countedHistory = false;
    function observeRows() {
      if (defaultLanding) view();
      const account = activeAccount();
      if (document.hidden || panel?.dataset.account !== account || !panel.dataset.feedState) return;
      if (page === "history" && !countedHistory) {
        countedHistory = true;
        record("history", page, { account, entry: panel.querySelector("table tbody tr") ? "available" :
          panel.querySelector(".empty a") ? "unsupported" : "empty" });
      }
      if (observer) panel.querySelectorAll(eligible).forEach(a => observer.observe(a));
    }
    // A cold account mounts the rows after the URL change.
    const updates = panel && new MutationObserver(observeRows);
    if (panel) updates?.observe(panel, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-feed-state", "data-eligible"] });
    observeRows();
    document.addEventListener("visibilitychange", observeRows);
    return ()=>{ document.removeEventListener("visibilitychange",view);document.removeEventListener("visibilitychange",observeRows);
      observer?.disconnect();updates?.disconnect(); };
  },[path,part,slug,account,profile,defaultLanding,editor,position]);
  return null;
}

const PrivacyContext = createContext<(() => void) | null>(null);

export function PrivacyButton() {
  const show = useContext(PrivacyContext);
  const { language } = useLanguage();
  return show && <button type="button" className="privacy-link" onClick={show}>
    {language === "en" ? "Privacy settings" : "隐私与统计设置"}
  </button>;
}

export function AnalyticsPreferences({enabled,children}:{enabled:boolean;children:ReactNode}) {
  const path = usePathname();
  enabled = enabled && path !== "/admin";
  const {language}=useLanguage();
  const en=language==="en";
  const [mode,setMode]=useState("loading"), [open,setOpen]=useState(false), [error,setError]=useState(false);
  const [busy,setBusy]=useState(false);
  // Unmounting a script does not detach its performance observers.
  function stopBeacon() {
    if (document.getElementById("cf-analytics")) location.reload();
  }
  useEffect(()=>{
    if (!enabled || navigator.webdriver || /bot|spider|crawl|headless|preview|lighthouse|playwright/i.test(navigator.userAgent)) {
      setActive(false);
      return;
    }
    function restore() {
      const value=choice();
      setActive(value === "" || value === "accept");
      setMode(value);
      if (value !== "accept") stopBeacon();
    }
    function expire() {
      if (choice() !== "accept") return;
      setActive(false);
      try { localStorage.removeItem(choiceKey); } catch { setMode("reject"); stopBeacon(); return; }
      restore();
    }
    function hide() {if(document.hidden)flush();}
    restore();
    window.addEventListener("storage",restore);
    window.addEventListener("usage-expired",expire);
    window.addEventListener("pagehide",flush);
    document.addEventListener("visibilitychange",hide);
    return ()=>{
      window.removeEventListener("storage",restore);
      window.removeEventListener("usage-expired",expire);
      window.removeEventListener("pagehide",flush);
      document.removeEventListener("visibilitychange",hide);
    };
  },[enabled]);
  async function choose(action:string) {
    setBusy(true);setError(false);
    if(action!=="accept") {
      setActive(false);
      setMode("reject");
      try { localStorage.setItem(choiceKey,action); } catch {}
    }
    try {
      const r=await fetch("/api/analytics",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action})});
      if(!r.ok)throw Error();
      localStorage.setItem(choiceKey,action);
      setActive(action==="accept");setMode(action);setOpen(false);
    } catch {setError(true);setOpen(true);} finally {setBusy(false); if (action !== "accept") stopBeacon();}
  }
  if (path === "/admin") return children;
  const available = mode !== "loading";
  return <PrivacyContext.Provider value={available ? () => setOpen(true) : null}>
    {children}
    {mode==="accept" && <>
      <Suspense fallback={null}><Visits/></Suspense>
      {location.origin === siteUrl && <Script id="cf-analytics" type="module"
        src="https://static.cloudflareinsights.com/beacon.min.js"
        data-cf-beacon='{"token":"714d1b074f874372a493014717a943f7"}' />}
    </>}
    {!mode && <aside className="usage-notice">
      <button onClick={()=>setOpen(true)}>{en?"Anonymous usage stats · Details":"匿名使用统计 · 了解详情"}</button>
      <button disabled={busy} onClick={()=>choose("accept")}>{en?"Allow":"允许"}</button>
      <button disabled={busy} onClick={()=>choose("reject")}>{en?"Decline":"拒绝"}</button>
    </aside>}
    {open && <ModalDialog className="usage-panel" id="privacy-settings" aria-labelledby="privacy-title" onClose={()=>setOpen(false)}>
        <strong id="privacy-title">{en?"Optional usage analytics":"可选使用统计"}</strong>
        <p>{en ? "By default, we log trader switches, exchange link clicks and referral code copies without a visitor ID. Decline to stop these logs. Past clicks cannot be erased by browser. Allow anonymous cookies, other usage statistics and Cloudflare traffic and performance metrics? You can withdraw and erase this browser’s 90-day usage history at any time. Declining does not affect features." : "默认匿名记录切换交易员、点击交易所链接和复制邀请码。拒绝后停止记录。点击日志不含访客标识，无法按浏览器删除。是否允许匿名 Cookie、其他使用统计和 Cloudflare 访问与性能统计？本站行为明细保存 90 天，可随时撤回并删除本浏览器的记录。拒绝不影响功能。"}</p>
        {mode==="exclude" && <p>{en?"Internal device excluded":"此设备已排除"}</p>}
        <div>
          {mode!=="accept" && <button disabled={busy} onClick={()=>choose("accept")}>{en?"Allow":"允许统计"}</button>}
          <button disabled={busy} onClick={()=>choose("reject")}>{mode==="accept"?(en?"Withdraw and erase":"撤回并删除"):(en?"Decline":"拒绝")}</button>
          <button disabled={busy} onClick={()=>choose("exclude")}>{en?"Exclude test device":"排除此管理或测试设备"}</button>
          <button type="button" autoFocus onClick={closeDialog}>{en?"Close":"关闭"}</button>
        </div>
        {error && <p role="alert">{en?"Could not save or erase. Retry.":"操作未完成，请重试。"}</p>}
    </ModalDialog>}
  </PrivacyContext.Provider>;
}
