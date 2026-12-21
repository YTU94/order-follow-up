// Intl rounds decimal ties away from zero (also for 1.005 and -1.005).
const decimal = new Intl.NumberFormat("en-US", { useGrouping: false, maximumFractionDigits: 2 });
export function round2(value: number) {
  return Number.isInteger(value) ? value || 0 : Number(decimal.format(value)) || 0;
}

function formatter(options: Intl.NumberFormatOptions = {}) {
  const format = new Intl.NumberFormat("en-US", { ...options, maximumFractionDigits: 2 });
  const ratio = options.style === "percent";
  return {
    format(value: number) {
      if (!Number.isFinite(value)) return "—";
      // A tiny open position must remain distinguishable from a zero balance.
      if (value && Math.abs(value) < (ratio ? .00005 : .005)) {
        return (value < 0 ? ">-0.01" : "<0.01") + (ratio ? "%" : "");
      }
      return format.format(value || 0);
    },
  };
}

// Keep archived text and notification amounts independent of dashboard abbreviations.
export const fullNumber = formatter();
export const fullMoney = formatter({ minimumFractionDigits: 2 });

export function compactAmount(value: number) {
  if (!Number.isFinite(value) || Math.abs(value) < 1_000_000) return;
  const millions = value / 1_000_000;
  // Promote 1,000.00M to 1.00B, but compute the displayed amount from the original value.
  return Math.abs(round2(millions)) >= 1_000
    ? fullMoney.format(value / 1_000_000_000) + "B"
    : fullMoney.format(millions) + "M";
}

export const number = { format: (value: number) => compactAmount(value) ?? fullNumber.format(value) };
export const money = { format: (value: number) => compactAmount(value) ?? fullMoney.format(value) };
export const percent = formatter({ style: "percent", signDisplay: "exceptZero" });
export const sharePercent = formatter({ style: "percent" });
export const percentagePoints = formatter({ signDisplay: "exceptZero" });
export function valueText(value: number | null, format = number, signed = false) {
  if (value === null) return "—";
  const text = format.format(value);
  return signed && value >= .005 && Number.isFinite(value) ? "+" + text : text;
}
