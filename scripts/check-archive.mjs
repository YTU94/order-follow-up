import assert from "node:assert/strict";
import { neon } from "@neondatabase/serverless";
import { storedFeed } from "../lib/archive.ts";

const sql = neon(process.env.DATABASE_URL);
const key = "qa/" + crypto.randomUUID();
const packet = { state: "fresh", snapshot: { updatedAt: new Date().toISOString(), positions: [] } };
const expire = () => sql`UPDATE watch_feed SET refresh_after = now() - interval '1 second' WHERE feed_key = ${key}`;
try {
  assert.deepEqual(await storedFeed(key, 60, async () => packet), packet);
  assert.deepEqual(await storedFeed(key, 60, () => assert.fail("Warm feed fetched upstream")), packet);
  await expire();
  const failure = { state: "unavailable", snapshot: null };
  assert.deepEqual(await storedFeed(key, 60, async () => failure), { ...packet, state: "stale" });
  await expire();
  const hidden = { state: "unsupported", snapshot: null };
  assert.deepEqual(await storedFeed(key, 60, async () => hidden), hidden);
  assert.deepEqual(await storedFeed(key, 60, () => assert.fail("Unsupported feed fetched again")), hidden);
  const rows = await sql`SELECT packet FROM watch_daily WHERE feed_key = ${key}`;
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].packet, packet);
  console.log("Database cache hit, failure retention, explicit unavailability and daily archive verified.");
} finally {
  await sql.transaction([sql`DELETE FROM watch_feed WHERE feed_key = ${key}`, sql`DELETE FROM watch_daily WHERE feed_key = ${key}`]);
}
