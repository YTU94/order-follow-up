import { collectorLease } from "../../lib/archive.ts";
import { db } from "../../lib/db.ts";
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

export async function selectJobs(due, initial) {
  const sqlite = d1();
  if (!sqlite) return db()`SELECT job FROM cf_jobs WHERE owner='cloudflare' AND (job=ANY(${due}::text[]) OR (slot=-1 AND job=ANY(${initial}::text[])))`;
  const jobs = await sqlite.query(st`SELECT job,slot FROM cf_jobs WHERE owner='cloudflare'`);
  return jobs.filter(({job,slot}) => due.includes(job) || (slot === -1 && initial.includes(job)));
}

// A supplement runs inside its monitored account's existing minute lease.
export async function supplementOwned(profile, slot) {
  if (profile.platform !== "币安" || profile.source === "binance" || !d1()) return false;
  const [row] = await d1().query(st`SELECT job FROM cf_jobs WHERE owner='cloudflare' AND job=${"binance/" + profile.key}
    AND EXISTS (SELECT 1 FROM cf_jobs WHERE job=${profile.key} AND owner='cloudflare' AND slot=${slot}
      AND leased_until>strftime('%Y-%m-%dT%H:%M:%f000Z','now'))`);
  return Boolean(row);
}

export async function runJob(sql, job, slot, work, retry = false) {
  const sqlite = d1();
  // An operator may repeat a finished minute without taking a live or uncommitted lease.
  const [claim] = await (retry ? sqlite.query(st`UPDATE cf_jobs SET slot=${slot},
    leased_until=strftime('%Y-%m-%dT%H:%M:%f000Z','now','+55 seconds')
    WHERE job=${job} AND owner='cloudflare' AND (slot<${slot} OR (slot=${slot} AND leased_until='-infinity'))
      AND leased_until<strftime('%Y-%m-%dT%H:%M:%f000Z') AND (SELECT accepting_writes FROM d1_cutover WHERE id=1)=1
      AND CAST(unixepoch()/60 AS INTEGER)=${slot} RETURNING job`) : sqlite ? sqlite.query(st`UPDATE cf_jobs SET slot=${slot},leased_until=strftime('%Y-%m-%dT%H:%M:%f000Z','now',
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
    state = await (sqlite ? collectorLease.run({job, slot}, work) : work());
    return state;
  } finally {
    if (sqlite) await sqlite.query(st`UPDATE cf_jobs SET leased_until='-infinity',prior_at=finished_at,prior_state=state,
      finished_at=strftime('%Y-%m-%dT%H:%M:%f000Z'),state=${state} WHERE job=${job} AND slot=${slot}`);
    else await sql`UPDATE cf_jobs SET leased_until='-infinity', prior_at=finished_at, prior_state=state,
      finished_at=now(),state=${state} WHERE job=${job} AND slot=${slot}`;
  }
}
