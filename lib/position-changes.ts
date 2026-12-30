import { decimal, isoTime, timeMs, type ChangesPage, type CopyTrade, type Holding, type Position, type PositionChange, type Reading, type Snapshot, type State } from "./model.ts";
import type { Period, TradeBook } from "./copy-trades.ts";
import { matchWindowMs } from "./position-lifecycle.ts";

export type HoldingsReport = { id: string; at: number; holdings: Holding[] };

export function compareHoldings(older: HoldingsReport, newer: HoldingsReport): PositionChange[] {
  if (older.at >= newer.at || older.id === newer.id) return [];
  const key = (p: Holding) => p.instrument + ":" + p.side;
  const previous = new Map(older.holdings.map(p => [key(p), p]));
  const current = new Map(newer.holdings.map(p => [key(p), p]));
  const changes: PositionChange[] = [];
  for (const id of new Set([...previous.keys(), ...current.keys()])) {
    const old = previous.get(id);
    const next = current.get(id);
    const holding = (next ?? old)!;
    const before = old?.quantity ?? 0;
    const after = next?.quantity ?? 0;
    if (before === after || (old && next && old.unit !== next.unit)) continue;
    const kind = before === 0 ? "open" : after === 0 ? "close" : after > before ? "add" : "reduce";
    changes.push({ id: newer.id + ":" + id, at: newer.at, instrument: holding.instrument, side: holding.side, unit: holding.unit, kind, before, after });
  }
  return changes;
}

function observationTime(text: string) {
  const stamp = /^更新时间:[ \t]*(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC\+8[ \t]*$/m.exec(text);
  const at = stamp && timeMs(stamp[1] + "T" + stamp[2] + "+08:00");
  return at && at <= Date.now() + 60_000 ? at : null;
}

function parseBinanceReport(raw: unknown): (HoldingsReport & { snapshot: Snapshot }) | null {
  const row = raw as { id?: unknown; type?: unknown; text?: unknown } | null;
  if (row?.type !== "position" || !/^\d{1,24}$/.test(String(row.id)) || typeof row.text !== "string") return null;
  const text = row.text.normalize("NFKC").replace(/\r/g, "");
  if (!/^熬鹰当前全部持仓(?:\(实时面板\))?[ \t]*$/m.test(text)) return null;
  const count = decimal(/^持仓数量:[ \t]*(\d{1,3})[ \t]*$/m.exec(text)?.[1]);
  const at = observationTime(text);
  const blocks = text.split(/^\d+\.[ \t]*(?=币种:)/m).slice(1);
  if (!at || count !== blocks.length || (!count && !/^当前无持仓[ \t]*$/m.test(text))) return null;

  const holdings: Holding[] = [];
  const positions: Position[] = [];
  const keys = new Set<string>();
  for (const block of blocks) {
    const instrument = /^币种:[ \t]*([A-Z0-9_-]{2,48})\s/.exec(block)?.[1];
    const direction = /^方向:[ \t]*(做多|做空)(?=\s|$)/m.exec(block)?.[1];
    const amount = /^持仓量:[ \t]*(\d+(?:\.\d+)?)[ \t]+([A-Za-z0-9_-]{1,32})[ \t]*$/m.exec(block);
    const quantity = decimal(amount?.[1]);
    if (!instrument || !direction || !amount || quantity === null || quantity <= 0) return null;
    const id = instrument + ":" + direction;
    if (keys.has(id)) return null;
    keys.add(id);
    const holding = { instrument, side: direction === "做多" ? "long" : "short", unit: amount[2], quantity } as const;
    holdings.push(holding);
    const fields = new Map([...block.matchAll(/^([^:\n]+):[ \t]*([^\n]*)/gm)].map(([, key, value]) => [key, value]));
    const numeric = (key: string) => decimal(fields.get(key)?.match(/^[+-]?\d+(?:\.\d+)?/)?.[0]);
    const rate = decimal(fields.get("浮动收益")?.match(/\(([+-]?\d+(?:\.\d+)?)%\)/)?.[1]);
    positions.push({
      id, ...holding, currency: instrument.match(/USDT$|USDC$/)?.[0] ?? "",
      leverage: numeric("实际杠杆"), entry: numeric("开仓均价"), price: numeric("标记价格"),
      margin: numeric("保证金"), pnl: numeric("浮动收益"), roi: rate === null ? null : rate / 100,
      openedAt: null, closedAt: null,
    });
  }
  return { id: String(row.id), at, holdings, snapshot: { source: "公开监测快照", updatedAt: isoTime(at), positions } };
}

type SourceRow = { id?: unknown; type?: unknown; text?: unknown };
type ReportsPage = {
  positions: SourceRow[]; positionHasMore?: boolean; positionTotal?: number;
  status: string; lastSyncAt: string; syncOnline?: boolean;
  binanceAccount?: { source?: string; portfolioId?: string };
};

export function reportsPage(raw: unknown): ReportsPage {
  const data = raw as ReportsPage | null;
  if (!data || !["ok", "stale", "delayed"].includes(data.status) || !Array.isArray(data.positions) || data.positions.length > 200) throw new Error("Invalid Binance reports");
  isoTime(data.lastSyncAt);
  return data;
}

function reportState(data: ReportsPage): State {
  return data.status !== "ok" || data.syncOnline === false || Date.now() - Date.parse(data.lastSyncAt) > 7_200_000 ? "stale" : "fresh";
}

function tradeSignal(id: unknown, text: string): PositionChange | null {
  const action = /注意[,，][ \t]*(新开仓|开仓|加仓|减仓|平仓)(?=[\s(]|$)/.exec(text)?.[1];
  if (!action) return null;
  const kind = action === "平仓" ? "close" : action === "加仓" ? "add" : action === "减仓" ? "reduce" : "open";
  const instrument = /^币种:[ \t]*([A-Z0-9_-]{2,48})(?=\s|$)/m.exec(text)?.[1];
  const direction = /^方向:[ \t]*(做多|做空|平多|平空)(?=\s|$)/m.exec(text)?.[1];
  const oldSize = /^(?:原仓位|平仓数量):[ \t]*(\d+(?:\.\d+)?)[ \t]+([A-Za-z0-9_-]{1,32})[ \t]*$/m.exec(text);
  const newSize = /^(?:现仓位|持仓量):[ \t]*(\d+(?:\.\d+)?)[ \t]+([A-Za-z0-9_-]{1,32})[ \t]*$/m.exec(text);
  const at = observationTime(text);
  const before = kind === "open" ? 0 : decimal(oldSize?.[1]);
  const after = kind === "close" ? 0 : decimal(newSize?.[1]);
  const unit = oldSize?.[2] ?? newSize?.[2];
  if (!at || !instrument || !direction || !unit || !/^\d{1,24}$/.test(String(id)) ||
      before === null || after === null || before === after || (oldSize && newSize && oldSize[2] !== newSize[2]) ||
      (kind === "add" && before >= after) || (kind === "reduce" && before <= after)) {
    return null;
  }
  return { id: "signal:" + id, at, instrument, side: direction.endsWith("多") ? "long" : "short", kind, before, after, unit };
}

export function signalPage(data: ReportsPage, offset: number, limit = 15) {
  const changes: PositionChange[] = [];
  let incomplete = false, used = 0;
  for (const row of data.positions) {
    used++;
    if (row?.type !== "position" || typeof row.text !== "string" || !row.text.startsWith("熬鹰交易信号")) continue;
    const signal = tradeSignal(row.id, row.text.normalize("NFKC"));
    if (signal) changes.push(signal);
    else incomplete = true;
    if (changes.length === limit) break;
  }
  const more = used > 0 && (used < data.positions.length || data.positionHasMore);
  const snapshot: ChangesPage = { basis: "signal", changes, incomplete, nextCursor: more ? "signals:" + (offset + used) : undefined };
  return { state: reportState(data), snapshot };
}

export function binanceArchivePage(data: ReportsPage, offset: number) {
  const history = closedSignalsPage(data, offset);
  const signals = signalPage(data, offset, Infinity).snapshot;
  const reports = data.positions.filter((row): row is SourceRow & { text: string } =>
    row?.type === "position" && typeof row.text === "string" && row.text.startsWith("熬鹰交易信号"));
  const leverage = reports.flatMap(row => {
    const text = row.text.normalize("NFKC");
    const update = /注意[,，][ \t]*持仓更新[ \t]*\(杠杆[ \t]*(\d+(?:\.\d+)?)x[ \t]*->[ \t]*(\d+(?:\.\d+)?)x\)/.exec(text);
    const instrument = /^币种:[ \t]*([A-Z0-9_-]{2,48})\s/m.exec(text)?.[1];
    const side = /^方向:[ \t]*做(多|空)(?=\s|$)/m.exec(text)?.[1];
    const amount = /^现仓位:[ \t]*(\d+(?:\.\d+)?)[ \t]+([A-Za-z0-9_-]{1,32})[ \t]*$/m.exec(text);
    const at = observationTime(text);
    if (!update || !instrument || !side || !amount || !at || !/^\d{1,24}$/.test(String(row.id))) return [];
    return [{
      id: "signal:" + row.id, at, instrument, side: side === "多" ? "long" as const : "short" as const,
      quantity: Number(amount[1]), unit: amount[2], before: Number(update[1]), after: Number(update[2]),
    }];
  });
  signals.incomplete = reports.length > signals.changes.length + leverage.length;
  return {
    ...history, signals, leverage,
    holdings: data.positions.flatMap(row => {
      const report = parseBinanceReport(row);
      return report ? [report.snapshot] : [];
    }),
  };
}

// An offline message relay can only be corroborated over the entire visible signal window.
export function confirmsSignalHistory(signals: ChangesPage, book: TradeBook) {
  const rows = [...signals.changes].sort((a, b) => b.at - a.at);
  if (signals.incomplete || !rows.length || !book.completePeriods || !book.trades.length) return false;
  const start = rows.at(-1)!.at - matchWindowMs;
  if (!Number.isSafeInteger(book.orderTotal) || book.orderTotal! < book.trades.length) return false;
  if (book.trades.length !== book.orderTotal && book.trades.at(-1)!.at >= start) return false;
  const orders = book.trades.filter(t => t.at >= start);
  const closes = book.periods.filter(p => p.closedAt && p.closedAt >= start);
  const used = new Set<CopyTrade | Period>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.at > book.checkedAt || row.kind === "leverage") return false;
    // A relay can report part of an order before Binance publishes its final execution.
    let first = row;
    while (row.kind === "add" || row.kind === "reduce") {
      const older = rows[i + 1];
      if (!older || older.kind !== row.kind || older.instrument !== row.instrument || older.side !== row.side ||
          older.unit !== row.unit || older.after !== first.before || row.at - older.at > 2 * matchWindowMs) break;
      first = older;
      i++;
    }
    const fills = orders.filter(t => t.at <= row.at && t.at >= first.at - matchWindowMs &&
      t.instrument === row.instrument && t.side === row.side && t.unit === row.unit && t.increase === (row.after > row.before));
    if (!fills.length || fills.some(t => used.has(t))) return false;
    // The relay rounds both endpoints to two decimals, including multi-order changes.
    const quantity = fills.reduce((sum, t) => sum + t.quantity, 0);
    const delta = Math.abs(row.after - first.before);
    if (!Number.isFinite(quantity) || Math.abs(quantity - delta) >= Math.min(0.01, delta * 0.01)) return false;
    for (const t of fills) used.add(t);
    if (row.kind === "close") {
      const settled = closes.filter(p => p.instrument === row.instrument && p.side === row.side &&
        p.closedAt! <= row.at && row.at - p.closedAt! <= matchWindowMs);
      if (settled.length !== 1 || used.has(settled[0])) return false;
      used.add(settled[0]);
    }
  }
  return used.size === orders.length + closes.length;
}

export function closedSignalsPage(data: ReportsPage, offset: number) {
  const positions = new Map<string, Position>();
  for (const row of data.positions) {
    if (row?.type !== "position" || typeof row.text !== "string" || !row.text.startsWith("熬鹰交易信号")) continue;
    const text = row.text.normalize("NFKC").replace(/\r/g, "");
    const signal = tradeSignal(row.id, text);
    if (signal?.kind !== "close") continue;
    const entry = /^开仓均价:[ \t]*(\d+(?:\.\d+)?)\s+([A-Z0-9]+)$/m.exec(text);
    const mark = /^标记价格:[ \t]*(\d+(?:\.\d+)?)\s+([A-Z0-9]+)$/m.exec(text);
    const pnl = /^已实现盈亏:[ \t]*([+-]?\d+(?:\.\d+)?)\s+([A-Z0-9]+)(?:[ \t]*\(([+-]?\d+(?:\.\d+)?)%\))?$/m.exec(text);
    const roi = decimal(pnl?.[3]);
    positions.set(signal.id, {
      id: signal.id, instrument: signal.instrument, side: signal.side, quantity: signal.before, unit: signal.unit,
      entry: decimal(entry?.[1]), price: decimal(mark?.[1]), currency: pnl?.[2] ?? "", pnl: decimal(pnl?.[1]),
      roi: roi === null ? null : roi / 100, leverage: decimal(/^币种:[^\n]*\|[ \t]*(\d+(?:\.\d+)?)x[ \t]*$/m.exec(text)?.[1]),
      openedAt: null, closedAt: signal.at, margin: null,
    });
  }
  if (typeof data.positionHasMore !== "boolean" || (data.positionHasMore && !data.positions.length)) throw new Error("Incomplete history page");
  return { state: reportState(data), snapshot: {
    source: "公开平仓信号" as const, updatedAt: data.lastSyncAt, positions: [...positions.values()],
    nextCursor: data.positionHasMore ? "signals:" + (offset + data.positions.length) : undefined,
  } };
}

export async function closedSignalsHistory(offset: number, read: (offset: number) => Promise<ReportsPage>): Promise<Reading> {
  const positions = new Map<string, Position>();
  const deadline = Date.now() + 8000;
  let state: State = "fresh";
  let updatedAt = "";
  // The source groups complete holdings before trade signals and interleaves closes with other trades.
  for (let page = 0; ; page++) {
    let data: ReportsPage;
    try {
      data = await read(offset);
    } catch (error) {
      if (!positions.size) throw error;
      return { state: "stale", snapshot: { source: "公开平仓信号", updatedAt, positions: [...positions.values()], nextCursor: "signals:" + offset } };
    }
    const result = closedSignalsPage(data, offset);
    if (result.state === "stale") state = "stale";
    if (!updatedAt) updatedAt = result.snapshot.updatedAt;
    for (const row of result.snapshot.positions) positions.set(row.id, row);
    if (!result.snapshot.nextCursor || positions.size >= 15 || page >= 9 || Date.now() >= deadline) {
      return { state, snapshot: { ...result.snapshot, updatedAt, positions: [...positions.values()] } };
    }
    offset += data.positions.length;
  }
}

export function binanceChanges(raw: unknown, offset: number) {
  const data = reportsPage(raw);
  const reports = data.positions.map(parseBinanceReport);
  const changes: PositionChange[] = [];
  let incomplete = reports.some(report => !report) || (reports.length < 2 && data.positionHasMore === true);
  for (let i = 1; i < reports.length; i++) {
    const newer = reports[i - 1], older = reports[i];
    if (!older || !newer) continue;
    if (older.at >= newer.at) { incomplete = true; continue; }
    changes.push(...compareHoldings(older, newer));
  }
  // Repeat the last report so the next page can compare the pair across the boundary.
  const next = offset + reports.length - 1;
  const snapshot: ChangesPage = { basis: "snapshots", changes, incomplete, nextCursor: data.positionHasMore && next > offset && next <= 600 ? "snapshots:" + next : undefined };
  return { state: reportState(data), snapshot };
}
