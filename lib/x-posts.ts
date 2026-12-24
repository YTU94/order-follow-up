import assert from "node:assert/strict";
import { rememberStatement } from "./statement-source.ts";
import { starChannel } from "./catalog.ts";
import { timeMs, type Activity, type ActivityReading } from "./model.ts";
import { activityText } from "./qwer.ts";

export function starPost(id: string, postedAt: number, body: string, photos: string[], forwarded: boolean) {
  if (!/^\d{8,24}$/.test(id) || !timeMs(postedAt) || postedAt > Date.now() + 60_000) return;
  const text = [...activityText(body, true)];
  const images = photos.filter(src => typeof src === "string" && /^https:\/\/pbs\.twimg\.com\/media\/[\w-]+\.(png|jpe?g|webp)$/i.test(src)).slice(0, 4);
  if (!text.length && !images.length) return;
  const item = { id, author: "@" + starChannel.handle, postedAt, url: starChannel.source + "/status/" + id,
    preview: text.slice(0, 88).join("") + (text.length > 88 ? "…" : ""), images };
  rememberStatement(item, text.join(""), forwarded);
  return item;
}

// X oEmbed verifies an individual public post, but does not list a profile's latest IDs or image URLs.
export async function verifiedStarPost(id: string, photos: string[], signal: AbortSignal) {
  assert.match(id, /^\d{19}$/);
  const url = starChannel.source + "/status/" + id;
  const response = await fetch("https://publish.x.com/oembed?omit_script=1&url=" + encodeURIComponent(url),
    { redirect: "error", signal });
  assert.ok(response.ok && response.headers.get("content-type")?.includes("application/json"), "X embed unavailable");
  const post = await response.json();
  assert.equal(post.author_url, starChannel.source);
  assert.equal(post.url, url);
  const html: string | undefined = post.html.match(/<p\b[^>]*>([\s\S]*?)<\/p>/)?.[1];
  assert.ok(html);
  assert.equal(/>pic\.twitter\.com\//.test(html), photos.length > 0, "Check original photos");
  const text = html.replace(/<br\s*\/?>/gi, "\n").replace(/<a\b[^>]*>pic\.twitter\.com\/\w+<\/a>/g, "")
    .replace(/<[^>]*>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"').replaceAll("&amp;", "&");
  const postedAt = Number((BigInt(id) >> 22n) + 1288834974657n);
  assert.ok(!/^RT\s+@/.test(text.trim()), "Reposts are not originals");
  const item = starPost(id, postedAt, text, photos, false);
  assert.ok(item && item.images.length === photos.length, "Invalid post or photo URL");
  return item;
}

// Expire before tomorrow's 01:31 UTC run even when today's read succeeded on a later retry.
export function starRefreshSeconds(now = Date.now()) {
  const second = Math.floor(now / 1000) % 86400;
  const next = (second < 91 * 60 ? 0 : 86400) + 91 * 60;
  return Math.max(1, next - second - 60);
}

function starSnapshot(posts: Iterable<Activity>, previous?: ActivityReading): ActivityReading {
  const items = new Map(previous?.snapshot?.items.map(item => [item.id, item]));
  for (const post of posts) items.set(post.id, post);
  return { state: "fresh", snapshot: { updatedAt: new Date().toISOString(),
    items: [...items.values()].sort((a, b) => b.postedAt - a.postedAt).slice(0, 30) } };
}

// Indexes supply candidate IDs and media only. Text and authorship come from X.
export async function indexedStarPosts(previous?: ActivityReading, signal = AbortSignal.timeout(18000)): Promise<ActivityReading> {
  const response = await fetch("https://ruf.st/btc7875/rss", { redirect: "error", cache: "no-store", signal });
  if (!response.ok || !response.headers.get("content-type")?.includes("application/rss+xml")) {
    throw new Error("Post index HTTP " + response.status);
  }
  const xml = await response.text();
  if (xml.length > 1_000_000 || !xml.includes("</channel>")) throw new Error("Invalid post index");
  const candidates = new Map<string, string[]>();
  for (const [item] of xml.matchAll(/<item>[\s\S]*?<\/item>/g)) {
    if (!item.includes("<dc:creator>@btc7875</dc:creator>") || /<blockquote\b|<title>(?:RT by|R to) @/i.test(item)) continue;
    const id = item.match(/<guid\b[^>]*>(\d{19})<\/guid>/)?.[1];
    if (!id || !item.includes("/btc7875/status/" + id)) continue;
    const photos = [...item.matchAll(/<img src="(https:\/\/pbs\.twimg\.com\/media\/[\w-]+\.\w+)"/g)].map(m => m[1]);
    candidates.set(id, photos);
  }
  const head = previous?.snapshot?.items[0];
  const newer = [...candidates.keys()].filter(id => !head || id > head.id).sort().reverse();
  if (head && newer.length > 8) throw new Error("Too many new posts to verify");
  if (!newer.length) {
    // A quiet day still requires a live timeline and a successful check of the current original.
    if (!head || !candidates.has(head.id)) throw new Error("Missing current X post");
    return starSnapshot([await verifiedStarPost(head.id, head.images ?? [], signal)], previous);
  }
  // oEmbed confirms that photos exist but omits their URLs. Check each post against a second public listing.
  const listing = await fetch("https://nitter.ip6arpa.uk/btc7875", { redirect: "error", cache: "no-store", signal });
  if (!listing.ok || !listing.headers.get("content-type")?.includes("text/html")) throw new Error("Post listing HTTP " + listing.status);
  const html = await listing.text();
  if (html.length > 1_000_000) throw new Error("Oversized post listing");
  const entries = html.split('<div class="timeline-item ').slice(1);
  const posts = await Promise.all(newer.slice(0, 8).map(id => {
    const entry = entries.find(row => row.includes('class="tweet-link" href="/btc7875/status/' + id + '#m"'));
    if (!entry || /class="(?:quote\b|replying-to|retweet-header)/.test(entry)) throw new Error("Unconfirmed original post");
    const photos = [...entry.matchAll(/class="still-image" href="(https:\/\/pbs\.twimg\.com\/media\/[\w-]+\.\w+)\?name=orig"/g)].map(m => m[1]);
    assert.deepEqual(photos, candidates.get(id), "Inconsistent X photos");
    return verifiedStarPost(id, photos, signal);
  }));
  return starSnapshot(posts, previous);
}

// Only parse JSON in the public originals timeline. Never execute page scripts or import quoted posts.
export function starPosts(html: string, previous?: ActivityReading): ActivityReading & { refreshFailed?: boolean } {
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
            typeof id !== "string" || !postedAt ||
            typeof post.details.full_text !== "string" || post.quoted_status_result || post.retweeted_status_result ||
            post.details.is_quote_status || post.details.in_reply_to_status_id_str) continue;
        const images: string[] = [];
        for (const media of post.media_entities2 ?? []) {
          if (media?.type === "photo") images.push(media.media_url_https);
        }
        const item = starPost(id, postedAt, post.details.full_text, images, false);
        if (item) items.set(id, item);
      }
    }
  }
  if (!items.size) throw new Error("X public posts unavailable");
  const last = previous?.snapshot?.items[0]?.postedAt ?? 0;
  if (previous?.snapshot && ![...items.values()].some(item => item.postedAt >= last)) {
    return { state: "stale", snapshot: previous.snapshot, refreshFailed: true };
  }
  return starSnapshot(items.values(), previous);
}
