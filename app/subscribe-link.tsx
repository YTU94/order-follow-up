"use client";
import { tgChannelUrl } from "../lib/site-config";
import { trackEvent } from "../lib/analytics/client";
import Link from "next/link";
import { Bell, Send } from "lucide-react";
import { deepLink } from "../lib/telegram/targets";
import { useLanguage } from "./language";

export function SubscribeLink({ targetId }: { targetId: string }) {
  const { language } = useLanguage();
  const en = language === "en";
  const href = tgChannelUrl || deepLink(targetId);
  return <div className="subscribe-actions">
    {href && <a className="subscribe-link subscribe-telegram" href={href}
      title={tgChannelUrl ? (en ? "Opens and closes checked every minute · Daily consensus reports · Ad-free" : "每分钟检查开平仓 · 每日共识战报 · 无广告") : undefined}
      onClick={() => trackEvent({ event: "tg_subscribe_click", location: "hero" })}
      rel="noopener noreferrer" target="_blank"><Send size={15} aria-hidden="true" />
      {tgChannelUrl ? (en ? "Free TG Alerts" : "免费订阅 TG 异动频道") : (en ? "TG bot" : "TG 机器人")}</a>}
    <Link className="subscribe-link" prefetch={false} href={`/notifications?target=${encodeURIComponent(targetId)}`}
      title={en ? "Feishu, DingTalk, WeChat, Discord, Bark" : "飞书、钉钉、微信、Discord、Bark"}>
      <Bell size={16} aria-hidden="true" />{en ? "Notification settings" : "站内通知设置"}
    </Link>
  </div>;
}
