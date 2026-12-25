import { siteUrl } from "./site-config.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { parseMarketJson } from "./market-storage.ts";

export type Value = string | number | boolean | null;
type Parameter = string | number | null;
export type Statement = { text: string; params: Parameter[] };
export type Row = Record<string, any>;
type Result = { success: boolean; results: Row[]; meta: { changes: number } };
type Prepared = { all(): Promise<Result>; bind(...values: Parameter[]): Prepared };
export type D1Binding = { prepare(sql: string): Prepared; batch(statements: Prepared[]): Promise<Result[]> };

export function d1Timestamp(value: string) {
  return value.replace(/^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(?:Z|\+00(?::00)?)$/, (_, day, time, fraction) =>
    `${day}T${time}.${(fraction ?? "").padEnd(6, "0")}Z`);
}

export function statement(parts: TemplateStringsArray, ...values: Value[]): Statement {
  return parameterized(parts.join("?"),...values);
}

export function parameterized(text: string, ...values: Value[]): Statement {
  return { text, params: values.map(value => typeof value === "boolean" ? Number(value) : value) };
}

export function d1Json(value: unknown) {
  return typeof value === "string" ? parseMarketJson(value) : value;
}

export type D1 = { query(stmt: Statement): Promise<Row[]>; batch(list: Statement[]): Promise<Result[]> };
export const legacyDatabasePath = "/api/database/legacy";

export function d1Client(binding: D1Binding): D1 {
  const prepare = ({ text, params }: Statement) => params.length ? binding.prepare(text).bind(...params) : binding.prepare(text);
  return {
    async query(stmt) {
      const result = await prepare(stmt).all();
      if (!result.success) throw Error("D1 query failed");
      return result.results;
    },
    async batch(list) {
      const results = await binding.batch(list.map(prepare));
      if (results.some(result => !result.success)) throw Error("D1 batch failed");
      return results;
    },
  };
}

// The OpenNext renderer and the Worker entry point are built as separate bundles.
const key = Symbol.for("aoying-position-watch/D1");
const globals = globalThis as typeof globalThis & { [key]?: AsyncLocalStorage<D1> };
const context = globals[key] ??= new AsyncLocalStorage<D1>();
const legacyDatabase: D1 = {
  async query(stmt) { return (await legacyDatabase.batch([stmt]))[0].results; },
  async batch(list) {
    const key = process.env.D1_RELAY_KEY;
    if (!key || !/^[0-9a-f]{64}$/.test(key)) throw Error("Legacy D1 credential unavailable");
    const response = await fetch(siteUrl + legacyDatabasePath, {
      method:"POST", headers:{Authorization:"Bearer "+key,"Content-Type":"application/json"}, body:JSON.stringify(list),
      cache:"no-store", redirect:"error", signal:AbortSignal.timeout(8000),
    });
    if (!response.ok) throw Error(`Legacy D1 request failed (${response.status})`);
    const result = await response.json();
    if (!Array.isArray(result) || result.length !== list.length || result.some(row=>!row.success || !Array.isArray(row.results))) {
      throw Error("Invalid legacy D1 reply");
    }
    return result;
  },
};
export const d1 = () => context.getStore() ?? (process.env.VERCEL_ENV === "production" &&
  process.env.DATABASE_BACKEND === "d1" ? legacyDatabase : undefined);
export const withD1 = <T>(client: D1, run: () => T) => context.run(client, run);
