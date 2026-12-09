import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import Dashboard from "../dashboard";
import { profiles } from "../../lib/catalog";
import { defaultProfile, hasHistory, pageHref, pageTitle, resolveSection, siteName, siteUrl } from "../../lib/site";
import { activityFeed, positionFeed } from "../../lib/upstream";

type RouteProps = {
  params: Promise<{ section?: string[] }>;
  searchParams: Promise<{ account?: string | string[] }>;
};

async function readRoute({ params, searchParams }: RouteProps) {
  const [{ section = [] }, { account }] = await Promise.all([params, searchParams]);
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
  return { view, profile, channel, positions, title, description, canonical };
}

export async function generateMetadata(props: RouteProps): Promise<Metadata> {
  const { view, profile, title, description, canonical } = await readRoute(props);
  return {
    description, alternates: { canonical },
    robots: view === "history" && !hasHistory(profile) ? { index: false, follow: true } : undefined,
    openGraph: { type: "website", locale: "zh_CN", siteName, url: canonical, title, description },
    twitter: { card: "summary", title, description },
  };
}

export default async function Page(props: RouteProps) {
  const { view, profile, channel, positions, title, description, canonical } = await readRoute(props);
  const position = positions ? await positionFeed(profile, view === "history" ? "history" : "current") : undefined;
  const activity = view === "activity" ? await activityFeed(channel, 0) : undefined;
  const website = { "@type": "WebSite", "@id": siteUrl + "/#website", url: siteUrl + "/", name: siteName, alternateName: "Aoying Position Watch" };
  const webpage = { "@type": view === "sources" ? "AboutPage" : "CollectionPage", url: canonical, name: title, description,
    inLanguage: "zh-CN", isPartOf: { "@id": website["@id"] }, ...(view === "activity" ? { isBasedOn: channel.source } : {}) };
  return <>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({ "@context": "https://schema.org", "@graph": [website, webpage] }).replace(/</g, "\\u003c") }} />
    <Dashboard key={`${view}/${profile.key}/${channel.key}`} view={view} selected={profile} channel={channel} position={position} activity={activity} />
  </>;
}
