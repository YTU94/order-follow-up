import { logFailure } from "../../lib/log-failure.ts";
import { defaultSiteUrl, siteName, siteUrl } from "../../lib/site-config.ts";
import { profiles } from "../../lib/catalog.ts";

const collectors = profiles.filter(p => p.platform === "币安");

export function validate(check, data, release, now = Date.now()) {
  if (data?.ok !== true) throw Error(check + " unhealthy");
  if (check === "archive") {
    if (data.day !== new Date(now).toISOString().slice(0, 10) || !Number.isInteger(data.feeds) ||
        data.feeds < 1 || data.archived !== data.feeds || data.unavailable !== 0 || !(data.fresh > 0)) {
      throw Error("archive incomplete");
    }
  } else if (check === "collectors") {
    const fresh = (at, minutes) => Date.parse(at) > now - minutes * 60000 && Date.parse(at) <= now + 60000;
    if (!Array.isArray(data.tasks) || data.tasks.length !== collectors.length) throw Error("collectors missing tasks");
    for (const p of collectors) {
      const history = p.source === "binance";
      const job = history ? p.key : "binance/" + p.key;
      const row = data.tasks.find(t => t.job === job);
      if (!fresh(row?.bookAt, 6) || (history && !fresh(row.historyAt, 10)) || row.problems?.length !== 0) {
        throw Error("collectors delayed: " + job);
      }
    }
  } else if (check === "traders") {
    for (const profile of profiles) {
      const account = data.accounts?.[profile.key];
      if (!account?.ready || (profile.reconstructPositions && account.currentState !== "fresh")) {
        throw Error("trader not ready: " + profile.key);
      }
    }
  } else if (check === "polls") {
    if (data.infrastructureOk === false || !["active", "idle"].includes(data.telegram)) throw Error("polls incomplete");
    for (const job of ["x", "btc7875"]) {
      if (data[job] === "fresh") continue;
      if (data[job] !== "stale" || !data.infrastructureOk || !data.degraded?.includes(job)) throw Error("polls incomplete");
    }
    if (release && (data.commit !== release.sha || data.versionId !== release.version)) throw Error("release mismatch");
  } else throw Error("Unknown health check");
}

export async function verify(check, release) {
  const url = new URL("/api/health", siteUrl);
  url.searchParams.set("check", check);
  if (check === "traders") url.searchParams.set("summary", "1");
  if (release) url.searchParams.set("sha", release.sha);
  const response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12000) });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error(check + " HTTP " + response.status);
  }
  const data = await response.json();
  validate(check, data, release);
  return data;
}

export async function alert(env, checks) {
  if (!env?.HEALTH_EMAIL || !env.EMAIL?.send) throw Error("Missing health email configuration");
  try {
    await env.EMAIL.send({
      from: `monitor@health.${new URL(defaultSiteUrl).hostname}`,
      to: env.HEALTH_EMAIL,
      subject: `[${siteName}] ` + checks.join("、") + " 健康检查失败",
      text: new Date().toISOString() + " 重试后仍未通过，请检查以下接口和监控 Worker 日志。\n" +
        checks.map(check => siteUrl + "/api/health?check=" + check).join("\n"),
    });
  } catch (error) {
    logFailure("health_email_failed", "scheduled", error);
  }
}

export default {
  async scheduled({ cron }, env) {
    const checks = cron === "17 2 * * *" ? ["archive"] : ["collectors", "traders", "polls"];
    const results = await Promise.all(checks.map(async check => {
      // Give a two-minute collector cycle time to recover before notifying.
      for (const delay of [0, 10000, 40000, 90000]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        try {
          const data = await verify(check);
          if (data.degraded?.length) console.warn({ event: "health_degraded", check, sources: data.degraded });
          else console.log(check + " OK");
          return true;
        } catch (error) {
          logFailure("health_" + check + "_failed", "/api/health", error);
        }
      }
      return false;
    }));
    const failed = checks.filter((_, i) => !results[i]);
    if (failed.length) await alert(env, failed);
  },
};
