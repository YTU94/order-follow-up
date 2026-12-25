import { findTopic } from "../../../../lib/topics";
import { readConsensus } from "../../../../lib/consensus";
import { reportKey } from "../../../../lib/telegram/channel-report";
import { consensusShareImage, topicShareImage } from "../../../../lib/share-image";

export async function GET(_: Request, { params }: { params: Promise<{ kind: string; slug: string }> }) {
  const { kind, slug } = await params;
  if (kind === "consensus" && /^[a-f0-9]{20}$/.test(slug)) {
    const { snapshot: { current } } = await readConsensus();
    // Never attach a changed ranking to a caption already sent to Telegram.
    if (!current.included || reportKey(current) !== slug) return new Response(null, { status: 404 });
    return consensusShareImage(current);
  }
  const topic = findTopic([kind, slug]);
  if (!topic) return new Response(null, { status: 404 });
  return topicShareImage(topic, { "Cache-Control": "public, max-age=86400, s-maxage=604800" });
}
