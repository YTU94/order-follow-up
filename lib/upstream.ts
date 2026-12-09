import { cache } from "react";
import { binanceChanges, closedSignalsHistory, reportsPage, signalPage } from "./position-changes";
import type { ActivitySource, Profile } from "./catalog";
import type { ActivityReading, Feed, Performance, Reading, PositionChange } from "./model";
import { okxPaths, positionsFromOkx } from "./okx";
import { qwerActivity, qwerHistory, qwerPerformance, qwerPositions } from "./qwer";

const original = "https://www.qwer22.com/api/ao-ying/";
const xPosts = "https://qwer22.com/api/ao-ying/x-posts";

function messagesPath(key: ActivitySource["key"] = "statements", offset = 0, positionLimit = 12) {
  // Smaller windows keep the upstream Worker within its execution limit.
  const position = key === "position";
  const query = new URLSearchParams({
    limit: position && positionLimit > 1 ? "1" : "15", offset: String(key === "statements" ? offset : 0),
    positionLimit: position ? String(positionLimit) : "1", positionOffset: String(position ? offset : 0),
    muteLimit: "7", muteOffset: String(key === "mute" ? offset : 0),
  });
  return `messages?${query}`;
}

class UpstreamHttpError extends Error {
  constructor(readonly status: number) { super(`HTTP ${status}`); }
}

const json = cache(async (url: string, seconds: number, timeout = 7000): Promise<unknown> => {
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(timeout),
    next: { revalidate: seconds },
  });
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
    throw new UpstreamHttpError(response.status);
  }
  return response.json();
});

async function fromOkx(code: string, feed: Feed, cursor?: string): Promise<Reading> {
  const query = new URLSearchParams({ instType: "SWAP", uniqueCode: code, limit: "100" });
  if (cursor) query.set("after", cursor);
  const raw = await json(`https://openapi.okx.com/api/v5/copytrading/${okxPaths[feed]}?${query}`, feed === "current" ? 45 : 180, 3500);
  const positions = positionsFromOkx(raw, feed, code);
  const nextCursor = feed === "history" && positions.length === 100 ? `okx:${positions.at(-1)?.id}` : undefined;
  return { state: "fresh", snapshot: { source: "OKX 公开接口", updatedAt: new Date().toISOString(), positions, nextCursor } };
}

async function fromQwer(profile: Profile, feed: Feed, cursor?: string): Promise<Reading> {
  if (feed === "history") {
    if (!profile.archiveKey) return { state: "unsupported", snapshot: null };
    const query = new URLSearchParams({ source: profile.archiveKey });
    if (cursor) query.set("cursor", cursor);
    const reading = qwerHistory(await json(`${original}leader-history?${query}`, 150), profile.archiveKey);
    if (reading.snapshot?.nextCursor) reading.snapshot.nextCursor = `qwer:${reading.snapshot.nextCursor}`;
    return reading;
  }
  if (profile.source === "native") {
    const backup = () => json(original + "binance-account-display", 45).then(value => qwerPositions(value, profile));
    try {
      const start = qwerPositions(await json(original + messagesPath(), 55), profile);
      if (start.state === "fresh") return start;
      return await backup().catch(() => start);
    } catch {
      return backup();
    }
  }
  const endpoint = profile.source === "watch" ? "public-position-watch" : "leader-positions";
  return qwerPositions(await json(original + endpoint, 55), profile);
}

async function performance(profile: Profile): Promise<Performance | undefined> {
  if (!profile.performanceKey) return undefined;
  try {
    return qwerPerformance(await json(original + "performance-returns", 180), profile.performanceKey);
  } catch {
    return undefined;
  }
}

async function readPositions(profile: Profile, feed: Feed, cursor?: string): Promise<Reading> {
  if (profile.key === "aoying-binance" && feed === "history") {
    const offset = Number(cursor?.slice("signals:".length) ?? 0);
    return closedSignalsHistory(offset, start => binancePage(start, 100).catch(() => binancePage(start, 100, "https://qwer22.com/api/ao-ying/")));
  }
  if (cursor?.startsWith("qwer:")) return fromQwer(profile, feed, cursor.slice(5));
  if (cursor?.startsWith("okx:") && profile.okxCode) return fromOkx(profile.okxCode, feed, cursor.slice(4));
  if (feed === "current" || profile.archiveKey) {
    try {
      const reading = await fromQwer(profile, feed);
      if (reading.snapshot || !profile.okxCode) return reading;
    } catch (error) {
      if (!profile.okxCode) throw error;
    }
  }
  if (profile.okxCode) {
    return fromOkx(profile.okxCode, feed);
  }
  return { state: "unsupported", snapshot: null };
}

export async function positionFeed(profile: Profile, feed: Feed, cursor?: string): Promise<Reading> {
  try {
    const [reading, roi] = await Promise.all([readPositions(profile, feed, cursor), feed === "current" ? performance(profile) : undefined]);
    if (reading.snapshot && roi) reading.snapshot.performance = roi;
    return reading;
  } catch (error) {
    console.warn(`${profile.key}/${feed}: ${error instanceof Error ? error.message : "source read failed"}`);
    return { state: "unavailable", snapshot: null };
  }
}

export async function activityFeed(channel: ActivitySource, offset: number): Promise<ActivityReading> {
  const key = channel.key;
  const resource = key === "statements" || key === "position" || key === "mute" ? messagesPath(key, offset) : `trader-signals?channel=${key}`;
  try {
    const url = key === "x" ? `${xPosts}?limit=30&offset=${offset}` : original + resource;
    const payload = await json(url, 90).catch(error => {
      if (!(error instanceof UpstreamHttpError) || error.status < 500) throw error;
      if (key === "position") return json(original + messagesPath(key, offset, 1), 90);
      if (key === "x") return json(`${original}x-posts?limit=30&offset=${offset}`, 90);
      throw error;
    });
    return qwerActivity(payload, channel, offset);
  } catch (error) {
    console.warn(`${key} activity: ${error instanceof Error ? error.message : "source read failed"}`);
    return { state: "unavailable", snapshot: null };
  }
}

async function binancePage(offset: number, size: number, origin = original) {
  const query = new URLSearchParams({ limit: "1", offset: "0", positionLimit: String(size), positionOffset: String(offset), muteLimit: "1", muteOffset: "0" });
  return reportsPage(await json(origin + "messages?" + query, 60, 3500));
}

async function binanceChangeFeed(cursor?: string) {
  const [mode, index] = cursor?.split(":") ?? [];
  const offset = Number(index ?? "0");
  if (mode === "signals") return signalPage(await binancePage(offset, 30), offset).reading;
  const fallback = async () => {
    const data = await binancePage(offset, 12).catch(() => json(original + messagesPath("position", offset), 60, 3500));
    return binanceChanges(data, offset);
  };
  if (mode === "snapshots") return fallback();
  // The source lists its full-position reports first, then its explicit trade signals.
  const deadline = Date.now() + 8500;
  const head = await binancePage(0, 100).catch(() => null);
  if (!head) return fallback();
  let page = head, start = 0;
  while (true) {
    const signals = signalPage(page, start);
    if (signals.found) return signals.reading;
    if (!page.positionHasMore || !page.positions.length || Date.now() >= deadline) break;
    start += page.positions.length;
    const next = await binancePage(start, 100).catch(() => null);
    if (!next) break;
    page = next;
  }
  return binanceChanges(head, 0);
}

export async function changeFeed(profile: Profile, cursor?: string) {
  try {
    if (profile.key === "aoying-binance") return await binanceChangeFeed(cursor);
    if (profile.key !== "aoying-okx") throw new Error("Unknown change source");
    const history = await fromQwer(profile, "history", cursor);
    if (!history.snapshot) throw new Error("No history snapshot");
    const changes: PositionChange[] = [];
    for (const row of history.snapshot.positions) {
      if (row.side && row.quantity !== null && row.quantity > 0 && row.closedAt) {
        changes.push({ id: row.id, instrument: row.instrument, side: row.side, unit: row.unit, at: row.closedAt,
          kind: "close", before: row.quantity, after: 0 });
      }
    }
    return { state: history.state, snapshot: { changes, nextCursor: history.snapshot.nextCursor?.slice(5) } };
  } catch {
    return { state: "unavailable", snapshot: null };
  }
}
