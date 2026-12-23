import { storeMarketData } from "../../../lib/market-storage.ts";
import { channels, legacyPositionChannel } from "../../../lib/catalog.ts";
import { activityFeed } from "../../../lib/upstream.ts";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const key = query.get("channel");
  const cursor = query.get("cursor") ?? "0";
  const channel = key === legacyPositionChannel.key ? legacyPositionChannel : channels.find(channel => channel.key === key);
  if (!channel || !/^\d{1,3}$/.test(cursor) || Number(cursor) > 600 ||
      (Number(cursor) > 0 && !["x", "statements", "position", "mute"].includes(channel.key))) {
    return Response.json({ error: "Invalid request" }, { status: 400 });
  }
  const reading = await activityFeed(channel, Number(cursor), query.get("refresh") === "1");
  return Response.json(storeMarketData(reading), {
    status: reading.state === "unavailable" ? 503 : 200,
    headers: reading.state === "fresh" ? { "Cache-Control": "no-store", "Vercel-CDN-Cache-Control": "public, s-maxage=20" } : { "Cache-Control": "no-store" },
  });
}
