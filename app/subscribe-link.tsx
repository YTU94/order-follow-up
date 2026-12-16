"use client";
import { record } from "../lib/analytics/client";
import { Bell } from "lucide-react";
import { deepLink } from "../lib/telegram/targets";
import { useLanguage } from "./language";

export function SubscribeLink({ targetId }: { targetId: string }) {
  const { language } = useLanguage();
  const href = deepLink(targetId);
  return href && <a className="subscribe-link" href={href} onClick={event=>{
    const id=record("subscribe_start","overview",{target:targetId,entry:"telegram"});
    const link=event.currentTarget;
    if(id) {
      link.href=href+"-"+id;
      setTimeout(()=>{if(link.href.endsWith(id))link.href=href;},0);
    }
  }} rel="noopener noreferrer" target="_blank"><Bell size={16} aria-hidden="true" />
    {language === "en" ? "Subscribe to position alerts" : "订阅实时异动"}</a>;
}
