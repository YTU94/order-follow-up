import { profiles } from "../../../lib/catalog";
import { changeFeed, positionFeed } from "../../../lib/upstream";
import { hasChanges } from "../../../lib/site";
import { telegramCursor } from "../../../lib/liuyuan-telegram";
import { isTraderArchiveCursor } from "../../../lib/trader-archive";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const profile = profiles.find(({ key }) => key === query.get("account"));
  const feed = query.get("feed");
  const cursor = query.get("cursor") || undefined;
  const invalid = () => Response.json({ error: "Invalid request" }, { status: 400 });
  if (!profile) return invalid();
  const fromArchive = cursor && profile.source !== "telegram" && isTraderArchiveCursor(cursor);
  if (cursor?.startsWith("db:") && !fromArchive) return invalid();
  if (feed === "changes") {
    const cursorFormat = profile.source === "telegram" ? telegramCursor :
      profile.key === "aoying-binance" ? /^(?:signals|snapshots):\d{1,5}$/ : /^[A-Za-z0-9_+=.:/-]{1,300}$/;
    if (!hasChanges(profile) || (cursor && !fromArchive && !cursorFormat.test(cursor))) return invalid();
    const reading = await changeFeed(profile, cursor);
    return Response.json(reading, { status: reading.snapshot ? 200 : 503, headers: { "Cache-Control": "no-store" } });
  }
  if (feed !== "current" && feed !== "history") return invalid();
  if (cursor) {
    const valid = profile.source === "telegram" ? telegramCursor.test(cursor) :
      (profile.key === "aoying-binance" && /^signals:\d{1,6}$/.test(cursor)) ||
      (profile.okxCode && /^okx:\d{1,32}$/.test(cursor)) ||
      (profile.archiveKey && /^qwer:[A-Za-z0-9_+=.:/-]{1,300}$/.test(cursor));
    if (feed !== "history" || (!valid && !fromArchive)) return invalid();
  }
  const reading = await positionFeed(profile, feed, cursor);
  return Response.json(reading, {
    status: reading.state === "unavailable" ? 503 : 200,
    headers: { "Cache-Control": "no-store" },
  });
}
