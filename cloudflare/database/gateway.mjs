import { createHash } from "node:crypto";
import { d1Client } from "../../lib/d1.ts";
import { restrictArchiveStatement } from "../../lib/d1-public.ts";
import hashes from "./statement-hashes.json" with { type: "json" };

const statements = new Set(hashes.collector);

export function collectorDatabase(binding) {
  const sql = d1Client(binding);
  function approved(stmt) {
    if (!stmt || typeof stmt.text !== "string" || stmt.text.length > 12000 || !Array.isArray(stmt.params) ||
        stmt.params.length !== stmt.text.split("?").length-1 || stmt.params.length > 100 ||
        stmt.params.some(value => value !== null && !(typeof value === "number" && Number.isFinite(value)) &&
          !(typeof value === "string" && value.length <= 2_000_000))) throw Error("Invalid D1 statement");
    const publicQuery = restrictArchiveStatement(stmt,true);
    if (publicQuery) return publicQuery;
    if (!statements.has(createHash("sha256").update(stmt.text).digest("hex"))) throw Error("D1 statement outside service scope");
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
