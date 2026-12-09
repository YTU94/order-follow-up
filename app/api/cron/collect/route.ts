import { channels, profiles } from "../../../../lib/catalog";
import { db } from "../../../../lib/db";
import { pollSubscribers } from "../../../../lib/telegram/poller";
import { wakePoll, wakeXPoll } from "../../../../lib/telegram/schedule";
import { trimArchive } from "../../../../lib/archive";
import { hasHistory } from "../../../../lib/site";
import { archiveActivity, positionFeed, changeFeed, refreshXActivity } from "../../../../lib/upstream";

export const maxDuration = 60;

function authorized(request: Request) {
  return Boolean(process.env.CRON_SECRET) && request.headers.get("authorization") === "Bearer " + process.env.CRON_SECRET;
}

function seedXPoll() {
  return wakeXPoll().catch(() => console.warn("X activity polling could not be scheduled"));
}

export async function POST(request: Request) {
  if (!authorized(request)) return new Response(null, { status: 401 });
  const body = await request.json().catch(() => null);
  if (!body || typeof body.batchId !== "string" || body.batchId.length > 128) return new Response(null, { status: 400 });
  if (body.pollX === true) {
    await wakeXPoll();
    const { state, snapshot } = await refreshXActivity();
    console.info("X activity polling completed", {
      state, sourceSyncedAt: snapshot?.updatedAt, latestPostId: snapshot?.items[0]?.id,
    });
    return Response.json({ state });
  }
  const [result] = await Promise.all([pollSubscribers(body.batchId), seedXPoll()]);
  if (result.active) await wakePoll();
  console.info("Telegram polling completed", result);
  return Response.json(result);
}

export async function GET(request: Request) {
  if (!authorized(request)) return new Response(null, { status: 401 });
  await seedXPoll();
  const reads = [
    ...profiles.map(p => positionFeed(p, "current")),
    ...profiles.filter(hasHistory).map(p => positionFeed(p, "history")),
    ...channels.map(archiveActivity),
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
