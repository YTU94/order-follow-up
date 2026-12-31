import { WorkerEntrypoint } from "cloudflare:workers";
import { channels, profiles, starChannel, xChannel } from "../../lib/catalog.ts";
import { d1, statement as st } from "../../lib/d1.ts";
import { defaultProfile, hasChanges, hasHistory } from "../../lib/site.ts";
import { traderProgress } from "../../lib/trader-archive.ts";
import { collectTrader } from "../../lib/trader-collector.ts";
import { archiveActivity, collectPositions, changeFeed, feedKeys, positionFeed, refreshBinancePublic, refreshXActivity } from "../../lib/upstream.ts";
import { readArchiveReport, recordArchive } from "../../lib/production-health.ts";
import { readStored, trimArchive } from "../../lib/archive.ts";
import { jobs, selectJobs, runJob, supplementOwned } from "./jobs.mjs";
import { trackConsensus } from "./consensus.mjs";
import { scope } from "./runtime.mjs";
import { useDatabase } from "../database/runtime.mjs";

function enabled(env) {
  return env.COLLECTOR_MODE === "production" && !env.TELEGRAM_BOT_TOKEN &&
    Boolean(env.D1_COLLECTOR);
}

function fastInterval(env, job) {
  const seconds = Number(env.FAST_POSITION_SECONDS ?? 30);
  return [20, 30].includes(seconds) && env.FAST_POSITION_ACCOUNTS?.split(",").some(key => key.trim() === job) ? seconds : 0;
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
  async retryAccount(key) {
    if (!profiles.some(p => p.key === key)) throw Error("Invalid account");
    return this.execute(key, Math.floor(Date.now() / 60000), true);
  }

  async execute(job, slot, retry = false, primaryDone) {
    if (!enabled(this.env)) throw Error("Invalid collector configuration");
    return useDatabase(this.env, () => scope.run(new Map(), () => runJob(job, slot, async () => {
      if (job === "consensus") return trackConsensus(this.env, slot);
      if (job === "preflight") {
        const [current, history, previous, telegram] = await Promise.all([
          collectPositions(defaultProfile, "current"), collectPositions(defaultProfile, "history"), traderProgress(defaultProfile),
          this.env.PRIVATE_API.checkTelegram().catch(() => "private_rpc_failed"),
        ]);
        if (telegram !== true) return telegram || "telegram_failed";
        if (!previous) return "missing_baseline";
        if (current.state !== "fresh") return "current_failed";
        return history.state === "fresh" ? "fresh" : "history_failed";
      }
      if (job === "x" || job === "btc7875") return (await refreshXActivity(job === "x" ? xChannel : starChannel)).state;
      if (job === "chat") {
        // Both first pages share one messages request in this job's cache scope.
        const states = await Promise.all(channels.filter(c => c.kind === "chat").map(async channel => {
          const reading = await archiveActivity(channel);
          // storedFeed can return an upstream response when D1 failed to save it.
          return reading.state === "fresh" ? (await readStored(feedKeys.activity(channel))).state : reading.state;
        }));
        return states.includes("unavailable") ? "unavailable" : states.every(s => s === "fresh") ? "fresh" : "stale";
      }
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
          await sqlite.query(st`DELETE FROM public_statements WHERE posted_at<strftime('%Y-%m-%dT%H:%M:%f000Z','now','-90 days')`);
          await this.env.PRIVATE_API.cleanup(slot);
        }
        return report.ok ? "fresh" : "incomplete";
      }
      const started = Date.now();
      const profile = profiles.find(p => p.key === job);
      const previous = await traderProgress(profile);
      if (!previous) throw Error("No committed baseline");
      // Preserve the monitor and hold the lease until both reads finish, including on failure.
      const dispatch = () => this.ctx.waitUntil(this.env.PRIVATE_API.positions(job)
        .catch(() => console.warn("Position dispatch deferred", job)));
      const [primary] = await Promise.allSettled([collectTrader(profile, previous, dispatch), supplement(profile, slot)]);
      if (primary.status === "rejected") throw primary.reason;
      const result = primary.value;
      if (!result.saved) return "conflict";
      const interval = fastInterval(this.env, job);
      if (!retry && interval && profile.okxCode) {
        await primaryDone?.();
        // Reuse the minute lease. Each extra sample needs a fresh request cache, not another history refresh.
        for (let offset = interval; offset < 50; offset += interval) {
          const delay = started + offset * 1000 - Date.now();
          if (delay < 0) continue;
          await scheduler.wait(delay);
          const [active] = await d1().query(st`SELECT job FROM cf_jobs WHERE job=${job} AND slot=${slot}
            AND owner='cloudflare' AND leased_until>strftime('%Y-%m-%dT%H:%M:%f000Z','now','+9 seconds')
            AND (SELECT accepting_writes FROM d1_cutover WHERE id=1)=1`);
          if (!active) break;
          const prior = await traderProgress(profile);
          if (!prior) break;
          const sampled = await scope.run(new Map(), () => collectTrader(profile, prior, dispatch, true));
          console.info({ event: "fast_position_sample", job, started, offset, at: Date.now(),
            state: sampled.current, unchanged: sampled.unchanged === true, saved: sampled.saved });
        }
      }
      if (hasHistory(profile) && result.history !== "fresh") return "history_delayed";
      return result.current;
    }, retry)));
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
      due.push("consensus");
      return selectJobs(due, initial);
    });
    // Consensus has a 55s slot deadline. Wait for primary commits, keeping the extra samples alive independently.
    const consensus = tasks.some(t => t.job === "consensus");
    const primary = [];
    const running = tasks.filter(t => t.job !== "consensus").map(({ job }) => {
      const first = consensus && fastInterval(env, job) ? Promise.withResolvers() : null;
      const task = ctx.exports.Collector.execute(job, slot, false, first ? () => first.resolve() : undefined);
      if (job !== "chat") primary.push(first ? Promise.race([task, first.promise]) : task);
      return task;
    });
    if (consensus) {
      running.push(Promise.allSettled(primary).then(() => ctx.exports.Collector.execute("consensus", slot)));
    }
    const results = await Promise.allSettled(running);
    if (results.some(r => r.status === "rejected")) throw Error("Collection incomplete");
  },
};
