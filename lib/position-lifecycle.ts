import { liuyuanSource } from "./catalog.ts";
import type { ChangesPage, CopyTrade, Position, PositionChange, Source } from "./model.ts";

export const matchWindowMs = 90_000;
export type LifecycleTarget = Pick<Position, "id" | "instrument" | "side" | "unit" | "openedAt" | "openingSource" | "closedAt" | "quantity"> & {
  at: number; source: Source; incomplete?: boolean; later?: CopyTrade[];
};
export type QuantitySample = { at: number; quantity: number | null };
type Change = ChangesPage["changes"][number];
type Evidence = Pick<PositionChange, "id" | "at" | "source">;
type Operation = PositionChange & { observation?: Evidence; gap?: boolean };

// Both call sites supply one account's raw records. Keep the raw pages until after paging/refresh.
export function dedupeChanges(changes: Change[]): (Change & { observation?: Evidence })[] {
  const previous = new Map<string, Change>();
  const matches = new Map<Change, number>();
  const pairs = new Map<Change, Change>();
  const seen = new Map<string, Change[]>();
  for (const row of [...changes].sort((a, b) => a.at - b.at)) {
    if (row.kind === "leverage") continue;
    const key = row.instrument + ":" + row.side;
    const prior = previous.get(key);
    previous.set(key, row);
    if (!row.observed && row.source !== "公开平仓信号" && row.source !== liuyuanSource) continue;
    const signature = [key, row.unit, row.kind, row.before, row.after].join(":");
    const recent = (seen.get(signature) ?? []).filter(other => row.at - other.at <= matchWindowMs);
    for (const other of recent) {
      if (Boolean(row.observed) === Boolean(other.observed) || row.source === other.source) continue;
      matches.set(other, (matches.get(other) ?? 0) + 1);
      matches.set(row, (matches.get(row) ?? 0) + 1);
      // A different intervening operation on this position may indicate a reopen.
      if (prior === other) pairs.set(row.observed ? other : row, row.observed ? row : other);
    }
    seen.set(signature, [...recent, row]);
  }
  const confirmed = new Map<Change, Evidence>();
  const hidden = new Set<Change>();
  for (const [signal, observation] of pairs) {
    if (matches.get(signal) !== 1 || matches.get(observation) !== 1) continue;
    const { at, id, source } = observation;
    confirmed.set(signal, { at, id, source });
    hidden.add(observation);
  }
  return changes.filter(row => !hidden.has(row)).map(row =>
    confirmed.has(row) ? { ...row, observation: confirmed.get(row) } : row);
}

export function snapshotSource(source: Source): Source {
  return source === "公开平仓信号" || source === "监测平仓记录" ? "公开监测快照" : source;
}

// Only infer net size changes between nearby, unambiguous samples. Missing rows cannot prove a trade.
function supplement(target: LifecycleTarget, changes: Operation[], samples: QuantitySample[], from: number) {
  const { instrument, side, unit, at, source } = target;
  if (!side) return;
  const inferred: Operation[] = [];
  for (let i = 1; i < samples.length; i++) {
    const old = samples[i - 1], next = samples[i];
    const before = old.quantity, after = next.quantity;
    if (old.at < from || next.at > at || next.at <= old.at || next.at - old.at > 360_000 ||
        !before || !after || before === after || before < 0 || after < 0) continue;
    if (changes.some(c => c.at >= old.at - matchWindowMs && c.at <= next.at + matchWindowMs)) continue;
    inferred.push({ id: "snapshot:" + next.at, source: snapshotSource(source), at: next.at, instrument, side, unit,
      observed: true, kind: after > before ? "add" : "reduce", before, after });
  }
  changes.push(...inferred);
  changes.sort((a, b) => a.at - b.at);
}

export function buildLifecycle(target: LifecycleTarget, events: Change[], samples: QuantitySample[] = []) {
  const { instrument, side, unit, at, source, closedAt, openedAt } = target;
  const closed = closedAt !== null;
  const ordered = dedupeChanges(events.filter(c => c.instrument === instrument && c.side === side &&
    (c.at <= at || (closed && c.observed && c.kind === "close"))))
    .filter((c): c is Operation => c.kind !== "leverage" && c.at <= at && c.before !== c.after)
    .sort((a, b) => a.at - b.at);
  const end = closed ? ordered.findIndex(c => c.kind === "close" && c.id === target.id && c.source === source) : ordered.length - 1;
  let from = openedAt ?? 0;
  // A missing or ambiguous snapshot is not a confirmed close. Avoid linking earlier
  // observations to the current holding when no opening time identifies the lot.
  if (!openedAt) {
    const cutoff = at - (closed ? matchWindowMs : 0);
    for (const sample of samples) {
      if (!sample.quantity && sample.at < cutoff) from = sample.at + 1;
    }
  }
  const changes: Operation[] = [];
  for (let i = end; i >= 0; i--) {
    const c = ordered[i];
    if (c.at < from) break;
    if (c.unit !== unit || (c.after === 0 && !(closed && i === end))) {
      from = c.at + 1;
      break;
    }
    changes.push({ ...c });
    if (c.before === 0) {
      from = c.at;
      break;
    }
  }
  changes.reverse();
  if (!closed || end >= 0) supplement(target, changes, samples, from);
  const first = changes[0], last = changes.at(-1);
  const opening = first?.kind === "open" && first.before === 0 ? first : null;
  const final = closed ? 0 : target.quantity;
  let maximum = target.quantity;
  let continuous = Boolean(opening && !opening.observed && last?.after === final);
  for (const [i, c] of changes.entries()) {
    if (i && changes[i - 1].after !== c.before) {
      c.gap = true;
      continuous = false;
    }
    maximum = Math.max(maximum ?? 0, c.before, c.after);
  }
  const start = openedAt ?? (opening && !opening.observed && continuous ? opening.at : null);
  const coverage: "snapshot" | "complete" | "partial" = !changes.length && !closed ? "snapshot" :
    continuous && !target.incomplete ? "complete" : "partial";
  return {
    closed, at, source, unit, coverage, initial: opening?.after ?? null, maximum, final,
    openedAt: start, openingSource: start ? target.openingSource ?? (openedAt ? source : opening?.source) : undefined,
    later: target.later,
    durationMs: start !== null && start <= at ? at - start : null,
    adds: changes.filter(c => c.kind === "add").length, reductions: changes.filter(c => c.kind === "reduce").length,
    changes, incomplete: Boolean(target.incomplete),
  };
}
export type PositionLifecycle = ReturnType<typeof buildLifecycle>;
