import { readConsensus } from "../../../lib/consensus";
import { readTraderTopic } from "../../../lib/topic-data";
import { requireTopic, topicMetadata, type TopicRouteProps } from "../../../lib/topic-route";
import { traderProfile } from "../../../lib/catalog";
import Dashboard from "../../dashboard";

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
  if (!history && process.env.CF_BUILD_OVERVIEWS === "1") {
    return <Dashboard trader={topic} view="overview" initialProfile={profile} />;
  }
  const [{ stats, current, closed, changes }, consensus] = await Promise.all([
    readTraderTopic(topic, profile, tab === "closed"), history ? undefined : readConsensus(),
  ]);
  return <Dashboard trader={topic} view={history ? "history" : "overview"} initialProfile={profile}
    position={history ? closed : current} initialChanges={changes} consensus={consensus} stats={stats} />;
}
