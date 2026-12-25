import { assetOf, type Position, type PositionChange, type Snapshot, type Source, type WinCounts } from "./model.ts";

export const traderStatsDays = 30;
export const traderSignalDays = 90;
export const binanceSignalSource = "公开平仓信号";

export type TraderSampleRow = {
  accountKey: string;
  source: Source;
  closed: Position | null;
  change: PositionChange | null;
};

type OpenPosition = { openedAt: number; lastAt: number; quantity: number; unit: string };

function openingFromSignal(row: TraderSampleRow, open: Map<string, OpenPosition>) {
  if (row.source !== binanceSignalSource) return null;
  const signal = row.change;
  const position = signal ?? row.closed;
  if (!position?.side) return null;
  const key = JSON.stringify([row.accountKey, row.source, position.instrument, position.side]);
  if (!signal || signal.observed) {
    open.delete(key);
    return null;
  }
  const previous = open.get(key);
  if (signal.kind === "open" && signal.before === 0 && signal.after > 0) {
    open.set(key, { openedAt: signal.at, lastAt: signal.at, quantity: signal.after, unit: signal.unit });
    return null;
  }
  if (!previous || previous.lastAt > signal.at || previous.unit !== signal.unit || previous.quantity !== signal.before) {
    open.delete(key);
    return null;
  }
  if (signal.kind === "close") {
    open.delete(key);
    return signal.after === 0 ? previous.openedAt : null;
  }
  open.set(key, { ...previous, lastAt: signal.at, quantity: signal.after });
  return null;
}

export function summarizeTraderStats(snapshots: Snapshot[], orderedRows: TraderSampleRow[], from: number, to: number) {
  const withinWindow = (at: number) => at >= from && at <= to;
  const current = snapshots.filter(snapshot => withinWindow(Date.parse(snapshot.updatedAt)))
    .flatMap(snapshot => snapshot.positions.filter(row => row.quantity === null || row.quantity > 0));
  const closed: Position[] = [];
  const durations: number[] = [];
  const settled: Record<string, WinCounts> = {};
  const symbols = new Map<string, number>();
  let assetSamples = 0;
  const open = new Map<string, OpenPosition>();
  for (const row of orderedRows) {
    const opening = openingFromSignal(row, open);
    const trade = row.closed;
    if (trade?.closedAt == null || !withinWindow(trade.closedAt)) continue;
    closed.push(trade);
    const asset = assetOf(trade.instrument);
    if (asset) {
      symbols.set(asset, (symbols.get(asset) ?? 0) + 1);
      assetSamples++;
    }
    if ((row.source === "OKX 公开接口" || row.source === "币安仓位历史") && trade.pnl !== null && Number.isFinite(trade.pnl)) {
      const counts = settled[row.accountKey] ??= { wins: 0, total: 0 };
      counts.total++;
      if (trade.pnl > 0) counts.wins++;
    }
    const reportedOpening = row.change?.id === trade.id && row.change.at === trade.closedAt ? opening : null;
    const openedAt = trade.openedAt ?? reportedOpening;
    if (openedAt !== null && openedAt > 0 && openedAt < trade.closedAt) durations.push(trade.closedAt - openedAt);
  }

  let long = 0, short = 0, leverageSamples = 0;
  let low = Infinity, high = -Infinity;
  for (const { side, leverage } of [...current, ...closed]) {
    if (side === "long") long++;
    if (side === "short") short++;
    if (leverage !== null && Number.isFinite(leverage) && leverage > 0) {
      low = Math.min(low, leverage);
      high = Math.max(high, leverage);
      leverageSamples++;
    }
  }
  const assets = [...symbols].sort(([a, aCount], [b, bCount]) => bCount - aCount || a.localeCompare(b, "en")).slice(0, 3);
  durations.sort((a, b) => a - b);
  const medianMs = durations.length ? (durations[Math.floor(durations.length / 2)] + durations[Math.floor((durations.length - 1) / 2)]) / 2 : null;
  return {
    from, to, current: current.length, closed: closed.length, settled, assets, assetSamples, long, short,
    medianMs, durationSamples: durations.length,
    leverage: leverageSamples ? { low, high, samples: leverageSamples } : null,
  };
}

export function tradingStyle(stats: ReturnType<typeof summarizeTraderStats>, fullCloses?: WinCounts) {
  const tags = [];
  if (fullCloses && fullCloses.total >= 10 && fullCloses.wins / fullCloses.total >= 0.7) tags.push("高胜率");
  if (stats.medianMs !== null && stats.durationSamples >= 3) {
    tags.push(stats.medianMs < 86_400_000 ? "短线" : stats.medianMs < 7 * 86_400_000 ? "波段" : "长线");
  }
  return tags;
}
