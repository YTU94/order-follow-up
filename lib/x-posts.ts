import { rememberStatement } from "./statement-source.ts";
import { starChannel } from "./catalog.ts";
import { timeMs, type Activity, type ActivityReading } from "./model.ts";
import { activityText } from "./qwer.ts";

// Only parse JSON in the public originals timeline. Never execute page scripts or import quoted posts.
export function starPosts(html: string, previous?: ActivityReading): ActivityReading {
  if (html.length > 3_000_000) throw new Error("Oversized X page");
  const items = new Map<string, Activity>();
  for (const [, encoded] of html.matchAll(/value:("(?:[^"\\]|\\.)*")/g)) {
    if (!encoded.includes("profile_user_originals_timeline")) continue;
    const user = JSON.parse(JSON.parse(encoded))?.data?.user_result_by_screen_name?.result;
    const timeline = user?.profile_user_originals_timeline?.timeline;
    for (const instruction of timeline?.instructions ?? []) {
      for (const entry of instruction.entries ?? []) {
        const post = entry?.content?.itemContent?.tweet_results?.result;
        const author = post?.core?.user_results?.result;
        const id = post?.rest_id;
        const postedAt = timeMs(post?.details?.created_at_ms);
        if (author?.core?.screen_name?.toLowerCase() !== starChannel.handle || author.privacy?.protected ||
            typeof id !== "string" || !/^\d{8,24}$/.test(id) || !postedAt || postedAt > Date.now() + 60_000 ||
            typeof post.details.full_text !== "string") continue;
        const text = [...activityText(post.details.full_text, true)];
        const images: string[] = [];
        for (const media of post.media_entities2 ?? []) {
          const src = media?.media_url_https;
          if (media?.type === "photo" && typeof src === "string" && /^https:\/\/pbs\.twimg\.com\/media\/[\w-]+\.(png|jpe?g|webp)$/i.test(src)) images.push(src);
        }
        if (!text.length && !images.length) continue;
        items.set(id, { id, author: "@" + starChannel.handle, postedAt, url: starChannel.source + "/status/" + id,
          preview: text.slice(0, 88).join("") + (text.length > 88 ? "…" : ""), images: images.slice(0, 4) });
        rememberStatement(items.get(id)!,text.join(""),Boolean(post.quoted_status_result || post.retweeted_status_result || post.details.is_quote_status));
      }
    }
  }
  if (!items.size) throw new Error("X public posts unavailable");
  const incoming = [...items.values()].sort((a, b) => b.postedAt - a.postedAt);
  if (previous?.snapshot && previous.snapshot.items[0]?.postedAt > incoming[0].postedAt) return { state: "stale", snapshot: previous.snapshot };
  return { state: "fresh", snapshot: { updatedAt: new Date().toISOString(), items: incoming.slice(0, 30) } };
}
