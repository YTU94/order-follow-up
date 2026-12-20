import { db } from "./db.ts";

// During handover neither scheduler may claim a held task. A failed lookup must abort the tick.
export async function delegatedJobs() {
  if (process.env.VERCEL_ENV !== "production") return new Set<string>();
  const rows = await db()`SELECT job FROM cf_jobs WHERE owner <> 'vercel'`;
  return new Set(rows.map(row => String(row.job)));
}
