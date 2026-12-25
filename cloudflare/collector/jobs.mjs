import { profiles } from "../../lib/catalog.ts";
import { d1, statement as st } from "../../lib/d1.ts";

export function validRole(url, role) {
  try {
    const dsn = new URL(url);
    return ["postgres:", "postgresql:"].includes(dsn.protocol) && Boolean(dsn.password) &&
      dsn.username === role && dsn.hostname.endsWith(".neon.tech") && dsn.searchParams.get("sslmode") === "require";
  } catch { return false; }
}

export function jobs(time) {
  const slot = Math.floor(time / 60000);
  const due = profiles.map(p => p.key);
  const initial = ["preflight"];
  if (slot % 2 === 0) due.push("x");
  else due.push("btc7875", "telegram");
  if (slot % 1440 === 91) due.push("daily");
  if (slot % 1440 > 91 && slot % 1440 < 1439) initial.push("daily");
  const retryDay = slot % 1440 > 91 && slot % 20 === 0 ? new Date(time).toISOString().slice(0, 10) : undefined;
  return { slot, due, initial, retryDay };
}

// Optional service binding. A comparison must never acquire a job or change a production result.
export async function compareLegacyJob(env, slot) {
  if (env.BN_SHADOW_MODE !== "compare" || !env.BN_SHADOW || !env.D1_COLLECTOR ||
      !/^[a-f0-9]{64}$/.test(env.SHADOW_TOKEN ?? "") || slot % 10 !== 0) return;
  const accounts = profiles.filter(p => p.platform === "币安");
  const profile = accounts[(slot / 10) % accounts.length];
  const job = profile.source === "binance" ? profile.key : "binance/" + profile.key;
  const [legacy] = await env.D1_COLLECTOR.query(st`SELECT job FROM cf_jobs WHERE job=${job} AND owner='vercel'`);
  if (legacy?.job !== job) return;
  const response = await env.BN_SHADOW.fetch("https://shadow/compare/" + profile.key, {
    method: "POST", redirect: "error", headers: { Authorization: "Bearer " + env.SHADOW_TOKEN },
  });
  if (!response.ok) throw Error("Shadow unavailable");
  console.log({ event: "binance_shadow", slot, ...await response.json() });
}

// A supplement runs inside its monitored account's existing minute lease.
export async function supplementOwned(profile, slot) {
  if (profile.platform !== "币安" || profile.source === "binance" || !d1()) return false;
  const [row] = await d1().query(st`SELECT job FROM cf_jobs WHERE owner='cloudflare' AND job=${"binance/" + profile.key}
    AND EXISTS (SELECT 1 FROM cf_jobs WHERE job=${profile.key} AND owner='cloudflare' AND slot=${slot}
      AND leased_until>strftime('%Y-%m-%dT%H:%M:%f000Z','now'))`);
  return Boolean(row);
}

export async function recoverTraders(key) {
  if (!key || key.length < 32) throw Error("Missing trader recovery credential");
  const response = await fetch("https://aoying-position-watch.vercel.app/api/cron/collect?recover=traders", {
    headers: { Authorization: "Bearer " + key }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw Error("Trader recovery HTTP " + response.status);
  const { queued } = await response.json();
  if (typeof queued !== "boolean") throw Error("Invalid trader recovery response");
  return queued ? "queued" : "skipped";
}

export async function runJob(sql, job, slot, work) {
  const sqlite = d1();
  const [claim] = await (sqlite ? sqlite.query(st`UPDATE cf_jobs SET slot=${slot},leased_until=strftime('%Y-%m-%dT%H:%M:%f000Z','now',
    CASE WHEN job IN ('daily','telegram') THEN '+4 minutes' ELSE '+55 seconds' END)
    WHERE job=${job} AND owner='cloudflare' AND slot<${slot} AND leased_until<strftime('%Y-%m-%dT%H:%M:%f000Z')
      AND (SELECT accepting_writes FROM d1_cutover WHERE id=1)=1
      AND abs(unixepoch('now','subsec')-60*${slot})<55 RETURNING job`) : sql`UPDATE cf_jobs SET slot=${slot},
    leased_until=now()+CASE WHEN job IN ('daily','telegram') THEN interval '4 minutes' ELSE interval '55 seconds' END
    WHERE job=${job} AND owner='cloudflare' AND slot<${slot} AND leased_until<now()
      AND abs(extract(epoch FROM now())-60*${slot}::bigint)<55 RETURNING job`);
  if (!claim) return "skipped";
  let state = "failed";
  try {
    state = await work();
    return state;
  } finally {
    if (sqlite) await sqlite.query(st`UPDATE cf_jobs SET leased_until='-infinity',prior_at=finished_at,prior_state=state,
      finished_at=strftime('%Y-%m-%dT%H:%M:%f000Z'),state=${state} WHERE job=${job} AND slot=${slot}`);
    else await sql`UPDATE cf_jobs SET leased_until='-infinity', prior_at=finished_at, prior_state=state,
      finished_at=now(),state=${state} WHERE job=${job} AND slot=${slot}`;
  }
}
