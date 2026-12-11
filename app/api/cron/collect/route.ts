import { channels, profiles } from "../../../../lib/catalog";
import { db } from "../../../../lib/db";
import { pollSubscribers } from "../../../../lib/telegram/poller";
import { scheduleNextTraderPoll, wakeLiuyuanPoll, wakePoll, wakeTraderPoll, wakeXPoll } from "../../../../lib/telegram/schedule";
import { collectLiuyuanEvents } from "../../../../lib/liuyuan-events";
import { collectTraderArchives } from "../../../../lib/trader-collector";
import { trimArchive } from "../../../../lib/archive";
import { recordArchive, recordPoll } from "../../../../lib/production-health";
import { hasChanges, hasHistory } from "../../../../lib/site";
import { archiveActivity, positionFeed, changeFeed, feedKeys, refreshXActivity } from "../../../../lib/upstream";

export const maxDuration = 60;

function authorized(request: Request) {
  return Boolean(process.env.CRON_SECRET) && request.headers.get("authorization") === "Bearer " + process.env.CRON_SECRET;
}

function seedXPoll() {
  return wakeXPoll().catch(() => console.warn("X activity polling could not be scheduled"));
}

function seedLiuyuanPoll() {
  return wakeLiuyuanPoll().catch(() => console.warn("Liuyuan event polling could not be scheduled"));
}

function seedTraderPoll() {
  return wakeTraderPoll().catch(() => console.warn("Trader archive polling could not be scheduled"));
}

export async function POST(request: Request) {
  if (!authorized(request)) return new Response(null, { status: 401 });
  const body = await request.json().catch(() => null);
  if (body?.seed === true) {
    await Promise.all([wakeXPoll(), wakePoll(), wakeLiuyuanPoll(), wakeTraderPoll()]);
    return Response.json({ queued: true }, { status: 202 });
  }
  if (typeof body?.batchId !== "string" || !body.batchId.length || body.batchId.length > 128) return new Response(null, { status: 400 });
  const startedAt = Date.now();
  const deployment = process.env.VERCEL_DEPLOYMENT_ID;
  if (body.pollLiuyuan === true) {
    await wakeLiuyuanPoll();
    const result = await collectLiuyuanEvents();
    console.info("Liuyuan event polling completed", result);
    return Response.json(result);
  }
  if (body.pollTraders === true) {
    const nextInSeconds = await scheduleNextTraderPoll();
    if (nextInSeconds === null) return Response.json({ skipped: true });
    const result = await collectTraderArchives();
    console.info("Trader archive polling completed", { nextInSeconds, accounts: result });
    return Response.json(result);
  }
  if (body.pollX === true) {
    await Promise.all([wakeXPoll(), seedLiuyuanPoll(), seedTraderPoll()]);
    const { state, snapshot } = await refreshXActivity();
    await recordPoll(deployment, "x", startedAt, { batchId: body.batchId, state });
    console.info("X activity polling completed", {
      state, sourceSyncedAt: snapshot?.updatedAt, latestPostId: snapshot?.items[0]?.id,
    });
    return Response.json({ state });
  }
  const [result] = await Promise.all([pollSubscribers(body.batchId), seedXPoll()]);
  await recordPoll(deployment, "telegram", startedAt, { batchId: body.batchId, state: result.active ? "active" : "idle" });
  console.info("Telegram polling completed", result);
  return Response.json(result);
}

export async function GET(request: Request) {
  if (!authorized(request)) return new Response(null, { status: 401 });
  const day = new Date().toISOString().slice(0, 10);
  try {
    await Promise.all([seedXPoll(), seedLiuyuanPoll(), seedTraderPoll()]);
    const feeds = [
      ...profiles.map(p => ({ key: feedKeys.position(p, "current"), reading: positionFeed(p, "current") })),
      ...profiles.filter(hasHistory).flatMap(p => {
        const reading = positionFeed(p, "history");
        const history = { key: feedKeys.position(p, "history"), reading };
        return p.key === "aoying-okx"
          ? [history, { key: feedKeys.change(p), reading: reading.then(() => changeFeed(p)) }]
          : [history];
      }),
      ...channels.map(c => ({ key: feedKeys.activity(c), reading: archiveActivity(c) })),
      ...profiles.filter(p => p.key !== "aoying-okx" && hasChanges(p)).map(p => ({ key: feedKeys.change(p), reading: changeFeed(p) })),
    ];
    const results = await Promise.allSettled(feeds.map(feed => feed.reading));
    await trimArchive();
    const sql = db();
    await sql.transaction([sql`DELETE FROM telegram_updates WHERE created_at < now()-interval '7 days'`,
      sql`DELETE FROM telegram_deliveries WHERE occurred_at < now()-interval '2 days'`]);
    const summary = await recordArchive(day, feeds.map(feed => feed.key),
      results.map(result => result.status === "fulfilled" ? result.value : undefined));
    if (process.env.TELEGRAM_BOT_TOKEN) {
      await wakePoll().catch(() => console.warn("Telegram polling could not be scheduled"));
    }
    if (summary.ok) console.info("Daily archive completed", summary);
    else console.error("Daily archive incomplete", summary);
    return Response.json(summary, { status: summary.ok ? 200 : 503 });
  } catch (error) {
    console.error("Daily archive failed", { day, error: error instanceof Error ? error.name : "unknown" });
    return Response.json({ day, ok: false }, { status: 503 });
  }
}
