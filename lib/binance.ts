import { direction, reconcileBook } from "./binance-replay.ts";
import { binancePair, accountEquity, assetOf, binanceReplaySource, decimal, timeMs, type Performance, type Position, type Reading, type Snapshot } from "./model.ts";
import type { TradeBook } from "./copy-trades.ts";

const validContract = (s: unknown): s is string => typeof s === "string" && (/^[A-Z0-9_]{2,48}$/.test(s) || binancePair.test(s));

type Envelope = { code?: string; data?: unknown };
function publicData(payload: unknown) {
  const body = payload as Envelope | null;
  if (body?.code !== "000000") throw new Error("Binance public feed unavailable");
  return body.data;
}

export function binanceVisibility(payload: unknown, id: string) {
  const data = publicData(payload) as Record<string, unknown> | null;
  if (!data || data.leadPortfolioId !== id) throw new Error("Unconfirmed Binance portfolio");
  const publicProfile = data.portfolioType === "PUBLIC";
  return { publicProfile, positions: publicProfile && data.positionShow === true,
    account: publicProfile ? accountEquity(data.marginBalance, data.initInvestAsset) : undefined };
}

// Only linear contracts quoted in the margin currency have base-unit quantities here.
export function estimateBinanceMargin(row: Position) {
  const { instrument, quantity, price, currency, unit } = row;
  const leverage = row.leverage ?? row.estimatedLeverage;
  if (row.margin !== null || !/^(USDT|USDC)$/.test(currency) || instrument !== unit + currency ||
      !quantity || quantity <= 0 || !price || price <= 0 || !leverage || leverage < 1) return;
  const margin = quantity * price / leverage;
  if (Number.isFinite(margin) && margin > 0) {
    row.margin = margin;
    row.marginEstimated = true;
  }
}

// A single prior cycle cannot establish leverage for a newly opened position.
function typicalLeverage(book: TradeBook, instrument: string) {
  const samples = book.periods.filter(p => p.instrument.endsWith(instrument.slice(-4)) &&
    Number.isSafeInteger(p.leverage) && p.leverage! >= 1 && p.leverage! <= 125);
  const same = samples.filter(p => p.instrument === instrument);
  const recent = (same.length >= 3 ? same : samples).slice(0, 30);
  if (recent.length < 3) return;
  const counts = new Map<number, number>();
  for (const p of recent) {
    const n = (counts.get(p.leverage!) ?? 0) + 1;
    if (n > recent.length / 2) return p.leverage!;
    counts.set(p.leverage!, n);
  }
}

export function binancePositions(payload: unknown, at: string, account?: Snapshot["account"]): Reading {
  const rows = publicData(payload);
  if (!Array.isArray(rows) || rows.length > 5000) throw new Error("Invalid Binance positions");
  const positions: Position[] = [];
  for (const row of rows) {
    const size = decimal(row?.positionAmount);
    if (size === null) throw new Error("Missing Binance size");
    if (!size) continue;
    if (!validContract(row.symbol) || !["LONG","SHORT","BOTH"].includes(row.positionSide)) throw new Error("Invalid Binance contract");
    const side = row.positionSide === "BOTH" ? (size < 0 ? "short" : "long") : (row.positionSide === "LONG" ? "long" : "short");
    const currency = typeof row.collateral === "string" && /^[A-Z0-9]{2,12}$/.test(row.collateral) ? row.collateral : row.symbol.match(/USDT$|USDC$/)?.[0] ?? "";
    const opened = timeMs(row.openTime);
    const position: Position = { id: row.symbol + ":" + row.positionSide, instrument: row.symbol, side, unit: assetOf(row.symbol), currency,
      quantity: Math.abs(size), entry: decimal(row.entryPrice), price: decimal(row.markPrice), leverage: decimal(row.leverage),
      takeProfitPrice: decimal(row.takeProfitPrice), stopLossPrice: decimal(row.stopLossPrice),
      pnl: decimal(row.unrealizedProfit), margin: decimal(row.positionInitialMargin) ?? decimal(row.margin), roi: null,
      openedAt: opened && opened >= 1_500_000_000_000 && opened <= Date.parse(at) ? opened : null, closedAt: null };
    estimateBinanceMargin(position);
    positions.push(position);
  }
  return { state: "fresh", snapshot: { source: "币安公开组合", updatedAt: at, positions, account } };
}

export function lastSettlement(book: TradeBook) {
  if (!book.completePeriods || book.orderTotal !== book.trades.length || book.baseline?.rows.length) return;
  const period = book.periods.filter(p => p.closedAt).sort((a,b) => b.closedAt! - a.closedAt!)[0];
  if (period?.closedAt && period.closedAt >= (book.trades[0]?.at ?? 0))
    return { instrument: period.instrument, side: period.side, at: period.closedAt };
}

export function binanceReconstructedPositions(book: TradeBook, account: Snapshot["account"], marks: unknown): Reading {
  const markPrices = new Map<string, number>();
  if (Array.isArray(marks)) for (const mark of marks) {
    const price = decimal(mark?.markPrice), at = timeMs(mark?.time);
    if (typeof mark?.symbol === "string" && price !== null && price > 0 && at && Math.abs(Date.now() - at) < 120_000) {
      markPrices.set(mark.symbol, price);
    }
  }
  const baseline = book.baseline ?? reconcileBook(book, "");
  const positions: Position[] = [];
  const replay: NonNullable<Snapshot["replay"]> = {
    orders: book.trades.length, orderTotal: book.orderTotal, completeOrders: book.trades.length === book.orderTotal,
    periods: book.periods.length, periodTotal: book.periodTotal, completePeriods: book.completePeriods === true,
    missingPrices: 0, pending: 0, settled: baseline.settled,
  };
  for (const holding of baseline.rows) {
    const { instrument, side, pending, openedAt, leverage } = holding;
    if (pending) replay.pending++;
    const price = markPrices.get(instrument) ?? null;
    if (price === null) replay.missingPrices++;
    const size = pending ? undefined : holding.size;
    const quantity = size?.quantity ?? null;
    // Keep cumulative avgCost out of the running cost basis. It is a display
    // proxy only when all visible orders for this old cycle were additions.
    const average = size && !size.entry && (size.evidence === "peak" || size.evidence === "range") && replay.completeOrders && replay.completePeriods &&
      !book.trades.some(t => direction(t) === direction(holding) && !t.increase && t.at >= (openedAt ?? 0))
      ? book.periods.find(p => direction(p) === direction(holding) && p.openedAt === openedAt && !p.closedAt)?.entry : null;
    const entry = size?.entry ?? (average && average > 0 ? average : null);
    const pnl = quantity && entry && price ? (price - entry) * quantity * (side === "long" ? 1 : -1) : null;
    const row: Position = { id: direction(holding), instrument, side, unit: assetOf(instrument),
      currency: instrument.slice(-4), quantity, entry, price, leverage, margin: null, pnl, roi: null,
      ...(holding.corrected && { corrected: true }),
      ...(size?.range && { sizeRange:size.range }),
      ...(size?.firstIncreaseAt && { firstIncreaseAt:size.firstIncreaseAt }),
      ...(entry && size && size.evidence !== "verified" && size.evidence !== "window" &&
        { entryEvidence:size.entry ? "realized" : "average" }),
      sizeEvidence: pending ? "pending" : size?.evidence ?? "unknown",
      openedAt, closedAt: null, source: binanceReplaySource,
      openingSource: holding.period ? "币安仓位历史" : openedAt ? "币安最新交易记录" : undefined };
    if (quantity && leverage === null && replay.completeOrders && replay.completePeriods) {
      const estimate = typicalLeverage(book, instrument);
      if (estimate) row.estimatedLeverage = estimate;
    }
    estimateBinanceMargin(row);
    positions.push(row);
  }
  const noEvidence = !positions.length && (!replay.completeOrders || !replay.completePeriods);
  return { state: noEvidence ? "stale" : "fresh", snapshot: {
    source: binanceReplaySource, estimated: true, replay, lastSettlement: !positions.length ? lastSettlement(book) : undefined, updatedAt: new Date(book.checkedAt).toISOString(), positions, account,
  } };
}

export const binanceHistoryPageSize = 100;
export const binanceHistoryCursor = /^binance:[1-9]\d{0,5}$/;

export function binanceHistoryPage(payload: unknown, size: number, page = 1) {
  const data = publicData(payload) as { total?: number; list?: unknown } | null;
  const total = data?.total;
  if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0 || !Array.isArray(data?.list) ||
      data.list.length !== Math.min(size, Math.max(0, total - (page - 1) * size))) {
    throw new Error("Invalid Binance history page size");
  }
  return { total, list: data.list };
}

function closedPositions(list: unknown[], at: string) {
  const positions = new Map<string, Position & { closedAt: number }>();
  for (const item of list) {
    const row = item as Record<string, unknown> | null;
    if (typeof row?.status !== "string") throw new Error("Invalid Binance position history row");
    if (row.status !== "All Closed") continue;
    const closedAt = timeMs(row.closed);
    if (typeof row.positionId !== "string" || !/^\d{1,32}$/.test(row.positionId) ||
        !validContract(row.symbol) ||
        (row.side !== "Long" && row.side !== "Short") || !closedAt || closedAt > Date.parse(at) + 60_000) {
      throw new Error("Invalid Binance closed position");
    }
    const openedAt = timeMs(row.opened);
    const quantity = decimal(row.closedVolume);
    positions.set(row.positionId, {
      id: row.positionId, instrument: row.symbol, side: row.side === "Long" ? "long" : "short", unit: assetOf(row.symbol),
      currency: row.symbol.match(/USDT$|USDC$/)?.[0] ?? "", quantity: quantity !== null && quantity >= 0 ? quantity : null,
      entry: decimal(row.avgCost), price: decimal(row.avgClosePrice), leverage: decimal(row.leverage),
      pnl: decimal(row.closingPnl), roi: decimal(row.roi), margin: null,
      openedAt: openedAt && openedAt <= closedAt ? openedAt : null, closedAt,
    });
  }
  return [...positions.values()];
}

export function binanceClosed30d(list: unknown[], at: string): Snapshot["closed30d"] {
  const end = Date.parse(at), start = end - 30 * 86_400_000;
  const closed = closedPositions(list, at).filter(row => row.closedAt >= start && row.closedAt <= end);
  if (closed.some(row => row.pnl === null)) return undefined;
  return { wins: closed.filter(row => row.pnl !== null && row.pnl > 0).length, total: closed.length, updatedAt: at };
}

export function binanceHistory(payload: unknown, at: string, page: number): Reading {
  const { total, list } = binanceHistoryPage(payload, binanceHistoryPageSize, page);
  return { state: "fresh", snapshot: {
    source: "币安仓位历史", updatedAt: at, positions: closedPositions(list, at),
    nextCursor: page * binanceHistoryPageSize < total ? "binance:" + (page + 1) : undefined,
  } };
}

export function binancePerformance(payload: unknown, at: string): Performance {
  const data = publicData(payload) as Record<string, unknown> | null;
  const roi = decimal(data?.roi);
  if (data?.timeRange !== "30D" || roi === null) throw new Error("Invalid Binance return");
  const wins = decimal(data.winOrders), total = decimal(data.totalOrder);
  const winOrders = wins !== null && total !== null && Number.isSafeInteger(wins) && Number.isSafeInteger(total) &&
    wins >= 0 && wins <= total ? { wins, total } : undefined;
  return { ...(winOrders && { winOrders }), days: 30, rate: roi / 100, source: "币安公开组合", updatedAt: at, state: "fresh" };
}
