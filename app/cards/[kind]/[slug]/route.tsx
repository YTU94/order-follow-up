import { findTopic } from "../../../../lib/topics";
import { topicShareImage } from "../../../../lib/share-image";

export async function GET(_: Request, { params }: { params: Promise<{ kind: string; slug: string }> }) {
  const { kind, slug } = await params;
  const topic = findTopic([kind, slug]);
  if (!topic) return new Response(null, { status: 404 });
  return topicShareImage(topic, { "Cache-Control": "public, max-age=86400, s-maxage=604800" });
}
