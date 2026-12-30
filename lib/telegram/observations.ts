import type { Profile } from "../catalog.ts";
import { binanceReplaySource, type Snapshot } from "../model.ts";
import { traderCheckMaxAge } from "../trader-archive.ts";
import { aggregateHoldings, observationEvents, type Alert, type Observation } from "./events.ts";

export type Sample = Observation & { unknown: string[]; waiting?: Record<string, Observation> };
export type Diff = { account: string; before: Snapshot; after: Snapshot; detectedAt?: string };

function bySymbol(sample: Observation, symbol: string): Observation {
  return { at: sample.at, source: sample.source, account: sample.account, holdings: sample.holdings.filter(row => row.instrument === symbol) };
}

// An unconfirmed disappearance in a replay can only close the matching opening cycle.
export function samplePositions(profile: Profile, snapshot: Snapshot, prev?: Sample) {
  const { source, updatedAt: at, positions } = snapshot;
  if (snapshot.nextCursor || (source === "OKX 公开接口" && positions.length >= 100)) return;
  const next: Sample = { at, source, account: snapshot.account, holdings: [], unknown: [] };
  const groups = new Map<string, typeof positions>();
  for (const row of positions) {
    if (row.closedAt != null || row.quantity === 0) continue;
    if (!groups.has(row.instrument)) groups.set(row.instrument, []);
    groups.get(row.instrument)!.push(row);
  }
  const replay = source === binanceReplaySource;
  for (const [symbol, rows] of groups) {
    const provisional = replay && rows.some(r => r.corrected || (r.sizeEvidence && r.sizeEvidence !== "verified"));
    const holdings = provisional ? null : aggregateHoldings(rows);
    if (holdings) next.holdings.push(...holdings);
    else next.unknown.push(symbol);
  }
  const events: Alert[] = [];
  if (!prev || prev.source !== source || Date.parse(at) - Date.parse(prev.at) > traderCheckMaxAge) return { next, events };
  const symbols = new Set([...groups.keys(), ...prev.holdings.map(p => p.instrument), ...Object.keys(prev.waiting ?? {})]);
  for (const symbol of symbols) {
    const waiting = prev.waiting?.[symbol];
    const before = waiting ?? bySymbol(prev, symbol), after = bySymbol(next, symbol);
    if (replay) {
      const missing = before.holdings.filter(old => !after.holdings.some(row => row.side === old.side));
      const unconfirmed = missing.some(old => {
        const opened = snapshot.replay?.settled[old.instrument + ":" + old.side];
        return !opened || !old.metrics?.openedAt || Math.abs(opened - old.metrics.openedAt) > 1000;
      });
      if (next.unknown.includes(symbol) || unconfirmed) {
        const pendingOpen = !prev.unknown.includes(symbol) && groups.get(symbol)?.some(row =>
          row.sizeEvidence === "pending" && row.openedAt && row.openedAt >= Date.parse(before.at));
        if ((before.holdings.length || waiting || pendingOpen) && Date.parse(at) - Date.parse(before.at) < traderCheckMaxAge) {
          (next.waiting ??= {})[symbol] = before;
        }
        if (!next.unknown.includes(symbol)) next.unknown.push(symbol);
        continue;
      }
      if (waiting?.holdings.length && !missing.length) continue;
    }
    if (next.unknown.includes(symbol) || (prev.unknown.includes(symbol) && !waiting)) continue;
    events.push(...observationEvents(profile, before, after));
  }
  return { next, events };
}
