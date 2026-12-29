import type { Metadata } from "next";
import { pageMetadata } from "../../lib/page-metadata";
import { notFound, permanentRedirect } from "next/navigation";
import { findTopic } from "../../lib/topics";
import { topicMetadata } from "../../lib/topic-route";
import { readTopic } from "../../lib/topic-data";
import { TopicView } from "../topic-view";
import Dashboard from "../dashboard";
import { positionSymbol } from "../../lib/model";
import { profiles } from "../../lib/catalog";
import { dashboardMetadata, defaultProfile, historyTab, pageHref, resolveSection, siteUrl } from "../../lib/site";
import { activityFeed, overviewFeed, positionFeed } from "../../lib/upstream";
import { readConsensus } from "../../lib/consensus";
import { preferredProfile } from "../../lib/consensus-view";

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
  const initialQuery = positions && typeof symbol === "string" && positionSymbol.test(symbol) ? symbol : "";
  if (account === "liuyuan_private") {
    const destination = new URL(pageHref(view, "liuyuan", channel?.key), siteUrl);
    if (view === "history" && (tab === "trades" || tab === "changes")) destination.searchParams.set("tab", tab);
    if (initialQuery) destination.searchParams.set("symbol", initialQuery);
    permanentRedirect(destination.pathname + destination.search);
  }
  const profile = profiles.find(item => item.key === account) ?? defaultProfile;
  return { view, profile, channel, auto: !account && !initialQuery, tab: view === "history" ? historyTab(profile, tab) : undefined };
}

export async function generateMetadata(props: RouteProps): Promise<Metadata> {
  const topic = findTopic((await props.params).section ?? []);
  if (topic) return topicMetadata(topic);
  const { view, profile, channel } = await readRoute(props);
  const { title, description, path } = dashboardMetadata(view, profile, channel);
  return pageMetadata(path, title, description);
}

export default async function Page(props: RouteProps) {
  const topic = findTopic((await props.params).section ?? []);
  if (topic) return <TopicView topic={topic} accounts={await readTopic(topic)} />;
  const { view, profile, channel, tab, auto } = await readRoute(props);
  if (view === "overview") {
    if (process.env.CF_BUILD_OVERVIEWS === "1") return <Dashboard view={view} initialProfile={profile} />;
    const consensus = await readConsensus();
    const selected = auto ? preferredProfile(consensus.snapshot.current.accounts) : profile;
    const overview = await overviewFeed(selected);
    return <Dashboard view={view} initialProfile={selected} position={overview.current} initialChanges={overview.changes} consensus={consensus} />;
  }
  const [overview, history, activity] = await Promise.all([
    tab === "trades" || tab === "changes" ? overviewFeed(profile) : undefined,
    tab === "closed" ? positionFeed(profile, "history") : undefined,
    channel ? activityFeed(channel, 0) : undefined,
  ]);
  return <Dashboard view={view} initialProfile={profile} channel={channel}
    position={history} initialChanges={overview?.changes} activity={activity} />;
}
