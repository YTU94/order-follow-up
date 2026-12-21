import assert from "node:assert/strict";
import { readStored, storedFeed } from "../lib/archive.ts";
import { starChannel } from "../lib/catalog.ts";
import { storeStatements } from "../lib/statement-archive.ts";
import { feedKeys } from "../lib/upstream.ts";
import { starPost } from "../lib/x-posts.ts";

// X oEmbed verifies an individual public post, but does not list a profile's latest IDs or image URLs.
export async function publicPost(input) {
  const [id, ...photos] = input.split(",");
  assert.match(id, /^\d{19}$/);
  const url = starChannel.source + "/status/" + id;
  const response = await fetch("https://publish.x.com/oembed?omit_script=1&url=" + encodeURIComponent(url),
    { redirect: "error", signal: AbortSignal.timeout(8000) });
  assert.ok(response.ok && response.headers.get("content-type")?.includes("application/json"), "X embed unavailable");
  const post = await response.json();
  assert.equal(post.author_url, starChannel.source);
  assert.equal(post.url, url);
  const html = post.html.match(/<p\b[^>]*>([\s\S]*?)<\/p>/)?.[1];
  assert.ok(html);
  assert.equal(/>pic\.twitter\.com\//.test(html), photos.length > 0, "Check original photos");
  const text = html.replace(/<br\s*\/?>/gi, "\n").replace(/<a\b[^>]*>pic\.twitter\.com\/\w+<\/a>/g, "")
    .replace(/<[^>]*>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"').replaceAll("&amp;", "&");
  const postedAt = Number((BigInt(id) >> 22n) + 1288834974657n);
  assert.ok(!/^RT\s+@/.test(text.trim()), "Reposts are not originals");
  const item = starPost(id, postedAt, text, photos, false);
  assert.ok(item && item.images.length === photos.length, "Invalid post or photo URL");
  for (const photo of photos) {
    const image = await fetch(photo, { method: "HEAD", redirect: "error", signal: AbortSignal.timeout(6000) });
    assert.ok(image.ok && image.headers.get("content-type")?.startsWith("image/"), "Photo unavailable");
  }
  return item;
}

export function mergePosts(posts, previous) {
  const old = previous?.snapshot?.items ?? [];
  const items = new Map(old.map(item => [item.id, item]));
  for (const post of posts) if (!items.has(post.id)) items.set(post.id, post);
  const sorted = [...items.values()].sort((a, b) => b.postedAt - a.postedAt);
  if (!sorted.length || sorted[0].postedAt <= (old[0]?.postedAt ?? 0)) return { state: "unavailable", snapshot: null };
  return { state: "fresh", snapshot: { updatedAt: new Date().toISOString(), items: sorted.slice(0, 30) } };
}

export async function savePosts(posts) {
  assert.ok(process.env.DATABASE_URL && process.env.CF_ARCHIVE_READER !== "1");
  const key = feedKeys.activity(starChannel);
  const containsAll = reading => posts.every(post => reading.snapshot?.items.some(item => item.id === post.id));
  let saved = await readStored(key);
  if (!containsAll(saved)) {
    assert.ok(containsAll(mergePosts(posts, saved)), "No new verified head or batch too old");
    await storedFeed(key, 110, async previous => mergePosts(posts, previous));
    saved = await readStored(key);
    assert.ok(containsAll(saved), "Feed busy or write failed. Check stored IDs before retrying");
  }
  await storeStatements(starChannel.key, { ...saved, snapshot: { ...saved.snapshot, items: posts } }, undefined, true);
}

if (import.meta.main) {
  const apply = process.argv[2] === "--apply";
  const inputs = process.argv.slice(apply ? 3 : 2);
  assert.ok(inputs.length && inputs.length <= 30, "Supply verified original IDs with any comma-separated photo URLs");
  const posts = [];
  for (const input of inputs) posts.push(await publicPost(input));
  console.table(posts.map(({ id, postedAt, images, preview }) => ({ id, time: new Date(postedAt).toISOString(), photos: images.length, preview })));
  if (apply) await savePosts(posts);
}
