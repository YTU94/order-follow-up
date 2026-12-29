import { dayMs } from "./beijing-day.ts";
import type { ConsensusTrader } from "./consensus.ts";
import { calcEntryPriceDeviation, type Position, type Snapshot } from "./model.ts";
import { binanceSignalSource, traderStatsDays } from "./trader-stats.ts";

export type Settlement = Pick<Position, "closedAt" | "source"> & Partial<Pick<Position, "leverage" | "entry" | "price" | "pnl" | "roi">> & { seenAt?: number };
const positive = (x: number | null | undefined): x is number => x != null && Number.isFinite(x) && x > 0;
const clamp = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x));
const sum = (values: number[]) => values.reduce((total, x) => total + x, 0);

function mean(values: (number | null | undefined)[]) {
  const valid = values.filter(positive);
  return valid.length ? sum(valid) / valid.length : null;
}

function median(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

export function consensusHistory(rows: Settlement[], asOf: number, counts?: Snapshot["closed30d"]) {
  const leverages: number[] = [], profits: number[] = [], losses: number[] = [];
  let wins = 0, total = 0;
  for (const { seenAt, closedAt, source, entry, price, leverage, pnl, roi } of rows) {
    if (seenAt != null && !(seenAt <= asOf)) continue;
    if (!positive(closedAt) || closedAt < asOf - traderStatsDays * dayMs || closedAt > asOf) continue;
    if (positive(leverage)) leverages.push(leverage);
    // A monitored close has a last mark and floating P&L, never a settlement.
    if (source !== "币安仓位历史" && source !== "OKX 公开接口" && source !== binanceSignalSource) continue;
    const result = Number.isFinite(pnl) ? pnl : roi;
    if (result == null || !Number.isFinite(result)) continue;
    total++;
    if (result > 0) wins++;
    if (!result) continue;
    const move = source !== binanceSignalSource && positive(entry) && positive(price)
      ? Math.abs(price - entry) / entry
      : positive(leverage) && roi != null ? Math.abs(roi) / leverage : null;
    if (positive(move)) (result > 0 ? profits : losses).push(move);
  }
  if (counts && Number.isSafeInteger(counts.wins) && Number.isSafeInteger(counts.total) &&
      counts.wins >= 0 && counts.wins <= counts.total && counts.total >= total) {
    ({ wins, total } = counts);
  }
  return { wins, total, profits, losses, leverage: median(leverages) };
}

type History = ReturnType<typeof consensusHistory>;
type Instrument = { long: number; short: number; both: number; traders?: ConsensusTrader[] };

function targets(rows: ConsensusTrader[], entry: number | null, sign: number, histories: History[]) {
  const profits = histories.flatMap(h => h.profits), losses = histories.flatMap(h => h.losses);
  const gain = median(profits), loss = losses.length >= 3 ? median(losses) : null;
  function level(field: "takeProfitPrice" | "stopLossPrice", pct: number | null, source: "history" | "hard_stop") {
    const orders = rows.filter(r => !r.isEstimated).map(r => r[field]).filter(positive).sort((a, b) => a - b);
    if (orders.length) {
      // Use an actual trigger, including when the two central orders differ.
      const price = orders[Math.floor((orders.length - 1) / 2)];
      return { source: "exchange_public" as const, price, pct: entry ? (price - entry) / entry : null };
    }
    return entry && pct != null ? { source, price: entry + entry * pct, pct } : null;
  }
  const tp = level("takeProfitPrice", gain && sign * clamp(gain, .015, .15), "history");
  const hardStop = tp?.pct && tp.pct * sign > 0 && histories.some(h => h.total)
    ? clamp(Math.abs(tp.pct) / 1.5, .015, .03) : null;
  const sl = level("stopLossPrice", loss ? -sign * clamp(loss, .01, .06) : hardStop && -sign * hardStop,
    loss ? "history" : "hard_stop");
  return { tp, sl, holdRiskWarning: sl?.source === "hard_stop" };
}

export function consensusRecommendation(item: Instrument, history: Record<string, History> = {}) {
  const { long, short, both, traders = [] } = item;
  const side = long >= short ? "long" : "short";
  const groups = new Set(traders.map(t => t.accountSlug));
  const voters = [...groups].flatMap(slug => {
    const rows = traders.filter(t => t.accountSlug === slug);
    if (rows.some(r => r.side !== rows[0].side)) return [];
    const stats = history[slug];
    const ratio = mean(rows.map(r => r.positionRatio));
    const sizeWeight = ratio == null ? 1 : ratio < .02 ? .7 : ratio > .1 ? 1.2 : 1;
    const leverage = mean(rows.map(r => r.leverage));
    const estimated = rows.every(r => r.isEstimated);
    return [{ rows, side: rows[0].side, stats, ratio, sizeWeight, estimated,
      leverage: leverage ?? stats?.leverage, historical: leverage == null && !!stats?.leverage }];
  });
  const leading = voters.filter(v => v.side === side);
  const rows = leading.flatMap(v => v.rows);
  const histories = leading.flatMap(v => v.stats ? [v.stats] : []);
  const total = sum(histories.map(h => h.total)), wins = sum(histories.map(h => h.wins));
  const all = voters.flatMap(v => v.stats?.total ? [v.stats] : []);
  // Shrink the pooled prior toward even odds, then give it the weight of ten closes per trader.
  const prior = (sum(all.map(h => h.wins)) + 5) / (sum(all.map(h => h.total)) + 10);
  const scores = voters.flatMap(v => {
    if (!v.stats?.total) return [];
    const { wins, total } = v.stats;
    const p = (wins + 10 * prior) / (total + 10);
    const weight = total / (total + 10) * (v.estimated ? .7 : 1) * v.sizeWeight;
    return [{ side: v.side, p, odds: weight * Math.log(p / (1 - p)) }];
  });
  const aligned = scores.filter(s => s.side === side);
  const smoothedRate = mean(aligned.map(s => s.p));
  const logOdds = sum(scores.map(s => s.side === side ? s.odds : -s.odds)) / Math.sqrt(scores.length || 1);
  const score = Math.floor(clamp(100 / (1 + Math.exp(-logOdds)), 50, 82));
  const avgEntry = mean(leading.map(v => mean(v.rows.map(r => r.entryPrice))));
  const markPrice = rows.filter(r => positive(r.markPrice)).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0]?.markPrice ?? null;
  const deviation = calcEntryPriceDeviation(side, avgEntry, markPrice);
  const chasing = deviation?.status === "chasing";
  const leverages = leading.map(v => v.leverage).filter(positive);
  const avgLeverage = mean(leverages);
  const highLeverageWarning = avgLeverage != null && avgLeverage >= 20;
  const conflict = !!both || (long > 0 && short > 0);
  const incomplete = groups.size !== long + short + both || leading.length !== item[side] ||
    !rows.some(r => positive(r.entryPrice) || positive(r.markPrice) || positive(r.leverage) || positive(r.positionRatio));
  const watch = conflict ? "conflict_watch" : incomplete || leading.length < 2 || !aligned.length || logOdds <= 0
    ? "insufficient" : null;
  const strong = !watch && aligned.length >= 2 && score >= 65 && !chasing && !highLeverageWarning;
  const action = watch ?? (strong ? `strong_${side}` as const : `mild_${side}` as const);
  return {
    action, confidenceScore: watch ? null : strong ? score : Math.min(score, 75), total, wins, smoothedRate,
    covered: aligned.length, participants: leading.length,
    avgEntry, markPrice, deviationPct: deviation ? (side === "long" ? -1 : 1) * deviation.advantagePct : null, chasing,
    suggestedPosition: watch ? "空仓观望" : strong ? "常规 3–8%" : "轻仓试探 1–3%",
    avgPositionRatio: mean(leading.map(v => v.ratio)),
    small: leading.filter(v => v.sizeWeight < 1).length, large: leading.filter(v => v.sizeWeight > 1).length,
    ratioEstimated: rows.some(r => r.positionRatio != null && r.ratioEstimated),
    hasMissingPositionRatio: leading.some(v => v.ratio == null),
    highLeverageWarning, avgLeverage, historicalLeverage: leading.some(v => v.historical),
    traderLeverageRange: leverages.length ? [Math.min(...leverages), Math.max(...leverages)] : null,
    suggestedLeverage: watch || !avgLeverage ? null : clamp(Math.round(avgLeverage), strong ? 2 : 1, strong ? 5 : 3),
    ...(watch ? { tp: null, sl: null, holdRiskWarning: false } : targets(rows, avgEntry, side === "long" ? 1 : -1, histories)),
  } as const;
}
export type Recommendation = ReturnType<typeof consensusRecommendation>;
