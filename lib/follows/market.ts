import { profiles, type Profile } from "../catalog.ts";
import { followTarget } from "../position-follow.ts";
import type { SavedPositions } from "../saved-positions.ts";
import { traderCheckMaxAge } from "../trader-archive.ts";
import type { FollowMark } from "./types.ts";

function priceAvailable(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function recent(time: string | null | undefined, now: number, maxAge: number) {
  const at = Date.parse(time ?? "");
  return at <= now + 60_000 && at > now - maxAge;
}

function usable(saved: SavedPositions[string], now: number) {
  return saved && (saved.state === "fresh" || saved.state === "quiet") && recent(saved.checkedAt, now, traderCheckMaxAge) &&
    recent(saved.updatedAt, now, saved.state === "quiet" ? 24 * 60 * 60_000 : 10 * 60_000);
}

export function simulatedEntry(saved: SavedPositions[string], profile: Profile, ref: string, now = Date.now()) {
  if (!usable(saved, now)) return null;
  for (const row of saved?.positions ?? []) {
    const target = followTarget(profile.platform, row);
    if (target?.ref !== ref) continue;
    const price = priceAvailable(row.price) ? row.price : row.entry;
    if (priceAvailable(price)) return { symbol: target.instrument, side: target.side, price };
  }
  return null;
}

export function followMarks(saved: SavedPositions, now = Date.now()): FollowMark[] {
  const marks: FollowMark[] = [];
  for (const profile of profiles) {
    const source = saved[profile.key];
    const at = source?.updatedAt;
    if (!at || !Number.isFinite(Date.parse(at))) continue;
    const stale = !usable(source, now) || source?.state === "quiet";
    const taken = new Set<string>();
    for (const row of source?.positions ?? []) {
      if (!priceAvailable(row.price)) continue;
      const target = followTarget(profile.platform, row);
      if (!target) continue;
      const key = `${target.instrument}:${target.side}`;
      if (taken.has(key)) continue;
      taken.add(key);
      marks.push({ traderId: profile.key, symbol: target.instrument, side: target.side, price: row.price, at, stale });
    }
  }
  return marks;
}
