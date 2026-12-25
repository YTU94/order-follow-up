import { readTraderTopic } from "../../../lib/topic-data";
import { requireTopic, topicMetadata, type TopicRouteProps } from "../../../lib/topic-route";
import { channels, traderProfile } from "../../../lib/catalog";
import Dashboard from "../../dashboard";
import { TopicDetails } from "../../topic-view";

export async function generateMetadata({ params }: TopicRouteProps) {
  return topicMetadata(await requireTopic("trader", params));
}

export default async function Page({ params, searchParams }: TopicRouteProps & {
  searchParams: Promise<{ platform?: string; tab?: string }>;
}) {
  const topic = await requireTopic("trader", params);
  const { platform, tab } = await searchParams;
  const profile = traderProfile(topic.slug, platform);
  const events = tab === "trades" || tab === "changes";
  const history = tab === "closed" || events;
  const { accounts, stats, current, changes } = await readTraderTopic(topic, profile);
  const closed = accounts.find(account => account.profile.key === profile.key)?.history;
  return <Dashboard trader={topic} view={history ? "history" : "overview"} initialProfile={profile} channel={channels[0]}
    position={history ? closed ?? undefined : current} initialChanges={changes}>
    <TopicDetails topic={topic} accounts={accounts} stats={stats} expanded={history ? "history" : "current"} selected={events ? undefined : profile.key} />
  </Dashboard>;
}
