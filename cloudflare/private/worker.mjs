import { logFailure } from "../../lib/log-failure.ts";
import { adminHealth } from "../../lib/admin/health.ts";
import { testText } from "../../lib/admin/api.ts";
import { sendChannelMessage, validChannelId } from "../../lib/telegram/channel-message.ts";
import { analyticsContext } from "../../lib/analytics/server.ts";
import { siteUrl } from "../../lib/site-config.ts";
import { WorkerEntrypoint } from "cloudflare:workers";
import * as analytics from "../../app/api/analytics/route.ts";
import * as login from "../../app/api/notifications/login/route.ts";
import * as notifications from "../../app/api/notifications/route.ts";
import * as account from "../../app/api/follow-account/route.ts";
import * as follows from "../../app/api/simulated-follows/route.ts";
import * as counts from "../../app/api/simulated-follows/counts/route.ts";
import * as positions from "../../app/api/position-follows/route.ts";
import * as requests from "../../app/api/trader-requests/route.ts";
import * as webhook from "../../app/api/telegram/webhook/route.ts";
import { db } from "../../lib/db.ts";
import { profiles } from "../../lib/catalog.ts";
import { d1, d1Client, d1Json, d1Timestamp, statement as st } from "../../lib/d1.ts";
import { archiveReader } from "../../lib/d1-public.ts";
import { archiveRetentionMs, readTraderArchiveProgress } from "../../lib/trader-archive.ts";
import { telegramSetupApi } from "../../lib/telegram/configure-inline.ts";
import { notificationKey } from "../../lib/notifications/credentials.ts";
import { deliverWebhooks, webhookBatchSize } from "../../lib/notifications/delivery.ts";
import { deliverAlerts, deliverFollowExits } from "../../lib/telegram/notifier.ts";
import { channelSettings, channelTick } from "../../lib/telegram/channel.ts";
import { observe, pollSubscribers } from "../../lib/telegram/poller.ts";
import { readArchiveReport } from "../../lib/production-health.ts";
import { validRole } from "../collector/jobs.mjs";
import { useDatabase, writesEnabled } from "../database/runtime.mjs";
import { collectorDatabase } from "../database/gateway.mjs";

const routes = new Map([
  ["/api/health", { GET: request => health(new URL(request.url)) }],
  ["/api/analytics", analytics], ["/api/notifications/login", login], ["/api/notifications", notifications],
  ["/api/follow-account", account], ["/api/simulated-follows", follows], ["/api/simulated-follows/counts", counts],
  ["/api/position-follows", positions], ["/api/trader-requests", requests], ["/api/telegram/webhook", webhook],
]);

const reject = status => new Response(null, { status, headers: { "Cache-Control": "private, no-store" } });

function ready(env) {
  return env.PRIVATE_MODE === "production" && !env.DATABASE_URL && notificationKey() &&
    env.CRON_SECRET && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_WEBHOOK_SECRET &&
    (env.DATABASE_BACKEND === "d1" ? Boolean(env.D1_DB) : env.CF_PRIVATE_DATABASE_URL === process.env.DATABASE_URL &&
      validRole(env.CF_PRIVATE_DATABASE_URL, "aoying_cf_private"));
}

async function health(url) {
  const check = url.searchParams.get("check");
  if (check === "archive") {
    const day = new Date().toISOString().slice(0, 10);
    const report = await readArchiveReport(day);
    if (!report?.ok) console.warn({ event: "archive_unhealthy", path: "/api/health", error: report ? "incomplete" : "missing" });
    return Response.json(report ?? { day, ok: false }, { status: report?.ok ? 200 : 503 });
  }
  if (check !== "polls") return Response.json({ ok:false }, { status:400 });
  const sqlite = d1();
  const rows = sqlite ? await sqlite.query(st`SELECT job,state,prior_state,
    packet->'$.poll' AS poll, packet->>'$.snapshot.updatedAt' AS updated,
    packet->>'$.snapshot.items[0].postedAt' AS posted,
    (SELECT first_seen_at FROM public_statements WHERE channel=job AND post_id=(packet->>'$.snapshot.items[0].id')) AS seen,
    finished_at>strftime('%Y-%m-%dT%H:%M:%f000Z','now','-160 seconds') AND
      unixepoch(finished_at,'subsec')-unixepoch(prior_at,'subsec') BETWEEN 70 AND 165 AS consecutive
      FROM cf_jobs LEFT JOIN watch_feed ON feed_key='activity/'||job
      WHERE owner='cloudflare' AND job IN ('x','btc7875','telegram')`) :
    await db()`SELECT job,state,prior_state,finished_at>now()-interval '160 seconds'
    AND finished_at-prior_at BETWEEN interval '70 seconds' AND interval '165 seconds' AS consecutive
    FROM cf_jobs WHERE owner='cloudflare' AND job IN ('x','telegram')`;
  const sources = {};
  if (sqlite) for (const row of rows) {
    if (row.job === "telegram") continue;
    const poll = JSON.parse(row.poll ?? "{}");
    const firstSeenAt = row.seen ?? poll.firstSeenAt;
    sources[row.job] = { checkedAt: poll.checkedAt, lastSuccessAt: row.updated, failures: poll.failures,
      source: poll.source, postedAt: row.posted, firstSeenAt,
      delayMs: firstSeenAt && row.posted ? Date.parse(firstSeenAt) - row.posted : null };
  }
  const infrastructureOk = rows.length === (sqlite ? 3 : 2) && rows.every(row => {
    const valid = row.job === "telegram" ? ["active", "idle"] : ["fresh", "stale", "unavailable"];
    return row.consecutive && valid.includes(row.state) && valid.includes(row.prior_state);
  });
  const degraded = rows.filter(r => r.job !== "telegram" && r.state !== "fresh").map(r => r.job);
  const now = Date.now();
  const ok = infrastructureOk && degraded.every(job => {
    const age = now - Date.parse(sources[job]?.lastSuccessAt);
    return rows.find(row => row.job === job).state === "stale" && age >= -60000 && age < 30 * 60000;
  });
  if (!ok || degraded.length) console.warn({ event: "poll_health", path: "/api/health", infrastructureOk, degraded,
    error: !infrastructureOk ? "scheduler" : ok ? "source_backoff" : "source_overdue" });
  return Response.json({ ok, infrastructureOk, degraded, sources, ...Object.fromEntries(rows.map(r=>[r.job,r.state])) }, { status: ok ? 200 : 503 });
}

export class ArchiveReader extends WorkerEntrypoint {
  query(query) { return archiveReader(d1Client(this.env.D1_DB)).query(query); }
  batch(queries) { return archiveReader(d1Client(this.env.D1_DB)).batch(queries); }
}

export class CollectorStore extends WorkerEntrypoint {
  query(query) { return collectorDatabase(this.env.D1_DB).query(query); }
  batch(queries) { return collectorDatabase(this.env.D1_DB).batch(queries); }
}

// Each transport gets its own subrequest budget. Pending work remains in the transactional outbox.
export class Sender extends WorkerEntrypoint {
  async deliver(kind) {
    if (!ready(this.env)) throw Error("Invalid sender configuration");
    return useDatabase(this.env,()=>{
      if (kind === "telegram") return deliverAlerts();
      if (kind === "webhook") return deliverWebhooks();
      if (kind === "exit") return deliverFollowExits();
      throw Error("Unknown transport");
    });
  }
}

async function dispatch(sender, telegram, webhooks, exits) {
  let sent = 0;
  const deadline = Date.now() + 24000;
  for (let i = 0; i < 6; i++) {
    const results = await Promise.allSettled([
      telegram ? sender.deliver("telegram") : null, webhooks ? sender.deliver("webhook") : null,
      exits ? sender.deliver("exit") : null,
    ]);
    const [alerts, hooks, follows] = results.map(result => result.status === "fulfilled" ? result.value : null);
    sent += (alerts?.sent ?? 0) + (follows?.sent ?? 0) + (hooks?.sent ?? 0);
    if (results.some(result => result.status === "rejected")) throw Error("Position delivery incomplete");
    telegram = !!alerts?.drain;
    webhooks = hooks?.claimed === webhookBatchSize;
    exits = follows?.claimed === 12;
    if ((!telegram && !webhooks && !exits) || Date.now() >= deadline) break;
    await scheduler.wait(1000);
  }
  return { sent };
}

async function flushDiffs(env, sender) {
  const sql = d1();
  const rows = await sql.query(st`SELECT feed_key,packet,collected_at FROM watch_feed WHERE feed_key GLOB 'job/position-diff/*'
    AND EXISTS (SELECT 1 FROM cf_jobs WHERE job='telegram' AND owner='cloudflare')
    AND EXISTS (SELECT 1 FROM d1_cutover WHERE id=1 AND accepting_writes=1)
    ORDER BY collected_at LIMIT 20`);
  if (!rows.length) return;
  const diffs = rows.map(row => ({ ...d1Json(row.packet), detectedAt: row.collected_at }));
  const [channel, subscribers] = await Promise.allSettled([
    (async () => {
      const settings = channelSettings(env);
      if (!settings) return true;
      return channelTick(settings, Date.now(), Date.now(), diffs);
    })(),
    (async () => {
      let exits = false;
      for (const diff of diffs) {
        const profile = profiles.find(p => p.key === diff.account);
        if (profile) exits = await observe(profile,true,true,diff) || exits;
      }
      return dispatch(sender,true,true,exits);
    })(),
  ]);
  if (channel.status === "rejected" || subscribers.status === "rejected") throw Error("Position dispatch incomplete");
  if (channel.value !== false) await sql.query(st`DELETE FROM watch_feed WHERE feed_key GLOB 'job/position-diff/*'
    AND feed_key IN (SELECT value FROM json_each(${JSON.stringify(rows.map(row => row.feed_key))}))`);
}

async function trimHistory(sqlite, slot) {
  const limit = 250;
  const cutoff = Date.now() - archiveRetentionMs;
  const before = d1Timestamp(new Date(cutoff).toISOString());
  const lease = st`SELECT job FROM cf_jobs WHERE job='daily' AND owner='cloudflare' AND slot=${slot}
    AND leased_until>strftime('%Y-%m-%dT%H:%M:%f000Z') AND (SELECT accepting_writes FROM d1_cutover WHERE id=1)=1`;
  let pending = [
    st`DELETE FROM position_snapshots WHERE rowid IN (
      SELECT s.rowid FROM position_snapshots s WHERE observed_at<${before}
        AND EXISTS (SELECT 1 FROM position_snapshots newer WHERE newer.account_key=s.account_key
          AND newer.source=s.source AND newer.observed_at>s.observed_at)
      ORDER BY observed_at LIMIT ${limit})`,
    st`DELETE FROM position_events WHERE archive_id IN (
      SELECT e.archive_id FROM position_events e WHERE event_at<${before}
        AND (kind<>'open' OR NOT EXISTS (
          SELECT 1 FROM watch_feed f, json_each(f.packet,'$.current.snapshot.positions') p
          WHERE f.feed_key='job/trader-position-archive/'||e.account_key
            AND p.value->>'instrument'=e.event->>'$.change.instrument' AND p.value->>'side'=e.event->>'$.change.side'
            AND p.value->>'openedAt'<=round(unixepoch(e.event_at,'subsec')*1000)))
      ORDER BY event_at LIMIT ${limit})`,
    st`DELETE FROM consensus_signals WHERE id IN (
      SELECT id FROM consensus_signals WHERE status<>'tracking' AND ended_at<${cutoff}
      ORDER BY ended_at LIMIT ${limit})`,
  ];
  // Each batch commits independently. Leave any backlog for the next daily lease.
  for (let i = 0; i < 64 && pending.length; i++) {
    if (!(await sqlite.query(lease)).length) throw Error("Archive lease expired or writes disabled");
    const results = await sqlite.batch(pending);
    pending = pending.filter((_, index) => results[index].meta.changes === limit);
  }
}

export default class PrivateApi extends WorkerEntrypoint {
  async scheduled(controller) {
    try {
      const settings = channelSettings(this.env);
      if (!settings || this.env.DATABASE_BACKEND !== "d1" || !ready(this.env)) return;
      await useDatabase(this.env, () => channelTick(settings, controller.scheduledTime));
    } catch (error) {
      logFailure("tg_channel_tick_failed", "scheduled", error);
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    // The original Workers hostname is also used by the Pages service binding.
    if (url.origin !== siteUrl && url.origin !== "https://aoying-position-watch.yuanjiankang94.workers.dev")
      return reject(403);
    if (!ready(this.env)) {
      logFailure("private_config_failed", routes.has(url.pathname) ? url.pathname : "/api");
      return reject(503);
    }
    const route = routes.get(url.pathname);
    const method = request.method === "HEAD" ? "GET" : request.method;
    if (method === "POST" && route !== webhook && request.headers.get("origin") !== url.origin)
      return reject(403);
    try {
      if (!route || !["GET","POST"].includes(method) || !route[method]) return reject(405);
      if (this.env.DATABASE_BACKEND === "d1" && method === "POST" && !await writesEnabled(this.env)) {
        logFailure("private_writes_disabled", url.pathname);
        return reject(503);
      }
      const result = await analyticsContext.run(this.ctx, () => useDatabase(this.env,()=>route[method](request)));
      if (result.status >= 500 && route !== notifications && url.pathname !== "/api/health") {
        console.error({ event: "private_route_failed", path: url.pathname, error: "HTTP " + result.status });
      }
      const response = new Response(request.method === "HEAD" ? null : result.body, result);
      response.headers.set("X-Aoying-Source","cloudflare");
      response.headers.set("Cache-Control","private, no-store");
      response.headers.delete("CDN-Cache-Control");
      return response;
    } catch (error) {
      logFailure("private_request_failed", url.pathname, error);
      return reject(503);
    }
  }

  async adminHealth(force) {
    if (this.env.DATABASE_BACKEND !== "d1" || !this.env.D1_DB) throw Error("D1 unavailable");
    return adminHealth(d1Client(this.env.D1_DB), this.env, force);
  }

  async retryAccount(key) {
    if (this.env.DATABASE_BACKEND !== "d1") throw Error("D1 unavailable");
    return this.env.ADMIN_COLLECTOR.retryAccount(key);
  }

  async testChannel() {
    const id = this.env.TG_TEST_CHANNEL_ID?.trim(), production = this.env.TG_CHANNEL_ID?.trim();
    if (!id || !validChannelId(id) || !production || !validChannelId(production) ||
        id.toLowerCase() === production.toLowerCase() || !this.env.TELEGRAM_BOT_TOKEN ||
        this.env.DATABASE_BACKEND !== "d1" || !await writesEnabled(this.env)) return false;
    const result = await sendChannelMessage(this.env.TELEGRAM_BOT_TOKEN, id, { text: testText }, production);
    return result.ok === true;
  }

  async checkTelegram() {
    if (!ready(this.env)) return "private_config_failed";
    return useDatabase(this.env,async()=>{
      const sqlite = d1();
      const [bot, progress, jobs] = await Promise.all([
        telegramSetupApi(this.env.TELEGRAM_BOT_TOKEN, "getMe").catch(error => {
          const status = /\(HTTP (\d{3})\)$/.exec(error.message)?.[1];
          return status ? "telegram_http_" + status : "telegram_network_failed";
        }),
        readTraderArchiveProgress(),
        sqlite ? sqlite.query(st`SELECT count(*) AS n FROM cf_jobs WHERE job IN ('telegram','daily')`) :
          db()`SELECT count(*)::int AS n FROM cf_jobs WHERE job IN ('telegram','daily')`,
      ]).catch(error => { logFailure("private_read_failed", "checkTelegram", error); return []; });
      if (!progress || jobs?.[0]?.n !== 2) return "private_read_failed";
      if (![...progress.values()].every(item => item?.current)) return "missing_snapshot";
      if (typeof bot === "string") return bot;
      return bot.username === this.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME && bot.supports_inline_queries === true;
    });
  }

  async positions(account) {
    if (!ready(this.env) || this.env.DATABASE_BACKEND !== "d1" || !profiles.some(p => p.key === account)) {
      throw Error("Invalid position dispatch");
    }
    return useDatabase(this.env, () => flushDiffs(this.env, this.ctx.exports.Sender));
  }

  async poll(slot) {
    if (!ready(this.env)) throw Error("Private service not ready");
    return useDatabase(this.env,async()=>{
      const sqlite = d1();
      const [lease] = await (sqlite ? sqlite.query(st`SELECT job FROM cf_jobs WHERE job='telegram' AND owner='cloudflare'
        AND slot=${slot} AND leased_until>strftime('%Y-%m-%dT%H:%M:%f000Z')`) : db()`SELECT job FROM cf_jobs WHERE job='telegram' AND owner='cloudflare'
        AND slot=${slot} AND leased_until>now()`);
      if (!lease) throw Error("Subscription lease expired");
      const sender = this.ctx.exports.Sender;
      if (sqlite) await flushDiffs(this.env,sender).catch(error => logFailure("position_dispatch_deferred", "poll", error));
      const result = await pollSubscribers((...channels) => dispatch(sender,...channels));
      return result.active ? "active" : "idle";
    });
  }

  async cleanup(slot) {
    if (!ready(this.env)) throw Error("Private service not ready");
    return useDatabase(this.env,async()=>{
      const sqlite = d1();
      if (sqlite) {
        const [lease] = await sqlite.query(st`SELECT job FROM cf_jobs WHERE job='daily' AND owner='cloudflare'
          AND slot=${slot} AND leased_until>strftime('%Y-%m-%dT%H:%M:%f000Z')`);
        if (!lease || !await writesEnabled(this.env)) throw Error("Archive lease expired or writes disabled");
        await sqlite.batch([
          st`DELETE FROM product_events WHERE occurred_at<strftime('%Y-%m-%dT%H:%M:%f000Z','now','-90 days')`,
          st`DELETE FROM product_visitors WHERE last_day<date('now','+8 hours','-90 days')`,
          st`DELETE FROM telegram_updates WHERE created_at<strftime('%Y-%m-%dT%H:%M:%f000Z','now','-7 days')`,
          st`DELETE FROM telegram_deliveries WHERE occurred_at<strftime('%Y-%m-%dT%H:%M:%f000Z','now','-2 days') AND (finished OR due_at<>'infinity')`,
          st`DELETE FROM notification_deliveries WHERE occurred_at<strftime('%Y-%m-%dT%H:%M:%f000Z','now','-2 days') AND (finished OR due_at<>'infinity')`,
          st`DELETE FROM telegram_observations WHERE
            (source='rate' AND observed_at<strftime('%Y-%m-%dT%H:%M:%f000Z','now','-1 day'))
            OR (source='notification' AND account NOT IN (
              SELECT 'bot/'||id FROM trader_subscriptions UNION ALL SELECT 'hook/'||id||'/'||revision FROM notification_channels))`,
          st`DELETE FROM notification_logins WHERE expires_at<strftime('%Y-%m-%dT%H:%M:%f000Z')`,
          st`DELETE FROM follow_exit_deliveries WHERE occurred_at<strftime('%Y-%m-%dT%H:%M:%f000Z','now','-2 days') AND status<>'unknown'`,
          st`DELETE FROM tg_bind_tokens WHERE expires_at<strftime('%Y-%m-%dT%H:%M:%f000Z')`,
        ]);
        await trimHistory(sqlite, slot);
        return;
      }
      const sql = db();
      const [lease] = await sql`SELECT job FROM cf_jobs WHERE job='daily' AND owner='cloudflare'
        AND slot=${slot} AND leased_until>now()`;
      if (!lease) throw Error("Archive lease expired");
      await sql.transaction([
        sql`DELETE FROM product_events WHERE occurred_at < now()-interval '90 days'`,
        sql`DELETE FROM product_visitors WHERE last_day < (now() AT TIME ZONE 'Asia/Shanghai')::date - 90`,
        sql`DELETE FROM telegram_updates WHERE created_at < now()-interval '7 days'`,
        sql`DELETE FROM telegram_deliveries WHERE occurred_at < now()-interval '2 days' AND (finished OR due_at<>'infinity')`,
        sql`DELETE FROM notification_deliveries WHERE occurred_at < now()-interval '2 days' AND (finished OR due_at<>'infinity')`,
        sql`DELETE FROM notification_logins WHERE expires_at < now()`,
        sql`DELETE FROM follow_exit_deliveries WHERE occurred_at < now()-interval '2 days' AND status<>'unknown'`,
        sql`DELETE FROM tg_bind_tokens WHERE expires_at < now()`,
      ]);
    });
  }
}
