import { createHash, timingSafeEqual } from "node:crypto";
import { d1Client } from "../../lib/d1.ts";
import { restrictArchiveStatement } from "../../lib/d1-public.ts";
// Freeze the retained deployment's SQL until the rollback relay is retired.
import legacy from "./legacy-hashes.json" with { type: "json" };
import hashes from "./statement-hashes.json" with { type: "json" };
import { writesEnabled } from "./runtime.mjs";

const statements = { collector: new Set(hashes.collector), legacy: new Set(legacy) };

export function scopedDatabase(binding, scope) {
  const sql = d1Client(binding);
  function approved(stmt) {
    if (!stmt || typeof stmt.text !== "string" || stmt.text.length > 12000 || !Array.isArray(stmt.params) ||
        stmt.params.length !== stmt.text.split("?").length-1 || stmt.params.length > 100 ||
        stmt.params.some(value => value !== null && !(typeof value === "number" && Number.isFinite(value)) &&
          !(typeof value === "string" && value.length <= 2_000_000))) throw Error("Invalid D1 statement");
    const publicQuery = restrictArchiveStatement(stmt,true);
    if (publicQuery) return publicQuery;
    if (!statements[scope].has(createHash("sha256").update(stmt.text).digest("hex"))) throw Error("D1 statement outside service scope");
    return stmt;
  }
  return {
    query: stmt => sql.query(approved(stmt)),
    batch: list => {
      if (!Array.isArray(list) || !list.length || list.length > 12) throw Error("Invalid D1 batch");
      return sql.batch(list.map(approved));
    },
  };
}

export async function legacyDatabaseRequest(env, request) {
  const key = env.D1_RELAY_KEY;
  const match = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get("authorization") ?? "");
  const headers = { "Cache-Control":"private, no-store" };
  if (request.method !== "POST" || !match || !/^[0-9a-f]{64}$/.test(key ?? "") ||
      !timingSafeEqual(Buffer.from(match[1]),Buffer.from(key))) return new Response(null,{status:401,headers});
  if (!env.D1_DB || env.DATABASE_BACKEND !== "d1" || !await writesEnabled(env)) return new Response(null,{status:503,headers});
  const reader = request.body?.getReader();
  if (!reader) return new Response(null,{status:400,headers});
  try {
    let bytes = 0;
    const chunks = [];
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 5_000_000) {
        await reader.cancel();
        return new Response(null,{status:413,headers});
      }
      chunks.push(chunk.value);
    }
    const queries = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return Response.json(await scopedDatabase(env.D1_DB,"legacy").batch(queries),{headers});
  } catch { return new Response(null,{status:503,headers}); }
  finally { reader.releaseLock(); }
}
