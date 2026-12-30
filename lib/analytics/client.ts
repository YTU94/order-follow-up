"use client";

import type { FollowPlatform } from "../position-follow.ts";
import type { SupportMethod } from "../support.ts";

type Fields = {
  account?:string; channel?:string; target?:string; entry?:string;
};
export type ReportContext =
  | { location: "consensus_card" }
  | { location: "consensus_modal"; symbol: string }
  | { location: "account_positions" | "account_performance"; trader: string }
  | { location: "position_row" | "change_row"; trader: string; symbol: string };
export type SupportSource = "sidebar" | "mobile_menu" | "register_card" | "report_toast" | "notify_toast";
type Action =
  | { event: "donate_modal_open"; source: SupportSource }
  | { event: "donate_method_switch"; method: SupportMethod }
  | { event: "donate_action"; method: SupportMethod; action: "save_qr" | "copy_id" | "copy_address" | "zoom_qr" }
  | { event: "switch_trader"; trader: string; exchange?: FollowPlatform }
  | { event: "consensus_drilldown" | "copy_consensus_summary"; symbol: string }
  | ({ event: "generate_report" } & ReportContext)
  | { event: "cta_exchange_click"; exchange: FollowPlatform; location: "position_row" | "register_card"; trader: string; symbol?: string }
  | { event: "copy_ref_code"; exchange: FollowPlatform; location: "register_card"; trader: string }
  | { event: "tg_subscribe_click"; location: "empty_position"; trader: string }
  | { event: "tg_subscribe_click"; location: "hero" | "consensus_card" | "sidebar" | "notifications_channel" | "notifications_bot" | "sources" };
type EventRow = Fields & {name:string;page:string;at:number;id:string};
const endpoint = "/api/analytics";
const sessionKey = "pw.usage-session";
const queue: EventRow[] = [];
let active = false, timer = 0, session = "", last = 0;
export const choiceKey = "pw.usage-choice";
export function choice() {
  try { return localStorage.getItem(choiceKey) ?? ""; } catch { return "reject"; }
}
export function setActive(allowed:boolean) {
  active = allowed;
  if (!allowed || choice() !== "accept") {
    queue.length=0;
    clearTimeout(timer);
    timer=0;
    session="";
    try { sessionStorage.removeItem(sessionKey); } catch {}
  }
}

function sessionId() {
  const now = Date.now();
  try {
    const stored = sessionStorage.getItem(sessionKey);
    if (stored) [session,last] = JSON.parse(stored);
  } catch {}
  if (typeof session!=="string" || !/^[a-f0-9-]{36}$/.test(session) || !Number.isFinite(last) || now-last >= 1800000) {
    if(queue.length)flush();
    session = crypto.randomUUID();
  }
  last=now;
  try { sessionStorage.setItem(sessionKey,JSON.stringify([session,last])); } catch {}
  return session;
}

export function usageHeaders():Record<string,string> {
  return active && choice() === "accept" ? { "x-usage-session":sessionId() } : {};
}

export function flush() {
  clearTimeout(timer);
  timer=0;
  if (!active || !queue.length || choice() !== "accept") return;
  const body=JSON.stringify({session,events:queue.splice(0,8)});
  const send = () => fetch(endpoint,{ method:"POST",headers:{"Content-Type":"application/json"},body,keepalive:true });
  void send().then(r=>{
    if (r.status === 403) window.dispatchEvent(new Event("usage-expired"));
    if (r.status >= 500) throw Error();
  }).catch(()=>{if(active && choice()==="accept" && !document.hidden) void send().catch(()=>{});});
}
export function record(name:string,page:string,fields:Fields={}) {
  if (!active || document.hidden || choice() !== "accept") return;
  sessionId();
  const id=crypto.randomUUID();
  queue.push({...fields,id,name,page,at:Date.now()});
  if (queue.length >= 8 || name.endsWith("_start")) flush();
  else if(!timer) timer=window.setTimeout(flush,3500);
}

export function trackEvent(action: Action) {
  if (!active || document.hidden) return;
  const preference = choice();
  const anonymous = action.event === "switch_trader" || action.event === "cta_exchange_click" || action.event === "copy_ref_code";
  if (preference !== "accept" && !(preference === "" && anonymous)) return;
  try {
    const lang = document.documentElement.lang === "en" ? "en" : "zh";
    const url = "/api/telemetry";
    const body = new Blob([JSON.stringify({ ...action, path: location.pathname, lang })], { type: "application/json" });
    try {
      if (navigator.sendBeacon?.(url, body)) return;
    } catch { /* Fall back when the browser rejects the beacon. */ }
    void fetch(url, { method: "POST", body, keepalive: true }).catch(() => {});
  } catch { /* Analytics must never interrupt the action. */ }
}
