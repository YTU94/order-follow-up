import { profiles } from "../catalog.ts";
import type { FollowMark, SimulatedFollow } from "./types.ts";

const venue = new Map(profiles.map(profile => [profile.key, profile.platform]));

export function markForFollow(follow: Pick<SimulatedFollow, "traderId" | "symbol" | "side">, marks: readonly FollowMark[]) {
  const platform = venue.get(follow.traderId);
  if (!platform) return;
  let best: FollowMark | undefined;
  for (const mark of marks) {
    if (mark.symbol !== follow.symbol || venue.get(mark.traderId) !== platform) continue;
    if (!best || (best.stale && !mark.stale) || (best.stale === mark.stale && Date.parse(mark.at) > Date.parse(best.at))) {
      best = mark;
    }
  }
  return best;
}

export function simulatedPnl(follow: Pick<SimulatedFollow, "side" | "entryPrice" | "virtualMargin" | "status" | "exitPrice">, mark?: FollowMark) {
  const price = follow.status === "CLOSED" ? follow.exitPrice : mark?.price;
  if (!price || !(follow.entryPrice > 0)) return null;
  const ratio = (price - follow.entryPrice) / follow.entryPrice * (follow.side === "long" ? 1 : -1);
  const amount = follow.virtualMargin * ratio;
  return Number.isFinite(amount) ? { amount, ratio } : null;
}
