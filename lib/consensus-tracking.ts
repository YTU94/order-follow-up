export const horizons = [4, 12, 24] as const;
export type Horizon = typeof horizons[number];
export const minute = 60_000;

type Touch = { at: number; high: number; low: number };
export type Progress = {
  entry?: number;
  tp?: Touch | "passed";
  sl?: Touch | "passed";
  prices?: Partial<Record<Horizon, number>>;
};
export type TrackedSignal = {
  asset: string; symbol: string; issued_at: number; entry_at: number; next_at: number;
  action: "strong_long" | "strong_short" | "mild_long" | "mild_short";
  score: number; tp: number | null; sl: number | null;
  status: "tracking" | "complete" | "incomplete"; progress: Progress;
};
export type TrackingBar = { at: number; open: number; high: number; low: number; close: number };

function price(value: unknown) {
  if (typeof value !== "string" || !/^\d+(\.\d+)?$/.test(value) || !(Number(value) > 0) || !Number.isFinite(Number(value)))
    throw Error("Invalid mark price");
  return Number(value);
}

// Only a contiguous run of fully closed bars can establish the first touch.
export function closedBars(rows: unknown, start: number, end: number, now: number): TrackingBar[] {
  if (!Array.isArray(rows) || !rows.length || rows.length > 499 || start % minute ||
      start + rows.length * minute !== end || end > now) throw Error("Incomplete mark window");
  return rows.map((row, i) => {
    const at = start + i * minute;
    if (!Array.isArray(row) || row[0] !== at || row[6] !== at + minute - 1) throw Error("Mark gap");
    const open = price(row[1]), high = price(row[2]), low = price(row[3]), close = price(row[4]);
    if (low > Math.min(open, close) || high < Math.max(open, close)) throw Error("Invalid mark range");
    return { at, open, high, low, close };
  });
}

export function advanceSignal(signal: Pick<TrackedSignal, "entry_at" | "next_at" | "action" | "tp" | "sl" | "progress">,
  mark: number | null, bars: TrackingBar[]) {
  const { entry_at: start, next_at: cursor, action, tp, sl } = signal;
  const long = action.endsWith("_long");
  const entry = cursor === start ? bars[0]?.open : signal.progress.entry;
  if (!entry || !bars.length) throw Error("Missing entry");
  const progress: Progress = { ...signal.progress, entry, prices: { ...signal.progress.prices } };
  for (const [i, bar] of bars.entries()) {
    const elapsed = (bar.at + minute - start) / (60 * minute);
    if (bar.at !== cursor + i * minute || elapsed > 24) throw Error("Unexpected mark window");
    for (const level of ["tp", "sl"] as const) {
      const value = level === "tp" ? tp : sl;
      if (value == null || progress[level]) continue;
      const up = long === (level === "tp");
      const reached = (p: number) => up ? p >= value : p <= value;
      if (reached(entry) || (mark != null && reached(mark))) progress[level] = "passed";
      else if (reached(up ? bar.high : bar.low)) progress[level] = { at: bar.at, high: bar.high, low: bar.low };
    }
    for (const h of horizons) if (elapsed === h) progress.prices![h] = bar.close;
  }
  return progress;
}

export function signalReturn(signal: TrackedSignal, h: Horizon) {
  const { entry, prices } = signal.progress;
  const exit = prices?.[h];
  return entry && exit ? (signal.action.endsWith("_long") ? 1 : -1) * (exit / entry - 1) : null;
}

export function signalStats(rows: TrackedSignal[], h: Horizon) {
  const values = rows.map(row => signalReturn(row, h)).filter(value => value != null);
  return values.length ? {
    samples: values.length,
    winRate: values.filter(value => value > 0).length / values.length,
    average: values.reduce((sum, value) => sum + value, 0) / values.length,
  } : null;
}

export function firstTouch({ progress: { tp, sl } }: TrackedSignal) {
  const a = typeof tp === "object" ? tp.at : Infinity, b = typeof sl === "object" ? sl.at : Infinity;
  return a < b ? "TP" : b < a ? "SL" : a !== Infinity ? "both" : null;
}
