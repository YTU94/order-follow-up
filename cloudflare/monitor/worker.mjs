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
    if (data.x !== "fresh" || data.btc7875 !== "fresh" || !["active", "idle"].includes(data.telegram)) {
      throw Error("polls incomplete");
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
  await env.EMAIL.send({
    from: `monitor@health.${new URL(defaultSiteUrl).hostname}`,
    to: env.HEALTH_EMAIL,
    subject: `[${siteName}] ` + checks.join("、") + " 健康检查失败",
    text: new Date().toISOString() + " 重试后仍未通过，请检查以下接口和监控 Worker 日志。\n" +
      checks.map(check => siteUrl + "/api/health?check=" + check).join("\n"),
  });
}

export default {
  async scheduled({ cron }, env) {
    const checks = cron === "17 2 * * *" ? ["archive"] : ["collectors", "traders", "polls"];
    const results = await Promise.allSettled(checks.map(async check => {
      for (let attempt = 0; ; attempt++) {
        try {
          await verify(check);
          console.log(check + " OK");
          return;
        } catch (error) {
          if (attempt >= (check === "archive" ? 2 : 1)) throw error;
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      }
    }));
    const failed = checks.filter((_, i) => results[i].status === "rejected");
    if (failed.length) {
      console.error("Failed checks", failed, results.map(r => r.reason?.message));
      await alert(env, failed);
      throw Error("Health check failed: " + failed.join(", "));
    }
  },
};
