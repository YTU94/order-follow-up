"use client";
import { tgChannelUrl } from "../lib/site-config";
import { trackEvent } from "../lib/analytics/client";
import Link from "next/link";
import { Bell, Send } from "lucide-react";
import { deepLink } from "../lib/telegram/targets";
import { useLanguage } from "./language";

export function SubscribeLink({ targetId }: { targetId: string }) {
  const { language } = useLanguage();
  const href = tgChannelUrl || deepLink(targetId);
  return <div className="subscribe-actions">
    <Link className="subscribe-link" prefetch={false} href={`/notifications?target=${encodeURIComponent(targetId)}`}
      onClick={() => trackEvent({ event: "tg_subscribe_click", location: "hero_alerts" })}
      title={language === "en" ? "Feishu, DingTalk, WeChat, Discord, Bark" : "飞书、钉钉、微信、Discord、Bark"}>
      <Bell size={16} aria-hidden="true" />{language === "en" ? "Subscribe" : "订阅异动"}
    </Link>
    {href && <a className="subscribe-link subscribe-telegram" href={href}
      onClick={() => trackEvent({ event: "tg_subscribe_click", location: "hero" })}
      rel="noopener noreferrer" target="_blank"><Send size={15} aria-hidden="true" />
      {language === "en" ? "Telegram" : "TG 订阅"}</a>}
  </div>;
}
