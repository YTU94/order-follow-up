import { db } from "./db.ts";
import { d1, statement as st } from "./d1.ts";

// During handover neither scheduler may claim a held task. A failed lookup must abort the tick.
export async function delegatedJobs() {
  if (process.env.VERCEL_ENV !== "production") return new Set<string>();
  const sqlite=d1();
  const rows = await (sqlite ? sqlite.query(st`SELECT job FROM cf_jobs WHERE owner<>'vercel'`) : db()`SELECT job FROM cf_jobs WHERE owner <> 'vercel'`);
  return new Set(rows.map(row => String(row.job)));
}
