import type { Consensus } from "../consensus.ts";
import { beijingDate } from "../beijing-day.ts";
import { createHash } from "node:crypto";

type Summary = Consensus["current"];
const change = (n: number) => n > 0 ? "+" + n : String(n);

// Both the caption and the PNG use the dashboard ranking and comparable-account deltas.
export function reportRows(summary: Summary) {
  return (["long", "short", "split"] as const).map(kind => ({
    kind, rows: summary.instruments.filter(row => row.kind === kind).slice(0, 3).map(row => {
      const value = (side: "long" | "short") => `${row[side]}(${row.delta ? change(row.delta[side]) : "—"})`;
      return `${row.instrument} ${kind === "split" ? value("long") + " / " + value("short") : value(kind)}`;
    }),
  }));
}

export function reportKey(summary: Summary) {
  return createHash("sha256").update(JSON.stringify([beijingDate(summary.asOf), summary.traders, summary.compared,
    reportRows(summary)])).digest("hex").slice(0, 20);
}
