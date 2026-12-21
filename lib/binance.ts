import { accountEquity, assetOf, decimal, timeMs, type Performance, type Position, type Reading, type Snapshot } from "./model.ts";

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
      pnl: decimal(row.unrealizedProfit), margin: decimal(row.positionInitialMargin) ?? decimal(row.margin), roi: null,
      openedAt: opened && opened >= 1_500_000_000_000 && opened <= Date.parse(at) ? opened : null, closedAt: null };
    estimateBinanceMargin(position);
    positions.push(position);
  }
  return { state: "fresh", snapshot: { source: "币安公开组合", updatedAt: at, positions, account } };
}

export const binanceHistoryPageSize = 100;
export const binanceHistoryCursor = /^binance:[1-9]\d{0,5}$/;

export function binanceHistory(payload: unknown, at: string, page: number): Reading {
  const data = publicData(payload) as { total?: number; list?: unknown } | null;
  const total = data?.total;
  if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0 || !Array.isArray(data?.list) ||
      data.list.length !== Math.min(binanceHistoryPageSize, Math.max(0, total - (page - 1) * binanceHistoryPageSize))) {
    throw new Error("Invalid Binance position history page");
  }
  const positions = new Map<string, Position>();
  for (const row of data.list) {
    if (typeof row?.status !== "string") throw new Error("Invalid Binance position history row");
    if (row.status !== "All Closed") continue;
    const closedAt = timeMs(row.closed);
    if (typeof row.positionId !== "string" || !/^\d{1,32}$/.test(row.positionId) ||
        typeof row.symbol !== "string" || !/^[A-Z0-9_]{2,48}$/.test(row.symbol) ||
        !["Long", "Short"].includes(row.side) || !closedAt || closedAt > Date.parse(at) + 60_000) {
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
  return { state: "fresh", snapshot: {
    source: "币安仓位历史", updatedAt: at, positions: [...positions.values()],
    nextCursor: page * binanceHistoryPageSize < total ? "binance:" + (page + 1) : undefined,
  } };
}

export function binancePerformance(payload: unknown, at: string): Performance {
  const data = publicData(payload) as Record<string, unknown> | null;
  const roi = decimal(data?.roi);
  if (data?.timeRange !== "30D" || roi === null) throw new Error("Invalid Binance return");
  return { days: 30, rate: roi / 100, source: "币安公开组合", updatedAt: at, state: "fresh" };
}
