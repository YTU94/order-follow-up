import { profiles } from "./catalog.ts";
import { assetOf, binanceReplaySource } from "./model.ts";
import { beijingMidnight, dayMs } from "./beijing-day.ts";
import { savedCloses, savedPositions, type SavedPositions } from "./saved-positions.ts";
import { traderSlug } from "./topics.ts";
import { sampleMaxAge, traderCheckMaxAge } from "./trader-archive.ts";

type Counts = { long: number; short: number; both: number };
const empty = { long: 0, short: 0, both: 0 };
type Side = keyof Counts;
type Holding = { instrument: string; side: Side };
const participants = (counts: Counts) => counts.long + counts.short + counts.both;

function sample(saved: SavedPositions, cutoff: number, closing: boolean) {
  const latest = closing ? cutoff - 1 : cutoff + 60_000;
  return profiles.map(profile => {
    const entry = saved[profile.key];
    const observed = Date.parse(entry?.updatedAt ?? "");
    const checked = Date.parse(entry?.checkedAt ?? "");
    const present = Array.isArray(entry?.positions) && observed <= latest;
    const reconstructed = entry?.source === binanceReplaySource;
    const usable = present && !reconstructed && entry.state === "fresh" && checked <= latest &&
      cutoff - checked < traderCheckMaxAge && cutoff - observed < sampleMaxAge(entry.source);
    const state = usable ? "fresh" : present && !reconstructed ? "stale" : "unavailable";
    const holdings: Holding[] = [];
    let unknown = 0;
    for (const position of usable ? entry.positions! : []) {
      if (position.quantity === 0 || position.closedAt != null) continue;
      const instrument = assetOf(position.instrument.trim().toUpperCase());
      if (!/^[A-Z0-9_-]{1,48}$/.test(instrument) || (position.side !== "long" && position.side !== "short")) {
        unknown++;
        continue;
      }
      holdings.push({ instrument, side: position.side });
    }
    const account = { key: profile.key, name: profile.name, platform: profile.platform, state, unknown,
      flat: usable && !holdings.length && !unknown, updatedAt: present ? entry.updatedAt : undefined,
      source: present ? entry.source : undefined };
    return { account, trader: traderSlug(profile), holdings };
  });
}

type Sample = ReturnType<typeof sample>;

// Collapse subpositions and cross-exchange holdings before counting a trader.
function count(rows: Sample) {
  const byAsset = new Map<string, Map<string, Side>>();
  for (const { trader, holdings } of rows) {
    for (const { instrument, side } of holdings) {
      const traders = byAsset.get(instrument) ?? new Map<string, Side>();
      const previous = traders.get(trader);
      traders.set(trader, previous && previous !== side ? "both" : side);
      byAsset.set(instrument, traders);
    }
  }
  const totals = new Map<string, Counts>();
  for (const [asset, traders] of byAsset) {
    const counts = { ...empty };
    for (const side of traders.values()) counts[side]++;
    totals.set(asset, counts);
  }
  return totals;
}

function classify({ long, short, both }: Counts) {
  if (long && short) return "split";
  if (both) return "both";
  if (long >= 2) return "long";
  if (short >= 2) return "short";
  return long || short ? "single" : "flat";
}

function summarize(rows: Sample, baseline: Sample, asOf: number) {
  const accounts = rows.map(row => row.account);
  const valid = rows.filter(row => row.account.state === "fresh");
  const times = valid.map(row => Date.parse(row.account.updatedAt!));
  // Both samples follow the same profile order. Missing or undisclosed holdings
  // must not look like a trader entering or exiting a position.
  const comparable = new Set(accounts.flatMap((account, index) => {
    const prior = baseline[index].account;
    return account.state === "fresh" && prior.state === "fresh" && account.source === prior.source &&
      !account.unknown && !prior.unknown ? [account.key] : [];
  }));
  const all = count(valid);
  const current = comparable.size === valid.length ? all : count(valid.filter(row => comparable.has(row.account.key)));
  const previous = count(baseline.filter(row => comparable.has(row.account.key)));
  const totals = { long: 0, short: 0, split: 0, both: 0, single: 0, flat: 0 };
  const instruments = Array.from(new Set([...all.keys(), ...previous.keys()]), instrument => {
    const counts = all.get(instrument) ?? empty;
    const kind = classify(counts);
    totals[kind]++;
    const after = current.get(instrument) ?? empty, before = previous.get(instrument) ?? empty;
    const delta = participants(after) || participants(before) ? {
      long: after.long - before.long,
      short: after.short - before.short,
      both: after.both - before.both,
    } : null;
    return { instrument, ...counts, kind, delta } as const;
  });
  instruments.sort((a, b) => participants(b) - participants(a) ||
    Number(a.kind === "split" || a.kind === "both") - Number(b.kind === "split" || b.kind === "both") ||
    a.instrument.localeCompare(b.instrument, "en"));
  return {
    asOf, accounts, included: valid.length, traders: new Set(valid.map(row => row.trader)).size,
    unknown: valid.reduce((n, row) => n + row.account.unknown, 0), compared: comparable.size,
    oldest: times.length ? Math.min(...times) : null, newest: times.length ? Math.max(...times) : null,
    totals, instruments,
  };
}

export function summarizePositions(saved: SavedPositions, now: number, yesterday: SavedPositions = {}, previous: SavedPositions = {}) {
  const end = beijingMidnight(now);
  const last = sample(yesterday, end, true);
  return {
    current: summarize(sample(saved, now, false), last, now),
    yesterday: summarize(last, sample(previous, end - dayMs, true), end - 1),
  };
}

export type Consensus = ReturnType<typeof summarizePositions>;

export async function readConsensus(now = Date.now()) {
  const [saved, closes] = await Promise.all([savedPositions(), savedCloses(now).catch(() => {
    console.warn("Consensus closing snapshots unavailable");
    return { yesterday: {}, previous: {} };
  })]);
  const snapshot = summarizePositions(saved, now, closes.yesterday, closes.previous);
  return { state: snapshot.current.included ? "fresh" as const : "unavailable" as const, snapshot };
}
