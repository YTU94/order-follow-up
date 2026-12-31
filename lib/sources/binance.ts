import { readBinance } from "../binance-reader.mjs";
import { enrichOpenings, type BookReading, type TradeBook } from "../copy-trades.ts";
import { readStored, storedFeed } from "../archive.ts";
import { lastSettlement, binancePerformance, binancePositions, binanceReconstructedPositions, binanceVisibility } from "../binance.ts";
import { usesBinanceHistory, type Profile } from "../catalog.ts";
import { binanceReplaySource, type Performance, type Reading } from "../model.ts";
import { traderCheckMaxAge } from "../trader-archive.ts";
import { json } from "./http.ts";
import { fromQwer, monitoredPerformance } from "./qwer.ts";
import { binance, portfolioId, visibility, type ReaderSnapshot, publicResponse, copyTradeFeed, monitoredBook } from "./binance-book.ts";

export async function officialPerformance(profile: Profile): Promise<Performance | undefined> {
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

export async function binanceCurrent(profile: Profile, book?: Promise<BookReading | null>, sample?: ReaderSnapshot) {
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
export async function readerFeeds(profile: Profile, owns?: () => Promise<boolean>) {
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

export async function monitoredBinance(profile: Profile): Promise<Reading> {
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
