import { profiles } from "./catalog.ts";
import { assetOf } from "./model.ts";
import type { SavedPositions } from "./saved-positions.ts";
import { traderCheckMaxAge } from "./trader-archive.ts";

const maxSnapshotAge = 24 * 60 * 60_000;
const shanghai = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", hourCycle: "h23" });

export function summarizePositions(saved: SavedPositions, now: number) {
  let long = 0, short = 0, unknown = 0;
  const times: number[] = [];
  const byInstrument = new Map<string, { instrument: string; long: number; short: number }>();
  const accounts = profiles.map(profile => {
    const entry = saved[profile.key];
    const observed = Date.parse(entry?.updatedAt ?? "");
    const checked = Date.parse(entry?.checkedAt ?? "");
    const hasSnapshot = Array.isArray(entry?.positions) && Number.isFinite(observed) && observed <= now + 60_000;
    const usable = hasSnapshot && (entry.state === "fresh" || entry.state === "quiet") &&
      Number.isFinite(checked) && checked <= now + 60_000 && now - checked < traderCheckMaxAge && now - observed < maxSnapshotAge;
    const state = usable ? (entry.state === "quiet" ? "quiet" : "fresh") : hasSnapshot ? "stale" : "unavailable";
    const account = { key: profile.key, name: profile.name, platform: profile.platform, state,
      updatedAt: hasSnapshot ? entry.updatedAt : undefined, source: hasSnapshot ? entry.source : undefined };
    if (!usable) return account;
    times.push(observed);
    for (const { instrument, side } of entry.positions!) {
      if (side !== "long" && side !== "short") {
        unknown++;
        continue;
      }
      if (side === "long") long++;
      else short++;
      const name = assetOf(instrument.trim().toUpperCase());
      if (!/^[A-Z0-9_-]{1,48}$/.test(name)) continue;
      const totals = byInstrument.get(name) ?? { instrument: name, long: 0, short: 0 };
      totals[side]++;
      byInstrument.set(name, totals);
    }
    return account;
  });
  const instruments = [...byInstrument.values()]
    .sort((a, b) => b.long + b.short - (a.long + a.short) || a.instrument.localeCompare(b.instrument, "en"))
    .slice(0, 3);
  return {
    long, short, unknown, instruments, accounts, included: times.length,
    oldest: times.length ? Math.min(...times) : null, newest: times.length ? Math.max(...times) : null,
    asOf: now, evening: Number(shanghai.format(now)) >= 16,
  };
}

export type Consensus = ReturnType<typeof summarizePositions>;
