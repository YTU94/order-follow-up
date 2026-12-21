import { channels, profiles, type Channel, type Profile } from "./catalog.ts";
import type { FollowPlatform } from "./position-follow.ts";

export const siteUrl = process.env.NEXT_PUBLIC_APP_URL || "https://linyi798.xyz";
export const siteName = "熬鹰仓位观察";
export const siteDescription = "持仓方向、浮动盈亏与平仓历史，一处查看";
export const myFollowsPath = "/my-follows";
export const defaultProfile = profiles.find(profile => profile.key === "aoying-binance")!;
export type View = "overview" | "history" | "activity" | "sources";

export function migrationTarget(hostname: string) {
  return /\.vercel\.app\.?$/i.test(hostname) ? "https://linyi798.xyz" : null;
}

export function pageHref(view: View, account = defaultProfile.key, channel: Channel["key"] = "x") {
  const path = view === "overview" ? "/" : view === "activity" && channel !== "x" ? `/activity/${channel}` : `/${view}`;
  return account === defaultProfile.key ? path : `${path}?account=${encodeURIComponent(account)}`;
}

export function myFollowsHref(trader: string, position: string) {
  return `${myFollowsPath}?${new URLSearchParams({ trader, position })}`;
}

export function exchangeRegistrationHref(platform: FollowPlatform, code?: string) {
  if (!code || !/^[A-Za-z0-9_-]{1,64}$/.test(code)) return;
  return platform === "okx" ? "https://www.okx.com/join/" + code : "https://accounts.binance.com/en/register?ref=" + code;
}

export function reportHref(account: string, instrument: string, section: "current" | "history" | "changes") {
  const url = new URL(pageHref(section === "history" ? "history" : "overview", account), siteUrl);
  url.searchParams.set("symbol", instrument);
  return url.pathname + url.search + (section === "changes" ? "#changes" : "#positions-title");
}

export function resolveSection([section, subject, ...extra]: string[]) {
  if (extra.length) return null;
  if (section === "activity") {
    const channel = channels.find(item => item.key === (subject ?? "x"));
    return channel ? { view: "activity" as const, channel } : null;
  }
  if (!subject && (!section || section === "history" || section === "sources")) {
    return { view: (section ?? "overview") as View, channel: channels[0] };
  }
  return null;
}

export function hasHistory(profile: Profile) {
  return profile.key === defaultProfile.key || profile.source === "binance" || Boolean(profile.archiveKey || profile.okxCode);
}

export function hasChanges(profile: Profile) {
  return profiles.some(account => account.key === profile.key);
}

export function pageTitle(view: View, profile: Profile, channel: Channel, t = (s: string) => s) {
  if (view === "overview" && profile.key === defaultProfile.key) return `${t("币安与 OKX 交易员持仓查询")} | ${t(siteName)}`;
  const section = view === "activity" && channel.kind === "post" ? t(channel.name) : view === "activity" ? `${t(channel.kind === "signal" ? "交易员信号" : "熬鹰")} · ${t(channel.name)}` :
    view === "sources" ? t("数据来源") : `${t(profile.name)} · ${t(profile.platform)} · ${t(view === "history" ? "历史持仓与平仓记录" : "最新持仓与仓位变化")}`;
  return `${section} | ${t(siteName)}`;
}
