import { decimal, timeMs, type Feed, type Position } from "./model.ts";

export const accountCode = "10D55B51A3A16F9D";
export const okxPaths = { current: "public-current-subpositions", history: "public-subpositions-history" };

export function positionsFromOkx(payload: unknown, feed: Feed, code = accountCode): Position[] {
  const body = payload as { code?: string; data?: unknown[] } | null;
  if (body?.code !== "0" || !Array.isArray(body.data) || body.data.length > 100) throw new Error("Invalid OKX response");

  const history = feed === "history";
  const results = new Map<string, Position>();
  for (const item of body.data) {
    const row = item as Record<string, unknown> | null;
    if (typeof row?.subPosId !== "string" || !/^\d{1,32}$/.test(row.subPosId) ||
        typeof row.instId !== "string" || !/^[A-Z0-9-]{2,48}$/.test(row.instId) ||
        (row.uniqueCode != null && row.uniqueCode !== code)) throw new Error("Invalid OKX position");
    const size = decimal(row.subPos);
    let side: Position["side"] = null;
    if (row.posSide === "long" || row.posSide === "short") side = row.posSide;
    if (row.posSide === "net" && size) side = size > 0 ? "long" : "short";
    results.set(row.subPosId, {
      id: row.subPosId, instrument: row.instId, side, unit: "张",
      currency: typeof row.ccy === "string" && /^[A-Z0-9]{2,12}$/.test(row.ccy) ? row.ccy : "",
      leverage: decimal(row.lever), quantity: size === null ? null : Math.abs(size),
      entry: decimal(row.openAvgPx), price: decimal(history ? row.closeAvgPx : row.markPx),
      ...(!history && { takeProfitPrice: decimal(row.tpTriggerPx ?? row.takeProfitPrice),
        stopLossPrice: decimal(row.slTriggerPx ?? row.stopLossPrice) }),
      margin: decimal(row.margin), pnl: decimal(history ? row.pnl : row.upl),
      roi: decimal(history ? row.pnlRatio : row.uplRatio), openedAt: timeMs(row.openTime),
      closedAt: history ? timeMs(row.closeTime) : null,
    });
  }
  return [...results.values()];
}
