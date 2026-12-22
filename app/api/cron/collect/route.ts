import { channels, profiles } from "../../../../lib/catalog.ts";
import { delegatedJobs } from "../../../../lib/job-owner.ts";
import { db } from "../../../../lib/db.ts";
import { d1, statement as st } from "../../../../lib/d1.ts";
import { pollSubscribers } from "../../../../lib/telegram/poller.ts";
import { configureTelegramBot, TelegramInlineSetupError } from "../../../../lib/telegram/configure-inline.ts";
import { scheduleNextTraderPoll, wakePoll, wakeTraderPoll, wakeXPoll } from "../../../../lib/telegram/schedule.ts";
import { collectTraderArchives } from "../../../../lib/trader-collector.ts";
import { trimArchive } from "../../../../lib/archive.ts";
import { recordArchive, recordPoll } from "../../../../lib/production-health.ts";
import { hasChanges, hasHistory } from "../../../../lib/site.ts";
import { archiveActivity, positionFeed, changeFeed, feedKeys, refreshBinancePublic, refreshXActivity } from "../../../../lib/upstream.ts";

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

let botSetup: Promise<void> | undefined;
function verifyTelegramBot() {
  return botSetup ??= configureTelegramBot().then(configured => {
    if (!configured) botSetup = undefined;
  }).catch(error => {
    botSetup = undefined;
    console.warn("Telegram bot setup could not be completed",
      error instanceof TelegramInlineSetupError ? error.message : "environment or database unavailable");
  });
}

async function pollXActivity(deployment: string | undefined, startedAt: number, batchId: string) {
  const { state, snapshot } = await refreshXActivity();
  await recordPoll(deployment, "x", startedAt, { batchId, state });
  console.info("X activity polling completed", {
    state, sourceSyncedAt: snapshot?.updatedAt, latestPostId: snapshot?.items[0]?.id,
  });
  return state;
}

async function remainingTraders() {
  const sqlite = d1();
  const jobs = await (sqlite ? sqlite.query(st`SELECT job FROM cf_jobs WHERE owner='vercel' AND
    (job NOT LIKE 'binance/%' OR substr(job,9) IN (SELECT job FROM cf_jobs WHERE owner='cloudflare'))`) :
    db()`SELECT job FROM cf_jobs WHERE owner='vercel'`);
  const owned = new Set(jobs.map(row => row.job));
  const accounts = profiles.filter(p => owned.has(p.key));
  const direct = profiles.filter(p => p.platform === "币安" && !owned.has(p.key) && owned.has("binance/" + p.key));
  return { accounts, direct };
}

export async function POST(request: Request) {
  if (!authorized(request)) return new Response(null, { status: 401 });
  const body = await request.json().catch(() => null);
  if (body?.seed === true) {
    const { accounts, direct } = await remainingTraders();
    await Promise.all([wakeXPoll(), wakePoll(), accounts.length || direct.length ? wakeTraderPoll() : null]);
    return Response.json({ queued: true }, { status: 202 });
  }
  if (typeof body?.batchId !== "string" || !body.batchId.length || body.batchId.length > 128) return new Response(null, { status: 400 });
  const startedAt = Date.now();
  const deployment = process.env.VERCEL_DEPLOYMENT_ID;
  if (body.pollTraders === true) {
    const { accounts, direct } = await remainingTraders();
    if (!accounts.length && !direct.length) return Response.json({ skipped: true });
    const nextInSeconds = await scheduleNextTraderPoll();
    if (nextInSeconds === null) return Response.json({ skipped: true });
    const [result, sources] = await Promise.all([
      accounts.length ? collectTraderArchives(accounts) : {},
      Promise.all(direct.map(async p => [p.key, await refreshBinancePublic(p)])),
    ]);
    if (sources.length) console.info("Binance public feeds", Object.fromEntries(sources));
    console.info("Trader archive polling completed", { nextInSeconds, accounts: result });
    return Response.json(result);
  }
  const delegated = await delegatedJobs();
  if (body.pollX === true) {
    if (delegated.has("x")) return Response.json({ skipped: true });
    await Promise.all([wakeXPoll(), seedTraderPoll()]);
    const [state] = await Promise.all([pollXActivity(deployment, startedAt, body.batchId), verifyTelegramBot()]);
    return Response.json({ state });
  }
  if (delegated.has("telegram")) return Response.json({ skipped: true });
  const [result] = await Promise.all([pollSubscribers(body.batchId), seedXPoll()]);
  await recordPoll(deployment, "telegram", startedAt, { batchId: body.batchId, state: result.active ? "active" : "idle" });
  console.info("Telegram polling completed", result);
  return Response.json(result);
}

export async function GET(request: Request) {
  if (new URL(request.url).searchParams.get("recover") === "traders") {
    const key = process.env.TRADER_RECOVERY_SECRET;
    if (process.env.VERCEL_ENV !== "production" || !key || key.length < 32 ||
        request.headers.get("authorization") !== "Bearer " + key) return new Response(null,{status:401});
    const { accounts, direct } = await remainingTraders();
    return Response.json({ queued: accounts.length || direct.length ? await wakeTraderPoll() : false },
      { headers: { "Cache-Control":"no-store" } });
  }
  if (!authorized(request)) return new Response(null, { status: 401 });
  if ((await delegatedJobs()).has("daily")) {
    // Once daily and X move away, only this authenticated cron can recover a broken trader queue.
    const { accounts, direct } = await remainingTraders();
    if (accounts.length || direct.length) await wakeTraderPoll();
    return Response.json({ skipped: true });
  }
  const day = new Date().toISOString().slice(0, 10);
  try {
    await Promise.all([
      seedXPoll(), seedTraderPoll(), verifyTelegramBot(),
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
