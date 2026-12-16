import type { liuyuanSource } from "./catalog.ts";

export type Feed = "current" | "history";
export type State = "fresh" | "stale";
export type TelegramPositionState = State | "quiet";
export type Position = {
  id: string;
  instrument: string;
  side: "long" | "short" | null;
  currency: string;
  unit: string;
  leverage: number | null;
  quantity: number | null;
  entry: number | null;
  price: number | null;
  margin: number | null;
  pnl: number | null;
  roi: number | null;
  openedAt: number | null;
  openingSource?: Source;
  closedAt: number | null;
  source?: Source;
};
export type Performance = { source?: "币安公开组合" | "公开收益快照"; rate: number; days: number; updatedAt: string; state: State };
export type Source = "币安最新交易记录" | "币安仓位历史" | "币安公开组合" | "OKX 公开接口" | "公开监测快照" | "监测平仓记录" | "公开平仓信号" | "公开历史归档" | typeof liuyuanSource;
export type CopyTrade = {
  instrument: string; side: "long" | "short"; unit: string; at: number;
  increase: boolean; quantity: number; price: number | null;
};
export type Snapshot = {
  updatedAt: string;
  positions: Position[];
  source: Source;
  telegramPostId?: string;
  estimated?: boolean;
  performance?: Performance;
  nextCursor?: string;
  storage?: "neon";
};
export type Reading = { state: TelegramPositionState; snapshot: Snapshot } | { state: "unavailable" | "unsupported"; snapshot: null };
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
export type ActivitySnapshot = { items: Activity[]; updatedAt: string; nextCursor?: string };
export type ActivityReading = { state: State; snapshot: ActivitySnapshot } | { state: "unavailable"; snapshot: null };

export function decimal(value: unknown) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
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
  nextCursor?: string; incomplete?: boolean; storage?: "neon";
};

export function assetOf(symbol: string) {
  return symbol.replace(/-?(USDT|USDC)(-SWAP)?$/, "");
}
