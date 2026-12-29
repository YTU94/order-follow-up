import { storeMarketData } from "../../../lib/market-storage.ts";
import { profiles, traderSlug, usesBinanceHistory } from "../../../lib/catalog.ts";
import { findTopic } from "../../../lib/topics.ts";
import { readTraderTopic } from "../../../lib/topic-data.ts";
import { binanceHistoryCursor } from "../../../lib/binance.ts";
import { changeFeed, overviewFeed, positionFeed } from "../../../lib/upstream.ts";
import { hasChanges } from "../../../lib/site.ts";
import { isTraderArchiveCursor } from "../../../lib/trader-archive.ts";

function positionResponse(reading: { state: string; snapshot: unknown }, status: number) {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (status === 200 && reading.state === "fresh") {
    headers.set("CDN-Cache-Control", "public, s-maxage=20");
  }
  return Response.json(storeMarketData(reading), { status, headers });
}

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const profile = profiles.find(({ key }) => key === query.get("account"));
  const feed = query.get("feed");
  const cursor = query.get("cursor") || undefined;
  const invalid = () => Response.json({ error: "Invalid request" }, { status: 400 });
  if (!profile) return invalid();
  if (feed === "overview" && !cursor) {
    const topic = query.get("stats") === "1" && findTopic(["trader", traderSlug(profile)]);
    const data = topic ? await readTraderTopic(topic, profile, false) : await overviewFeed(profile);
    const status = data.current.state === "unavailable" && !data.changes.snapshot ? 503 : 200;
    const headers = new Headers({ "Cache-Control": "no-store" });
    if (data.current.state !== "unavailable" && data.current.state !== "stale" && data.changes.state === "fresh")
      headers.set("CDN-Cache-Control", "public, s-maxage=20");
    return Response.json(storeMarketData({ current: data.current, changes: data.changes,
      stats: "stats" in data ? data.stats : undefined }), { status, headers });
  }
  const fromArchive = cursor && isTraderArchiveCursor(cursor);
  if (cursor?.startsWith("tg:") || (cursor?.startsWith("db:") && !fromArchive)) return invalid();
  if (feed === "changes") {
    const cursorFormat = profile.key === "aoying-binance" ? /^(?:signals|snapshots):\d{1,5}$/ :
      usesBinanceHistory(profile) ? binanceHistoryCursor : /^[A-Za-z0-9_+=.:/-]{1,300}$/;
    if (!hasChanges(profile) || (cursor && !fromArchive && !cursorFormat.test(cursor))) return invalid();
    const reading = await changeFeed(profile, cursor);
    return positionResponse(reading, reading.snapshot ? 200 : 503);
  }
  if (feed !== "current" && feed !== "history") return invalid();
  if (cursor) {
    const valid = (profile.key === "aoying-binance" && /^signals:\d{1,6}$/.test(cursor)) ||
      (profile.okxCode && /^okx:\d{1,32}$/.test(cursor)) ||
      (usesBinanceHistory(profile) && binanceHistoryCursor.test(cursor)) ||
      (profile.archiveKey && /^qwer:[A-Za-z0-9_+=.:/-]{1,300}$/.test(cursor));
    if (feed !== "history" || (!valid && !fromArchive)) return invalid();
  }
  const reading = await positionFeed(profile, feed, cursor);
  return positionResponse(reading, reading.state === "unavailable" ? 503 : 200);
}
