import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { statement, withD1 } from "../lib/d1.ts";
import { marketJson } from "../lib/market-storage.ts";

const schema = readFileSync(new URL("../cloudflare/database/schema.sql", import.meta.url), "utf8");

export function testD1(name, run) {
  return test(name, t => {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    db.exec(schema);
    const execute = ({ text, params }) => db.prepare(text).all(...params).map(row => ({ ...row }));
    const client = {
      async query(stmt) { return execute(stmt); },
      async batch(list) {
        db.exec("BEGIN");
        try {
          const rows = list.map(stmt => ({ success: true, results: execute(stmt), meta: db.prepare("SELECT changes() AS changes").get() }));
          db.exec("COMMIT");
          return rows;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
    };
    const sql = (...args) => client.query(statement(...args));
    const feed = (key, packet, expires = "infinity") => db.prepare(
      "INSERT OR REPLACE INTO watch_feed(feed_key,packet,refresh_after) VALUES (?,?,?)").run(key, marketJson(packet), expires);
    return withD1(client, () => run(t, { db, client, sql, feed }));
  });
}
