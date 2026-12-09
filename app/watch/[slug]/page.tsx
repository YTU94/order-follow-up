import { readTopic } from "../../../lib/topic-data";
import { requireTopic, topicMetadata, type TopicRouteProps } from "../../../lib/topic-route";
import { TopicView } from "../../topic-view";

export async function generateMetadata({ params }: TopicRouteProps) {
  return topicMetadata(await requireTopic("watch", params));
}

export default async function Page({ params }: TopicRouteProps) {
  const topic = await requireTopic("watch", params);
  return <TopicView topic={topic} accounts={await readTopic(topic)} />;
}
