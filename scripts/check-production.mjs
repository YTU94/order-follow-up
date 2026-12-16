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
assert.equal(archiveReport(day, [stale, stale], 2).ok, false);
assert.equal(archiveReport(day, [{ ...fresh, state: "quiet" }, stale], 2).ok, true);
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

await test("X and Liuyuan share a scheduled tick, storing current holdings and events from one Telegram preview", async t => {
  process.env.CRON_SECRET = "poll-fixture";
  process.env.DATABASE_URL = "postgresql://fixture:fixture@neon.invalid/fixture";
  process.env.VERCEL_OIDC_TOKEN = "fixture." + Buffer.from(JSON.stringify({ exp: 4_102_444_800 })).toString("base64url") + ".fixture";
  const { POST } = await import("../app/api/cron/collect/route.ts");
  const queued = [];
  const recorded = [];
  const sources = [];
  const positions = [];
  let postId = 42;
  let liuyuanUnavailable = false;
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
    if (url.hostname === "qwer22.com") {
      assert.equal(queued.length, 1, "Schedule the next tick before collecting X");
      sources.push("x");
      return Response.json({ status: "ok", lastSyncAt: Date.now(), posts: [] });
    }
    if (url.hostname === "www.binance.com") {
      assert.equal(url.searchParams.get("portfolioId"), "5108371059752839168");
      return Response.json({ code: "000000", data: { leadPortfolioId: "5108371059752839168", portfolioType: "PRIVATE" } });
    }
    if (url.hostname === "t.me") {
      assert.equal(queued.length, 1, "Schedule the next tick before collecting Liuyuan");
      sources.push("liuyuan");
      return new Response(`<div data-post="liuyuan777/${postId}"><div class="tgme_widget_message_text">` +
        "【鎏渊（公域）币安实盘】<br>当前持仓 · 1 个<br>BTCUSDT · 多<br>【持仓量】 2 BTC · 【持仓均价】 30,000 USDT</div>" +
        `<time datetime="${new Date().toISOString()}"></time></div>`, { headers: { "content-type": "text/html" } });
    }
    assert.equal(url.hostname, "api.invalid");
    const { query, params } = JSON.parse(body);
    if (query.startsWith("SELECT refresh_after")) return response("scheduled", 16, "t");
    if (params[0] === "job/liuyuan-position-events") {
      if (liuyuanUnavailable) throw new Error("Liuyuan fixture outage");
      const progress = { through: 42, scan: null, checkedAt: null, lastSuccessAt: null, failed: false, unparsed: [] };
      return query.startsWith("SELECT") ? response("packet", 3802, JSON.stringify(progress)) : response("added", 23, "0");
    }
    if (query.trimStart().startsWith("WITH claim AS")) return response("owner", 16, "t");
    assert.ok(query.trimStart().startsWith("WITH saved AS"));
    if (params.includes("positions/liuyuan/current/telegram")) positions.push(JSON.parse(params[0]));
    return response("saved", 23, "1");
  });

  const tick = (kind, batchId, secret = "poll-fixture") => POST(new Request("http://localhost/api/cron/collect", {
    method: "POST", headers: { authorization: "Bearer " + secret }, body: JSON.stringify({ [kind]: true, batchId }),
  }));
  assert.equal((await tick("pollLiuyuan", "legacy", "wrong")).status, 401);
  assert.equal(queued.length, 0);
  assert.equal((await tick("pollLiuyuan", "legacy")).status, 202);
  const [canonical] = queued.splice(0);
  assert.deepEqual(canonical.message, { pollX: true });
  assert.match(canonical.key, /^x-tick-\d+$/);
  assert.equal(recorded.length, 0);
  assert.deepEqual(sources, []);

  assert.deepEqual(await (await tick("pollX", "both")).json(), { state: "fresh" });
  assert.deepEqual(queued.splice(0), [canonical]);
  assert.deepEqual(sources.sort(), ["liuyuan", "x"]);
  assert.equal(positions[0].snapshot.telegramPostId, "42");
  assert.equal(positions[0].snapshot.positions[0].quantity, 2);
  liuyuanUnavailable = true;
  postId++;
  await assert.rejects(tick("pollX", "retry"), /Liuyuan fixture outage/);
  assert.deepEqual(queued, [canonical]);
  assert.equal(positions[1].snapshot.telegramPostId, "43");
  assert.deepEqual(sources.sort(), ["liuyuan", "liuyuan", "x", "x"]);
  assert.deepEqual(recorded.filter(value => value.batchId), [
    { batchId: "both", state: "fresh" }, { batchId: "retry", state: "fresh" },
  ]);
});
