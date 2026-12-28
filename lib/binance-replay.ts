import type { Period, TradeBook } from "./copy-trades.ts";
import { binancePair, type CopyTrade, type Position, type SizeEvidence } from "./model.ts";

type Size = { quantity: number; entry: number | null; reduced: number; through: number;
  firstIncreaseAt?: number; range?: [number, number];
  evidence: Exclude<SizeEvidence, "unknown" | "pending"> };
type Direction = Pick<CopyTrade, "instrument" | "side">;
type Holding = Direction & { openedAt: number | null; leverage: number | null;
  period: boolean; size?: Size; pending: boolean; corrected?: boolean };
export type Baseline = { portfolio: string; rows: Holding[]; settled: Record<string, number> };
export const direction = (r: Direction | Period) => r.instrument + ":" + r.side;
const amount = (n: number) => Number(n.toFixed(8));
const equal = (a: number, b: number) => Math.abs(a - b) < 1e-7;

// A checkpoint and its overlapping order window are committed in the same leased book.
function apply(orders: CopyTrade[], evidence: Size["evidence"], start?: Size): Size | undefined {
  let quantity = start?.quantity ?? 0, reduced = start?.reduced ?? 0, entry = start?.entry ?? null;
  let through = start?.through ?? 0;
  for (const trade of orders) {
    if (trade.at <= (start?.through ?? 0)) continue;
    const after = amount(quantity + (trade.increase ? trade.quantity : -trade.quantity));
    if (!(after > 0) || !Number.isFinite(after)) return;
    if (trade.increase) {
      entry = trade.price && trade.price > 0 && (!quantity || entry !== null)
        ? ((entry ?? 0) * quantity + trade.price * trade.quantity) / after : null;
    } else reduced += trade.quantity;
    quantity = after;
    through = trade.at;
  }
  if (quantity) {
    const size: Size = { quantity, entry, reduced: amount(reduced), through, evidence };
    if (evidence === "window") size.firstIncreaseAt = start?.firstIncreaseAt ?? orders[0]?.at;
    if (start?.range) {
      const delta = quantity - start.quantity;
      size.range = [amount(Math.max(0,start.range[0] + delta)), amount(start.range[1] + delta)];
    }
    return size;
  }
}

function overlap(book: TradeBook, last: TradeBook) {
  const head = last.trades[0];
  if (!head) return false;
  const start = book.trades.findIndex(t => t.at <= head.at);
  if (start < 0) return false;
  // Same-time fills retain their multiplicity. An edited order or a late insert needs a replay.
  return book.trades.slice(start).every((t, i) => {
    const old = last.trades[i];
    return old && t.at === old.at && t.quantity === old.quantity && t.price === old.price &&
      (old.realizedPnl === undefined || t.realizedPnl === old.realizedPnl) &&
      t.increase === old.increase && direction(t) === direction(old);
  });
}

// A reduction reveals the average entry just before it. Between two reductions
// only additions can move that average, so their weighted cost constrains size.
function reductionEntry(t: CopyTrade) {
  if (t.increase || t.realizedPnl == null || !t.price || t.price <= 0) return;
  const entry = t.price + (t.side === "short" ? 1 : -1) * t.realizedPnl / t.quantity;
  if (Number.isFinite(entry) && entry > 0) return entry;
}

function infer(open: Period, orders: CopyTrade[], history: Period[], advanced?: Size): Size | undefined {
  const peak = open.maximum, closed = open.closedVolume, latest = orders.at(-1);
  if (!peak || peak <= 0 || closed == null || closed < 0 || !latest || !open.updatedAt ||
      Math.abs(latest.at - open.updatedAt) > 1000) return;
  let net = 0, high = 0, low = 0, reductions = 0;
  for (const t of orders) {
    net += t.increase ? t.quantity : -t.quantity;
    if (!t.increase) reductions += t.quantity;
    high = Math.max(high, net);
    low = Math.min(low, net);
  }
  const before = amount(closed - reductions);
  const upper = amount(peak - high + net);
  if (before < 0 || upper - net + low <= 1e-8) return;
  const size = (quantity: number, evidence: Size["evidence"]): Size =>
    ({ quantity, entry: null, reduced: closed, through: latest.at, evidence });
  // If the peak predated this window, at most 'before' units could have been
  // reduced since that peak. A larger visible rise forces the peak into the window.
  if (high > before + 1e-7) return size(upper, "peak");
  const step = 10 ** -Math.max(...[peak, closed, ...orders.map(t => t.quantity)]
    .map(q => (q.toFixed(8).replace(/0+$/, "").split(".")[1]?.length ?? 0)));
  const lower = amount(net + Math.max(peak - before, -low));
  const valid = (q: number) => q > 0 && q <= upper + 1e-7 && q - net + low > 1e-8 && q >= lower - 1e-7;
  const avg = open.entry;
  let candidate: number | undefined;
  for (const prev of history) {
    if (!avg || avg <= 0 || direction(prev) !== direction(open) || prev.openedAt !== open.openedAt || prev.closedAt ||
        !prev.entry || prev.entry <= 0 || !prev.updatedAt || prev.updatedAt >= open.updatedAt ||
        prev.closedVolume == null) continue;
    const delta = orders.filter(t => t.at > prev.updatedAt!);
    if (!equal(prev.closedVolume + delta.reduce((sum,t) => sum + (t.increase ? 0 : t.quantity), 0), closed)) continue;
    const adds = delta.filter(t => t.increase);
    const diff = avg - prev.entry;
    if (!adds.length || adds.some(t => !t.price || t.price <= 0) || Math.abs(diff) < 1e-8) continue;
    const cumulative = adds.reduce((sum,t) => sum + t.quantity * (t.price! - prev.entry!), 0) / diff;
    // Reject ill-conditioned inversions and inconsistent historical observations.
    const q = amount(Math.round((cumulative - closed) / step) * step);
    if (cumulative * 1e-8 / Math.abs(diff) >= step / 2 || !valid(q) || Math.abs(q + closed - cumulative) > step / 4) continue;
    if (candidate !== undefined && candidate !== q) return;
    candidate = q;
  }
  if (candidate) return size(candidate, "cost");
  if (advanced?.evidence === "cost" && valid(advanced.quantity)) return advanced;
  let anchor: number | undefined, added = 0, cost = 0, delta = 0;
  for (const t of orders) {
    if (t.increase) {
      if (!t.price || t.price <= 0) return;
      added += t.quantity;
      cost += t.price * t.quantity;
      delta += t.quantity;
      continue;
    }
    const entry = reductionEntry(t);
    if (entry && anchor && added && Math.abs(entry - anchor) > anchor * 1e-7) {
      const raw = (cost - added * anchor) / (entry - anchor) + net - delta;
      const q = amount(Math.round(raw / step) * step);
      if (!valid(q) || Math.abs(raw - q) > step / 4 || (candidate !== undefined && q !== candidate)) return;
      candidate = q;
    }
    anchor = entry;
    added = cost = 0;
    delta -= t.quantity;
  }
  if (candidate) return size(candidate,"realized");
  if (advanced && advanced.evidence !== "range" && valid(advanced.quantity)) return advanced;
  if (upper < lower || (!anchor && (reductions > 0 || !avg || avg <= 0))) return;
  // No unique solution. Carry the feasible interval, never the midpoint as a verified holding.
  const range: [number, number] = [Math.max(lower, advanced?.range?.[0] ?? lower), Math.min(upper, advanced?.range?.[1] ?? upper)];
  const q = amount((range[0] + range[1]) / 2);
  if (range[0] <= range[1] && valid(q)) return { ...size(q,"range"), range };
}

export function reconcileBook(book: TradeBook, portfolio: string, previous?: TradeBook, history: Period[] = [], observed?: Position[]): Baseline {
  const last = previous?.baseline?.portfolio === portfolio ? previous : undefined;
  const prior = new Map(last?.baseline?.rows.map(row => [direction(row), row]));
  if (observed) {
    const rows = observed.flatMap(p => {
      if (!p.side || !p.quantity || p.quantity <= 0) return [];
      const period = book.periods.find(v => !v.closedAt && v.instrument === p.instrument && v.side === p.side);
      const through = book.trades.find(t => t.instrument === p.instrument && t.side === p.side)?.at ?? book.checkedAt;
      return [{ instrument:p.instrument, side:p.side, openedAt:period?.openedAt ?? p.openedAt, period:!!period,
        pending:false, leverage:p.leverage, size:{ quantity:p.quantity, entry:p.entry, evidence:"verified" as const,
          reduced:period?.closedVolume ?? 0, through } }];
    });
    return { portfolio, rows, settled:{} };
  }
  const continuous = last && overlap(book, last);
  const complete = book.completePeriods && book.trades.length === book.orderTotal;
  const oldest = book.trades.at(-1)?.at ?? Infinity;
  const rows: Holding[] = [], settled: Record<string, number> = {};
  for (const id of new Set([...book.periods.map(direction), ...book.trades.map(direction), ...prior.keys()])) {
    const periods = book.periods.filter(p => direction(p) === id).sort((a,b) => b.openedAt - a.openedAt);
    const open = periods.find(p => !p.closedAt);
    const close = periods.find(p => p.closedAt);
    const end = close?.closedAt ?? 0;
    const orders = book.trades.filter(t => direction(t) === id && t.at > end && t.at >= (open?.openedAt ?? 0) - 1).reverse();
    const first = orders[0], latest = orders.at(-1);
    const old = prior.get(id);
    const same = old && end < (old.openedAt ?? old.size?.through ?? 0) &&
      (!open || !old.openedAt || Math.abs(open.openedAt - old.openedAt) <= 1000);
    if (!open && !first && close && book.checkedAt - end < 30 * 60_000) settled[id] = close.openedAt;
    if (!open && (!book.completePeriods || (!first?.increase && !same))) continue;
    const { instrument, side } = open ?? first ?? old;
    if (!binancePair.test(instrument) || !side) continue;
    const pending = periods.filter(p => !p.closedAt).length > 1 || !!(open && open.openedAt < end) || (!open && same && old.period) ||
      orders.some(t => !t.increase && (!open || (open.updatedAt && t.at > open.updatedAt))) ||
      !!(open?.updatedAt && latest && open.updatedAt > latest.at + 1000);
    const matched = open ? first?.increase && Math.abs(first.at - open.openedAt) <= 1000 &&
      open.updatedAt && Math.abs(latest!.at - open.updatedAt) <= 1000 && oldest < first.at : first?.increase && end > oldest;
    const reconciled = (s?: Size) => s && (!open || open.closedVolume != null && equal(s.reduced, open.closedVolume)) ? s : undefined;
    let size: Size | undefined;
    // Carry a checkpoint across window rotation only with an exact overlap and the same cycle.
    const priorSize = same && continuous ? old.size : undefined;
    if (pending) size = priorSize;
    else {
      const advanced = priorSize && (!open || priorSize.evidence !== "window")
        ? reconciled(apply(orders, priorSize.evidence, priorSize)) : undefined;
      if (advanced?.evidence === "verified") size = advanced;
      else if (matched) size = reconciled(apply(orders, "verified"));
      else {
        if (complete && open && open.openedAt < oldest) {
          const observations = [...(last?.periods ?? []), ...history].filter(p => p.updatedAt && p.updatedAt >= oldest);
          size = infer(open, orders, observations, advanced);
        }
        if (size && advanced?.entry && equal(advanced.quantity,size.quantity)) size.entry = advanced.entry;
        size ??= advanced;
        if (!size && complete && !open && first?.increase && orders.every(t => t.increase))
          size = apply(orders, "window");
      }
      if (size && open?.maximum && size.quantity > open.maximum + 1e-7) size = undefined;
      if (size && size.evidence !== "verified" && open && complete) {
        let i = orders.length - 1;
        while (i >= 0 && orders[i].increase) i--;
        const entry = i >= 0 && reductionEntry(orders[i]);
        if (entry && orders[i+1]?.at !== orders[i].at) {
          const adds = orders.slice(i + 1);
          const remaining = size.quantity - adds.reduce((n,t) => n + t.quantity, 0);
          if (remaining > 0) size.entry = apply(adds, size.evidence, {
            ...size, quantity:remaining, entry, through:orders[i].at,
          })?.entry ?? null;
        }
      }
    }
    const corrected = !!(same && size && (!continuous || old.size?.evidence !== size.evidence));
    const opening = matched ? first?.at : same ? old.openedAt : null;
    rows.push({ instrument, side, size, corrected, pending: Boolean(pending), period: !!open || !!(same && old.period),
      openedAt: open?.openedAt ?? (size?.evidence === "verified" ? opening ?? null : null),
      leverage: open?.leverage ?? null });
  }
  return { portfolio, rows, settled };
}
