import { isDeepStrictEqual } from "node:util";
import { binancePeriods, binanceTrades, enrichOpenings, okxTrades, tradeBookKey, tradeTrace, type TradeBook } from "./copy-trades.ts";
import { starPosts } from "./x-posts.ts";
import { getCache } from "@vercel/functions";
import { db } from "./db.ts";
import { storeStatements } from "./statement-archive.ts";
import { storedFeed } from "./archive.ts";
import { binancePerformance, binancePositions, binanceVisibility } from "./binance.ts";
import { cache } from "react";
import { binanceArchivePage, binanceChanges, closedSignalsHistory, reportsPage, signalPage } from "./position-changes.ts";
import { profiles, xChannel, type ActivitySource, type Profile } from "./catalog.ts";
import type { ActivityReading, ChangesPage, Feed, Performance, Reading, PositionChange, Snapshot } from "./model.ts";
import { okxPaths, positionsFromOkx } from "./okx.ts";
import { qwerActivity, qwerHistory, qwerPerformance, qwerPositions } from "./qwer.ts";
import { liuyuanEventChanges, liuyuanEventHistory } from "./liuyuan-events.ts";
import { liuyuanPositions, type LiuyuanPageReader } from "./liuyuan-telegram.ts";
import { readTraderChanges, readTraderPositions } from "./trader-archive.ts";
import { hasHistory } from "./site.ts";

const original = "https://www.qwer22.com/api/ao-ying/";
const xPosts = "https://qwer22.com/api/ao-ying/x-posts";
const xActivityCacheKey = "aoying-position-watch/activity/x";
export const feedKeys = {
  position: (profile: Profile, feed: Feed) => `positions/${profile.key}/${feed}${profile.source === "telegram" ? "/telegram" : ""}`,
  activity: (channel: ActivitySource) => `activity/${channel.key}`,
  change: (profile: Profile) => `changes/${profile.key}`,
};
const liuyuan = profiles.find(profile => profile.key === "liuyuan")!;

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
  readonly status: number;

  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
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
  const raw = await json(`https://www.okx.com/api/v5/copytrading/${okxPaths[feed]}?${query}`, feed === "current" ? 0 : 180, 3500);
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

const binance = "https://www.binance.com/bapi/futures/v1/";
const portfolioId = (profile: Profile) => profile.url.split("/").at(-1)!;
const visibility = cache(async (id: string) => binanceVisibility(
  await json(binance + "friendly/future/copy-trade/lead-portfolio/detail?portfolioId=" + id, 55, 3000), id));

type BookReading = { state: "fresh" | "stale"; snapshot: TradeBook } | { state: "unavailable" | "unsupported"; snapshot: null };

async function copyHistory(id: string, type: "order-history" | "position-history", pageSize: number) {
  const response = await fetch(binance + "friendly/future/copy-trade/lead-portfolio/" + type, {
    method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ portfolioId: id, pageNumber: 1, pageSize, ...(type === "position-history" && { sort: "LATEST" }) }),
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw new UpstreamHttpError(response.status);
  return response.json();
}

// Current positions, the changes panel and on-demand lifecycles share one account-specific book.
export function copyTradeFeed(profile: Profile) {
  const id = portfolioId(profile);
  return storedFeed<BookReading>(tradeBookKey(profile.key), 110, async previous => {
    try {
      if (!/^\d{1,19}$/.test(id) || !(await visibility(id)).publicProfile) return { state: "unsupported", snapshot: null };
      const last = previous?.snapshot;
      // Binance can reject consecutive requests to order-history for the same portfolio.
      const incremental = last && Date.now() - last.fullAt < 3_600_000;
      const size = incremental ? 20 : 200;
      let trades = binanceTrades(await copyHistory(id, "order-history", size));
      if (last?.trades.length && (!trades.length || trades[0].at < last.trades[0].at)) return { state: "stale", snapshot: last };
      if (incremental) {
        // JSONB does not preserve the original property order. Compare the actual records.
        if (isDeepStrictEqual(trades, last.trades.slice(0, size))) {
          return { state: "fresh", snapshot: { ...last, checkedAt: Date.now() } };
        }
        // Only append old orders if the overlap is exact. Otherwise refill on the next tick.
        const overlap = trades.findIndex(t => t.at <= last.trades[0]?.at);
        if (overlap >= 0 && isDeepStrictEqual(trades.slice(overlap), last.trades.slice(0, trades.length - overlap))) {
          trades = [...trades.slice(0, overlap), ...last.trades].slice(0, 200);
        }
      }
      const periods = await copyHistory(id, "position-history", 200).then(binancePeriods).catch(() => null);
      const now = Date.now();
      return { state: "fresh", snapshot: { trades, periods: periods ?? [], checkedAt: now, fullAt: !periods || incremental ? 0 : now } };
    } catch (e) {
      console.warn("Copy trade records unavailable", profile.key, e instanceof Error ? e.message.slice(0, 64) : "read failed");
      return { state: "unavailable", snapshot: null };
    }
  });
}

async function officialPerformance(profile: Profile): Promise<Performance | undefined> {
  if (profile.platform === "币安") {
    const id = portfolioId(profile);
    try {
      if ((await visibility(id)).publicProfile) {
        const payload = await json(binance + "public/future/copy-trade/lead-portfolio/performance?portfolioId=" + id + "&timeRange=30D", 180, 3000);
        return binancePerformance(payload, new Date().toISOString());
      }
    } catch { /* Keep the published return series when the exchange is unavailable. */ }
  }
}

async function monitoredPerformance(profile: Profile): Promise<Performance | undefined> {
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
  let emptyOkx: Reading | undefined;
  if (profile.okxCode) {
    try {
      const official = await fromOkx(profile.okxCode, feed);
      if (official.snapshot?.positions.length || !profile.archiveKey) return official;
      // An empty lead-trading feed may coexist with separately published monitored positions.
      emptyOkx = official;
    } catch { /* A public monitoring feed may still be available. */ }
  }
  if (feed === "current" && profile.platform === "币安") {
    const id = portfolioId(profile);
    try {
      if ((await visibility(id)).positions) {
        const payload = await json(binance + "friendly/future/copy-trade/lead-data/positions?portfolioId=" + id, 0, 3500);
        return binancePositions(payload, new Date().toISOString());
      }
    } catch { /* Keep the independently published monitoring feed available. */ }
  }
  if (feed === "current" || profile.archiveKey) {
    try {
      const observed = await fromQwer(profile, feed);
      return observed.snapshot?.positions.length || !emptyOkx ? observed : emptyOkx;
    } catch (error) { if (emptyOkx) return emptyOkx; throw error; }
  }
  return emptyOkx ?? { state: profile.okxCode ? "unavailable" : "unsupported", snapshot: null };
}

export async function collectPositions(profile: Profile, feed: Feed, cursor?: string, previous?: Snapshot | null,
  readLiuyuanPage?: LiuyuanPageReader): Promise<Reading> {
  try {
    const telegram = profile.source === "telegram";
    if (telegram && feed === "history") return await liuyuanEventHistory(cursor);
    const [reading, roi, book] = await Promise.all([
      telegram ? liuyuanPositions(previous, readLiuyuanPage) : readPositions(profile, feed, cursor),
      feed === "current" && !telegram ? officialPerformance(profile) : undefined,
      feed === "current" && profile.platform === "币安" ? copyTradeFeed(profile).catch(() => null) : undefined,
    ]);
    if (reading.snapshot && feed === "current") {
      if (!telegram) reading.snapshot.performance = roi ?? reading.snapshot.performance ?? await monitoredPerformance(profile);
      if (book?.snapshot) enrichOpenings(reading.snapshot, book.snapshot);
    }
    return reading;
  } catch (error) {
    console.warn(`${profile.key}/${feed}: ${error instanceof Error ? error.message : "source read failed"}`);
    return { state: "unavailable", snapshot: null };
  }
}

export function liuyuanCurrentFeed(readPage?: LiuyuanPageReader) {
  return storedFeed<Reading>(feedKeys.position(liuyuan, "current"), 55,
    last => collectPositions(liuyuan, "current", undefined, last?.snapshot, readPage), { keepStatusWhileRefreshing: true });
}

export function positionFeed(profile: Profile, feed: Feed, cursor?: string) {
  if (profile.source === "telegram" && feed === "current" && !cursor) return liuyuanCurrentFeed();
  const load = (last?: Reading): Promise<Reading> => profile.source !== "telegram" && process.env.DATABASE_URL
    ? readTraderPositions(profile, feed, cursor).catch(() => ({ state: "unavailable", snapshot: null }))
    : collectPositions(profile, feed, cursor, last?.snapshot);
  // Cache official current positions here so their original observation time survives cache hits.
  return cursor ? load() : storedFeed(feedKeys.position(profile, feed), feed === "current" ? 55 : 120, load);
}

async function collectActivity(channel: ActivitySource, offset: number): Promise<ActivityReading> {
  const key = channel.key;
  const resource = key === "statements" || key === "position" || key === "mute" ? messagesPath(key, offset) : `trader-signals?channel=${key}`;
  try {
    const url = key === "x" ? `${xPosts}?limit=30&offset=${offset}` : original + resource;
    const revalidate = key === "x" && offset === 0 ? 0 : 90;
    const payload = await json(url, revalidate).catch(error => {
      if (!(error instanceof UpstreamHttpError) || error.status < 500) throw error;
      if (key === "position") return json(original + messagesPath(key, offset, 1), 90);
      if (key === "x") return json(`${original}x-posts?limit=30&offset=${offset}`, revalidate);
      throw error;
    });
    return qwerActivity(payload, channel, offset);
  } catch (error) {
    console.warn(`${key} activity: ${error instanceof Error ? error.message : "source read failed"}`);
    return { state: "unavailable", snapshot: null };
  }
}

async function cachedXActivity() {
  try {
    return await getCache().get(xActivityCacheKey) as ActivityReading | null;
  } catch {
    return null;
  }
}

async function loadXActivity(previous?: ActivityReading): Promise<ActivityReading> {
  const incoming = await collectActivity(xChannel, 0);
  const cached = await cachedXActivity();
  if (cached?.snapshot && (!previous?.snapshot || cached.snapshot.updatedAt > previous.snapshot.updatedAt)) {
    previous = cached;
  }
  if (!previous?.snapshot) return incoming;
  if (incoming.state !== "fresh" || incoming.snapshot.updatedAt < previous.snapshot.updatedAt) {
    return { snapshot: previous.snapshot, state: "stale" };
  }
  if (incoming.snapshot.updatedAt === previous.snapshot.updatedAt) {
    return { snapshot: previous.snapshot, state: "fresh" };
  }
  return incoming;
}

async function cacheSavedXActivity(reading: ActivityReading) {
  if (!reading.snapshot) return;
  try {
    const cached = await cachedXActivity();
    if (!cached?.snapshot || reading.snapshot.updatedAt >= cached.snapshot.updatedAt) {
      await getCache().set(xActivityCacheKey, reading, { ttl: 180 });
    }
  } catch {
    console.warn("Could not cache the saved X activity");
  }
}

export function refreshXActivity() {
  return storedFeed(feedKeys.activity(xChannel), 110, loadXActivity, { onSaved: async (current,last) => {
    await Promise.all([cacheSavedXActivity(current),storeStatements("x",current,last)]);
  } });
}

export function archiveActivity(channel: ActivitySource) {
  if (channel.key === "btc7875") return storedFeed<ActivityReading>(feedKeys.activity(channel), 110, async previous => {
    try {
      const response = await fetch(channel.source, { cache: "no-store", redirect: "error",
        headers: { Accept: "text/html" }, signal: AbortSignal.timeout(6000) });
      if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) throw new Error("X HTTP " + response.status);
      return starPosts(await response.text(), previous);
    } catch {
      return { state: "unavailable", snapshot: null };
    }
  },{onSaved:(current,last)=>storeStatements(channel.key,current,last)});
  return channel.key === "x" ? refreshXActivity() :
    storedFeed(feedKeys.activity(channel), 110, () => collectActivity(channel, 0), {
      onSaved:channel.key==="statements" ? (current,last)=>storeStatements(channel.key,current,last) : undefined,
    });
}

export async function activityFeed(channel: ActivitySource, offset: number) {
  if (offset) return collectActivity(channel, offset);
  if (channel.key === "x") {
    const cached = await cachedXActivity();
    if (cached) return cached;
  }
  return archiveActivity(channel);
}

async function binancePage(offset: number, size: number, origin = original) {
  const query = new URLSearchParams({ limit: "1", offset: "0", positionLimit: String(size), positionOffset: String(offset), muteLimit: "1", muteOffset: "0" });
  return reportsPage(await json(origin + "messages?" + query, 60, 3500));
}

export async function collectBinanceArchive(cursor?: string) {
  const offset = Number(cursor?.slice("signals:".length) ?? 0);
  const page = await binancePage(offset, 100).catch(() => binancePage(offset, 100, "https://qwer22.com/api/ao-ying/"));
  return binanceArchivePage(page, offset);
}

async function binanceChangeFeed(cursor?: string) {
  const [mode, index] = cursor?.split(":") ?? [];
  const offset = Number(index ?? "0");
  if (mode === "signals") return signalPage(await binancePage(offset, 30), offset);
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
  let incomplete = false;
  while (true) {
    const signals = signalPage(page, start);
    incomplete ||= signals.snapshot.incomplete === true;
    if (signals.snapshot.changes.length) {
      signals.snapshot.incomplete = incomplete;
      return signals;
    }
    if (!page.positionHasMore || !page.positions.length || Date.now() >= deadline) break;
    start += page.positions.length;
    const next = await binancePage(start, 100).catch(() => null);
    if (!next) break;
    page = next;
  }
  const snapshots = binanceChanges(head, 0);
  snapshots.snapshot.incomplete ||= incomplete;
  return snapshots;
}

async function collectChanges(profile: Profile, cursor?: string) {
  try {
    if (profile.source === "telegram") return await liuyuanEventChanges(cursor);
    if (process.env.DATABASE_URL) return await readTraderChanges(profile, cursor);
    if (profile.key === "aoying-binance") return await binanceChangeFeed(cursor);
    if (!hasHistory(profile)) return { state: "fresh" as const, snapshot: { changes: [] } };
    const history = await (cursor ? readPositions(profile, "history", cursor.startsWith("okx:") ? cursor : "qwer:" + cursor) : positionFeed(profile, "history"));
    if (!history.snapshot) throw new Error("No history snapshot");
    const changes: PositionChange[] = [];
    for (const row of history.snapshot.positions) {
      if (row.side && row.quantity !== null && row.quantity > 0 && row.closedAt) {
        changes.push({ id: row.id, instrument: row.instrument, side: row.side, unit: row.unit, at: row.closedAt,
          kind: "close", before: row.quantity, after: 0 });
      }
    }
    return { state: history.state, snapshot: { changes, source: history.snapshot.source, nextCursor: history.snapshot.nextCursor?.replace(/^qwer:/, "") } };
  } catch {
    return { state: "unavailable", snapshot: null };
  }
}

export function changeFeed(profile: Profile, cursor?: string) {
  if (cursor) return collectChanges(profile, cursor);
  return storedFeed(feedKeys.change(profile), 55, async () => {
    const reading = await collectChanges(profile);
    if (profile.platform === "币安") {
      // Reconcile only orders backed by the same public position snapshot in this read.
      let current:Snapshot|undefined;
      const book = await (process.env.DATABASE_URL
        ? db()`SELECT packet,(SELECT CASE WHEN ${profile.source==="telegram"} THEN packet->'snapshot'
            ELSE packet->'current'->'snapshot' END FROM watch_feed WHERE feed_key=${profile.source==="telegram"
              ?"positions/liuyuan/current/telegram":"job/trader-position-archive/"+profile.key}) AS positions
          FROM watch_feed WHERE feed_key = ${tradeBookKey(profile.key)}`.then(rows => {
            current=rows[0]?.positions;
            return rows[0]?.packet as BookReading | undefined;
          })
        : copyTradeFeed(profile)).catch(() => null);
      if (!book?.snapshot?.trades.length) return reading;
      const snapshot: ChangesPage = reading.snapshot ?? { changes: [] };
      const checked=book.snapshot;
      const confirmed=current && book.state==="fresh" && Date.now()-checked.checkedAt<360000 ? current.positions.flatMap(p=>
        tradeTrace(p,Date.parse(current!.updatedAt),checked)?.changes??[]).sort((a,b)=>b.at-a.at).slice(0,20):undefined;
      return { state: reading.snapshot ? reading.state : book.state, snapshot: { ...snapshot,confirmed,
        trades: book.snapshot.trades.slice(0, 20), tradesStale: book.state !== "fresh" || Date.now() - book.snapshot.checkedAt > 360_000 } };
    }
    if (reading.snapshot && profile.okxCode) {
      const [current, history] = await Promise.all([positionFeed(profile, "current"), positionFeed(profile, "history")]);
      const trades = okxTrades(current.snapshot, history.snapshot);
      if (trades.length) return { ...reading, snapshot: { ...reading.snapshot, trades,
        tradesStale: current.state !== "fresh" || history.state !== "fresh" } };
    }
    return reading;
  });
}
