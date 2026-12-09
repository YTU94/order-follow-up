export const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 });
export const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2, signDisplay: "exceptZero" });
export function valueText(value: number | null, format = number, signed = false) {
  if (value === null) return "—";
  return `${signed && value > 0 ? "+" : ""}${format.format(Object.is(value, -0) ? 0 : value)}`;
}
