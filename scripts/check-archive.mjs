import assert from "node:assert/strict";
import { testD1 } from "./d1-fixture.mjs";
import { d1Json } from "../lib/d1.ts";
import { storedFeed } from "../lib/archive.ts";
import { xChannel } from "../lib/catalog.ts";
import { activityFeed, archiveActivity, feedKeys, refreshXActivity } from "../lib/upstream.ts";

const expire = (sql, key) => sql`UPDATE watch_feed SET refresh_after='-infinity' WHERE feed_key=${key}`;
const snapshot = { updatedAt: new Date().toISOString(), positions: [] };

testD1("the first fresh snapshot replaces a stale daily archive entry", async (t, { sql }) => {
  const key = "qa/" + crypto.randomUUID();
  const stale = { state: "stale", snapshot };
  const fresh = { state: "fresh", snapshot: { ...snapshot, sample: "first fresh" } };
  const later = { state: "fresh", snapshot: { ...snapshot, sample: "later fresh" } };
  const daily = async () => (await sql`SELECT packet FROM watch_daily WHERE feed_key = ${key}`).map(row => d1Json(row.packet));
  assert.deepEqual(await storedFeed(key, 60, async () => stale), stale);
  assert.deepEqual(await daily(), [stale]);

  await expire(sql, key);
  assert.deepEqual(await storedFeed(key, 60, async () => fresh), fresh);
  assert.deepEqual(await storedFeed(key, 60, () => assert.fail("Warm feed fetched upstream")), fresh);
  assert.deepEqual(await daily(), [fresh]);

  await expire(sql, key);
  assert.deepEqual(await storedFeed(key, 60, async () => later), later);
  await expire(sql, key);
  const failure = { state: "unavailable", snapshot: null };
  assert.deepEqual(await storedFeed(key, 60, async () => failure), { ...later, state: "stale" });
  await expire(sql, key);
  const hidden = { state: "unsupported", snapshot: null };
  assert.deepEqual(await storedFeed(key, 60, async () => hidden), hidden);
  assert.deepEqual(await storedFeed(key, 60, () => assert.fail("Unsupported feed fetched again")), hidden);
  assert.deepEqual(await daily(), [fresh]);
});

testD1("a concurrent cold reader waits for the lease holder instead of fetching upstream", async (t, { sql }) => {
  const key = "qa/" + crypto.randomUUID();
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

testD1("X keeps the latest durable head after older responses and a total source outage", async (t, { sql }) => {
  const key = feedKeys.activity(xChannel);
  const source = (rest_id, created_at_ms) => {
    const entry = {content:{itemContent:{tweet_results:{result:{rest_id,core:{user_results:{result:{core:{screen_name:"thankUcrypto"}}}},
      details:{created_at_ms,full_text:"test post"}}}}}};
    return "value:" + JSON.stringify(JSON.stringify({data:{user_result_by_screen_name:{result:{
      profile_user_originals_timeline:{timeline:{instructions:[{entries:[entry]}]}}}}}}));
  };
  const older = source("123456780", Date.now() - 120_000);
  const latest = source("123456789", Date.now());
  let input = older;
  t.mock.method(globalThis, "fetch", async url => input && url === xChannel.source
    ? new Response(input,{headers:{"content-type":"text/html"}}) : new Response(null, { status: 503 }));

  await archiveActivity(xChannel);
  await expire(sql, key);
  input = latest;
  const successful = await refreshXActivity();
  assert.equal(successful.snapshot.items[0].id, "123456789");
  const [saved] = await sql`SELECT packet FROM watch_feed WHERE feed_key = ${key}`;
  assert.equal(d1Json(saved.packet).snapshot.items[0].id, "123456789");

  for (const result of [older, null]) {
    await expire(sql, key);
    input = result;
    assert.equal((await refreshXActivity()).state, "stale");
    const fallback = await activityFeed(xChannel, 0);
    assert.equal(fallback.state, "stale");
    assert.equal(fallback.snapshot.items[0].id, "123456789");
  }
});
