import { siteName, siteUrl } from "../../lib/site-config.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import worker, { validate } from "./worker.mjs";
import { profiles } from "../../lib/catalog.ts";

const now = Date.now();
const iso = (age = 0) => new Date(now - age * 60000).toISOString();
const jobs = ["binance/aoying-binance", "binance/btc_xingchen", "binance/liuyuan", "binance/chaodi_jiedao", "shuangfantian", "sky", "smartstar1", "xingchen_yiqin"];
const tasks = jobs.map(job => ({ job, bookAt: iso(), historyAt: iso(), problems: [] }));
const traders = { ok: true, accounts: Object.fromEntries(profiles.map(p => [p.key, { ready:true, currentState:"fresh" }])) };
const archive = { ok: true, day: iso().slice(0, 10), feeds: 28, archived: 28, fresh: 28, unavailable: 0 };
const polls = { ok: true, telegram: "idle", x: "fresh", btc7875: "fresh", commit: "sha", versionId: "id" };

test("reject missing, duplicate or stale samples and a stale or incomplete daily archive", () => {
  const check = tasks => validate("collectors", { ok: true, tasks }, undefined, now);
  check(tasks);
  validate("traders", traders);
  for (const sky of [undefined, { ready:false }, { ready:true, currentState:"unsupported" }]) {
    assert.throws(() => validate("traders", { ok:true, accounts:{...traders.accounts,sky} }), /sky/);
  }
  for (const bad of [tasks.slice(1), tasks.with(0, tasks[1]), tasks.with(0, { ...tasks[0], bookAt: iso(6) }),
    tasks.with(5, { ...tasks[5], historyAt: iso(10) })]) assert.throws(() => check(bad), /collectors/);
  validate("archive", archive, undefined, now);
  for (const change of [{ archived: 27 }, { day: "2000-01-01" }, { ok: false }]) {
    assert.throws(() => validate("archive", { ...archive, ...change }, undefined, now), /archive/);
  }
});

test("reject mismatched versions, commits and incomplete polls", () => {
  const check = changes => validate("polls", { ...polls, ...changes }, { sha: "sha", version: "id" });
  check({});
  check({ x: "stale", infrastructureOk: true, degraded: ["x"] });
  assert.throws(() => check({ x: "stale" }));
  assert.throws(() => check({ infrastructureOk: false }));
  for (const change of [{ versionId: "old" }, { commit: "other" }, { btc7875: undefined }, { telegram: "failed" }]) {
    assert.throws(() => check(change));
  }
});

test("both production schedules use read-only health checks and persistent failures notify only the operator", async t => {
  const config = JSON.parse(readFileSync(new URL("./wrangler.jsonc", import.meta.url)));
  assert.deepEqual(config.triggers.crons, ["8,23,38,53 * * * *", "17 2 * * *"]);
  const seen = [];
  const request = t.mock.method(globalThis, "fetch", (url, init) => {
    assert.equal(url.origin + url.pathname, siteUrl + "/api/health");
    assert.equal(init.method, undefined);
    const check = url.searchParams.get("check");
    assert.equal(url.searchParams.get("summary"), check === "traders" ? "1" : null);
    seen.push(check);
    return Response.json({ archive, polls, traders, collectors: { ok: true, tasks } }[check]);
  });
  for (const cron of config.triggers.crons) await worker.scheduled({ cron });
  assert.deepEqual(seen, ["collectors", "traders", "polls", "archive"]);
  request.mock.mockImplementation(() => new Response(null, { status: 503 }));
  const sent = [];
  const env = { HEALTH_EMAIL: "test@example.invalid", EMAIL: { send: message => sent.push(message) } };
  const delays = [];
  t.mock.method(globalThis, "setTimeout", (resume, delay) => { delays.push(delay); resume(); });
  const errors = t.mock.method(console, "error", () => {});
  const run = () => worker.scheduled({ cron: config.triggers.crons[1] }, env);
  await run();
  assert.deepEqual(delays, [10000, 40000, 90000]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, env.HEALTH_EMAIL);
  assert.equal(sent[0].from, config.send_email[0].allowed_sender_addresses[0]);
  assert.ok(sent[0].subject.includes(siteName));
  assert.ok(sent[0].text.includes(siteUrl + "/api/health?check=archive"));
  assert.equal(request.mock.callCount(), 8);
  env.EMAIL.send = async () => { throw Error("sensitive-operator-address"); };
  await run();
  assert.equal(errors.mock.calls.at(-1).arguments[0].event, "health_email_failed");
  assert.doesNotMatch(JSON.stringify(errors.mock.calls.at(-1).arguments), /sensitive/);
  delete env.HEALTH_EMAIL;
  await assert.rejects(run(), /configuration/);
  request.mock.mockImplementationOnce(() => new Response(null, { status: 503 }));
  request.mock.mockImplementation(() => Response.json(archive));
  await run();
  assert.equal(delays.at(-1), 10000);
});
