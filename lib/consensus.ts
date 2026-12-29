import { profiles, traderSlug, type Profile } from "./catalog.ts";
import { assetOf, binanceReplaySource, marginShare, timeMs } from "./model.ts";
import { beijingMidnight, dayMs } from "./beijing-day.ts";
import { readSavedPositions, savedCloses, savedPositions, savedTraderCloses, type SavedPositions } from "./saved-positions.ts";
import { consensusHistory, consensusRecommendation, type Recommendation } from "./consensus-recommendation.ts";
import { sampleMaxAge, traderCheckMaxAge } from "./trader-archive.ts";

type Counts = { long: number; short: number; both: number };
const empty = { long: 0, short: 0, both: 0 };
type Side = keyof Counts;
export type ConsensusTrader = {
  accountSlug: string; accountKey: string; traderName: string; exchange: Profile["platform"]; side: "long" | "short";
  contract: string; entryPrice: number | null; markPrice: number | null; unrealizedPnl: number | null; currency: string;
  positionRatio: number | null; ratioEstimated: boolean; isEstimated: boolean;
  leverage: number | null; takeProfitPrice: number | null; stopLossPrice: number | null;
  openedAt: number | null; updatedAt: string;
};
type Holding = { instrument: string; detail: ConsensusTrader };
const positive = (value?: number | null) => value != null && Number.isFinite(value) && value > 0 ? value : null;
const participants = (counts: Counts) => counts.long + counts.short + counts.both;

function sample(saved: SavedPositions, cutoff: number, closing: boolean) {
  const latest = closing ? cutoff - 1 : cutoff + 60_000;
  return profiles.map(profile => {
    const trader = traderSlug(profile);
    const entry = saved[profile.key];
    const observed = Date.parse(entry?.updatedAt ?? "");
    const checked = Date.parse(entry?.checkedAt ?? "");
    const present = Array.isArray(entry?.positions) && observed <= latest;
    const reconstructed = entry?.source === binanceReplaySource;
    const fresh = present && entry.state === "fresh" && checked <= latest &&
      cutoff - checked < traderCheckMaxAge && cutoff - observed < sampleMaxAge(entry.source);
    const usable = fresh && !reconstructed;
    const state = usable ? "fresh" : present && !reconstructed ? "stale" : "unavailable";
    const holdings: Holding[] = [];
    let unknown = 0;
    let open = 0;
    if (fresh) for (const position of entry.positions!) {
      if (position.quantity === 0 || position.closedAt != null) continue;
      open++;
      if (reconstructed) continue;
      const instrument = assetOf(position.instrument.trim().toUpperCase());
      if (!/^[A-Z0-9_-]{1,48}$/.test(instrument) || (position.side !== "long" && position.side !== "short")) {
        unknown++;
        continue;
      }
      holdings.push({ instrument, detail: {
        accountSlug: trader, accountKey: profile.key, traderName: profile.name, exchange: profile.platform, side: position.side,
        contract: position.instrument.trim().toUpperCase(), entryPrice: positive(position.entry), markPrice: positive(position.price), leverage: positive(position.leverage),
        takeProfitPrice: positive(position.takeProfitPrice), stopLossPrice: positive(position.stopLossPrice),
        unrealizedPnl: Number.isFinite(position.pnl) ? position.pnl : null, currency: position.currency ?? "",
        positionRatio: marginShare(position.margin, position.currency, entry.account),
        ratioEstimated: entry.source !== "币安公开组合" || !!position.marginEstimated,
        isEstimated: position.source === binanceReplaySource,
        openedAt: timeMs(position.openedAt), updatedAt: entry.updatedAt!,
      } });
    }
    const account = { key: profile.key, name: profile.name, platform: profile.platform, state, unknown,
      openCount: fresh && (!reconstructed || open || entry.settled) ? open : null,
      flat: usable && !holdings.length && !unknown, updatedAt: present ? entry.updatedAt : undefined,
      source: present ? entry.source : undefined };
    return { account, trader, holdings };
  });
}

type Sample = ReturnType<typeof sample>;

// Keep each position for cost comparisons, but count each trader only once.
function count(rows: Sample) {
  const byAsset = new Map<string, { votes: Map<string, Side>; traders: ConsensusTrader[] }>();
  for (const { trader, holdings } of rows) {
    for (const { instrument, detail } of holdings) {
      let group = byAsset.get(instrument);
      if (!group) {
        group = { votes: new Map(), traders: [] };
        byAsset.set(instrument, group);
      }
      const previous = group.votes.get(trader);
      group.votes.set(trader, previous && previous !== detail.side ? "both" : detail.side);
      group.traders.push(detail);
    }
  }
  const totals = new Map<string, Counts & { traders: ConsensusTrader[] }>();
  for (const [asset, { votes, traders }] of byAsset) {
    const counts = { ...empty, traders };
    for (const side of votes.values()) counts[side]++;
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
    const counts = all.get(instrument) ?? { ...empty, traders: [] };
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
  const recommendations: Record<string, Recommendation> = {};
  return {
    asOf, accounts, included: valid.length, traders: new Set(valid.map(row => row.trader)).size,
    unknown: valid.reduce((n, row) => n + row.account.unknown, 0), compared: comparable.size,
    oldest: times.length ? Math.min(...times) : null, newest: times.length ? Math.max(...times) : null,
    totals, instruments, recommendations,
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
  await scoreSnapshots([[snapshot.current, saved], [snapshot.yesterday, closes.yesterday]], now);
  return { state: snapshot.current.included ? "fresh" as const : "unavailable" as const, snapshot };
}

export async function liveConsensus() {
  const saved = await readSavedPositions();
  const now = Date.now();
  const current = summarizePositions(saved, now).current;
  const required = profiles.filter(p => !p.reconstructPositions);
  if (!required.every(p => {
    const a = current.accounts.find(a => a.key === p.key);
    return a?.state === "fresh" && !a.unknown && Date.parse(a.updatedAt!) <= now && Date.parse(saved[p.key]!.checkedAt!) <= now;
  }) || current.instruments.some(i => i.traders.some(t => t.openedAt != null && t.openedAt > now))) {
    throw Error("Incomplete consensus snapshot");
  }
  const history = await scoreSnapshots([[current, saved]], now, true);
  return { current, history };
}

async function scoreSnapshots(inputs: [Consensus["current"], SavedPositions][], now: number, live = false) {
  const active = new Set(inputs.flatMap(([s]) => s.instruments.flatMap(i => i.traders.map(t => t.accountSlug))));
  const samples = await Promise.all([...active].map(async slug => {
    const accounts = profiles.filter(p => traderSlug(p) === slug);
    const rows = await savedTraderCloses(accounts, now, live).catch(error => {
      if (live) throw error;
      console.warn("Consensus history unavailable", slug);
      return [];
    });
    return { slug, accounts, rows };
  }));
  return inputs.map(([summary, positions]) => {
    const history = Object.fromEntries(samples.map(({ slug, accounts, rows }) => {
      const counts = accounts.length === 1 ? positions[accounts[0].key]?.closed30d : undefined;
      const age = counts && summary.asOf - Date.parse(counts.updatedAt);
      return [slug, consensusHistory(rows, summary.asOf, age != null && age >= 0 && age < traderCheckMaxAge ? counts : undefined)];
    }));
    for (const item of summary.instruments) {
      summary.recommendations[item.instrument] = consensusRecommendation(item, history);
    }
    return history;
  })[0];
}
