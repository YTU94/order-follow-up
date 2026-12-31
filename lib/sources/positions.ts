import { readBinance } from "../binance-reader.mjs";
import { enrichOpenings, type BookReading } from "../copy-trades.ts";
import { d1 } from "../d1.ts";
import { storedFeed } from "../archive.ts";
import { binanceHistory, binanceHistoryCursor, binanceHistoryPageSize } from "../binance.ts";
import { closedSignalsHistory } from "../position-changes.ts";
import { usesBinanceHistory, type Profile } from "../catalog.ts";
import { binanceReplaySource, type Feed, type Reading } from "../model.ts";
import { readTraderPositions } from "../trader-archive.ts";
import { feedKeys } from "./keys.ts";
import { fromOkx } from "./okx.ts";
import { fromQwer, monitoredPerformance, binancePage } from "./qwer.ts";
import { portfolioId, visibility, copyHistory, publicResponse, copyTradeFeed } from "./binance-book.ts";
import { officialPerformance, binanceCurrent, readerFeeds, monitoredBinance } from "./binance.ts";

export async function readPositions(profile: Profile, feed: Feed, cursor?: string, book?: Promise<BookReading | null>): Promise<Reading> {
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
  const load = (): Promise<Reading> => d1()
    ? readTraderPositions(profile, feed, cursor).catch(() => ({ state: "unavailable", snapshot: null }))
    : collectPositions(profile, feed, cursor);
  // Cache official current positions here so their original observation time survives cache hits.
  return cursor ? load() : storedFeed(feedKeys.position(profile, feed), feed === "current" ? 55 : 120, load);
}
