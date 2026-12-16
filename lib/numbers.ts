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

export const number = formatter();
export const money = formatter({ minimumFractionDigits: 2 });
export const percent = formatter({ style: "percent", signDisplay: "exceptZero" });
export const percentagePoints = formatter({ signDisplay: "exceptZero" });
export function valueText(value: number | null, format = number, signed = false) {
  if (value === null) return "—";
  const text = format.format(value);
  return signed && value >= .005 && Number.isFinite(value) ? "+" + text : text;
}
