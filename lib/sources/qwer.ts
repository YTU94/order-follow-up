import { reportsPage } from "../position-changes.ts";
import { type ActivitySource, type Profile } from "../catalog.ts";
import { type Feed, type Performance, type Reading } from "../model.ts";
import { qwerHistory, qwerPerformance, qwerPositions } from "../qwer.ts";
import { json } from "./http.ts";

export const original = "https://www.qwer22.com/api/ao-ying/";

export function messagesPath(key: ActivitySource["key"] = "statements", offset = 0, positionLimit = 12) {
  // Smaller windows keep the upstream Worker within its execution limit.
  const position = key === "position";
  const query = new URLSearchParams({
    limit: position && positionLimit > 1 ? "1" : "15", offset: String(key === "statements" ? offset : 0),
    positionLimit: position ? String(positionLimit) : "1", positionOffset: String(position ? offset : 0),
    muteLimit: "7", muteOffset: String(key === "mute" ? offset : 0),
  });
  return `messages?${query}`;
}

export async function fromQwer(profile: Profile, feed: Feed, cursor?: string): Promise<Reading> {
  if (feed === "history") {
    if (!profile.archiveKey) return { state: "unsupported", snapshot: null };
    const query = new URLSearchParams({ source: profile.archiveKey });
    if (cursor) query.set("cursor", cursor);
    const reading = qwerHistory(await json(`${original}leader-history?${query}`, 150), profile.archiveKey);
    if (reading.snapshot?.nextCursor) reading.snapshot.nextCursor = `qwer:${reading.snapshot.nextCursor}`;
    return reading;
  }
  if (profile.source === "native") {
    const backup = () => json(original + "binance-account-display", 45).then(value => qwerPositions(value, profile));
    try {
      const start = qwerPositions(await json(original + messagesPath(), 55), profile);
      if (start.state === "fresh") return start;
      return await backup().catch(() => start);
    } catch {
      return backup();
    }
  }
  const endpoint = profile.source === "watch" ? "public-position-watch" : "leader-positions";
  return qwerPositions(await json(original + endpoint, 55), profile);
}

export async function monitoredPerformance(profile: Profile): Promise<Performance | undefined> {
  if (!profile.performanceKey) return undefined;
  try {
    return qwerPerformance(await json(original + "performance-returns", 180), profile.performanceKey);
  } catch {
    return undefined;
  }
}

export async function binancePage(offset: number, size: number, origin = original) {
  const query = new URLSearchParams({ limit: "1", offset: "0", positionLimit: String(size), positionOffset: String(offset), muteLimit: "1", muteOffset: "0" });
  return reportsPage(await json(origin + "messages?" + query, 60, 3500));
}
