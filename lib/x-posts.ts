import { siteNameEn, siteUrl } from "./site-config.ts";
import assert from "node:assert/strict";
import { rememberStatement } from "./statement-source.ts";
import type { ActivitySource } from "./catalog.ts";
import { timeMs, type Activity, type ActivityReading } from "./model.ts";
import { activityText } from "./qwer.ts";

export type XChannel = Extract<ActivitySource, { kind: "post" }>;
export const xRefreshSeconds = 110;
const photo = /^https:\/\/pbs\.twimg\.com\/media\/[\w-]+\.(png|jpe?g|webp)$/i;
const postTime = (id: string) => Number(BigInt(id) >> 22n) + 1288834974657;
type Limits = Record<string, number>;
type Media = { token?: string; retryAt?: number; failures?: number; images?: string[] };
export type XReading = ActivityReading & {
  media?: Record<string, Media>;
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
  // The RSS provider requires readers to identify themselves. Keep the site and contact URL.
  const reader = accept === "application/rss+xml" ? "-RSS-Reader" : "";
  const response = await fetch(url, { cache: "no-store", redirect: "error", signal,
    headers: { Accept: accept, "User-Agent": `${siteNameEn.replace(/[^a-z0-9_-]/gi, "")}${reader}/1.0 (+${siteUrl}/sources)` } });
  if (response.status === 429) {
    const retry = response.headers.get("Retry-After")?.trim() ?? "";
    const until = /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
    limits[host] = Number.isFinite(until) && until > Date.now() ? until : Date.now() + 300_000;
  }
  if (!response.ok || !response.headers.get("content-type")?.includes(accept)) {
    await response.body?.cancel();
    if (reader) console.warn("X RSS unavailable", host, response.status);
    throw new Error(host + " HTTP " + response.status);
  }
  return response;
}

export function xPost(channel: XChannel, id: string, postedAt: number, body: string, photos: string[], forwarded: boolean, pendingImages = 0) {
  if (!/^\d{8,24}$/.test(id) || !timeMs(postedAt) || postedAt > Date.now() + 60_000) return;
  const text = [...activityText(body, true)];
  const images = photos.filter(src => typeof src === "string" && photo.test(src)).slice(0, 4);
  if (!text.length && !images.length && !pendingImages) return;
  const item = { id, author: "@" + channel.handle, postedAt, url: channel.source + "/status/" + id,
    preview: text.slice(0, 88).join("") + (text.length > 88 ? "…" : ""), images,
    ...(pendingImages ? { pendingImages } : {}) };
  rememberStatement(item, text.join(""), forwarded);
  return item;
}

async function readEmbed(channel: XChannel, id: string, signal: AbortSignal, limits: Limits) {
  assert.match(id, /^\d{19}$/);
  const url = channel.source + "/status/" + id;
  const response = await request("https://publish.x.com/oembed?omit_script=1&url=" + encodeURIComponent(url),
    "application/json", signal, limits);
  const post = await response.json();
  assert.equal(post.author_url, channel.source);
  assert.equal(post.url, url);
  const html: string | undefined = post.html.match(/<p\b[^>]*>([\s\S]*?)<\/p>/)?.[1];
  assert.ok(html);
  const token = html.match(/>pic\.(?:twitter|x)\.com\/(\w{1,32})<\/a>/)?.[1];
  const text = html.replace(/<br\s*\/?>/gi, "\n").replace(/<a\b[^>]*>pic\.(?:twitter|x)\.com\/\w+<\/a>/g, "")
    .replace(/<[^>]*>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"').replaceAll("&amp;", "&");
  const postedAt = postTime(id);
  assert.ok(!/^RT\s+@/.test(text.trim()), "Reposts are not originals");
  return { text, postedAt, token };
}

export async function verifyXPost(channel: XChannel, id: string, photos: string[], signal: AbortSignal, limits: Limits = {}) {
  const { text, postedAt, token } = await readEmbed(channel, id, signal, limits);
  assert.equal(Boolean(token), photos.length > 0, "Check original photos");
  const item = xPost(channel, id, postedAt, text, photos, false);
  assert.ok(item && item.images.length === photos.length, "Invalid post or photo URL");
  return item;
}

// X supplies the media shortlink. Match every photo to that link and its slot on the original post.
async function postPhotos(channel: XChannel, id: string, token: string, signal: AbortSignal, limits: Limits) {
  const url = channel.source + "/status/" + id;
  const response = await request("https://api.fxtwitter.com/2/status/" + id, "application/json", signal, limits);
  const data = await response.text();
  assert.ok(data.length <= 1_000_000);
  const { code, status: tweet } = JSON.parse(data);
  assert.ok(code === 200 && tweet?.type === "status" && tweet.provider === "twitter" && tweet.id === id && tweet.url === url &&
    tweet.author?.screen_name === channel.handle && !tweet.quote && !tweet.reposted_by &&
    !tweet.replying_to && !tweet.replying_to_status);
  const photos = tweet.media?.photos;
  assert.ok(Array.isArray(photos) && photos.length && photos.length <= 4);
  const facets = tweet.raw_text?.facets?.filter((f: { type: string }) => f.type === "media");
  assert.equal(facets?.length, photos.length);
  const images = photos.map(({ type, id, url: src }, i) => {
    const facet = facets[i];
    assert.ok(type === "photo" && typeof id === "string" && /^\d+$/.test(id) && facet.id === id &&
      facet.original === "https://t.co/" + token && facet.replacement === url + "/photo/" + (i + 1));
    const image: string = src.replace(/\?name=orig$/, "");
    assert.match(image, photo);
    return image;
  });
  assert.equal(new Set(images).size, images.length);
  return images;
}

function mergeXSnapshot(posts: Iterable<Activity>, previous?: ActivityReading): ActivityReading {
  const items = new Map(publicXItems(previous?.snapshot?.items ?? []).map(item => [item.id, item]));
  for (const post of posts) {
    const prior = items.get(post.id);
    if ((prior?.images?.length ?? 0) > (post.images?.length ?? 0) || (prior?.pendingImages && !post.images?.length)) continue;
    items.set(post.id, post);
  }
  return { state: "fresh", snapshot: { updatedAt: new Date().toISOString(),
    items: [...items.values()].sort((a, b) => b.postedAt - a.postedAt).slice(0, 30) } };
}

async function publicIndex(url: string, type: string, limits: Limits) {
  const response = await request(url, type, AbortSignal.timeout(8000), limits);
  const text = await response.text();
  if (text.length > 1_000_000) throw new Error("Oversized post index");
  return text;
}

type Hint = { count: number; confirmed?: string[]; token?: string };

// Only verified URLs survive a poll. Pending work follows the ID even after it leaves both indexes.
async function recoverPhotos(channel: XChannel, reading: XReading, previous: XReading | undefined,
  limits: Limits, hints = new Map<string, Hint>()): Promise<XReading> {
  if (!reading.snapshot) return reading;
  const items = publicXItems(reading.snapshot.items);
  const live = new Set(items.map(item => item.id));
  const media = { ...previous?.media };
  for (const old of publicXItems(previous?.snapshot?.items ?? [])) {
    if (live.has(old.id)) continue;
    if (old.images?.length) media[old.id] = { images: old.images };
    else if (old.pendingImages) media[old.id] ??= {};
  }
  const cutoff = Date.now() - 90 * 86400000;
  for (const [id, hint] of hints) {
    if (hint.count && id <= items[0]?.id && postTime(id) >= cutoff) media[id] ??= { token: hint.token };
  }
  for (const item of items) {
    if (item.images?.length) delete media[item.id];
    else if (item.pendingImages) media[item.id] ??= { token: hints.get(item.id)?.token };
  }
  const due: string[] = [];
  let archived = 0;
  for (const id of Object.keys(media).sort().reverse()) {
    const entry = media[id];
    if (!live.has(id)) archived++;
    if (!/^\d{19}$/.test(id) || (!live.has(id) && (postTime(id) < cutoff || archived > 90))) delete media[id];
    else if (!entry.images && ((entry.retryAt ?? 0) <= Date.now() || (entry.token && hints.get(id)?.confirmed))) due.push(id);
  }
  const signal = AbortSignal.timeout(9000);
  await Promise.all(due.slice(0, 3).map(async id => {
    const entry = media[id];
    let token = entry.token;
    try {
      token ??= (await readEmbed(channel, id, signal, limits)).token;
      assert.ok(token);
      const images = hints.get(id)?.confirmed ?? await postPhotos(channel, id, token, signal, limits);
      media[id] = { images };
    } catch {
      const failures = (entry.failures ?? 0) + 1;
      const delay = Math.min(3600, xRefreshSeconds * 2 ** (failures - 1));
      media[id] = { token, failures, retryAt: Date.now() + delay * 1000 };
    }
  }));
  let changed = false;
  for (const [i, item] of items.entries()) {
    const images = media[item.id]?.images;
    if (!images) continue;
    // Keep new objects registered with rememberStatement, never mutate the last saved snapshot.
    const target = previous?.snapshot?.items.includes(item) ? { ...item } : item;
    target.images = images;
    delete target.pendingImages;
    items[i] = target;
    delete media[item.id];
    changed = true;
  }
  if (changed) reading.snapshot = { ...reading.snapshot, items };
  if (Object.keys(media).length) reading.media = media;
  return reading;
}

// Indexes supply candidate IDs and media only. Text and authorship come from X.
export async function indexedXPosts(channel: XChannel, previous?: XReading, limits: Limits = {}): Promise<XReading> {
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
    feeds.set(id, [...item.matchAll(/<img src="(https:\/\/pbs\.twimg\.com\/media\/[\w-]+\.\w+)(?:\?name=orig)?"/g)].map(m => m[1]));
  }
  for (const entry of html.split('<div class="timeline-item ').slice(1)) {
    const link = entry.match(/class="tweet-link" href="\/(\w+)\/status\/(\d{19})#m"/);
    if (!link || link[1] !== channel.handle) continue;
    const id = link[2];
    if (/class="(?:quote\b|replying-to|retweet-header)/.test(entry)) excluded.add(id);
    pages.set(id, [...entry.matchAll(/class="still-image" href="(https:\/\/pbs\.twimg\.com\/media\/[\w-]+\.\w+)(?:\?name=orig)?"/g)].map(m => m[1]));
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
  const hints = new Map<string, Hint>();
  for (const id of ids) {
    const feed = feeds.get(id) ?? [], page = pages.get(id) ?? [];
    const count = Math.min(4, Math.max(feed.length, page.length));
    const agree = count && feed.length === count && page.length === count && new Set(feed).size === count &&
      feed.every((url, i) => photo.test(url) && url === page[i]);
    hints.set(id, { count, confirmed: agree ? feed : undefined });
  }
  const signal = AbortSignal.timeout(9000);
  const posts = await Promise.all(toVerify.map(async id => {
    const hint = hints.get(id)!;
    const { text, postedAt, token } = await readEmbed(channel, id, signal, limits);
    hint.token = token;
    if (!token) hint.count = 0;
    const photos = token ? hint.confirmed ?? [] : [];
    const post = xPost(channel, id, postedAt, text, photos, false, token && !photos.length ? hint.count || 1 : 0);
    assert.ok(post);
    return post;
  }));
  return recoverPhotos(channel, mergeXSnapshot(posts, previous), previous, limits, hints);
}

// Only parse JSON in the public originals timeline. Never execute page scripts or import quoted posts.
export function parseXPosts(channel: XChannel, html: string, previous?: ActivityReading): XReading {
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
          if (media?.type === "photo" && typeof media.media_url_https === "string")
            images.push(media.media_url_https.replace(/\?name=orig$/, ""));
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
      reading = await recoverPhotos(channel, result, previous, limits);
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
      ? recoverPhotos(channel, { state: "stale", snapshot: previous.snapshot, poll, retrySeconds, refreshFailed: true }, previous, limits)
      : { state: "unavailable", snapshot: null, poll, retrySeconds, refreshFailed: true };
  }
}
