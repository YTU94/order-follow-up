import { fullNumber, round2 } from "./numbers.ts";

// Only market measurements are normalized. IDs, cursors, dates, free text and
// exchange symbols must survive a storage round trip unchanged.
const exact = new Set(["quantity", "before", "after", "closedVolume", "price", "entry", "leverage", "realizedPnl",
  "entryPrice", "exitPrice", "takeProfitPrice", "stopLossPrice", "initial", "maximum", "final", "equity", "margin"]);
const measurements = new Set([...exact, "executionPrice", "pnl", "virtualMargin", "changePct"]);
type Units = Record<string, [string, number]>;

export function fromTicks([digits, scale]: [string, number]) {
  return Number(digits + "e" + -scale);
}

function units(value: number): [string, number] {
  // Integer digits travel as text because they may exceed Number.MAX_SAFE_INTEGER.
  const [mantissa, exponent] = value.toExponential().split("e");
  const digits = mantissa.replace(".", "");
  return [digits, (mantissa.split(".")[1]?.length ?? 0) - Number(exponent)];
}

export function storedPrice(value: number) {
  const rounded = round2(value);
  return [String(rounded), value === rounded ? null : JSON.stringify(units(value))] as const;
}

const percentPoints = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2, useGrouping: false });

export function storeMarketData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(storeMarketData);
  if (!value || typeof value !== "object") return value;
  const result: Record<string, unknown> = {};
  let ticks: Units | undefined;
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "number" && (key === "roi" || key === "rate")) {
      // Store e.g. 6.1% as 6.1 percentage points. The domain model uses 0.061.
      const pct = Number(percentPoints.format(item).slice(0, -1)) || 0;
      result[key + "Pct"] = pct;
      if (item && !pct) (ticks ??= {})[key] = units(item);
    } else if (typeof item === "number" && measurements.has(key)) {
      const rounded = round2(item);
      result[key] = rounded;
      // Only retain integer ticks when rounding would change a calculation or hide a nonzero amount.
      if (item !== rounded && Number.isFinite(item) && (exact.has(key) || !rounded)) (ticks ??= {})[key] = units(item);
    } else if (typeof item === "string" && (key === "margin" || key === "pnl")) {
      result[key] = item.replace(/^([+-]?\d+\.\d{3,})(?= [A-Z0-9]+$)/, n => fullNumber.format(Number(n)));
    } else if (key === "summary" && typeof item === "string") {
      result[key] = item.replace(/ · (\d+(?:\.\d+)?) → (\d+(?:\.\d+)?)(?= [^ ]+$)/,
        (_, before, after) => " · " + fullNumber.format(Number(before)) + " → " + fullNumber.format(Number(after)));
    } else {
      result[key] = storeMarketData(item);
    }
  }
  if (ticks) result._units = ticks;
  return result;
}

export function marketJson(value: unknown) {
  return JSON.stringify(storeMarketData(value));
}

export function restoreMarketData<T>(value: T): T {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    value.forEach(restoreMarketData);
    return value;
  }
  const row = value as Record<string, unknown>;
  for (const item of Object.values(row)) if (item && typeof item === "object") restoreMarketData(item);
  for (const key of ["roi", "rate"]) {
    const pct = row[key + "Pct"];
    if (typeof pct === "number") {
      row[key] = pct / 100;
      delete row[key + "Pct"];
    }
  }
  if (row._units) {
    for (const [key, amount] of Object.entries(row._units as Units)) {
      if (measurements.has(key) || key === "rate" || key === "roi") row[key] = fromTicks(amount);
    }
    delete row._units;
  }
  return value;
}

export function parseMarketJson(text: string) {
  const result = JSON.parse(text);
  return /"(_units|roiPct|ratePct)"\s*:/.test(text) ? restoreMarketData(result) : result;
}
