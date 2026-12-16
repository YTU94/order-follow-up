import { neon, types } from "@neondatabase/serverless";
import { parseMarketJson } from "./market-storage.ts";

// Register once for both tagged queries and transactions, including nested JSONB aggregates.
types.setTypeParser(3802, parseMarketJson);

export function db() {
  return neon(process.env.DATABASE_URL!, { fetchOptions: { cache: "no-store", signal: AbortSignal.timeout(4500) } });
}
