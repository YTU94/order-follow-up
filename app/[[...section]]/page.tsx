import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { findTopic, topicPath, topicText } from "../../lib/topics";
import { readTopic } from "../../lib/topic-data";
import { TopicView } from "../topic-view";
import Dashboard from "../dashboard";
import { profiles } from "../../lib/catalog";
import { defaultProfile, hasHistory, pageHref, pageTitle, resolveSection, siteName, siteUrl } from "../../lib/site";
import { activityFeed, positionFeed } from "../../lib/upstream";

type RouteProps = {
  params: Promise<{ section?: string[] }>;
  searchParams: Promise<{ account?: string | string[]; symbol?: string | string[] }>;
};

async function readRoute({ params, searchParams }: RouteProps) {
  const [{ section = [] }, { account, symbol }] = await Promise.all([params, searchParams]);
  const route = resolveSection(section);
  if (!route) notFound();
  const profile = profiles.find(item => item.key === account) ?? defaultProfile;
  const { view, channel } = route;
  if (section[1] === "x") permanentRedirect(pageHref(view, profile.key));
  const positions = view === "overview" || view === "history";
  const canonical = siteUrl + pageHref(view, positions ? profile.key : defaultProfile.key, channel.key);
  const title = pageTitle(view, profile, channel);
  const description = view === "overview" ? `查看${profile.name}在${profile.platform}的公开合约持仓、方向、数量和浮动盈亏，附数据来源与最近同步时间。` :
    view === "history" ? `按日期、合约和方向查看${profile.name}在${profile.platform}的公开平仓记录，核对平仓时间、价格与数据口径。` :
    view === "activity" ? `浏览${channel.name}的${channel.kind === "post" ? "X 原帖" : channel.kind === "signal" ? "交易员信号" : "公开消息"}，按北京时间查看摘录、配图和来源。` :
    "了解公开仓位、平仓信号、收益和动态的来源，区分交易所结算记录、检测快照与估算数据。";
  const initialQuery = positions && typeof symbol === "string" && /^[A-Z0-9_-]{2,48}$/.test(symbol) ? symbol : "";
  return { view, profile, channel, positions, title, description, canonical, initialQuery };
}

export async function generateMetadata(props: RouteProps): Promise<Metadata> {
  const topic = findTopic((await props.params).section ?? []);
  if (topic) {
    const { title, description } = topicText(topic);
    const path = topicPath(topic), url = siteUrl + path, image = siteUrl + "/cards" + path;
    return { description, alternates: { canonical: url }, openGraph: { type: "website", locale: "zh_CN", siteName, url, title, description,
      images: [{ url: image, width: 1200, height: 630, type: "image/png", alt: title }] },
      twitter: { card: "summary_large_image", title, description, images: [image] } };
  }
  const { view, profile, title, description, canonical } = await readRoute(props);
  return {
    description, alternates: { canonical },
    robots: view === "history" && !hasHistory(profile) ? { index: false, follow: true } : undefined,
    openGraph: { type: "website", locale: "zh_CN", siteName, url: canonical, title, description },
    twitter: { card: "summary", title, description },
  };
}

export default async function Page(props: RouteProps) {
  const topic = findTopic((await props.params).section ?? []);
  if (topic) return <TopicView topic={topic} accounts={await readTopic(topic)} />;
  const { view, profile, channel, positions, title, description, canonical, initialQuery } = await readRoute(props);
  const position = positions ? await positionFeed(profile, view === "history" ? "history" : "current") : undefined;
  const activity = view === "activity" ? await activityFeed(channel, 0) : undefined;
  const website = { "@type": "WebSite", "@id": siteUrl + "/#website", url: siteUrl + "/", name: siteName, alternateName: "Aoying Position Watch" };
  const webpage = { "@type": view === "sources" ? "AboutPage" : "CollectionPage", url: canonical, name: title, description,
    inLanguage: "zh-CN", isPartOf: { "@id": website["@id"] }, ...(view === "activity" ? { isBasedOn: channel.source } : {}) };
  return <>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({ "@context": "https://schema.org", "@graph": [website, webpage] }).replace(/</g, "\\u003c") }} />
    <Dashboard key={`${view}/${profile.key}/${channel.key}/${initialQuery}`} initialQuery={initialQuery} view={view} selected={profile} channel={channel} position={position} activity={activity} />
  </>;
}
