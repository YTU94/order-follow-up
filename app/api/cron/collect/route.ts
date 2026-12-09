import { channels, profiles } from "../../../../lib/catalog";
import { db } from "../../../../lib/db";
import { pollSubscribers } from "../../../../lib/telegram/poller";
import { wakePoll } from "../../../../lib/telegram/schedule";
import { trimArchive } from "../../../../lib/archive";
import { hasHistory } from "../../../../lib/site";
import { activityFeed, positionFeed, changeFeed } from "../../../../lib/upstream";

export const maxDuration = 60;

function authorized(request: Request) {
  return Boolean(process.env.CRON_SECRET) && request.headers.get("authorization") === "Bearer " + process.env.CRON_SECRET;
}

export async function POST(request: Request) {
  if (!authorized(request)) return new Response(null, { status: 401 });
  const body = await request.json().catch(() => null);
  if (!body || typeof body.batchId !== "string" || body.batchId.length > 128) return new Response(null, { status: 400 });
  const result = await pollSubscribers(body.batchId);
  if (result.active) await wakePoll();
  console.info("Telegram polling completed", result);
  return Response.json(result);
}

export async function GET(request: Request) {
  if (!authorized(request)) return new Response(null, { status: 401 });
  const reads = [
    ...profiles.map(p => positionFeed(p, "current")),
    ...profiles.filter(hasHistory).map(p => positionFeed(p, "history")),
    ...channels.map(c => activityFeed(c, 0)),
    ...profiles.filter(p => p.key.startsWith("aoying-")).map(p => changeFeed(p)),
  ];
  const results = await Promise.all(reads);
  await trimArchive();
  const sql = db();
  await sql.transaction([sql`DELETE FROM telegram_updates WHERE created_at < now()-interval '7 days'`,
    sql`DELETE FROM telegram_deliveries WHERE occurred_at < now()-interval '2 days'`]);
  if (process.env.TELEGRAM_BOT_TOKEN) await wakePoll();
  const unavailable = results.filter(r => r.state === "unavailable").length;
  return Response.json({ feeds: results.length, unavailable }, { status: unavailable === results.length ? 503 : 200 });
}
