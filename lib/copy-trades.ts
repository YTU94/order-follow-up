import { assetOf, binancePair, decimal, timeMs, type CopyTrade, type Position, type PositionChange, type Snapshot } from "./model.ts";
import type { Baseline } from "./binance-replay.ts";
import { matchWindowMs } from "./position-lifecycle.ts";

export const binancePageLimit = (profile: { reconstructPositions?: boolean }) => profile.reconstructPositions ? 4 : 3;
export const tradeBookKey = (key: string) => "copy-trades/" + key;

export type Period = Pick<Position, "instrument" | "side" | "openedAt" | "closedAt"> & {
  maximum?: number | null; openedAt: number; closedVolume: number | null; updatedAt?: number | null; entry?: number | null; leverage?: number | null;
  id?: string; price?: number | null; pnl?: number | null; roi?: number | null;
};
export type TradeBook = { portfolioId?: string; baseline?: Baseline; trades: CopyTrade[]; periods: Period[]; checkedAt: number; fullAt: number;
  orderTotal?: number; periodTotal?: number; completePeriods?: boolean; closed30d?: Snapshot["closed30d"] };
export type BookReading = { state: "fresh" | "stale"; snapshot: TradeBook } | { state: "unavailable" | "unsupported"; snapshot: null };

function rows(payload: unknown) {
  const body = payload as { code?: string; data?: { list?: unknown } } | null;
  const list = body?.data?.list;
  if (body?.code !== "000000" || !Array.isArray(list) || list.length > 200) throw new Error("Invalid copy trade page");
  return list;
}

function stamp(value: unknown) {
  const time = timeMs(value);
  return time && time >= 1_500_000_000_000 && time <= Date.now() + 60_000 ? time : null;
}

export function binanceTrades(payload: unknown, replay = false): CopyTrade[] {
  const result: CopyTrade[] = [];
  for (const row of rows(payload)) {
    const quantity = decimal(row?.executedQty);
    if (quantity === 0) continue;
    const at = stamp(row?.orderUpdateTime);
    if (!at || !quantity || quantity < 0 || typeof row.symbol !== "string" || !binancePair.test(row.symbol) ||
        !["BUY", "SELL"].includes(row.side) || !["SHORT", "LONG"].includes(row.positionSide)) throw new Error("Ambiguous copy trade");
    const side = row.positionSide === "LONG" ? "long" : "short";
    const increase = (row.side === "BUY") === (side === "long");
    result.push({ instrument: row.symbol, unit: assetOf(row.symbol), side, quantity, price: decimal(row.avgPrice),
      ...(replay && !increase && { realizedPnl: decimal(row.totalPnl) }), increase, at });
  }
  // One row is an executed order, possibly several fills. orderTime is placement, not execution.
  return result.sort((a, b) => b.at - a.at);
}

export function binancePeriods(payload: unknown, details = false): Period[] {
  const result: Period[] = [];
  for (const row of rows(payload)) {
    const openedAt = stamp(row?.opened);
    const closedAt = stamp(row?.closed);
    if (!openedAt || typeof row.symbol !== "string" || !["Long", "Short"].includes(row.side) ||
        !(closedAt ? row.status === "All Closed" && closedAt >= openedAt :
          row.closed === null && row.status === "Partially Closed")) continue;
    result.push({ instrument: row.symbol, side: row.side === "Long" ? "long" : "short",
      openedAt, closedAt, closedVolume: decimal(row.closedVolume),
      ...(details && !closedAt && { maximum: decimal(row.maxOpenInterest) }),
      ...(details && { updatedAt: stamp(row.updateTime), entry: decimal(row.avgCost), leverage: decimal(row.leverage) }),
      // Monitor close events have only a pre-close mark. Keep the settlement already in the public book.
      ...(!details && closedAt && typeof row.positionId === "string" && /^\d{1,32}$/.test(row.positionId) && {
        id: row.positionId, entry: decimal(row.avgCost), price: decimal(row.avgClosePrice), leverage: decimal(row.leverage),
        pnl: decimal(row.closingPnl), roi: decimal(row.roi),
      }) });
  }
  return result;
}

export function tradeTrace(position: Position, at: number, book: TradeBook) {
  const { instrument, side, unit, closedAt, quantity } = position;
  if (!side || unit !== assetOf(instrument) || !quantity || quantity < 0 || !Number.isFinite(at)) return;
  const same = (r: Period | CopyTrade) => r.instrument === instrument && r.side === side;
  const periods = book.periods.filter(same);
  const matches = periods.filter(p => closedAt ? p.closedAt && Math.abs(p.closedAt - closedAt) <= matchWindowMs :
    p.openedAt <= at && (!p.closedAt || p.closedAt > at));
  if (matches.length > 1 || (closedAt && !matches.length)) return;
  const period = matches[0];
  if (!closedAt && book.checkedAt < at - 180_000) return;
  const end = closedAt ? period.closedAt! : at;
  const start = period?.openedAt ?? position.openedAt;
  const priorClose = Math.max(0, ...periods.map(p => p.closedAt && p.closedAt < end ? p.closedAt : 0));
  const trades = book.trades.filter(same);
  const later = closedAt ? [] : trades.filter(t => t.at > at && (!period?.closedAt || t.at <= period.closedAt));
  const closedVolume = closedAt || (!period?.closedAt && !later.length) ? period?.closedVolume : null;
  const opening = period ? { openedAt: period.openedAt, openingSource: "币安仓位历史" as const } : {};
  const fallback = { ...opening, changes: [] as PositionChange[], later };
  if (start && start > end) return fallback;
  // Reconcile backwards against the reported quantity. Never assume the oldest visible order opened the position.
  let after = closedAt ? 0 : quantity;
  const changes: PositionChange[] = [];
  for (const trade of trades) {
    if (trade.at > end) continue;
    if (trade.at <= priorClose) break;
    // Binance can timestamp the opening order 1 ms before the position. Only accept
    // a unique opening that balances the remaining size and has volume to reconcile.
    if (start && trade.at < start) {
      if (closedVolume == null || trade.at !== start - 1 || !trade.increase || trade.quantity !== after ||
          trades.filter(t => t.at === trade.at).length !== 1) break;
    }
    const before = Number((after + (trade.increase ? -trade.quantity : trade.quantity)).toFixed(8));
    if (before < 0 || before === after || (before === 0 && start && trade.at - start > matchWindowMs)) return fallback;
    const kind = !before ? "open" : !after ? "close" : trade.increase ? "add" : "reduce";
    changes.push({ id: "bn:" + trade.at + ":" + changes.length, source: "币安最新交易记录", at: trade.at,
      instrument, side, unit, kind, before, after, executionPrice: trade.price });
    after = before;
    if (!before) break;
  }
  if (!changes.length || (closedAt && Math.abs(changes[0].at - end) > 1000)) return fallback;
  if (!after && closedVolume != null) {
    const volume = changes.reduce((sum, c) => sum + Math.max(0, c.before - c.after), 0);
    if (Math.abs(volume - closedVolume) > 1e-7) return fallback;
  }
  changes.reverse();
  if (!after && (!start || changes[0].at < start)) return { ...fallback, changes, openedAt: changes[0].at, openingSource: "币安最新交易记录" as const };
  return { ...fallback, changes };
}

export function enrichOpenings(snapshot: Snapshot, book: TradeBook) {
  const at = Date.parse(snapshot.updatedAt);
  for (const row of snapshot.positions) {
    if (snapshot.positions.some(other => other !== row && other.side === row.side && other.instrument === row.instrument)) continue;
    const trace = tradeTrace(row, at, book);
    if (trace?.openedAt) {
      row.openedAt = trace.openedAt;
      row.openingSource = trace.openingSource;
    }
  }
}

export function okxTrades(current?: Snapshot | null, history?: Snapshot | null): CopyTrade[] {
  const trades: CopyTrade[] = [];
  // The same subposition can appear in both snapshots while a close is syncing.
  const opened = new Set<string>();
  for (const snapshot of [current, history]) {
    if (!snapshot) continue;
    for (const p of snapshot.positions) {
      if ((p.source ?? snapshot.source) !== "OKX 公开接口" || !p.side || !p.quantity || p.quantity <= 0) continue;
      const { instrument, side, unit, quantity } = p;
      if (p.openedAt && !opened.has(p.id)) {
        opened.add(p.id);
        trades.push({ instrument, side, unit, quantity, increase: true, at: p.openedAt, price: p.entry });
      }
      if (p.closedAt) trades.push({ instrument, side, unit, quantity, increase: false, at: p.closedAt, price: p.price });
    }
  }
  return trades.sort((a, b) => b.at - a.at).slice(0, 20);
}
