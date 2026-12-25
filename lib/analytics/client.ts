"use client";

import type { FollowPlatform } from "../position-follow.ts";

type Fields = {
  account?:string; channel?:string; target?:string; entry?:string;
  location?:"position_row"|"footer"; exchange?:FollowPlatform; symbol?:string|null;
};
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
  if (!allowed) {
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
  return id;
}
export function switchTrader(key:string) {
  if(!active || choice()!=="accept")return;
  try { sessionStorage.setItem("pw.switch",JSON.stringify([key,Date.now()])); } catch {}
}
export function consumeSwitch(account:string) {
  try {
    const [key,at]=JSON.parse(sessionStorage.getItem("pw.switch") || "[]");
    sessionStorage.removeItem("pw.switch");
    return account===key && Date.now()-at < 30000 ? "manual":false;
  } catch {return false;}
}
