import { WorkerEntrypoint } from "cloudflare:workers";
import { channels, profiles } from "../../lib/catalog.ts";
import { db } from "../../lib/db.ts";
import { hasChanges, hasHistory } from "../../lib/site.ts";
import { traderProgress } from "../../lib/trader-archive.ts";
import { collectTrader } from "../../lib/trader-collector.ts";
import { archiveActivity, collectPositions, changeFeed, feedKeys, positionFeed, refreshXActivity } from "../../lib/upstream.ts";
import { readArchiveReport, recordArchive } from "../../lib/production-health.ts";
import { trimArchive } from "../../lib/archive.ts";
import { jobs, runJob, validRole } from "./jobs.mjs";
import { scope } from "./runtime.mjs";

function enabled(env) {
  return env.COLLECTOR_MODE === "production" && !env.DATABASE_URL && !env.TELEGRAM_BOT_TOKEN &&
    validRole(env.CF_COLLECTOR_DATABASE_URL, "aoying_cf_collector") &&
    env.CF_COLLECTOR_DATABASE_URL === process.env.DATABASE_URL;
}

export class Collector extends WorkerEntrypoint {
  async execute(job, slot) {
    if (!enabled(this.env)) throw Error("Invalid collector configuration");
    return scope.run(new Map(), () => runJob(db(), job, slot, async () => {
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
      if (job === "x") return (await refreshXActivity()).state;
      if (job === "telegram") return this.env.PRIVATE_API.poll(slot);
      if (job === "daily") {
        const day = new Date(slot * 60000).toISOString().slice(0, 10);
        const scheduled = jobs(slot * 60000).due.includes("daily");
        // The first handover may repair today's incomplete report, never repeat the retention sweep.
        if (!scheduled && (await readArchiveReport(day))?.ok !== false) return "skipped";
        const rows = (await Promise.all([...profiles, ...channels].map(item =>
          this.ctx.exports.Collector.archive(item.key)))).flat();
        const report = await recordArchive(day, rows.map(r => r.key), rows);
        if (scheduled) {
          await trimArchive();
          await db()`DELETE FROM public_statements WHERE posted_at<now()-interval '90 days'`;
          await this.env.PRIVATE_API.cleanup(slot);
        }
        return report.ok ? "fresh" : "incomplete";
      }
      const profile = profiles.find(p => p.key === job);
      const previous = await traderProgress(profile);
      if (!previous) throw Error("No committed baseline");
      const result = await collectTrader(profile, previous);
      if (!result.saved) return "conflict";
      if (hasHistory(profile) && result.history !== "fresh") return "history_delayed";
      return result.current;
    }));
  }

  async archive(key) {
    if (!enabled(this.env)) throw Error("Invalid collector configuration");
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
  }
}

export default {
  async scheduled({ scheduledTime, cron }, env, ctx) {
    if (cron !== "* * * * *" || !enabled(env)) throw Error("Invalid schedule or binding");
    const { slot, due, initial } = jobs(scheduledTime);
    const tasks = await db()`SELECT job FROM cf_jobs WHERE owner='cloudflare' AND
      (job=ANY(${due}::text[]) OR (slot=-1 AND job=ANY(${initial}::text[])))`;
    const results = await Promise.allSettled(tasks.map(({ job }) => ctx.exports.Collector.execute(job, slot)));
    if (results.some(r => r.status === "rejected")) throw Error("Collection incomplete");
  },
};
