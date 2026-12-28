import { readConsensus } from "../../../lib/consensus";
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
  const history = tab === "closed" || tab === "trades" || tab === "changes";
  const [{ stats, current, closed, changes }, consensus] = await Promise.all([
    readTraderTopic(topic, profile, tab === "closed"), history ? undefined : readConsensus(),
  ]);
  return <Dashboard trader={topic} view={history ? "history" : "overview"} initialProfile={profile} channel={channels[0]}
    position={history ? closed : current} initialChanges={changes} consensus={consensus}>
    <TopicDetails topic={topic} stats={stats} />
  </Dashboard>;
}
