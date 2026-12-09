import { requireTopic, type TopicRouteProps } from "../../../lib/topic-route";
import { topicShareImage } from "../../../lib/share-image";

export { shareImageSize as size, shareImageType as contentType } from "../../../lib/share-image";
export const alt = "合约标的持仓预览";

export default async function Image({ params }: TopicRouteProps) {
  return topicShareImage(await requireTopic("watch", params));
}
