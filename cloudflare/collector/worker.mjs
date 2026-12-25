import { WorkerEntrypoint } from "cloudflare:workers";
import { channels, profiles, starChannel, xChannel } from "../../lib/catalog.ts";
import { db } from "../../lib/db.ts";
import { d1, statement as st } from "../../lib/d1.ts";
import { hasChanges, hasHistory } from "../../lib/site.ts";
import { traderProgress } from "../../lib/trader-archive.ts";
import { collectTrader } from "../../lib/trader-collector.ts";
import { archiveActivity, collectPositions, changeFeed, feedKeys, positionFeed, refreshBinancePublic, refreshXActivity } from "../../lib/upstream.ts";
import { readArchiveReport, recordArchive } from "../../lib/production-health.ts";
import { trimArchive } from "../../lib/archive.ts";
import { compareLegacyJob, jobs, recoverTraders, runJob, supplementOwned, validRole } from "./jobs.mjs";
import { scope } from "./runtime.mjs";
import { useDatabase } from "../database/runtime.mjs";

function enabled(env) {
  return env.COLLECTOR_MODE === "production" && !env.DATABASE_URL && !env.TELEGRAM_BOT_TOKEN &&
    (env.DATABASE_BACKEND === "d1" ? Boolean(env.D1_COLLECTOR) : validRole(env.CF_COLLECTOR_DATABASE_URL, "aoying_cf_collector") &&
      env.CF_COLLECTOR_DATABASE_URL === process.env.DATABASE_URL);
}

async function supplement(profile, slot) {
  const owns = () => supplementOwned(profile, slot);
  try {
    if (!await owns()) return;
    const { book, performance } = await refreshBinancePublic(profile, owns);
    if (book !== "fresh" || !performance) console.warn("Binance supplement delayed", profile.key);
  } catch {
    console.warn("Binance supplement failed", profile.key);
  }
}

export class Collector extends WorkerEntrypoint {
  async execute(job, slot) {
    if (!enabled(this.env)) throw Error("Invalid collector configuration");
    return useDatabase(this.env, () => scope.run(new Map(), () => runJob(d1() ? null : db(), job, slot, async () => {
      if (job === "preflight") {
        const okx = profiles.find(p => p.key === "aoying-okx");
        const [current, history, previous, telegram] = await Promise.all([
          collectPositions(okx, "current"), collectPositions(okx, "history"), traderProgress(okx),
          this.env.PRIVATE_API.checkTelegram().catch(() => "private_rpc_failed"),
        ]);
        if (telegram !== true) return telegram || "telegram_failed";
        if (!previous) return "missing_baseline";
        if (current.state !== "fresh") return "okx_current_failed";
        return history.state === "fresh" ? "fresh" : "okx_history_failed";
      }
      if (job === "x" || job === "btc7875") return (await refreshXActivity(job === "x" ? xChannel : starChannel)).state;
      if (job === "trader-recovery") return recoverTraders(this.env.TRADER_RECOVERY_SECRET);
      if (job === "telegram") return this.env.PRIVATE_API.poll(slot);
      if (job === "daily") {
        const day = new Date(slot * 60000).toISOString().slice(0, 10);
        const scheduled = jobs(slot * 60000).due.includes("daily");
        // A retry or first handover may repair today's report, never repeat the retention sweep.
        if (!scheduled && (await readArchiveReport(day))?.ok !== false) return "skipped";
        const rows = (await Promise.all([...profiles, ...channels].map(item =>
          this.ctx.exports.Collector.archive(item.key)))).flat();
        const report = await recordArchive(day, rows.map(r => r.key), rows);
        if (scheduled) {
          await trimArchive();
          const sqlite = d1();
          if (sqlite) await sqlite.query(st`DELETE FROM public_statements WHERE posted_at<strftime('%Y-%m-%dT%H:%M:%f000Z','now','-90 days')`);
          else await db()`DELETE FROM public_statements WHERE posted_at<now()-interval '90 days'`;
          await this.env.PRIVATE_API.cleanup(slot);
        }
        return report.ok ? "fresh" : "incomplete";
      }
      const profile = profiles.find(p => p.key === job);
      const previous = await traderProgress(profile);
      if (!previous) throw Error("No committed baseline");
      // Preserve the monitor and hold the lease until both reads finish, including on failure.
      const [primary] = await Promise.allSettled([collectTrader(profile, previous), supplement(profile, slot)]);
      if (primary.status === "rejected") throw primary.reason;
      const result = primary.value;
      if (!result.saved) return "conflict";
      if (hasHistory(profile) && result.history !== "fresh") return "history_delayed";
      return result.current;
    })));
  }

  async archive(key) {
    if (!enabled(this.env)) throw Error("Invalid collector configuration");
    return useDatabase(this.env,async()=>{
      const profile = profiles.find(p => p.key === key);
      const channel = channels.find(c => c.key === key);
      const rows = [];
      async function add(key, reading) {
        const value = await reading;
        rows.push({ key, state: value.state, snapshot: Boolean(value.snapshot) });
      }
      if (channel) await add(feedKeys.activity(channel), archiveActivity(channel));
      else {
        await add(feedKeys.position(profile, "current"), positionFeed(profile, "current"));
        if (hasHistory(profile)) await add(feedKeys.position(profile, "history"), positionFeed(profile, "history"));
        if (hasChanges(profile)) await add(feedKeys.change(profile), changeFeed(profile));
      }
      return rows;
    });
  }
}

export default {
  async scheduled({ scheduledTime, cron }, env, ctx) {
    if (cron !== "* * * * *" || !enabled(env)) throw Error("Invalid schedule or binding");
    const { slot, due, initial, retryDay } = jobs(scheduledTime);
    const tasks = await useDatabase(env,async () => {
      if (retryDay) {
        // An archive read failure must not block the minute's trader and polling jobs.
        const report = await readArchiveReport(retryDay).catch(() => console.warn("Daily retry check failed"));
        if (report?.ok === false) due.push("daily");
      }
      const sqlite = d1();
      return sqlite ? sqlite.query(st`SELECT job FROM cf_jobs WHERE owner='cloudflare' AND (
        job IN (SELECT value FROM json_each(${JSON.stringify(due)})) OR (slot=-1 AND job IN (SELECT value FROM json_each(${JSON.stringify(initial)})))
        OR (job='trader-recovery' AND EXISTS (SELECT 1 FROM cf_jobs WHERE owner='vercel' AND
          (job IN ('shuangfantian','sky') OR (job LIKE 'binance/%' AND substr(job,9) IN (SELECT job FROM cf_jobs WHERE owner='cloudflare'))))
          AND (slot=-1 OR NOT EXISTS (SELECT 1 FROM watch_feed WHERE feed_key='job/trader-archive-schedule'
            AND refresh_after>strftime('%Y-%m-%dT%H:%M:%f000Z','now','-15 seconds')))))`) :
        db()`SELECT job FROM cf_jobs WHERE owner='cloudflare' AND (job=ANY(${due}::text[]) OR (slot=-1 AND job=ANY(${initial}::text[])))`;
    });
    const results = await Promise.allSettled(tasks.map(({ job }) => ctx.exports.Collector.execute(job, slot)));
    if (env.BN_SHADOW_MODE === "compare") {
      ctx.waitUntil(compareLegacyJob(env, slot).catch(() => console.warn("Binance comparison failed")));
    }
    if (results.some(r => r.status === "rejected")) throw Error("Collection incomplete");
  },
};
