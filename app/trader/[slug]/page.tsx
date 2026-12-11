import { readTraderTopic } from "../../../lib/topic-data";
import { requireTopic, topicMetadata, type TopicRouteProps } from "../../../lib/topic-route";
import { TopicView } from "../../topic-view";

export async function generateMetadata({ params }: TopicRouteProps) {
  return topicMetadata(await requireTopic("trader", params));
}

export default async function Page({ params }: TopicRouteProps) {
  const topic = await requireTopic("trader", params);
  const { accounts, stats } = await readTraderTopic(topic);
  return <TopicView topic={topic} accounts={accounts} stats={stats} />;
}
