import { d1Client, withD1 } from "../../lib/d1.ts";

export function useDatabase(env, run) {
  if (env.DATABASE_BACKEND !== "d1") return run();
  const database = env.D1_DB ? d1Client(env.D1_DB) : env.D1_COLLECTOR;
  if (!database) throw Error("D1 binding unavailable");
  return withD1(database,run);
}

export async function writesEnabled(env) {
  const row = await env.D1_DB?.prepare("SELECT accepting_writes FROM d1_cutover WHERE id=1").first();
  return row?.accepting_writes === 1;
}
