import { channels, profiles } from "../../../../lib/catalog.ts";
import { db } from "../../../../lib/db.ts";
import { pollSubscribers } from "../../../../lib/telegram/poller.ts";
import { configureTelegramInline, TelegramInlineSetupError } from "../../../../lib/telegram/configure-inline.ts";
import { scheduleNextTraderPoll, wakePoll, wakeTraderPoll, wakeXPoll } from "../../../../lib/telegram/schedule.ts";
import { collectLiuyuanEvents } from "../../../../lib/liuyuan-events.ts";
import { createLiuyuanReader } from "../../../../lib/liuyuan-telegram.ts";
import { collectTraderArchives } from "../../../../lib/trader-collector.ts";
import { trimArchive } from "../../../../lib/archive.ts";
import { recordArchive, recordPoll } from "../../../../lib/production-health.ts";
import { hasChanges, hasHistory } from "../../../../lib/site.ts";
import { archiveActivity, positionFeed, changeFeed, feedKeys, liuyuanCurrentFeed, refreshXActivity } from "../../../../lib/upstream.ts";

export const maxDuration = 60;

function authorized(request: Request) {
  return Boolean(process.env.CRON_SECRET) && request.headers.get("authorization") === "Bearer " + process.env.CRON_SECRET;
}

function seedXPoll() {
  return wakeXPoll().catch(() => console.warn("X activity polling could not be scheduled"));
}

function seedTraderPoll() {
  return wakeTraderPoll().catch(() => console.warn("Trader archive polling could not be scheduled"));
}

async function pollXActivity(deployment: string | undefined, startedAt: number, batchId: string) {
  const { state, snapshot } = await refreshXActivity();
  await recordPoll(deployment, "x", startedAt, { batchId, state });
  console.info("X activity polling completed", {
    state, sourceSyncedAt: snapshot?.updatedAt, latestPostId: snapshot?.items[0]?.id,
  });
  return state;
}

export async function POST(request: Request) {
  if (!authorized(request)) return new Response(null, { status: 401 });
  const body = await request.json().catch(() => null);
  if (body?.seed === true) {
    await Promise.all([wakeXPoll(), wakePoll(), wakeTraderPoll()]);
    return Response.json({ queued: true }, { status: 202 });
  }
  if (typeof body?.batchId !== "string" || !body.batchId.length || body.batchId.length > 128) return new Response(null, { status: 400 });
  const startedAt = Date.now();
  const deployment = process.env.VERCEL_DEPLOYMENT_ID;
  if (body.pollLiuyuan === true) {
    // Forward already queued Liuyuan ticks into the shared loop during rollout.
    await wakeXPoll();
    return Response.json({ queued: true }, { status: 202 });
  }
  if (body.pollTraders === true) {
    const nextInSeconds = await scheduleNextTraderPoll();
    if (nextInSeconds === null) return Response.json({ skipped: true });
    const result = await collectTraderArchives();
    console.info("Trader archive polling completed", { nextInSeconds, accounts: result });
    return Response.json(result);
  }
  if (body.pollX === true) {
    await Promise.all([wakeXPoll(), seedTraderPoll()]);
    const readLiuyuanPage = createLiuyuanReader();
    const [x, liuyuan, snapshot] = await Promise.allSettled([
      pollXActivity(deployment, startedAt, body.batchId), collectLiuyuanEvents(readLiuyuanPage), liuyuanCurrentFeed(readLiuyuanPage),
    ]);
    if (liuyuan.status === "fulfilled") console.info("Liuyuan event polling completed", liuyuan.value);
    if (snapshot.status === "fulfilled") console.info("Liuyuan snapshot polling completed", {
      state: snapshot.value.state, latestPostId: snapshot.value.snapshot?.telegramPostId,
    });
    if (x.status === "rejected") throw x.reason;
    if (liuyuan.status === "rejected") throw liuyuan.reason;
    if (snapshot.status === "rejected") throw snapshot.reason;
    return Response.json({ state: x.value });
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
    await Promise.all([
      seedXPoll(), seedTraderPoll(),
      configureTelegramInline().catch(error => console.warn("Telegram inline setup could not be completed",
        error instanceof TelegramInlineSetupError ? error.message : "environment or database unavailable")),
    ]);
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
    await db()`DELETE FROM public_statements WHERE posted_at < now()-interval '90 days'`.catch(()=>console.warn("Statement cleanup unavailable"));
    await db()`WITH expired AS (DELETE FROM product_events WHERE occurred_at < now()-interval '90 days')
      DELETE FROM product_visitors WHERE last_day < (now() AT TIME ZONE 'Asia/Shanghai')::date - 90`
      .catch(() => console.warn("Usage cleanup unavailable"));
    const sql = db();
    await sql.transaction([sql`DELETE FROM telegram_updates WHERE created_at < now()-interval '7 days'`,
      sql`DELETE FROM telegram_deliveries WHERE occurred_at < now()-interval '2 days'`,
      sql`DELETE FROM notification_deliveries WHERE occurred_at < now()-interval '2 days'`,
      sql`DELETE FROM notification_logins WHERE expires_at < now()`,
      sql`DELETE FROM follow_exit_deliveries WHERE occurred_at < now()-interval '2 days'`,
      sql`DELETE FROM tg_bind_tokens WHERE expires_at < now()`]);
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
