import { assetOf, decimal, timeMs, type Performance, type Position, type Reading } from "./model.ts";

type Envelope = { code?: string; data?: unknown };
function publicData(payload: unknown) {
  const body = payload as Envelope | null;
  if (body?.code !== "000000") throw new Error("Binance public feed unavailable");
  return body.data;
}

export function binanceVisibility(payload: unknown, id: string) {
  const data = publicData(payload) as Record<string, unknown> | null;
  if (!data || data.leadPortfolioId !== id) throw new Error("Unconfirmed Binance portfolio");
  return { publicProfile: data.portfolioType === "PUBLIC", positions: data.portfolioType === "PUBLIC" && data.positionShow === true };
}

export function binancePositions(payload: unknown, at: string): Reading {
  const rows = publicData(payload);
  if (!Array.isArray(rows) || rows.length > 5000) throw new Error("Invalid Binance positions");
  const positions: Position[] = [];
  for (const row of rows) {
    const size = decimal(row?.positionAmount);
    if (size === null) throw new Error("Missing Binance size");
    if (!size) continue;
    if (typeof row.symbol !== "string" || !/^[A-Z0-9_]{2,48}$/.test(row.symbol) || !["LONG","SHORT","BOTH"].includes(row.positionSide)) throw new Error("Invalid Binance contract");
    const side = row.positionSide === "BOTH" ? (size < 0 ? "short" : "long") : (row.positionSide === "LONG" ? "long" : "short");
    const currency = typeof row.collateral === "string" && /^[A-Z0-9]{2,12}$/.test(row.collateral) ? row.collateral : "";
    const opened = timeMs(row.openTime);
    positions.push({ id: row.symbol + ":" + row.positionSide, instrument: row.symbol, side, unit: assetOf(row.symbol), currency,
      quantity: Math.abs(size), entry: decimal(row.entryPrice), price: decimal(row.markPrice), leverage: decimal(row.leverage),
      pnl: decimal(row.unrealizedProfit), margin: null, roi: null, openedAt: opened && opened >= 1_500_000_000_000 && opened <= Date.parse(at) ? opened : null, closedAt: null });
  }
  return { state: "fresh", snapshot: { source: "币安公开组合", updatedAt: at, positions } };
}

export function binancePerformance(payload: unknown, at: string): Performance {
  const data = publicData(payload) as Record<string, unknown> | null;
  const roi = decimal(data?.roi);
  if (data?.timeRange !== "30D" || roi === null) throw new Error("Invalid Binance return");
  return { days: 30, rate: roi / 100, source: "币安公开组合", updatedAt: at, state: "fresh" };
}
