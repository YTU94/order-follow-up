import assert from "node:assert/strict";
import { rememberStatement } from "./statement-source.ts";
import type { ActivitySource } from "./catalog.ts";
import { timeMs, type Activity, type ActivityReading } from "./model.ts";
import { activityText } from "./qwer.ts";

export type XChannel = Extract<ActivitySource, { kind: "post" }>;
export const xRefreshSeconds = 110;
const photo = /^https:\/\/pbs\.twimg\.com\/media\/[\w-]+\.(png|jpe?g|webp)$/i;
type Limits = Record<string, number>;
export type XReading = ActivityReading & {
  poll?: { checkedAt: string; failures: number; source?: string; limits: Limits; firstSeenAt?: string };
  retrySeconds?: number;
  refreshFailed?: true;
};

// Do not let legacy proxy links reach the browser or count as verified photos.
export function publicXItems(items: Activity[]) {
  return items.map(item => item.images?.some(url => !photo.test(url))
    ? { ...item, images: [], pendingImages: item.images.length } : item);
}

async function request(url: string, accept: string, signal: AbortSignal, limits: Limits) {
  const host = new URL(url).hostname;
  if (limits[host] > Date.now()) throw new Error("Source cooling down");
  const response = await fetch(url, { cache: "no-store", redirect: "error", headers: { Accept: accept }, signal });
  if (response.status === 429) {
    const retry = response.headers.get("Retry-After")?.trim() ?? "";
    const until = /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
    limits[host] = Number.isFinite(until) && until > Date.now() ? until : Date.now() + 300_000;
  }
  if (!response.ok || !response.headers.get("content-type")?.includes(accept)) {
    await response.body?.cancel();
    throw new Error(host + " HTTP " + response.status);
  }
  return response;
}

export function xPost(channel: XChannel, id: string, postedAt: number, body: string, photos: string[], forwarded: boolean) {
  if (!/^\d{8,24}$/.test(id) || !timeMs(postedAt) || postedAt > Date.now() + 60_000) return;
  const text = [...activityText(body, true)];
  const images = photos.filter(src => typeof src === "string" && photo.test(src)).slice(0, 4);
  if (!text.length && !images.length) return;
  const item = { id, author: "@" + channel.handle, postedAt, url: channel.source + "/status/" + id,
    preview: text.slice(0, 88).join("") + (text.length > 88 ? "…" : ""), images };
  rememberStatement(item, text.join(""), forwarded);
  return item;
}

// X oEmbed verifies an individual public post, but does not list a profile's latest IDs or image URLs.
export async function verifyXPost(channel: XChannel, id: string, photos: string[], signal: AbortSignal, limits: Limits = {}) {
  assert.match(id, /^\d{19}$/);
  const url = channel.source + "/status/" + id;
  const response = await request("https://publish.x.com/oembed?omit_script=1&url=" + encodeURIComponent(url),
    "application/json", signal, limits);
  const post = await response.json();
  assert.equal(post.author_url, channel.source);
  assert.equal(post.url, url);
  const html: string | undefined = post.html.match(/<p\b[^>]*>([\s\S]*?)<\/p>/)?.[1];
  assert.ok(html);
  assert.equal(/>pic\.twitter\.com\//.test(html), photos.length > 0, "Check original photos");
  const text = html.replace(/<br\s*\/?>/gi, "\n").replace(/<a\b[^>]*>pic\.twitter\.com\/\w+<\/a>/g, "")
    .replace(/<[^>]*>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"').replaceAll("&amp;", "&");
  const postedAt = Number((BigInt(id) >> 22n) + 1288834974657n);
  assert.ok(!/^RT\s+@/.test(text.trim()), "Reposts are not originals");
  const item = xPost(channel, id, postedAt, text, photos, false);
  assert.ok(item && item.images.length === photos.length, "Invalid post or photo URL");
  return item;
}

function mergeXSnapshot(posts: Iterable<Activity>, previous?: ActivityReading): ActivityReading {
  const items = new Map(publicXItems(previous?.snapshot?.items ?? []).map(item => [item.id, item]));
  for (const post of posts) items.set(post.id, post);
  return { state: "fresh", snapshot: { updatedAt: new Date().toISOString(),
    items: [...items.values()].sort((a, b) => b.postedAt - a.postedAt).slice(0, 30) } };
}

async function publicIndex(url: string, type: string, limits: Limits) {
  const response = await request(url, type, AbortSignal.timeout(8000), limits);
  const text = await response.text();
  if (text.length > 1_000_000) throw new Error("Oversized post index");
  return text;
}

// Indexes supply candidate IDs and media only. Text and authorship come from X.
export async function indexedXPosts(channel: XChannel, previous?: ActivityReading, limits: Limits = {}): Promise<ActivityReading> {
  const [rss, listing] = await Promise.allSettled([
    publicIndex("https://ruf.st/" + channel.handle + "/rss", "application/rss+xml", limits),
    publicIndex("https://nitter.ip6arpa.uk/" + channel.handle, "text/html", limits),
  ]);
  const xml = rss.status === "fulfilled" && rss.value.includes("</channel>") ? rss.value : "";
  const html = listing.status === "fulfilled" ? listing.value : "";
  const feeds = new Map<string, string[]>(), pages = new Map<string, string[]>();
  const excluded = new Set<string>();
  for (const [item] of xml.matchAll(/<item>[\s\S]*?<\/item>/g)) {
    const id = item.match(/<guid\b[^>]*>(\d{19})<\/guid>/)?.[1];
    if (!id || !item.includes("<dc:creator>@" + channel.handle + "</dc:creator>") || !item.includes("/" + channel.handle + "/status/" + id)) continue;
    if (/<blockquote\b|<title>(?:RT by|R to) @/i.test(item)) excluded.add(id);
    feeds.set(id, [...item.matchAll(/<img src="(https:\/\/pbs\.twimg\.com\/media\/[\w-]+\.\w+)"/g)].map(m => m[1]));
  }
  for (const entry of html.split('<div class="timeline-item ').slice(1)) {
    const link = entry.match(/class="tweet-link" href="\/(\w+)\/status\/(\d{19})#m"/);
    if (!link || link[1] !== channel.handle) continue;
    const id = link[2];
    if (/class="(?:quote\b|replying-to|retweet-header)/.test(entry)) excluded.add(id);
    pages.set(id, [...entry.matchAll(/class="still-image" href="(https:\/\/pbs\.twimg\.com\/media\/[\w-]+\.\w+)\?name=orig"/g)].map(m => m[1]));
  }
  const ids = new Set([...feeds.keys(), ...pages.keys()]);
  for (const id of excluded) ids.delete(id);
  const old = publicXItems(previous?.snapshot?.items ?? []);
  const head = old[0];
  const known = new Set(old.map(item => item.id));
  // Keep a short overlap for delayed indexing, without replaying the whole timeline.
  const floor = old.slice(0, 3).at(-1)?.id;
  const unseen = [...ids].filter(id => !known.has(id) && (!floor || id > floor)).sort();
  if (!ids.size || (head && !ids.has(head.id) && !unseen.some(id => id > head.id))) throw new Error("Missing current X post");
  const toVerify = head ? unseen.slice(0, 8) : unseen.slice(-8);
  for (const post of old) {
    if (post.pendingImages && ids.has(post.id) && feeds.has(post.id) && pages.has(post.id)) toVerify.push(post.id);
  }
  const signal = AbortSignal.timeout(9000);
  const posts = await Promise.all(toVerify.slice(0, 8).map(async id => {
    const feed = feeds.get(id), page = pages.get(id);
    if (feed && page) assert.deepEqual(feed, page, "Inconsistent X photos");
    const photos = feed ?? page ?? [];
    const post = await verifyXPost(channel, id, photos, signal, limits);
    // oEmbed confirms photo presence only. Keep uncorroborated URLs out of the public snapshot.
    if (photos.length && (!feed || !page)) {
      if (!post.preview) throw new Error("Unverified image-only post");
      Object.assign(post, { images: [], pendingImages: photos.length });
    }
    return post;
  }));
  return mergeXSnapshot(posts, previous);
}

// Only parse JSON in the public originals timeline. Never execute page scripts or import quoted posts.
export function parseXPosts(channel: XChannel, html: string, previous?: ActivityReading): ActivityReading & { refreshFailed?: boolean } {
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
        if (author?.core?.screen_name?.toLowerCase() !== channel.handle.toLowerCase() || author.privacy?.protected ||
            typeof id !== "string" || !postedAt ||
            typeof post.details.full_text !== "string" || post.quoted_status_result || post.retweeted_status_result ||
            post.details.is_quote_status || post.details.in_reply_to_status_id_str) continue;
        const images: string[] = [];
        for (const media of post.media_entities2 ?? []) {
          if (media?.type === "photo") images.push(media.media_url_https);
        }
        const item = xPost(channel, id, postedAt, post.details.full_text, images, false);
        if (item) items.set(id, item);
      }
    }
  }
  if (!items.size) throw new Error("X public posts unavailable");
  const last = previous?.snapshot?.items[0]?.postedAt ?? 0;
  if (previous?.snapshot && ![...items.values()].some(item => item.postedAt >= last)) {
    return { state: "stale", snapshot: previous.snapshot, refreshFailed: true };
  }
  return mergeXSnapshot(items.values(), previous);
}

export async function collectXPosts(channel: XChannel, previous?: XReading): Promise<XReading> {
  const limits = Object.fromEntries(Object.entries(previous?.poll?.limits ?? {}).filter(([, until]) => until > Date.now()));
  const checkedAt = new Date().toISOString();
  let source = "profile";
  try {
    let reading: ActivityReading;
    try {
      const response = await request(channel.source, "text/html", AbortSignal.timeout(6000), limits);
      const result = parseXPosts(channel, await response.text(), previous);
      if (result.refreshFailed) throw new Error("Older timeline");
      reading = result;
    } catch {
      reading = await indexedXPosts(channel, previous, limits);
      source = "indexes";
    }
    const head = reading.snapshot?.items[0];
    const firstSeenAt = head && head.id !== previous?.snapshot?.items[0]?.id
      ? reading.snapshot?.updatedAt : previous?.poll?.firstSeenAt;
    return { ...reading, poll: { checkedAt, source, failures: 0, limits, firstSeenAt } };
  } catch (error) {
    console.warn(channel.key, "X collection failed", error instanceof Error ? error.message : "unavailable");
    const failures = (previous?.poll?.failures ?? 0) + 1;
    const poll = { ...previous?.poll, checkedAt, failures, limits };
    const retrySeconds = failures >= 5 ? 900 : failures >= 3 ? 300 : 15;
    return previous?.snapshot
      ? { state: "stale", snapshot: previous.snapshot, poll, retrySeconds, refreshFailed: true }
      : { state: "unavailable", snapshot: null, poll, retrySeconds, refreshFailed: true };
  }
}
