import { channels, profiles, traderProfile, traderSlug, usesBinanceHistory, type Channel, type Profile } from "./catalog.ts";
import type { FollowPlatform } from "./position-follow.ts";
import { siteName } from "./site-config.ts";
import { siteUrl } from "./canonical.ts";

export { siteUrl, siteName };
export { siteNameEn } from "./site-config.ts";

export const siteDescription = "持仓方向、浮动盈亏与平仓历史，一处查看";
export const myFollowsPath = "/my-follows";
export const defaultProfile = profiles.find(profile => profile.key === "aoying-binance")!;
export type View = "overview" | "history" | "activity" | "sources";

export function traderHref(account: string, tab?: HistoryTab, symbol?: string) {
  const profile = profiles.find(item => item.key === account) ?? traderProfile(account);
  if (!profile) return "/";
  const query = new URLSearchParams();
  if (profile.platform === "OKX") query.set("platform", "okx");
  if (tab) query.set("tab", tab);
  if (symbol) query.set("symbol", symbol);
  return "/trader/" + traderSlug(profile) + (query.size ? "?" + query : "");
}

export function legacyTraderUrl(url: URL) {
  const accounts = url.searchParams.getAll("account");
  if (url.pathname !== "/" || accounts.length !== 1) return;
  const path = traderHref(accounts[0] === "liuyuan_private" ? "liuyuan" : accounts[0]);
  if (path === "/") return;
  const destination = new URL(path, url);
  for (const [key, value] of url.searchParams) {
    if (key !== "account" && key !== "platform") destination.searchParams.append(key, value);
  }
  return destination;
}

export function pageHref(view: View, account?: string, channel?: Channel["key"]) {
  if (view === "overview") return account ? traderHref(account) : "/";
  const path = view === "activity" && channel ? `/activity/${channel}` : `/${view}`;
  return !account || account === defaultProfile.key ? path : `${path}?account=${encodeURIComponent(account)}`;
}

export type HistoryTab = "closed" | "trades" | "changes";

export function historyTab(profile: Profile, tab?: string | string[]): HistoryTab {
  if (tab === "trades" || tab === "changes") return tab;
  return hasHistory(profile) ? "closed" : "changes";
}

export function historyHref(account: string, tab: HistoryTab, symbol?: string) {
  const url = new URL(pageHref("history", account), siteUrl);
  if (tab !== "closed") url.searchParams.set("tab", tab);
  if (symbol) url.searchParams.set("symbol", symbol);
  return url.pathname + url.search;
}

export function myFollowsHref(trader: string, position: string) {
  return `${myFollowsPath}?${new URLSearchParams({ trader, position })}`;
}

export function exchangeRegistrationHref(platform: FollowPlatform, code?: string) {
  if (!code || !/^[A-Za-z0-9_-]{1,64}$/.test(code)) return;
  if (platform === "okx") return "https://www.okx.com/join/" + code;
  if (platform === "binance") return "https://accounts.binance.com/en/register?ref=" + code;
}

export function reportHref(account: string, instrument: string, section: "current" | "history" | "changes") {
  const tab = section === "current" ? undefined : section === "history" ? "closed" : "changes";
  return traderHref(account, tab, instrument) + (section === "changes" ? "#changes" : "#positions-title");
}

export function resolveSection([section, subject, ...extra]: string[]) {
  if (extra.length) return null;
  if (section === "activity") {
    if (!subject) return { view: "activity" as const, channel: process.env.NEXT_PUBLIC_TRADER_TIMELINE === "off" ? channels[0] : undefined };
    const channel = channels.find(item => item.key === subject);
    return channel ? { view: "activity" as const, channel } : null;
  }
  if (!subject && (!section || section === "history" || section === "sources")) {
    return { view: (section ?? "overview") as View, channel: undefined };
  }
  return null;
}

export function hasHistory(profile: Profile) {
  return profile.key === defaultProfile.key || usesBinanceHistory(profile) || Boolean(profile.archiveKey || profile.okxCode);
}

export function hasChanges(profile: Profile) {
  return profiles.some(account => account.key === profile.key);
}

export function positionLabel(name: string, t = (s: string) => s) {
  const label = t("持仓");
  return t(name) + (label === "持仓" ? "" : " ") + label;
}

export function pageTitle(view: View, profile: Profile, channel?: Channel, t = (s: string) => s) {
  if (view === "overview" && profile.key === defaultProfile.key) return `${t("币安与 OKX 交易员持仓查询")} | ${t(siteName)}`;
  if (view === "overview") {
    const name = profile.key === "liuyuan" ? "鎏渊" : profile.name;
    const platform = profile.key === "liuyuan" ? t("币安公域") : t(profile.platform);
    return `${positionLabel(name, t)} | ${platform} · ${t("最新仓位与加减仓变化")} | ${t(siteName)}`;
  }
  const section = view === "activity" ? t(channel?.name ?? "发言与仓位时间轴") :
    view === "sources" ? t("数据来源") : `${t(profile.name)} · ${t(profile.platform)} · ${t("交易历史")}`;
  return `${section} | ${t(siteName)}`;
}

export function dashboardMetadata(view: View, profile: Profile, channel?: Channel) {
  const positions = view === "overview" || view === "history";
  const path = pageHref(view, positions && profile.key !== defaultProfile.key ? profile.key : undefined, channel?.key);
  const title = pageTitle(view, profile, channel);
  const description = view === "overview" && profile.key === defaultProfile.key ?
    "查询熬鹰资本、btc星辰、鎏渊、Eth孙满仓、爽翻天、Sky株式会社、智能操作星1号和星辰社区-意钦在币安或 OKX 的公开持仓。按账户查看多空方向、仓位变化、浮动盈亏与历史平仓记录，核对来源和更新时间。" :
    view === "overview" ? `查看${profile.name}在${profile.platform}的最新公开持仓、合约方向、数量与加减仓变化，附数据来源与最近同步时间。` :
    view === "history" ? `按合约和方向查看${profile.name}在${profile.platform}的最近交易与仓位变动，核对${hasHistory(profile) ? "平仓记录、" : ""}开仓和加减仓的时间与来源。` :
    view === "activity" && channel ? `浏览${channel.name}，按北京时间查看摘录、配图和来源。` :
    view === "activity" ? "按时间对照实盘交易员的公开发言、开仓、加减仓和平仓记录，查看关联仓位和原帖。" :
    "了解公开仓位、平仓信号、收益和动态的来源，区分交易所结算记录、检测快照与估算数据。";
  return { title, description, path, canonical: siteUrl + path };
}
