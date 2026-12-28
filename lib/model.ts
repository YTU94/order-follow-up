export type Feed = "current" | "history";
export type State = "fresh" | "stale";
export type SizeEvidence = "verified" | "peak" | "cost" | "window" | "realized" | "range" | "unknown" | "pending";
export type Position = {
  sizeEvidence?: SizeEvidence;
  sizeRange?: [number, number];
  entryEvidence?: "realized" | "average";
  estimatedLeverage?: number;
  firstIncreaseAt?: number;
  corrected?: boolean;
  id: string;
  instrument: string;
  side: "long" | "short" | null;
  currency: string;
  unit: string;
  leverage: number | null;
  quantity: number | null;
  entry: number | null;
  price: number | null;
  takeProfitPrice?: number | null;
  stopLossPrice?: number | null;
  margin: number | null;
  marginEstimated?: boolean;
  pnl: number | null;
  roi: number | null;
  openedAt: number | null;
  openingSource?: Source;
  closedAt: number | null;
  source?: Source;
};
export function positionCoverage(rows: Position[]) {
  const directions = rows.length;
  const withQuantity = rows.filter(p => p.quantity !== null).length;
  const verified = rows.filter(p => p.quantity !== null && (!p.sizeEvidence || p.sizeEvidence === "verified")).length;
  const withMargin = rows.filter(p => p.margin !== null).length;
  const withPnl = rows.filter(p => p.pnl !== null).length;
  return { directions, withQuantity, verified, estimated: withQuantity - verified, unknown: directions - withQuantity,
    withMargin, withPnl, quality: !directions ? "empty" : verified === directions && !rows.some(p => p.estimatedLeverage) && withMargin === directions &&
      withPnl === directions ? "complete" : "partial" };
}

export type WinCounts = { wins: number; total: number };
export type Performance = { winOrders?: WinCounts; source?: "币安公开组合" | "公开收益快照"; rate: number; days: number; updatedAt: string; state: State };
export const binanceReplaySource = "币安成交推算";
export type Source = "币安最新交易记录" | "币安仓位历史" | "币安公开组合" | "OKX 公开接口" | "公开监测快照" | "监测平仓记录" | "公开平仓信号" | "公开历史归档" | typeof binanceReplaySource;
export type CopyTrade = {
  instrument: string; side: "long" | "short"; unit: string; at: number;
  increase: boolean; quantity: number; price: number | null;
  realizedPnl?: number | null;
};
export type Snapshot = {
  updatedAt: string;
  positions: Position[];
  account?: { equity: number; currency: string };
  source: Source;
  estimated?: boolean;
  lastSettlement?: { instrument: string; side: Position["side"]; at: number };
  replay?: {
    orders: number; orderTotal?: number; completeOrders: boolean;
    periods: number; periodTotal?: number; completePeriods: boolean;
    missingPrices: number; pending: number;
    settled: Record<string, number>;
  };
  performance?: Performance;
  closed30d?: WinCounts & { updatedAt: string };
  nextCursor?: string;
  storage?: "neon" | "d1";
};
export type Reading = { state: State; snapshot: Snapshot } | { state: "unavailable" | "unsupported"; snapshot: null };
export type Bulletin = {
  holdings: { symbol: string; side: string }[];
  count: number | null;
  margin: string | null;
  pnl: string | null;
};
export type Activity = {
  id: string;
  author: string;
  preview: string;
  postedAt: number;
  url: string;
  images?: string[];
  pendingImages?: number;
  context?: { author: string; text: string }[];
  bulletin?: Bulletin;
};
export type ActivitySnapshot = { items: Activity[]; updatedAt: string; checkedAt?: string; nextCursor?: string };
export type ActivityReading = { state: State; snapshot: ActivitySnapshot } | { state: "unavailable"; snapshot: null };

export function decimal(value: unknown) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function accountEquity(value: unknown, currency: unknown) {
  const equity = decimal(value);
  if (equity !== null && equity > 0 && typeof currency === "string" && /^[A-Z0-9]{2,12}$/.test(currency)) {
    return { equity, currency };
  }
}

export function marginShare(margin: number | null, currency: string, account: Snapshot["account"]) {
  if (!account || !currency || currency !== account.currency || !(account.equity > 0) || !Number.isFinite(account.equity) ||
      margin === null || margin <= 0) return null;
  const share = margin / account.equity;
  return Number.isFinite(share) ? share : null;
}

export function calcEntryPriceDeviation(side: Position["side"], entryPrice: number | null | undefined, markPrice: number | null | undefined) {
  if ((side !== "long" && side !== "short") ||
      entryPrice == null || entryPrice <= 0 || !Number.isFinite(entryPrice) ||
      markPrice == null || markPrice <= 0 || !Number.isFinite(markPrice)) return null;

  const difference = side === "long" ? entryPrice - markPrice : markPrice - entryPrice;
  // Remove subtraction noise at the thresholds (e.g. 100 - 99.7 is just below 0.3).
  const advantagePct = Number((difference / entryPrice * 100).toFixed(13));
  if (!Number.isFinite(advantagePct)) return null;
  const status = Math.abs(advantagePct) < 0.3 ? "near" : advantagePct >= 0.3 ? "better" :
    advantagePct <= -5 ? "chasing" : "moved";
  return { status, advantagePct } as const;
}

export function timeMs(value: unknown) {
  const milliseconds = typeof value === "string" && !/^\d+$/.test(value) ? Date.parse(value) : decimal(value);
  return milliseconds !== null && Number.isFinite(milliseconds) && milliseconds > 0 && milliseconds <= 8.64e15 ? milliseconds : null;
}

export function isoTime(value: unknown) {
  const time = timeMs(value);
  if (time === null || time > Date.now() + 60_000) throw new Error("Invalid source time");
  return new Date(time).toISOString();
}

export type Holding = { instrument: string; side: "long" | "short"; unit: string; quantity: number };
export type PositionChange = Omit<Holding, "quantity"> & {
  id: string;
  kind: "open" | "add" | "reduce" | "close";
  before: number;
  after: number;
  at: number;
  source?: Source;
  observed?: boolean;
  recordedAt?: number;
  executionPrice?: number | null;
};
export type LeverageChange = Omit<PositionChange, "kind"> & { kind: "leverage" };
export type ChangesPage = {
  checkedAt?: number; confirmed?: PositionChange[];
  trades?: CopyTrade[]; tradesStale?: boolean;
  source?: Source; changes: (PositionChange | LeverageChange)[]; basis?: "signal" | "snapshots";
  nextCursor?: string; incomplete?: boolean; storage?: "neon" | "d1";
};

export const binancePair = /^[A-Z0-9_\p{Script=Han}]{1,32}(USDT|USDC)$/u;
export const positionSymbol = /^[A-Z0-9_\p{Script=Han}-]{2,48}$/u;

export function assetOf(symbol: string) {
  return symbol.replace(/-?(USDT|USDC)(-SWAP)?$/, "");
}
