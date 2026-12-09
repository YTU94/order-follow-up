import { channels, profiles } from "../../../../lib/catalog";
import { trimArchive } from "../../../../lib/archive";
import { hasHistory } from "../../../../lib/site";
import { activityFeed, positionFeed, changeFeed } from "../../../../lib/upstream";

export const maxDuration = 60;

export async function GET(request: Request) {
  if (!process.env.CRON_SECRET || request.headers.get("authorization") !== "Bearer " + process.env.CRON_SECRET) {
    return new Response(null, { status: 401 });
  }
  const reads = [
    ...profiles.map(p => positionFeed(p, "current")),
    ...profiles.filter(hasHistory).map(p => positionFeed(p, "history")),
    ...channels.map(c => activityFeed(c, 0)),
    ...profiles.filter(p => p.key.startsWith("aoying-")).map(p => changeFeed(p)),
  ];
  const results = await Promise.all(reads);
  await trimArchive();
  const unavailable = results.filter(r => r.state === "unavailable").length;
  return Response.json({ feeds: results.length, unavailable }, { status: unavailable === results.length ? 503 : 200 });
}
