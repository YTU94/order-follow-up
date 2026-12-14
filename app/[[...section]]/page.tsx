import type { Metadata, ResolvingMetadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { findTopic } from "../../lib/topics";
import { topicMetadata } from "../../lib/topic-route";
import { readTopic } from "../../lib/topic-data";
import { TopicView } from "../topic-view";
import Dashboard from "../dashboard";
import { profiles } from "../../lib/catalog";
import { defaultProfile, hasHistory, pageHref, pageTitle, resolveSection, siteName, siteUrl } from "../../lib/site";
import { activityFeed, positionFeed } from "../../lib/upstream";
import { savedPositions } from "../../lib/saved-positions";
import { summarizePositions } from "../../lib/consensus";
import { followMarks } from "../../lib/follows/market";
import { followBindingCookieNames, followSessionCookieNames } from "../../lib/follows/identity";
import { cookies } from "next/headers";

type RouteProps = {
  params: Promise<{ section?: string[] }>;
  searchParams: Promise<{ account?: string | string[]; symbol?: string | string[] }>;
};

async function readRoute({ params, searchParams }: RouteProps) {
  const [{ section = [] }, { account, symbol }] = await Promise.all([params, searchParams]);
  const route = resolveSection(section);
  if (!route) notFound();
  const { view, channel } = route;
  const positions = view === "overview" || view === "history";
  const initialQuery = positions && typeof symbol === "string" && /^[A-Z0-9_-]{2,48}$/.test(symbol) ? symbol : "";
  if (account === "liuyuan_private") {
    const destination = new URL(pageHref(view, "liuyuan", channel.key), siteUrl);
    if (initialQuery) destination.searchParams.set("symbol", initialQuery);
    permanentRedirect(destination.pathname + destination.search);
  }
  const profile = profiles.find(item => item.key === account) ?? defaultProfile;
  if (section[1] === "x") permanentRedirect(pageHref(view, profile.key));
  const canonical = siteUrl + pageHref(view, positions ? profile.key : defaultProfile.key, channel.key);
  const title = pageTitle(view, profile, channel);
  const description = view === "overview" ? `查看${profile.name}在${profile.platform}的公开合约持仓、方向、数量和浮动盈亏，附数据来源与最近同步时间。` :
    view === "history" ? `按日期、合约和方向查看${profile.name}在${profile.platform}的公开平仓记录，核对平仓时间、价格与数据口径。` :
    view === "activity" ? `浏览${channel.name}的${channel.kind === "post" ? "X 原帖" : channel.kind === "signal" ? "交易员信号" : "公开消息"}，按北京时间查看摘录、配图和来源。` :
    "了解公开仓位、平仓信号、收益和动态的来源，区分交易所结算记录、检测快照与估算数据。";
  return { view, profile, channel, positions, title, description, canonical, initialQuery };
}

export async function generateMetadata(props: RouteProps, parent: ResolvingMetadata): Promise<Metadata> {
  const topic = findTopic((await props.params).section ?? []);
  if (topic) return topicMetadata(topic);
  const { view, profile, title, description, canonical } = await readRoute(props);
  const { openGraph, twitter } = await parent;
  return {
    description, alternates: { canonical },
    robots: view === "history" && !hasHistory(profile) ? { index: false, follow: true } : undefined,
    openGraph: { type: "website", locale: "zh_CN", siteName, url: canonical, title, description, images: openGraph?.images },
    twitter: { card: "summary_large_image", title, description, images: twitter?.images },
  };
}

export default async function Page(props: RouteProps) {
  const topic = findTopic((await props.params).section ?? []);
  if (topic) return <TopicView topic={topic} accounts={await readTopic(topic)} />;
  const { view, profile, channel, positions, title, description, canonical, initialQuery } = await readRoute(props);
  const [position, activity, saved, browserCookies] = await Promise.all([
    positions ? positionFeed(profile, view === "history" ? "history" : "current") : undefined,
    view === "activity" ? activityFeed(channel, 0) : undefined,
    view === "overview" ? savedPositions() : undefined,
    view === "overview" ? cookies() : undefined,
  ]);
  const consensus = saved ? summarizePositions(saved, Date.now()) : undefined;
  const hasCookie = (names: readonly string[]) => names.some(name => browserCookies?.has(name));
  const website = { "@type": "WebSite", "@id": siteUrl + "/#website", url: siteUrl + "/", name: siteName, alternateName: "Aoying Position Watch" };
  const webpage = { "@type": view === "sources" ? "AboutPage" : "CollectionPage", url: canonical, name: title, description,
    inLanguage: "zh-CN", isPartOf: { "@id": website["@id"] }, ...(view === "activity" ? { isBasedOn: channel.source } : {}) };
  return <>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({ "@context": "https://schema.org", "@graph": [website, webpage] }).replace(/</g, "\\u003c") }} />
    <Dashboard key={`${view}/${profile.key}/${channel.key}/${initialQuery}`} initialQuery={initialQuery} view={view} selected={profile}
      channel={channel} position={position} activity={activity} consensus={consensus} initialMarks={saved && followMarks(saved)}
      sessionHint={hasCookie(followSessionCookieNames)} bindingHint={hasCookie(followBindingCookieNames)} />
  </>;
}
