import assert from "node:assert/strict";
import { test } from "node:test";
import { neon } from "@neondatabase/serverless";
import { storedFeed } from "../lib/archive.ts";
import { xChannel } from "../lib/catalog.ts";
import { activityFeed, archiveActivity, feedKeys, refreshXActivity } from "../lib/upstream.ts";

const testDatabase = process.env.ARCHIVE_TEST_DATABASE_URL;
if (testDatabase) process.env.DATABASE_URL = testDatabase;
const sql = neon(process.env.DATABASE_URL);
const expire = key => sql`UPDATE watch_feed SET refresh_after = '-infinity' WHERE feed_key = ${key}`;
const clean = key => sql.transaction([
  sql`DELETE FROM watch_feed WHERE feed_key = ${key}`,
  sql`DELETE FROM watch_daily WHERE feed_key = ${key}`,
]);
const snapshot = { updatedAt: new Date().toISOString(), positions: [] };

await test("the first fresh snapshot replaces a stale daily archive entry", async t => {
  const key = "qa/" + crypto.randomUUID();
  t.after(() => clean(key));
  const stale = { state: "stale", snapshot };
  const fresh = { state: "fresh", snapshot: { ...snapshot, sample: "first fresh" } };
  const later = { state: "fresh", snapshot: { ...snapshot, sample: "later fresh" } };
  const daily = () => sql`SELECT packet FROM watch_daily WHERE feed_key = ${key}`;
  assert.deepEqual(await storedFeed(key, 60, async () => stale), stale);
  assert.deepEqual(await daily(), [{ packet: stale }]);

  await expire(key);
  assert.deepEqual(await storedFeed(key, 60, async () => fresh), fresh);
  assert.deepEqual(await storedFeed(key, 60, () => assert.fail("Warm feed fetched upstream")), fresh);
  assert.deepEqual(await daily(), [{ packet: fresh }]);

  await expire(key);
  assert.deepEqual(await storedFeed(key, 60, async () => later), later);
  await expire(key);
  const failure = { state: "unavailable", snapshot: null };
  assert.deepEqual(await storedFeed(key, 60, async () => failure), { ...later, state: "stale" });
  await expire(key);
  const hidden = { state: "unsupported", snapshot: null };
  assert.deepEqual(await storedFeed(key, 60, async () => hidden), hidden);
  assert.deepEqual(await storedFeed(key, 60, () => assert.fail("Unsupported feed fetched again")), hidden);
  assert.deepEqual(await daily(), [{ packet: fresh }]);
});

await test("a concurrent cold reader waits for the lease holder instead of fetching upstream", async t => {
  const key = "qa/" + crypto.randomUUID();
  t.after(() => clean(key));
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const packet = { state: "fresh", snapshot };
  const first = storedFeed(key, 60, () => {
    entered.resolve();
    return finish.promise;
  });
  try {
    await Promise.race([entered.promise, first.then(() => assert.fail("First reader failed to claim the feed"))]);
    assert.deepEqual(await storedFeed(key, 60, () => assert.fail("Cold non-owner fetched upstream")), {
      state: "unavailable", snapshot: null,
    });
  } finally {
    finish.resolve(packet);
    await first;
  }
  assert.deepEqual(await storedFeed(key, 60, () => assert.fail("The lease holder's snapshot was not cached")), packet);
});

await test("X keeps the latest durable head after an older response and Runtime Cache eviction", {
  skip: !testDatabase && "Supply an isolated migrated ARCHIVE_TEST_DATABASE_URL to test the fixed X feed key",
}, async t => {
  const key = feedKeys.activity(xChannel);
  const [existing] = await sql`SELECT EXISTS (
    SELECT 1 FROM watch_feed WHERE feed_key = ${key} UNION ALL
    SELECT 1 FROM watch_daily WHERE feed_key = ${key}
  ) AS present`;
  assert.equal(existing.present, false, "Use an isolated database with no X snapshots");
  t.after(() => clean(key));

  const cache = new Map();
  const context = Symbol.for("@vercel/request-context");
  const previousContext = globalThis[context];
  globalThis[context] = { get: () => ({ cache: {
    get: async key => cache.get(key) ?? null,
    set: async (key, value) => { cache.set(key, value); },
  } }) };
  t.after(() => {
    if (previousContext === undefined) delete globalThis[context];
    else globalThis[context] = previousContext;
  });
  const source = (id, timestamp, status = "ok") => ({
    status, lastSyncAt: timestamp,
    posts: [{ url: "https://x.com/thankUcrypto/status/" + id, postedAt: timestamp, text: "test post" }],
  });
  const older = source("123456780", Date.now() - 120_000);
  const latest = source("123456789", Date.now());
  let input = older;
  t.mock.method(globalThis, "fetch", async () => input ? Response.json(input) : new Response(null, { status: 503 }));

  await archiveActivity(xChannel);
  await expire(key);
  input = latest;
  const successful = await refreshXActivity();
  assert.equal(successful.snapshot.items[0].id, "123456789");
  const [saved] = await sql`SELECT packet FROM watch_feed WHERE feed_key = ${key}`;
  assert.equal(saved.packet.snapshot.items[0].id, "123456789");

  for (const status of ["delayed", "ok"]) {
    await expire(key);
    input = { ...older, status };
    const reading = await refreshXActivity();
    assert.equal(reading.state, "stale");
    assert.equal(reading.snapshot.items[0].id, "123456789");
    assert.equal((await activityFeed(xChannel, 0)).snapshot.items[0].id, "123456789");
  }

  await expire(key);
  input = { ...older, lastSyncAt: latest.lastSyncAt };
  assert.equal((await refreshXActivity()).snapshot.items[0].id, "123456789");

  cache.clear();
  await expire(key);
  input = null;
  const fallback = await activityFeed(xChannel, 0);
  assert.equal(fallback.state, "stale");
  assert.equal(fallback.snapshot.items[0].id, "123456789");
});
