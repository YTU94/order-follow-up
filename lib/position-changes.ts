import { decimal, isoTime, timeMs, type ChangesPage, type Holding, type PositionChange } from "./model.ts";

export type HoldingsReport = { id: string; at: number; holdings: Holding[] };

export function compareHoldings(older: HoldingsReport, newer: HoldingsReport): PositionChange[] {
  if (older.at >= newer.at || older.id === newer.id) return [];
  const key = (p: Holding) => p.instrument + ":" + p.side;
  const previous = new Map(older.holdings.map(p => [key(p), p]));
  const current = new Map(newer.holdings.map(p => [key(p), p]));
  const changes: PositionChange[] = [];
  for (const id of new Set([...previous.keys(), ...current.keys()])) {
    const old = previous.get(id);
    const next = current.get(id);
    const holding = (next ?? old)!;
    const before = old?.quantity ?? 0;
    const after = next?.quantity ?? 0;
    if (before === after || (old && next && old.unit !== next.unit)) continue;
    const kind = before === 0 ? "open" : after === 0 ? "close" : after > before ? "add" : "reduce";
    changes.push({ id: newer.id + ":" + id, at: newer.at, instrument: holding.instrument, side: holding.side, unit: holding.unit, kind, before, after });
  }
  return changes;
}

function observationTime(text: string) {
  const stamp = /^更新时间:[ \t]*(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC\+8[ \t]*$/m.exec(text);
  const at = stamp && timeMs(stamp[1] + "T" + stamp[2] + "+08:00");
  return at && at <= Date.now() + 60_000 ? at : null;
}

function parseBinanceReport(raw: unknown): HoldingsReport | null {
  const row = raw as { id?: unknown; type?: unknown; text?: unknown } | null;
  if (row?.type !== "position" || !/^\d{1,24}$/.test(String(row.id)) || typeof row.text !== "string") return null;
  const text = row.text.normalize("NFKC").replace(/\r/g, "");
  if (!/^熬鹰当前全部持仓(?:\(实时面板\))?[ \t]*$/m.test(text)) return null;
  const count = decimal(/^持仓数量:[ \t]*(\d{1,3})[ \t]*$/m.exec(text)?.[1]);
  const at = observationTime(text);
  const blocks = text.split(/^\d+\.[ \t]*(?=币种:)/m).slice(1);
  if (!at || count !== blocks.length || (!count && !/^当前无持仓[ \t]*$/m.test(text))) return null;

  const holdings: Holding[] = [];
  const keys = new Set<string>();
  for (const block of blocks) {
    const instrument = /^币种:[ \t]*([A-Z0-9_-]{2,48})\s/.exec(block)?.[1];
    const direction = /^方向:[ \t]*(做多|做空)(?=\s|$)/m.exec(block)?.[1];
    const amount = /^持仓量:[ \t]*(\d+(?:\.\d+)?)[ \t]+([A-Za-z0-9_-]{1,32})[ \t]*$/m.exec(block);
    const quantity = decimal(amount?.[1]);
    if (!instrument || !direction || !amount || quantity === null || quantity <= 0) return null;
    const id = instrument + ":" + direction;
    if (keys.has(id)) return null;
    keys.add(id);
    holdings.push({ instrument, side: direction === "做多" ? "long" : "short", unit: amount[2], quantity });
  }
  return { id: String(row.id), at, holdings };
}

type SourceRow = { id?: unknown; type?: unknown; text?: unknown };
type ReportsPage = { positions: SourceRow[]; positionHasMore?: boolean; status: string; lastSyncAt: string; syncOnline?: boolean };

export function reportsPage(raw: unknown): ReportsPage {
  const data = raw as ReportsPage | null;
  if (!data || !["ok", "stale", "delayed"].includes(data.status) || !Array.isArray(data.positions) || data.positions.length > 200) throw new Error("Invalid Binance reports");
  isoTime(data.lastSyncAt);
  return data;
}

function reportState(data: ReportsPage) {
  return data.status !== "ok" || data.syncOnline === false || Date.now() - Date.parse(data.lastSyncAt) > 7_200_000 ? "stale" : "fresh";
}

export function signalPage(data: ReportsPage, offset: number) {
  const changes: PositionChange[] = [];
  let found = false, incomplete = false, used = 0;
  for (const row of data.positions) {
    used++;
    if (row?.type !== "position" || typeof row.text !== "string" || !row.text.startsWith("熬鹰交易信号")) continue;
    found = true;
    const text = row.text.normalize("NFKC");
    const action = /注意[,，][ \t]*(新开仓|开仓|加仓|减仓|平仓)(?=[\s(]|$)/.exec(text)?.[1];
    if (!action) continue;
    const kind = action === "平仓" ? "close" : action === "加仓" ? "add" : action === "减仓" ? "reduce" : "open";
    const instrument = /^币种:[ \t]*([A-Z0-9_-]{2,48})(?=\s|$)/m.exec(text)?.[1];
    const direction = /^方向:[ \t]*(做多|做空|平多|平空)(?=\s|$)/m.exec(text)?.[1];
    const oldSize = /^(?:原仓位|平仓数量):[ \t]*(\d+(?:\.\d+)?)[ \t]+([A-Za-z0-9_-]{1,32})[ \t]*$/m.exec(text);
    const newSize = /^(?:现仓位|持仓量):[ \t]*(\d+(?:\.\d+)?)[ \t]+([A-Za-z0-9_-]{1,32})[ \t]*$/m.exec(text);
    const at = observationTime(text);
    const before = kind === "open" ? 0 : decimal(oldSize?.[1]);
    const after = kind === "close" ? 0 : decimal(newSize?.[1]);
    const unit = oldSize?.[2] ?? newSize?.[2];
    if (!at || !instrument || !direction || !unit || !/^\d{1,24}$/.test(String(row.id)) ||
        before === null || after === null || before === after || (oldSize && newSize && oldSize[2] !== newSize[2]) ||
        (kind === "add" && before >= after) || (kind === "reduce" && before <= after)) {
      incomplete = true;
      continue;
    }
    changes.push({ id: "signal:" + row.id, at, instrument, side: direction.endsWith("多") ? "long" : "short", kind, before, after, unit });
    if (changes.length === 15) break;
  }
  const more = used > 0 && (used < data.positions.length || data.positionHasMore);
  const snapshot: ChangesPage = { basis: "signal", changes, incomplete, nextCursor: more ? "signals:" + (offset + used) : undefined };
  return { found, reading: { state: reportState(data), snapshot } };
}

export function binanceChanges(raw: unknown, offset: number) {
  const data = reportsPage(raw);
  const reports = data.positions.map(parseBinanceReport);
  const changes: PositionChange[] = [];
  let incomplete = reports.some(report => !report) || (reports.length < 2 && data.positionHasMore === true);
  for (let i = 1; i < reports.length; i++) {
    const newer = reports[i - 1], older = reports[i];
    if (!older || !newer) continue;
    if (older.at >= newer.at) { incomplete = true; continue; }
    changes.push(...compareHoldings(older, newer));
  }
  // Repeat the last report so the next page can compare the pair across the boundary.
  const next = offset + reports.length - 1;
  const snapshot: ChangesPage = { basis: "snapshots", changes, incomplete, nextCursor: data.positionHasMore && next > offset && next <= 600 ? "snapshots:" + next : undefined };
  return { state: reportState(data), snapshot };
}
