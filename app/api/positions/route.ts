import { profiles } from "../../../lib/catalog";
import { changeFeed, positionFeed } from "../../../lib/upstream";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const profile = profiles.find(({ key }) => key === query.get("account"));
  const feed = query.get("feed");
  const cursor = query.get("cursor") || undefined;
  if (feed === "changes") {
    const valid = profile?.key === "aoying-binance" ? !cursor || /^(?:signals|snapshots):\d{1,5}$/.test(cursor) :
      profile?.key === "aoying-okx" && (!cursor || /^[A-Za-z0-9_+=.:/-]{1,300}$/.test(cursor));
    if (!profile || !valid) return Response.json({ error: "Invalid request" }, { status: 400 });
    const reading = await changeFeed(profile, cursor);
    return Response.json(reading, { status: reading.snapshot ? 200 : 503, headers: { "Cache-Control": "no-store" } });
  }
  if (!profile || (feed !== "current" && feed !== "history") ||
      (cursor && (feed !== "history" || !/^(?:signals:\d{1,6}|okx:\d{1,32}|qwer:[A-Za-z0-9_+=.:/-]{1,300})$/.test(cursor) ||
        (cursor.startsWith("signals:") && profile.key !== "aoying-binance") ||
        (cursor.startsWith("okx:") && !profile.okxCode) || (cursor.startsWith("qwer:") && !profile.archiveKey)))) {
    return Response.json({ error: "Invalid request" }, { status: 400 });
  }
  const reading = await positionFeed(profile, feed, cursor);
  return Response.json(reading, {
    status: reading.state === "unavailable" ? 503 : 200,
    headers: { "Cache-Control": "no-store" },
  });
}
