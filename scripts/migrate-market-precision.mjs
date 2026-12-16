// Run after the readers capable of decoding integer units are live.
// No arguments = inspect only. A concurrent collector always wins over the backfill.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { neon } from "@neondatabase/serverless";
import { restoreMarketData, storeMarketData } from "../lib/market-storage.ts";

const sql = neon(process.env.DATABASE_URL);
const apply = process.argv.includes("--apply");
const sources = {
  watch_feed: "packet", watch_daily: "packet", position_snapshots: "snapshot", position_events: "event",
  telegram_observations: "holdings", telegram_deliveries: "event", notification_deliveries: "event", follow_exit_deliveries: "event",
};
for (const [table, column] of Object.entries(sources)) {
  let changed = 0, written = 0, after = "(0,0)";
  for (;;) {
    const rows = await sql.query(`SELECT ctid::text AS tid, xmin::text AS version, ${column} AS data
      FROM ${table} WHERE ctid > $1::tid AND ${column} IS NOT NULL ORDER BY ctid LIMIT 200`, [after]);
    if (!rows.length) break;
    after = rows.at(-1).tid;
    const updates = [];
    for (const {tid, version, data} of rows) {
      const packed = storeMarketData(data);
      if (isDeepStrictEqual(data, packed)) continue;
      // Check idempotence and the exact decoding path used for future observations.
      assert.ok(isDeepStrictEqual(packed, storeMarketData(packed)), "Non-idempotent encoding in " + table);
      assert.ok(isDeepStrictEqual(packed, storeMarketData(restoreMarketData(structuredClone(packed)))), "Round trip failed in " + table);
      updates.push({tid, version, data: packed});
    }
    changed += updates.length;
    if (apply && updates.length) {
      const result = await sql.query(`UPDATE ${table} t SET ${column}=p.data
        FROM jsonb_to_recordset($1::jsonb) AS p(tid text,version text,data jsonb)
        WHERE t.ctid=p.tid::tid AND t.xmin::text=p.version RETURNING 1`, [JSON.stringify(updates)]);
      written += result.length;
    }
    if (rows.length < 200) break;
  }
  console.log(table, { changed, written });
  if (apply && written !== changed) process.exitCode = 1;
}
