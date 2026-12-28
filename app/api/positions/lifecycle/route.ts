import { positionSymbol } from "../../../../lib/model.ts";
import { storeMarketData } from "../../../../lib/market-storage.ts";
import { profiles } from "../../../../lib/catalog.ts";
import { readPositionLifecycle } from "../../../../lib/trader-archive.ts";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const profile = profiles.find(p => p.key === query.get("account"));
  const feed = query.get("feed"), instrument = query.get("instrument"), side = query.get("side");
  const id = query.get("id"), source = query.get("source");
  const error = (status: number) => Response.json({ error: status === 400 ? "Invalid position" : "Position unavailable" },
    { status, headers: { "Cache-Control": "no-store" } });
  if (!profile || (feed !== "current" && feed !== "history") || !instrument || !positionSymbol.test(instrument) ||
      (side !== "long" && side !== "short" && side !== "unknown") || !source || source.length > 48 ||
      !id || !/^[A-Za-z0-9_+=.:/\p{Script=Han}-]{1,300}$/u.test(id)) return error(400);
  try {
    const data = await readPositionLifecycle(profile, feed, { instrument, side: side === "unknown" ? null : side, id, source });
    if (!data) return error(404);
    return Response.json(storeMarketData(data), { headers: { "Cache-Control": "no-store", "CDN-Cache-Control": "public, s-maxage=60" } });
  } catch (cause) {
    console.warn("Position lifecycle read failed", profile.key, cause instanceof Error ? cause.name : "archive unavailable");
    return error(503);
  }
}
