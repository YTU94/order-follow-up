import type { Metadata, ResolvingMetadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { findTopic } from "../../lib/topics";
import { topicMetadata } from "../../lib/topic-route";
import { readTopic } from "../../lib/topic-data";
import { TopicView } from "../topic-view";
import Dashboard from "../dashboard";
import { profiles } from "../../lib/catalog";
import { dashboardMetadata, defaultProfile, historyTab, pageHref, resolveSection, siteName, siteUrl } from "../../lib/site";
import { activityFeed, overviewFeed, positionFeed } from "../../lib/upstream";
import { readConsensus } from "../../lib/consensus";

type RouteProps = {
  params: Promise<{ section?: string[] }>;
  searchParams: Promise<{ account?: string | string[]; symbol?: string | string[]; tab?: string | string[] }>;
};

async function readRoute({ params, searchParams }: RouteProps) {
  const [{ section = [] }, { account, symbol, tab }] = await Promise.all([params, searchParams]);
  const route = resolveSection(section);
  if (!route) notFound();
  const { view, channel } = route;
  const positions = view === "overview" || view === "history";
  const initialQuery = positions && typeof symbol === "string" && /^[A-Z0-9_-]{2,48}$/.test(symbol) ? symbol : "";
  if (account === "liuyuan_private") {
    const destination = new URL(pageHref(view, "liuyuan", channel.key), siteUrl);
    if (view === "history" && (tab === "trades" || tab === "changes")) destination.searchParams.set("tab", tab);
    if (initialQuery) destination.searchParams.set("symbol", initialQuery);
    permanentRedirect(destination.pathname + destination.search);
  }
  const profile = profiles.find(item => item.key === account) ?? defaultProfile;
  if (section[1] === "x") permanentRedirect(pageHref(view, profile.key));
  return { view, profile, channel, tab: view === "history" ? historyTab(profile, tab) : undefined };
}

export async function generateMetadata(props: RouteProps, parent: ResolvingMetadata): Promise<Metadata> {
  const topic = findTopic((await props.params).section ?? []);
  if (topic) return topicMetadata(topic);
  const { view, profile, channel } = await readRoute(props);
  const { title, description, canonical } = dashboardMetadata(view, profile, channel);
  const { openGraph, twitter } = await parent;
  return {
    description, alternates: { canonical },
    openGraph: { type: "website", locale: "zh_CN", siteName, url: canonical, title, description, images: openGraph?.images },
    twitter: { card: "summary_large_image", title, description, images: twitter?.images },
  };
}

export default async function Page(props: RouteProps) {
  const topic = findTopic((await props.params).section ?? []);
  if (topic) return <TopicView topic={topic} accounts={await readTopic(topic)} />;
  const { view, profile, channel, tab } = await readRoute(props);
  const [overview, history, activity, consensus] = await Promise.all([
    view === "overview" || tab === "trades" || tab === "changes" ? overviewFeed(profile) : undefined,
    tab === "closed" ? positionFeed(profile, "history") : undefined,
    view === "activity" ? activityFeed(channel, 0) : undefined,
    view === "overview" ? readConsensus() : undefined,
  ]);
  return <Dashboard view={view} initialProfile={profile} channel={channel}
    position={view === "overview" ? overview?.current : history} initialChanges={overview?.changes} activity={activity} consensus={consensus} />;
}
