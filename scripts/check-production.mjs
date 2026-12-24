import assert from "node:assert/strict";
import { test } from "node:test";

process.env.VERCEL_DEPLOYMENT_ID = "dpl_fixture";
const { archiveReport, pollReadiness } = await import("../lib/production-health.ts");

const day = "2026-12-09";
const fresh = { state: "fresh", snapshot: {} };
const stale = { state: "stale", snapshot: {} };
assert.deepEqual(archiveReport(day, [fresh, stale], 2), {
  day, feeds: 2, fresh: 1, stale: 1, unavailable: 0, archived: 2, ok: true,
});
assert.deepEqual(archiveReport(day, [fresh, { state: "unsupported", snapshot: null }], 1), {
  day, feeds: 1, fresh: 1, stale: 0, unavailable: 0, archived: 1, ok: true,
});
assert.equal(archiveReport(day, [stale, stale], 2).ok, false);
assert.equal(archiveReport(day, [fresh, undefined], 2).ok, false);
assert.equal(archiveReport(day, [fresh, fresh], 1).ok, false);

const latest = { batchId: "tick-2", state: "fresh" };
const previous = { batchId: "tick-1", state: "stale" };
assert.equal(pollReadiness([null, latest, previous]), "fresh");
assert.equal(pollReadiness([latest, latest, null]), "pending");
assert.equal(pollReadiness([latest, null, previous]), "pending");
assert.equal(pollReadiness([{ ...latest, state: "unavailable" }, previous, null]), "pending");
assert.equal(pollReadiness([{ ...latest, state: "active" }, { ...previous, state: "idle" }]), "pending");
console.log("Daily archive completeness and consecutive queue checks passed.");

await test("X schedules its next tick first and reads only the X feed", async t => {
  process.env.CRON_SECRET = "poll-fixture";
  process.env.DATABASE_URL = "postgresql://fixture:fixture@neon.invalid/fixture";
  process.env.VERCEL_OIDC_TOKEN = "fixture." + Buffer.from(JSON.stringify({ exp: 4_102_444_800 })).toString("base64url") + ".fixture";
  const { POST } = await import("../app/api/cron/collect/route.ts");
  const queued = [];
  const recorded = [];
  const sources = [];
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1) });
  const context = Symbol.for("@vercel/request-context");
  const previousContext = globalThis[context];
  globalThis[context] = { get: () => ({ cache: { get: async () => null, set: async (_key, value) => { recorded.push(value); } } }) };
  t.after(() => { globalThis[context] = previousContext; });
  t.mock.method(console, "info", () => {});

  const response = (name, dataTypeID, value) => Response.json({ fields: [{ name, dataTypeID }], rows: [[value]] });
  t.mock.method(globalThis, "fetch", async (input, { body, headers } = {}) => {
    const url = new URL(input);
    if (url.hostname.endsWith(".vercel-queue.com")) {
      queued.push({ message: JSON.parse(Buffer.from(body).toString()), key: headers.get("Vqs-Idempotency-Key") });
      return new Response(null, { status: 202 });
    }
    if (url.href === "https://x.com/thankUcrypto") {
      assert.equal(queued.length, 1, "Schedule the next tick before collecting X");
      sources.push("x");
      const entry = { content: { itemContent: { tweet_results: { result: {
        rest_id: "123456789", core: { user_results: { result: { core: { screen_name: "thankUcrypto" } } } },
        details: { created_at_ms: Date.now(), full_text: "Verified post" },
      } } } } };
      const timeline = { instructions: [{ entries: [entry] }] };
      const page = { data: { user_result_by_screen_name: { result: { profile_user_originals_timeline: { timeline } } } } };
      return new Response("value:" + JSON.stringify(JSON.stringify(page)), { headers: { "content-type": "text/html" } });
    }
    assert.equal(url.hostname, "api.invalid");
    const { query } = JSON.parse(body);
    if (query.includes("FROM cf_jobs")) return Response.json({ fields: [{ name: "job", dataTypeID: 25 }], rows: [] });
    if (query.startsWith("SELECT refresh_after")) return response("scheduled", 16, "t");
    if (query.trimStart().startsWith("WITH claim AS")) return response("owner", 16, "t");
    if (query.startsWith("INSERT INTO public_statements")) return response("saved", 23, "1");
    assert.ok(query.trimStart().startsWith("WITH saved AS"));
    return response("saved", 23, "1");
  });

  const tick = (kind, batchId, secret = "poll-fixture") => POST(new Request("http://localhost/api/cron/collect", {
    method: "POST", headers: { authorization: "Bearer " + secret }, body: JSON.stringify({ [kind]: true, batchId }),
  }));
  assert.equal((await tick("pollX", "first", "wrong")).status, 401);
  assert.equal(queued.length, 0);
  assert.deepEqual(await (await tick("pollX", "first")).json(), { state: "fresh" });
  const [scheduled] = queued;
  assert.deepEqual(scheduled.message, { pollX: true });
  assert.match(scheduled.key, /^x-tick-\d+$/);
  assert.deepEqual(sources, ["x"]);
  assert.deepEqual(recorded.filter(value => value.batchId), [{ batchId: "first", state: "fresh" }]);
});

await test("Vercel stops delegated and held ticks before scheduling or contacting a producer", async t => {
  const before = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = "production";
  t.after(() => { if (before === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = before; });
  const { POST, GET } = await import("../app/api/cron/collect/route.ts");
  const { profiles } = await import("../lib/catalog.ts");
  const jobs = ["x", "telegram", "daily", ...profiles.map(p => p.key)];
  t.mock.method(globalThis, "fetch", async (_, { body }) => {
    if (JSON.parse(body).query.includes("FROM cf_jobs WHERE owner='vercel'"))
      return Response.json({ fields: [{ name: "job", dataTypeID: 25 }], rows: [] });
    assert.match(JSON.parse(body).query, /FROM cf_jobs WHERE owner <> 'vercel'/);
    return Response.json({ fields: [{ name: "job", dataTypeID: 25 }], rows: jobs.map(job => [job]) });
  });
  for (const data of [{pollTraders:true},{pollX:true},{},null]) {
    const request = new Request("https://example.test/api/cron/collect", {
      method:data?"POST":"GET", headers:{authorization:"Bearer poll-fixture"},
      body:data?JSON.stringify({...data,batchId:"owned"}):undefined,
    });
    assert.deepEqual(await (await (data ? POST : GET)(request)).json(), {skipped:true});
  }
});


await test("delegated daily cron recovers only overdue Vercel trader jobs, never notifications", async t => {
  const env = process.env;
  process.env = { ...env, VERCEL_ENV:"production" };
  t.after(() => { process.env = env; });
  const { GET } = await import("../app/api/cron/collect/route.ts");
  const messages = [];
  t.mock.method(globalThis, "fetch", async (input,{body}) => {
    if (new URL(input).hostname.endsWith(".vercel-queue.com")) {
      messages.push(JSON.parse(Buffer.from(body).toString()));
      return new Response(null,{status:202});
    }
    const {query} = JSON.parse(body);
    if (query.startsWith("SELECT refresh_after"))
      return Response.json({fields:[{name:"scheduled",dataTypeID:16}],rows:[["f"]]});
    assert.match(query,/^SELECT job FROM cf_jobs/);
    return Response.json({fields:[{name:"job",dataTypeID:25}],rows:[[query.includes("<>")?"daily":"binance/liuyuan"]]});
  });
  const response = await GET(new Request("https://example.test/api/cron/collect", {
    headers:{authorization:"Bearer poll-fixture"},
  }));
  assert.deepEqual(await response.json(),{skipped:true});
  assert.deepEqual(messages,[{pollTraders:true}]);
});
