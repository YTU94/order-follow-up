import { profiles } from "../../lib/catalog.ts";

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
  due.push(slot % 2 === 0 ? "x" : "telegram");
  if (slot % 1440 === 91) due.push("daily");
  if (slot % 1440 > 91 && slot % 1440 < 1439) initial.push("daily");
  return { slot, due, initial };
}

export async function runJob(sql, job, slot, work) {
  const [claim] = await sql`UPDATE cf_jobs SET slot=${slot},
    leased_until=now()+CASE WHEN job IN ('daily','telegram') THEN interval '4 minutes' ELSE interval '55 seconds' END
    WHERE job=${job} AND owner='cloudflare' AND slot<${slot} AND leased_until<now()
      AND abs(extract(epoch FROM now())-60*${slot}::bigint)<55 RETURNING job`;
  if (!claim) return "skipped";
  let state = "failed";
  try {
    state = await work();
    return state;
  } finally {
    await sql`UPDATE cf_jobs SET leased_until='-infinity', prior_at=finished_at, prior_state=state,
      finished_at=now(),state=${state} WHERE job=${job} AND slot=${slot}`;
  }
}
