import { reconcileBook } from "../binance-replay.ts";
import { isDeepStrictEqual } from "node:util";
import { setTimeout } from "node:timers/promises";
import { binancePageLimit, binancePeriods, binanceTrades, tradeBookKey, type BookReading, type TradeBook } from "../copy-trades.ts";
import { readStored, storedFeed } from "../archive.ts";
import { binanceClosed30d, binanceHistoryPage, binancePositions, binanceVisibility } from "../binance.ts";
import { cache } from "react";
import { usesBinanceHistory, type Profile } from "../catalog.ts";
import { archivedOpenPeriods, traderCheckMaxAge } from "../trader-archive.ts";
import { UpstreamHttpError, json } from "./http.ts";

export const binance = "https://www.binance.com/bapi/futures/v1/";
export const portfolioId = (profile: Profile) => profile.url.split("/").at(-1)!;
export const visibility = cache(async (id: string, seconds = 55) => binanceVisibility(
  await json(binance + "friendly/future/copy-trade/lead-portfolio/detail?portfolioId=" + id, seconds, 3000), id));

export async function copyHistory(id: string, type: "order-history" | "position-history", pageSize: number, pageNumber = 1) {
  const response = await fetch(binance + "friendly/future/copy-trade/lead-portfolio/" + type, {
    method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ portfolioId: id, pageNumber, pageSize, ...(type === "position-history" && { sort: "LATEST" }) }),
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw new UpstreamHttpError(response.status);
  return response.json();
}

export type ReaderSnapshot = { sampledAt: number; size: number; detail: unknown; orders: unknown[]; periods: unknown[];
  performance: unknown; positions?: unknown; marks?: unknown };
export const publicResponse = (data: unknown) => ({ code: "000000", success: true, data });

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
        // Compare records independently of JSON property order.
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

export function monitoredBook(key: string) {
  return readStored<BookReading>(tradeBookKey(key), packet => {
    const age = Date.now() - (packet.snapshot?.checkedAt ?? 0);
    return age >= 0 && age < traderCheckMaxAge;
  });
}
