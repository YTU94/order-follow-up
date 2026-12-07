import { profiles } from "../../../lib/catalog";
import { positionFeed } from "../../../lib/upstream";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const profile = profiles.find(({ key }) => key === query.get("account"));
  const feed = query.get("feed");
  const cursor = query.get("cursor") || undefined;
  if (!profile || (feed !== "current" && feed !== "history") ||
      (cursor && (feed !== "history" || !/^(?:okx:\d{1,32}|qwer:[A-Za-z0-9_+=.:/-]{1,300})$/.test(cursor) ||
        (cursor.startsWith("okx:") && !profile.okxCode) || (cursor.startsWith("qwer:") && !profile.archiveKey)))) {
    return Response.json({ error: "Invalid request" }, { status: 400 });
  }
  const reading = await positionFeed(profile, feed, cursor);
  return Response.json(reading, {
    status: reading.state === "unavailable" ? 503 : 200,
    headers: { "Cache-Control": "no-store" },
  });
}
