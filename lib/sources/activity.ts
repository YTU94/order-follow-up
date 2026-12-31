import { publicStatement } from "../d1-public.ts";
import { collectXPosts, publicXItems, xRefreshSeconds, type XChannel, type XReading } from "../x-posts.ts";
import { d1, requireD1, d1Json } from "../d1.ts";
import { storeStatements } from "../statement-archive.ts";
import { readStored, storedFeed } from "../archive.ts";
import { xChannel, type ActivitySource } from "../catalog.ts";
import { type ActivityReading } from "../model.ts";
import { qwerActivity } from "../qwer.ts";
import { UpstreamHttpError, json } from "./http.ts";
import { feedKeys } from "./keys.ts";
import { original, messagesPath } from "./qwer.ts";

async function collectActivity(channel: ActivitySource, offset: number, signal?: AbortSignal): Promise<ActivityReading> {
  const key = channel.key;
  if (channel.kind === "post") return collectXPosts(channel);
  try {
    const payload = await json(original + messagesPath(key, offset), 90, signal).catch(error => {
      if (!(error instanceof UpstreamHttpError) || error.status < 500) throw error;
      if (key === "position") return json(original + messagesPath(key, offset, 1), 90, signal);
      throw error;
    });
    const reading = qwerActivity(payload, channel, offset);
    if (channel.kind === "chat" && reading.snapshot) reading.snapshot.checkedAt = new Date().toISOString();
    return reading;
  } catch (error) {
    console.warn(`${key} activity: ${error instanceof Error ? error.message : "source read failed"}`);
    return { state: "unavailable", snapshot: null };
  }
}

export async function refreshXActivity(channel: XChannel = xChannel) {
  const key = feedKeys.activity(channel);
  return storedFeed<XReading>(key, xRefreshSeconds, previous => collectXPosts(channel, previous), {
    onSaved: (current, last) => storeStatements(channel.key, current, last),
  });
}

export function archiveActivity(channel: ActivitySource) {
  if (channel.kind === "post") return refreshXActivity(channel);
  return storedFeed(feedKeys.activity(channel), channel.kind === "chat" ? 90 : 110, () => collectActivity(channel, 0), {
    onSaved: channel.key === "statements" ? (current, last) => storeStatements(channel.key, current, last) : undefined,
  });
}

// Archive excerpts reuse verified photos from the same channel's feed, without another D1 read.
async function xPage(channel: XChannel, cursor: number): Promise<ActivityReading> {
  const sqlite = requireD1();
  const key = feedKeys.activity(channel);
  try {
    const [row] = await sqlite.query(publicStatement("xPage", key,
      channel.key === "x" ? "aoying" : "btc_xingchen", channel.key, Math.max(0, cursor - 1)));
    const saved: XReading = d1Json(row?.packet);
    if (!saved?.snapshot) return { state: "unavailable", snapshot: null };
    const { updatedAt } = saved.snapshot;
    const state = saved.state === "fresh" && Date.now() - Date.parse(updatedAt) <= 165000 ? "fresh" : "stale";
    const items = cursor ? [] : [...saved.snapshot.items];
    const older: { id: string; preview: string; at: string }[] = d1Json(row?.older) ?? [];
    const count = Math.max(0, 30 - items.length);
    for (const post of older.slice(0, count)) {
      const text = [...post.preview];
      items.push({ id: post.id, author: "@" + channel.handle, postedAt: Date.parse(post.at), images: saved.media?.[post.id]?.images,
        url: channel.source + "/status/" + post.id, preview: text.slice(0, 88).join("") + (text.length > 88 ? "…" : "") });
    }
    const next = (cursor || 1) + count;
    const nextCursor = older.length > count && next <= 600 ? String(next) : undefined;
    return { state, snapshot: { items: publicXItems(items).sort((a, b) => b.postedAt - a.postedAt), updatedAt, checkedAt: saved.poll?.checkedAt, nextCursor } };
  } catch {
    console.warn("X archive read unavailable", channel.key);
    return { state: "unavailable", snapshot: null };
  }
}

export async function activityFeed(channel: ActivitySource, offset: number) {
  if (channel.kind === "post" && (process.env.CF_ARCHIVE_READER === "1" || d1())) return xPage(channel, offset);
  if (process.env.CF_ARCHIVE_READER === "1") {
    if (!offset) {
      // The next two-minute poll must be able to claim the lease before the displayed sample expires.
      const saved = await readStored<ActivityReading>(feedKeys.activity(channel), channel.kind === "chat" ? ({ snapshot }) =>
        Date.now() - Date.parse(snapshot?.checkedAt ?? snapshot?.updatedAt ?? "") <= 165_000 : undefined);
      if (saved.snapshot) return saved;
    }
    // Both origin hosts share the same deadline on an archive miss.
    return collectActivity(channel, offset, AbortSignal.timeout(3000));
  }
  if (offset || channel.key === "position") return collectActivity(channel, offset);
  return archiveActivity(channel);
}
