import { accountEquity, assetOf, binanceReplaySource, decimal, timeMs, type CopyTrade, type Performance, type Position, type Reading, type Snapshot } from "./model.ts";
import type { TradeBook } from "./copy-trades.ts";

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
  const { instrument, quantity, price, leverage, currency, unit } = row;
  if (row.margin !== null || !/^(USDT|USDC)$/.test(currency) || instrument !== unit + currency ||
      !quantity || quantity <= 0 || !price || price <= 0 || !leverage || leverage < 1) return;
  const margin = quantity * price / leverage;
  if (Number.isFinite(margin) && margin > 0) {
    row.margin = margin;
    row.marginEstimated = true;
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
    if (typeof row.symbol !== "string" || !/^[A-Z0-9_]{2,48}$/.test(row.symbol) || !["LONG","SHORT","BOTH"].includes(row.positionSide)) throw new Error("Invalid Binance contract");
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

function replayOrders(trades: CopyTrade[]) {
  let quantity = 0, reduced = 0, entry: number | null = null;
  for (const trade of [...trades].reverse()) {
    const after = Number((quantity + (trade.increase ? trade.quantity : -trade.quantity)).toFixed(8));
    if (after <= 0) return;
    if (trade.increase) {
      entry = trade.price && trade.price > 0 && (!quantity || entry !== null)
        ? ((entry ?? 0) * quantity + trade.price * trade.quantity) / after : null;
    } else reduced += trade.quantity;
    quantity = after;
  }
  return { quantity, reduced, entry };
}

export function binanceReconstructedPositions(book: TradeBook, account: Snapshot["account"], marks: unknown): Reading {
  const markPrices = new Map<string, number>();
  if (Array.isArray(marks)) for (const mark of marks) {
    const price = decimal(mark?.markPrice), at = timeMs(mark?.time);
    if (typeof mark?.symbol === "string" && price !== null && price > 0 && at && Math.abs(Date.now() - at) < 120_000) {
      markPrices.set(mark.symbol, price);
    }
  }
  const key = (row: { instrument: string; side: Position["side"] }) => `${row.instrument}:${row.side}`;
  const instruments = new Set([...book.periods, ...book.trades].map(key));
  const oldestTrade = book.trades.at(-1)?.at ?? Infinity;
  const positions: Position[] = [];
  const replay: NonNullable<Snapshot["replay"]> = {
    orders: book.trades.length, orderTotal: book.orderTotal, completeOrders: book.trades.length === book.orderTotal,
    periods: book.periods.length, periodTotal: book.periodTotal, completePeriods: book.completePeriods === true,
    missingPrices: 0, pending: 0, settled: {},
  };
  for (const id of instruments) {
    const periods = book.periods.filter(period => key(period) === id).sort((a, b) => b.openedAt - a.openedAt);
    const latest = periods[0];
    const open = latest?.closedAt === null ? latest : undefined;
    const lastClose = periods.find(period => period.closedAt)?.closedAt ?? 0;
    const orders = book.trades.filter(trade => key(trade) === id && trade.at > lastClose && trade.at >= (open?.openedAt ?? 0) - 1);
    const first = orders.at(-1);
    if (!open && latest?.closedAt && !first && book.checkedAt - latest.closedAt < 30 * 60_000) {
      // Match a channel holding to its own settled cycle, never to an older close in this direction.
      replay.settled[id] = latest.openedAt;
    }
    if (!open && (!book.completePeriods || !first?.increase)) continue;
    // The order stream can lead position-history. Keep the direction until the reduction reconciles.
    const pending = orders.some(trade => !trade.increase && (!open || (open.updatedAt && trade.at > open.updatedAt)));
    if (pending) replay.pending++;
    const { instrument, side } = open ?? first!;
    if (!/^[A-Z0-9_]{1,32}(USDT|USDC)$/.test(instrument) || !side || periods.filter(period => period.closedAt === null).length > 1) continue;

    // A closed cycle or a matching opening fill anchors the size at zero.
    const anchored = open ? first?.increase && Math.abs(first.at - open.openedAt) <= 1000 &&
      open.updatedAt && Math.abs(orders[0].at - open.updatedAt) <= 1000 && oldestTrade < first.at :
      lastClose > oldestTrade;
    const result = anchored && !pending ? replayOrders(orders) : undefined;
    const confirmed = result && (!open || open.closedVolume !== null && Math.abs(result.reduced - open.closedVolume) < 1e-7)
      ? result : undefined;
    const price = markPrices.get(instrument) ?? null;
    if (price === null) replay.missingPrices++;
    const quantity = confirmed?.quantity ?? null;
    const entry = confirmed?.entry ?? open?.entry ?? null;
    const pnl = quantity && confirmed?.entry && price ? (price - confirmed.entry) * quantity * (side === "long" ? 1 : -1) : null;
    const row: Position = { id, instrument, side, unit: assetOf(instrument), currency: instrument.slice(-4), quantity,
      entry, price, leverage: open?.leverage ?? null, margin: null, pnl, roi: null,
      openedAt: open?.openedAt ?? (confirmed && first ? first.at : null), closedAt: null, source: binanceReplaySource,
      openingSource: open ? "币安仓位历史" : confirmed ? "币安最新交易记录" : undefined };
    estimateBinanceMargin(row);
    positions.push(row);
  }
  const noEvidence = !positions.length && (!replay.completeOrders || !replay.completePeriods);
  return { state: noEvidence ? "stale" : "fresh", snapshot: {
    source: binanceReplaySource, estimated: true, replay, updatedAt: new Date(book.checkedAt).toISOString(), positions, account,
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
        typeof row.symbol !== "string" || !/^[A-Z0-9_]{2,48}$/.test(row.symbol) ||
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
