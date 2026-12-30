import { reconcileBook } from "./binance-replay.ts";
import { publicStatement } from "./d1-public.ts";
import { isDeepStrictEqual } from "node:util";
import { setTimeout } from "node:timers/promises";
import { readBinance } from "./binance-reader.mjs";
import { binancePageLimit, binancePeriods, binanceTrades, enrichOpenings, okxTrades, tradeBookKey, tradeTrace, type BookReading, type TradeBook } from "./copy-trades.ts";
import { priceChanges } from "./order-evidence.ts";
import { collectXPosts, publicXItems, xRefreshSeconds, type XChannel, type XReading } from "./x-posts.ts";
import { databaseAvailable, databaseStorage, db } from "./db.ts";
import { d1, d1Json } from "./d1.ts";
import { storeStatements } from "./statement-archive.ts";
import { readStored, storedFeed } from "./archive.ts";
import { lastSettlement, binanceClosed30d, binanceHistory, binanceHistoryCursor, binanceHistoryPage, binanceHistoryPageSize, binancePerformance, binancePositions, binanceReconstructedPositions, binanceVisibility } from "./binance.ts";
import { cache } from "react";
import { binanceArchivePage, binanceChanges, closedSignalsHistory, confirmsSignalHistory, reportsPage, signalPage } from "./position-changes.ts";
import { usesBinanceHistory, xChannel, type ActivitySource, type Profile } from "./catalog.ts";
import { binanceReplaySource, type ActivityReading, type ChangesPage, type Feed, type Performance, type Reading, type PositionChange, type Snapshot } from "./model.ts";
import { okxPaths, positionsFromOkx } from "./okx.ts";
import { qwerActivity, qwerHistory, qwerPerformance, qwerPositions } from "./qwer.ts";
import { archivedOpenPeriods, readTraderChanges, readTraderOverview, readTraderPositions, traderCheckMaxAge } from "./trader-archive.ts";
import { hasHistory } from "./site.ts";

const original = "https://www.qwer22.com/api/ao-ying/";
// A source change must not seed the collector with a different provider's cached data.
const versionSuffix = (profile: Profile) => profile.feedVersion ? "/" + profile.feedVersion : "";
export const feedKeys = {
  position: (profile: Profile, feed: Feed) => `positions/${profile.key}/${feed}${versionSuffix(profile)}`,
  activity: (channel: ActivitySource) => `activity/${channel.key}`,
  change: (profile: Profile) => `changes/${profile.key}${versionSuffix(profile)}`,
};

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

const json = cache(async (url: string, seconds: number, timeout: number | AbortSignal = 7000): Promise<unknown> => {
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    redirect: "manual",
    signal: typeof timeout === "number" ? AbortSignal.timeout(timeout) : timeout,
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
const visibility = cache(async (id: string, seconds = 55) => binanceVisibility(
  await json(binance + "friendly/future/copy-trade/lead-portfolio/detail?portfolioId=" + id, seconds, 3000), id));

async function copyHistory(id: string, type: "order-history" | "position-history", pageSize: number, pageNumber = 1) {
  const response = await fetch(binance + "friendly/future/copy-trade/lead-portfolio/" + type, {
    method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ portfolioId: id, pageNumber, pageSize, ...(type === "position-history" && { sort: "LATEST" }) }),
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw new UpstreamHttpError(response.status);
  return response.json();
}

type ReaderSnapshot = { sampledAt: number; size: number; detail: unknown; orders: unknown[]; periods: unknown[];
  performance: unknown; positions?: unknown; marks?: unknown };
const publicResponse = (data: unknown) => ({ code: "000000", success: true, data });

async function copyPeriods(profile: Profile, id: string, sample?: ReaderSnapshot) {
  const size = 200;
  const read = (page: number) => sample ? publicResponse(sample.periods[page-1]) : copyHistory(id, "position-history", size, page);
  const first = await read(1);
  const periods = binancePeriods(first, usesBinanceHistory(profile));
  if (sample && periods.length !== binanceHistoryPage(first, size).list.length) throw Error("Invalid Binance periods");
  if (!usesBinanceHistory(profile)) return { periods, completePeriods: periods.length === first.data?.total };
  const { list, total } = binanceHistoryPage(first, size);
  const limit = binancePageLimit(profile) * size;
  const rows = [...list];
  const olderPeriods = [];
  try {
    for (let page = 2; rows.length < Math.min(limit, total); page++) {
      const payload = await read(page);
      const older = binanceHistoryPage(payload, size, page);
      if (older.total !== total) throw Error("Binance history changed during pagination");
      rows.push(...older.list);
      olderPeriods.push(...binancePeriods(payload, true));
    }
    if (rows.length > size && new Set(rows.map(row => row?.positionId)).size !== rows.length) {
      throw Error("Binance history pages overlap");
    }
    if (sample && periods.length + olderPeriods.length !== rows.length) throw Error("Incomplete Binance periods");
    const completePeriods = rows.length === total;
    const closed30d = completePeriods ? binanceClosed30d(rows, new Date().toISOString()) : undefined;
    return { periods: [...periods, ...olderPeriods], periodTotal: total, completePeriods, closed30d };
  } catch (error) {
    if (sample) throw error;
    // Partial history can still support an anchored replay, but not a win rate.
    return { periods, periodTotal: total, completePeriods: total <= size };
  }
}

// Current positions, the changes panel and on-demand lifecycles share one account-specific book.
export function copyTradeFeed(profile: Profile, load?: (last?: TradeBook) => Promise<ReaderSnapshot>) {
  const id = portfolioId(profile);
  const fullHistory = usesBinanceHistory(profile);
  return storedFeed<BookReading>(tradeBookKey(profile.key), 110, async previous => {
    try {
      if (!/^\d{1,19}$/.test(id) || (!load && !(await visibility(id)).publicProfile)) return { state: "unsupported", snapshot: null };
      const previousId = previous?.snapshot?.baseline?.portfolio ?? previous?.snapshot?.portfolioId;
      const last = previousId && previousId !== id ? undefined : previous?.snapshot;
      const initialized = last?.baseline?.portfolio === id;
      const save = async (snapshot: TradeBook): Promise<BookReading> => {
        if (profile.source === "native") snapshot.portfolioId = id;
        if (fullHistory) {
          const archive = initialized || !snapshot.periods.some(p => !p.closedAt)
            ? [] : await archivedOpenPeriods(profile.key, id);
          const observed = sample?.positions && binanceVisibility(publicResponse(sample.detail), id).positions
            ? binancePositions(publicResponse(sample.positions), new Date(snapshot.checkedAt).toISOString()).snapshot?.positions
            : undefined;
          snapshot.baseline = reconcileBook(snapshot, id, last ?? undefined, archive, observed);
        }
        return { state: "fresh", snapshot };
      };
      // Binance can reject consecutive requests to order-history for the same portfolio.
      const reuse = last && (!fullHistory || (initialized && last.completePeriods && (!load || last.periods.length <= 200))) &&
        (!profile.reconstructPositions || last.orderTotal !== undefined && last.periodTotal !== undefined &&
          last.trades.every(t => t.increase || t.realizedPnl !== undefined)) &&
        Date.now() - last.fullAt < 3_600_000;
      const sample = await load?.(reuse ? last : undefined);
      const incremental = reuse && (!sample || sample.size === 20);
      const size = incremental ? 20 : 200;
      const firstPage = sample ? publicResponse(sample.orders[0]) : await copyHistory(id, "order-history", size);
      if (sample && incremental && fullHistory &&
          binanceHistoryPage(publicResponse(sample.periods[0]), 200).total > 200) {
        // The incremental response only carries one history page. Refill on the next tick.
        return { state: "stale", snapshot: { ...last, fullAt: 0 } };
      }
      let trades = binanceTrades(firstPage, profile.reconstructPositions);
      const total = fullHistory || sample ? binanceHistoryPage(firstPage, size).total : 0;
      if (last?.trades.length && (!trades.length || trades[0].at < last.trades[0].at)) return { state: "stale", snapshot: last };
      if (incremental) {
        // JSONB does not preserve the original property order. Compare the actual records.
        if (isDeepStrictEqual(trades, last.trades.slice(0, size))) {
          // A close can become visible after the last fill. Refresh periods even when orders are unchanged.
          if (fullHistory && last.orderTotal !== total) return { state: "stale", snapshot: { ...last, fullAt: 0 } };
          const history = sample || fullHistory ? await copyPeriods(profile, id, sample) : {};
          return await save({ ...last, ...history, orderTotal: total, checkedAt: Date.now() });
        }
        // Only append old orders if the overlap is exact. Otherwise refill on the next tick.
        const overlap = trades.findIndex(t => t.at <= last.trades[0]?.at);
        if (overlap >= 0 && isDeepStrictEqual(trades.slice(overlap), last.trades.slice(0, trades.length - overlap))) {
          if (fullHistory && last.orderTotal! + overlap !== total) return { state: "stale", snapshot: { ...last, fullAt: 0 } };
          trades = [...trades.slice(0, overlap), ...last.trades].slice(0, fullHistory ? binancePageLimit(profile) * 200 : 200);
        } else if (fullHistory && total > size) {
          return { state: "stale", snapshot: { ...last, fullAt: 0 } };
        }
      }
      for (let page = 2; fullHistory && !incremental && page <= binancePageLimit(profile) && total > (page - 1) * size; page++) {
        if (!sample) await setTimeout(2000);
        const older = sample ? publicResponse(sample.orders[page-1]) : await copyHistory(id, "order-history", size, page);
        const rows = binanceTrades(older, profile.reconstructPositions);
        if (binanceHistoryPage(older, size, page).total !== total || (rows[0]?.at ?? 0) > (trades.at(-1)?.at ?? Infinity)) {
          throw Error("Binance orders changed during pagination");
        }
        trades.push(...rows);
      }
      const history = sample ? await copyPeriods(profile, id, sample) : await copyPeriods(profile, id).catch(() => null);
      if (fullHistory && !history) throw Error("Binance reconstruction needs position history");
      const now = Date.now();
      return await save({ trades, orderTotal: total, periods: [], ...history, checkedAt: now, fullAt: !history || (incremental && !fullHistory) ? 0 : incremental ? last!.fullAt : now });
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

async function binanceCurrent(profile: Profile, book?: Promise<BookReading | null>, sample?: ReaderSnapshot) {
  const id = portfolioId(profile);
  // A stale metadata cache must not supply the denominator for a new position snapshot.
  const portfolio = sample ? binanceVisibility(publicResponse(sample.detail), id) : await visibility(id, 0);
  if (!portfolio.positions) {
    if (!portfolio.publicProfile || !profile.reconstructPositions || !book) return;
    const reading = await book;
    if (reading?.state !== "fresh" || reading.snapshot.completePeriods === undefined) throw Error("Binance reconstruction needs fresh replay history");
    const marks = sample ? sample.marks : await json("https://www.binance.com/fapi/v1/premiumIndex", 0, 3000).catch(() => null);
    return binanceReconstructedPositions(reading.snapshot, portfolio.account, marks);
  }
  const payload = sample ? publicResponse(sample.positions) : await json(binance + "friendly/future/copy-trade/lead-data/positions?portfolioId=" + id, 0, 3500);
  return binancePositions(payload, new Date().toISOString(), portfolio.account);
}

// One signed snapshot per job. A cached book still needs current account data and marks.
async function readerFeeds(profile: Profile, owns?: () => Promise<boolean>) {
  const id = portfolioId(profile);
  let pending: Promise<ReaderSnapshot> | undefined;
  const load = (last?: TradeBook) => {
    if (pending) return pending;
    // The reader already prices this tick's symbols. Include retained candidates even on a cache hit.
    const retained = last && profile.reconstructPositions
      ? binanceReconstructedPositions(last, undefined, []).snapshot?.positions : [];
    const symbols = [...new Set(retained?.map(p => p.instrument))];
    const size = last && symbols.length <= 20 ? 20 : 200;
    return pending = fetchSnapshot(size, size === 20 && symbols.length ? symbols : undefined);
  };
  async function fetchSnapshot(size: number, symbols?: string[]) {
    const sample = await readBinance(process.env, { op: "snapshot", id, size, symbols });
    if (owns && !await owns()) throw Error("Supplement lease changed");
    const detail = binanceVisibility(publicResponse(sample.detail), id);
    if (!detail.publicProfile || typeof sample.detail.positionShow !== "boolean" ||
        (detail.positions && !Array.isArray(sample.positions)) ||
        (!detail.positions && profile.reconstructPositions && !Array.isArray(sample.marks))) throw Error("Invalid Binance source");
    return sample;
  }
  const book = await copyTradeFeed(profile, load);
  if (book.state !== "fresh") throw Error("Binance trade book delayed");
  const sample = await load(book.snapshot);
  const performance = binancePerformance(publicResponse(sample.performance), new Date(sample.sampledAt).toISOString());
  const current = await binanceCurrent(profile, Promise.resolve(book), sample);
  if (profile.reconstructPositions && (!current?.snapshot || (current.snapshot.positions.length &&
      current.snapshot.positions.every(p => p.price === null))))
    throw Error("Incomplete Binance replay");
  if (current?.snapshot) {
    current.snapshot.performance = performance;
    if (usesBinanceHistory(profile)) current.snapshot.closed30d = book.snapshot.closed30d;
    if (current.snapshot.source !== binanceReplaySource) enrichOpenings(current.snapshot, book.snapshot);
  }
  return { current, performance };
}

// Supplements never create archive events or deliver notifications.
const exchangeKey = (profile: Profile) => "positions/" + profile.key + "/binance-public";
type ExchangePacket = { state: "fresh" | "stale"; snapshot: { current?: Reading; performance?: Performance; checkedAt: number } }
  | { state: "unavailable"; snapshot: null };
export async function refreshBinancePublic(profile: Profile, owns: () => Promise<boolean>) {
  if (process.env.CF_COLLECTOR !== "1" || !owns) throw Error("Supplement lease required");
  const packet = await storedFeed<ExchangePacket>(exchangeKey(profile), 50, async () => {
    try {
      const feeds = await readerFeeds(profile, owns);
      return { state: "fresh", snapshot: { ...feeds, checkedAt: Date.now() } };
    } catch {
      return { state: "unavailable", snapshot: null };
    }
  });
  return { book: packet.state, performance: packet.state === "fresh" && Boolean(packet.snapshot?.performance) };
}

function monitoredBook(key: string) {
  return readStored<BookReading>(tradeBookKey(key), packet => {
    const age = Date.now() - (packet.snapshot?.checkedAt ?? 0);
    return age >= 0 && age < traderCheckMaxAge;
  });
}

async function monitoredBinance(profile: Profile): Promise<Reading> {
  const [packet, book] = await Promise.all([
    readStored<ExchangePacket>(exchangeKey(profile)),
    monitoredBook(profile.key),
  ]);
  const age = Date.now() - (packet.snapshot?.checkedAt ?? 0);
  const exchange = age >= 0 && age <= 90_000 ? packet.snapshot : null;
  const reading = exchange?.current ?? await fromQwer(profile, "current");
  if (reading.snapshot) {
    reading.snapshot.performance = exchange?.performance ?? reading.snapshot.performance ?? await monitoredPerformance(profile);
    if (book.snapshot) enrichOpenings(reading.snapshot, book.snapshot);
    // The 110 s book cache can expire just before the next minute's supplement.
    if (profile.historySource === "binance") {
      if (!reading.snapshot.positions.length && book.state === "fresh" && book.snapshot.baseline?.portfolio === portfolioId(profile))
        reading.snapshot.lastSettlement = lastSettlement(book.snapshot);
      const stats = book.snapshot?.closed30d;
      const age = stats ? Date.now() - Date.parse(stats.updatedAt) : Infinity;
      reading.snapshot.closed30d = age >= 0 && age < traderCheckMaxAge ? stats : undefined;
    }
  }
  return reading;
}

async function readPositions(profile: Profile, feed: Feed, cursor?: string, book?: Promise<BookReading | null>): Promise<Reading> {
  if (profile.key === "aoying-binance" && feed === "history") {
    const offset = Number(cursor?.slice("signals:".length) ?? 0);
    return closedSignalsHistory(offset, start => binancePage(start, 100).catch(() => binancePage(start, 100, "https://qwer22.com/api/ao-ying/")));
  }
  if (feed === "history" && usesBinanceHistory(profile)) {
    if (cursor && !binanceHistoryCursor.test(cursor)) throw new Error("Invalid Binance history cursor");
    const id = portfolioId(profile);
    const page = cursor ? Number(cursor.slice("binance:".length)) : 1;
    if (process.env.CF_COLLECTOR === "1") {
      const sample = await readBinance(process.env, { op: "history", id, pageNumber: page });
      return binanceHistory(publicResponse(sample.history), new Date(sample.sampledAt).toISOString(), page);
    }
    if (!(await visibility(id)).publicProfile) return { state: "unsupported", snapshot: null };
    const payload = await copyHistory(id, "position-history", binanceHistoryPageSize, page);
    return binanceHistory(payload, new Date().toISOString(), page);
  }
  if (cursor?.startsWith("qwer:")) return fromQwer(profile, feed, cursor.slice(5));
  if (cursor?.startsWith("okx:") && profile.okxCode) return fromOkx(profile.okxCode, feed, cursor.slice(4));
  let emptyOkx: Reading | undefined;
  if (profile.okxCode) {
    try {
      const official = await fromOkx(profile.okxCode, feed);
      if (feed === "current" && official.snapshot?.positions.length && profile.archiveKey) {
        // OKX reports per-position margin, but not the leader's equity in the subposition feed.
        const monitored = await fromQwer(profile, feed).catch(() => null);
        if (monitored?.state === "fresh") official.snapshot.account = monitored.snapshot.account;
      }
      if (official.snapshot?.positions.length || !profile.archiveKey) return official;
      // An empty lead-trading feed may coexist with separately published monitored positions.
      emptyOkx = official;
    } catch { /* A public monitoring feed may still be available. */ }
  }
  if (feed === "current" && profile.platform === "币安") {
    try {
      const direct = await binanceCurrent(profile, book);
      if (direct || profile.source === "binance") return direct ?? { state: "unsupported", snapshot: null };
    } catch (error) {
      if (profile.source === "binance") throw error;
    }
  }
  if (feed === "current" || profile.archiveKey) {
    try {
      const observed = await fromQwer(profile, feed);
      return observed.snapshot?.positions.length || !emptyOkx ? observed : emptyOkx;
    } catch (error) { if (emptyOkx) return emptyOkx; throw error; }
  }
  return emptyOkx ?? { state: profile.okxCode ? "unavailable" : "unsupported", snapshot: null };
}

export async function collectPositions(profile: Profile, feed: Feed, cursor?: string): Promise<Reading> {
  try {
    if (feed === "current" && profile.platform === "币安" && process.env.CF_COLLECTOR === "1") {
      if (profile.source !== "binance") return await monitoredBinance(profile);
      return (await readerFeeds(profile)).current ?? { state: "unavailable", snapshot: null };
    }
    const book = feed === "current" && profile.platform === "币安" ? copyTradeFeed(profile).catch(() => null) : undefined;
    const [reading, roi, copyTrades] = await Promise.all([
      readPositions(profile, feed, cursor, book),
      feed === "current" ? officialPerformance(profile) : undefined,
      book,
    ]);
    if (reading.snapshot && feed === "current") {
      reading.snapshot.performance = roi ?? reading.snapshot.performance ?? await monitoredPerformance(profile);
      if (usesBinanceHistory(profile) && copyTrades?.state === "fresh") reading.snapshot.closed30d = copyTrades.snapshot.closed30d;
      if (copyTrades?.snapshot && reading.snapshot.source !== binanceReplaySource) enrichOpenings(reading.snapshot, copyTrades.snapshot);
    }
    return reading;
  } catch (error) {
    console.warn(`${profile.key}/${feed}: ${error instanceof Error ? error.message : "source read failed"}`);
    return { state: "unavailable", snapshot: null };
  }
}

export function positionFeed(profile: Profile, feed: Feed, cursor?: string) {
  const load = (): Promise<Reading> => databaseAvailable()
    ? readTraderPositions(profile, feed, cursor).catch(() => ({ state: "unavailable", snapshot: null }))
    : collectPositions(profile, feed, cursor);
  // Cache official current positions here so their original observation time survives cache hits.
  return cursor ? load() : storedFeed(feedKeys.position(profile, feed), feed === "current" ? 55 : 120, load);
}

async function collectActivity(channel: ActivitySource, offset: number, signal?: AbortSignal): Promise<ActivityReading> {
  const key = channel.key;
  if (channel.kind === "post") return collectXPosts(channel);
  try {
    const payload = await json(original + messagesPath(key, offset), 90, signal).catch(error => {
      if (!(error instanceof UpstreamHttpError) || error.status < 500) throw error;
      if (key === "position") return json(original + messagesPath(key, offset, 1), 90, signal);
      throw error;
    });
    return qwerActivity(payload, channel, offset);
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
  return storedFeed(feedKeys.activity(channel), 110, () => collectActivity(channel, 0), {
    onSaved: channel.key === "statements" ? (current, last) => storeStatements(channel.key, current, last) : undefined,
  });
}

// Archive excerpts reuse verified photos from the same channel's feed, without another D1 read.
async function xPage(channel: XChannel, cursor: number): Promise<ActivityReading> {
  const sqlite = d1();
  const key = feedKeys.activity(channel);
  try {
    const [row] = sqlite ? await sqlite.query(publicStatement("xPage", key,
      channel.key === "x" ? "aoying" : "btc_xingchen", channel.key, Math.max(0, cursor - 1))) : [];
    const saved: XReading = sqlite ? d1Json(row?.packet) : await readStored<XReading>(key);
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
  if (channel.kind === "post" && (process.env.CF_ARCHIVE_READER === "1" || databaseAvailable())) return xPage(channel, offset);
  if (process.env.CF_ARCHIVE_READER === "1") {
    if (!offset) {
      const saved = await readStored<ActivityReading>(feedKeys.activity(channel));
      if (saved.snapshot) return saved;
    }
    // Both origin hosts share the same deadline on an archive miss.
    return collectActivity(channel, offset, AbortSignal.timeout(3000));
  }
  if (offset || channel.key === "position") return collectActivity(channel, offset);
  return archiveActivity(channel);
}

async function binancePage(offset: number, size: number, origin = original) {
  const query = new URLSearchParams({ limit: "1", offset: "0", positionLimit: String(size), positionOffset: String(offset), muteLimit: "1", muteOffset: "0" });
  return reportsPage(await json(origin + "messages?" + query, 60, 3500));
}

export async function collectBinanceArchive(cursor?: string) {
  const offset = Number(cursor?.slice("signals:".length) ?? 0);
  const page = await binancePage(offset, 100).catch(() => binancePage(offset, 100, "https://qwer22.com/api/ao-ying/"));
  const archive = binanceArchivePage(page, offset);
  if (offset || page.status !== "ok" || page.syncOnline !== false || page.positionHasMore ||
      archive.holdings.length + archive.leverage.length + archive.signals.changes.length !== page.positions.length ||
      page.positionTotal !== page.positions.length || page.binanceAccount?.source !== "aoying-binance" ||
      !page.binanceAccount.portfolioId || !databaseAvailable()) return archive;
  const book = await monitoredBook("aoying-binance");
  if (book.state !== "fresh" || book.snapshot.portfolioId !== page.binanceAccount.portfolioId ||
      !confirmsSignalHistory(archive.signals, book.snapshot)) return archive;
  return { ...archive, state: "fresh" as const, verifiedAt: new Date(book.snapshot.checkedAt).toISOString() };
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

async function collectChanges(profile: Profile, cursor?: string): Promise<ChangeReading> {
  try {
    const sqlite = d1();
    if (cursor && sqlite && profile.platform === "币安") {
      // The same indexed read supplies older events and the order book. Never append head orders to a cursor page.
      const { changes, book } = await readTraderOverview(sqlite, profile, cursor);
      return withBookPrices(changes, book);
    }
    if (databaseAvailable()) return await readTraderChanges(profile, cursor);
    if (profile.key === "aoying-binance") return await binanceChangeFeed(cursor);
    if (!hasHistory(profile)) return { state: "fresh" as const, snapshot: { changes: [] } };
    const historyCursor = cursor && (usesBinanceHistory(profile) || cursor.startsWith("okx:") ? cursor : "qwer:" + cursor);
    const history = await (historyCursor ? readPositions(profile, "history", historyCursor) : positionFeed(profile, "history"));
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

type ChangeReading = { state: "fresh" | "stale"; snapshot: ChangesPage; refreshFailed?: true }
  | { state: "unavailable"; snapshot: null };

function failedChanges(previous?: ChangesPage | null, book?: BookReading | null): ChangeReading {
  const trades = book?.snapshot ? book.snapshot.trades.slice(0, 20) : previous?.trades;
  if (!previous && !trades?.length) return { state: "unavailable", snapshot: null };
  return {
    state: "stale", refreshFailed: true,
    snapshot: {
      ...(previous ?? { changes: [], storage: databaseStorage() }), incomplete: true, trades,
      tradesStale: bookIsStale(book),
    },
  };
}

function bookIsStale(book?: BookReading | null) {
  if (book?.state !== "fresh") return true;
  const age = Date.now() - book.snapshot.checkedAt;
  return !Number.isFinite(age) || age < -60_000 || age >= traderCheckMaxAge;
}

function withBookPrices(reading: ChangeReading, book?: BookReading | null): ChangeReading {
  if (!reading.snapshot || !book?.snapshot?.trades?.length || bookIsStale(book)) return reading;
  return { ...reading, snapshot: { ...reading.snapshot, changes: priceChanges(reading.snapshot.changes, book.snapshot.trades) } };
}

function binanceChangeReading(reading: ChangeReading, book?: BookReading | null, current?: Snapshot | null, previous?: ChangesPage | null): ChangeReading {
  if (!reading.snapshot) return failedChanges(previous, book);
  if (!book?.snapshot?.trades?.length) return reading;
  const checked = book.snapshot;
  const tradesStale = bookIsStale(book);
  const confirmed = current && !tradesStale && Array.isArray(checked.periods) ? current.positions.flatMap(position =>
    tradeTrace(position, Date.parse(current.updatedAt), checked)?.changes ?? []).sort((a, b) => b.at - a.at).slice(0, 20) : undefined;
  return withBookPrices({ state: reading.state, snapshot: { ...reading.snapshot, confirmed, trades: checked.trades.slice(0, 20), tradesStale } }, book);
}

function okxChangeReading(reading: ChangeReading, current: Reading, history: Reading): ChangeReading {
  if (!reading.snapshot) return reading;
  const trades = okxTrades(current.snapshot, history.snapshot);
  if (!trades.length) return reading;
  const tradesStale = current.state !== "fresh" || history.state !== "fresh";
  const changes = tradesStale ? reading.snapshot.changes : priceChanges(reading.snapshot.changes, trades);
  return { ...reading, snapshot: { ...reading.snapshot, changes, trades, tradesStale } };
}

export async function overviewFeed(profile: Profile) {
  const sqlite = d1();
  if (sqlite && process.env.CF_ARCHIVE_READER === "1") {
    try {
      const { current, changes, history, historyState, book } = await readTraderOverview(sqlite, profile);
      return { current, historyState, changes: history ? okxChangeReading(changes, current, history) : binanceChangeReading(changes, book, current.snapshot) };
    } catch {
      console.warn("Account overview archive unavailable", profile.key);
      const unavailable = { state: "unavailable", snapshot: null } as const;
      return { current: unavailable, changes: unavailable };
    }
  }
  const [current, changes] = await Promise.all([positionFeed(profile, "current"), changeFeed(profile)]);
  return { current, changes };
}

export function changeFeed(profile: Profile, cursor?: string) {
  if (cursor) return collectChanges(profile, cursor);
  return storedFeed<ChangeReading>(feedKeys.change(profile), 55, async previous => {
    const reading = await collectChanges(profile);
    if (profile.platform === "币安") {
      // Reconcile only orders backed by the same public position snapshot in this read.
      let current:Snapshot|undefined;
      const sqlite = d1();
      const book = await (databaseAvailable()
        ? (sqlite ? sqlite.query(publicStatement("positionBook", "job/trader-position-archive/"+profile.key, tradeBookKey(profile.key))) : db()`SELECT packet,(SELECT packet->'current'->'snapshot' FROM watch_feed
            WHERE feed_key=${"job/trader-position-archive/"+profile.key}) AS positions
          FROM watch_feed WHERE feed_key = ${tradeBookKey(profile.key)}`).then(rows => {
            current=sqlite ? d1Json(rows[0]?.positions) : rows[0]?.positions;
            return (sqlite ? d1Json(rows[0]?.packet) : rows[0]?.packet) as BookReading | undefined;
          })
        : copyTradeFeed(profile)).catch(() => null);
      return binanceChangeReading(reading, book, current, previous?.snapshot);
    }
    if (!reading.snapshot) return failedChanges(previous?.snapshot);
    if (profile.okxCode) {
      const [current, history] = await Promise.all([positionFeed(profile, "current"), positionFeed(profile, "history")]);
      return okxChangeReading(reading, current, history);
    }
    return reading;
  });
}
