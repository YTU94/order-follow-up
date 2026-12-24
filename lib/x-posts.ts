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

async function publicIndex(url: string, type: string) {
  const response = await fetch(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000) });
  if (!response.ok || !response.headers.get("content-type")?.includes(type)) throw new Error("Index HTTP " + response.status);
  const text = await response.text();
  if (text.length > 1_000_000) throw new Error("Oversized post index");
  return text;
}

// Indexes supply candidate IDs and media only. Text and authorship come from X.
export async function indexedStarPosts(previous?: ActivityReading, signal = AbortSignal.timeout(18000)): Promise<ActivityReading> {
  const [rss, listing] = await Promise.allSettled([
    publicIndex("https://ruf.st/btc7875/rss", "application/rss+xml"),
    publicIndex("https://nitter.ip6arpa.uk/btc7875", "text/html"),
  ]);
  const xml = rss.status === "fulfilled" && rss.value.includes("</channel>") ? rss.value : "";
  const html = listing.status === "fulfilled" ? listing.value : "";
  const feeds = new Map<string, string[]>(), pages = new Map<string, string[]>();
  const excluded = new Set<string>();
  for (const [item] of xml.matchAll(/<item>[\s\S]*?<\/item>/g)) {
    const id = item.match(/<guid\b[^>]*>(\d{19})<\/guid>/)?.[1];
    if (!id || !item.includes("<dc:creator>@btc7875</dc:creator>") || !item.includes("/btc7875/status/" + id)) continue;
    if (/<blockquote\b|<title>(?:RT by|R to) @/i.test(item)) excluded.add(id);
    feeds.set(id, [...item.matchAll(/<img src="(https:\/\/pbs\.twimg\.com\/media\/[\w-]+\.\w+)"/g)].map(m => m[1]));
  }
  for (const entry of html.split('<div class="timeline-item ').slice(1)) {
    const id = entry.match(/class="tweet-link" href="\/btc7875\/status\/(\d{19})#m"/)?.[1];
    if (!id) continue;
    if (/class="(?:quote\b|replying-to|retweet-header)/.test(entry)) excluded.add(id);
    pages.set(id, [...entry.matchAll(/class="still-image" href="(https:\/\/pbs\.twimg\.com\/media\/[\w-]+\.\w+)\?name=orig"/g)].map(m => m[1]));
  }
  const ids = new Set([...feeds.keys(), ...pages.keys()]);
  for (const id of excluded) ids.delete(id);
  const old = previous?.snapshot?.items ?? [];
  const head = old[0];
  const toVerify = [...ids].filter(id => !head || id > head.id).sort().reverse();
  if (head && toVerify.length > 8) throw new Error("Too many new posts to verify");
  if (!toVerify.length) {
    // A quiet day still requires a live timeline and a successful check of the current original.
    if (!head || !ids.has(head.id)) throw new Error("Missing current X post");
    toVerify.push(head.id);
  }
  for (const post of old) {
    if (post.pendingImages && ids.has(post.id) && feeds.has(post.id) && pages.has(post.id) && !toVerify.includes(post.id)) toVerify.push(post.id);
  }
  const posts = await Promise.all(toVerify.slice(0, 8).map(async id => {
    if (id === head?.id && !head.pendingImages) return verifiedStarPost(id, head.images ?? [], signal);
    const feed = feeds.get(id), page = pages.get(id);
    if (feed && page) assert.deepEqual(feed, page, "Inconsistent X photos");
    const photos = feed ?? page ?? [];
    const post = await verifiedStarPost(id, photos, signal);
    // oEmbed confirms photo presence only. Keep uncorroborated URLs out of the public snapshot.
    if (photos.length && (!feed || !page)) {
      if (!post.preview) throw new Error("Unverified image-only post");
      Object.assign(post, { images: [], pendingImages: photos.length });
    }
    return post;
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
