import { neon, types } from "@neondatabase/serverless";
import { parseMarketJson } from "./market-storage.ts";
import { d1 } from "./d1.ts";

// Register once for both tagged queries and transactions, including nested JSONB aggregates.
types.setTypeParser(3802, parseMarketJson);

export function db() {
  if (d1()) throw Error("PostgreSQL query called in a D1 request");
  return neon(process.env.DATABASE_URL!, { fetchOptions: { cache: "no-store", signal: AbortSignal.timeout(4500) } });
}

export const databaseAvailable = () => Boolean(d1() || process.env.DATABASE_URL);
export const databaseStorage = () => d1() ? "d1" as const : process.env.DATABASE_URL ? "neon" as const : undefined;
