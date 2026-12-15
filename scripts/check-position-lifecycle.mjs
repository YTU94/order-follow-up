import test from "node:test";
import assert from "node:assert/strict";
import { buildLifecycle, dedupeChanges } from "../lib/position-lifecycle.ts";
import { liuyuanSource } from "../lib/catalog.ts";

const signal = "公开平仓信号", monitor = "公开监测快照";
const at = time => Date.parse("2026-12-" + time.replace(" ", "T") + "+08:00");
function change(id, time, before, after, unit = "ANT", side = "short", source = signal) {
  return { id, at: at(time), before, after, unit, side, instrument: unit + "USDT", source,
    kind: !before ? "open" : !after ? "close" : after > before ? "add" : "reduce", observed: source === monitor };
}
function target(row) {
  const closed = row.kind === "close";
  return { id: closed ? row.id : "position-0", instrument: row.instrument, side: row.side, unit: row.unit,
    quantity: closed ? row.before : row.after, openedAt: null, closedAt: closed ? row.at : null,
    at: closed ? row.at : row.at + 60000, source: closed || row.source === liuyuanSource ? row.source : monitor };
}
const ant = [
  change("signal:495812", "11 22:37:46", 0, 4337.64),
  change("obs1", "11 22:37:51.172", 0, 4337.64, "ANT", "short", monitor),
  change("obs2", "11 22:38:52.504", 4337.64, 17369.82, "ANT", "short", monitor),
  change("signal:495814", "11 22:38:58", 4337.64, 17369.82),
  change("signal:495867", "11 23:05:31", 17369.82, 24688.37),
  change("obs3", "11 23:05:46.608", 17369.82, 24688.37, "ANT", "short", monitor),
];

test("ANT merges three pairs in both time directions, including across pages, without mutating the archive", () => {
  const raw = structuredClone(ant);
  const rows = dedupeChanges([...ant.slice(3), ...ant.slice(0, 3)]);
  assert.equal(rows.length, 3);
  assert.ok(rows.every(row => row.source === signal));
  const result = buildLifecycle(target(ant[5]), ant);
  assert.deepEqual(result.changes.map(c => c.observation.id), ["obs1", "obs2", "obs3"]);
  assert.equal(result.changes[1].observation.at, ant[2].at);
  assert.equal(result.changes[1].at, ant[3].at);
  assert.deepEqual([result.initial, result.maximum, result.final, result.adds, result.reductions], [4337.64, 24688.37, 24688.37, 2, 0]);
  assert.equal(result.coverage, "complete");
  assert.deepEqual(ant, raw);
});

test("BTC closed short is anchored to the selected close, separated from reopens and other sides", () => {
  const btc = [
    change("signal:448873", "07 15:07:15", 0, 21.25, "BTC"),
    change("signal:451457", "07 17:05:16", 21.25, 40.66, "BTC"),
    change("signal:451479", "07 17:06:28", 40.66, 59.7, "BTC"),
    change("signal:451748", "07 17:20:37", 59.7, 118.26, "BTC"),
    change("signal:458406", "07 23:39:27", 118.26, 0, "BTC"),
  ];
  const reopened = change("new", "07 23:39:31", 0, 7, "BTC");
  const all = [...btc, change("long", "07 17:08:00", 0, 1, "BTC", "long"), reopened,
    change("confirm", "07 23:39:29", 118.26, 0, "BTC", "short", monitor)];
  const result = buildLifecycle(target(btc[4]), all);
  assert.deepEqual(result.changes.map(c => c.after), [21.25, 40.66, 59.7, 118.26, 0]);
  assert.equal(result.durationMs, 30732000);
  assert.equal(result.coverage, "complete");
  assert.equal(result.adds, 3);
  assert.equal(result.final, 0);
  assert.equal(result.changes.at(-1).observation.id, "confirm");
  assert.deepEqual(buildLifecycle(target(reopened), all).changes.map(c => c.id), ["new"]);
  assert.equal(buildLifecycle({ ...target(btc[4]), id: "different" }, all).changes.length, 0);
});

test("Liuyuan MINIMAX keeps all four adds and flags an incomplete Telegram feed", () => {
  const rows = [["129","14 16:37:38",0,85.26],["130","14 18:17:38",85.26,5000],
    ["132","15 04:17:47",5000,6367.68],["133","15 06:48:44",6367.68,6717.23],["134","15 06:56:43",6717.23,10000]]
    .map(([id,time,before,after]) => change("tg:" + id, time, before, after, "MINIMAX", "long", liuyuanSource));
  const result = buildLifecycle({ ...target(rows[4]), incomplete: true }, rows.toReversed());
  assert.deepEqual(result.changes.map(c => c.after), [85.26, 5000, 6367.68, 6717.23, 10000]);
  assert.equal(result.adds, 4);
  assert.equal(result.coverage, "partial");
});

test("ETH observations never invent an opening or duration, and discontinuities stay visible", () => {
  const rows = [
    change("obs1", "13 13:00:54", 7.703, 5.392, "ETH", "long", monitor),
    change("obs2", "14 20:15:48", 5.392, 9.39, "ETH", "long", monitor),
    change("obs3", "15 06:37:40", 9.39, 18.39, "ETH", "long", monitor),
  ];
  const result = buildLifecycle(target(rows[2]), rows);
  assert.deepEqual([result.coverage, result.initial, result.durationMs, result.maximum, result.adds, result.reductions],
    ["partial", null, null, 18.39, 2, 1]);
  const gap = buildLifecycle(target(ant[4]), [ant[0], ant[4]]);
  assert.equal(gap.coverage, "partial");
  assert.equal(gap.changes[1].gap, true);
  assert.equal(buildLifecycle({ ...target(ant[4]), quantity: 123 }, ant).coverage, "partial");
});

test("different identities, conflicting candidates, non-adjacent transitions and leverage are never merged", () => {
  for (const diff of [{at:ant[0].at+90001}, {instrument:"ANTUSDC"}, {side:"long"}, {unit:"张"}, {after:4337.65},
    {before:1}, {kind:"add"}, {observed:false}, {kind:"leverage"}]) {
    assert.equal(dedupeChanges([ant[0], { ...ant[1], ...diff }]).length, 2);
  }
  assert.equal(dedupeChanges([ant[0], ant[1], { ...ant[0], id:"other" }]).length, 3);
  assert.equal(dedupeChanges([ant[0], change("close","11 22:37:49",4337.64,0), ant[1]]).length, 3);
  assert.equal(buildLifecycle(target(ant[1]), [{...ant[0],kind:"leverage"}]).coverage, "snapshot");
});

test("snapshots supplement only adjacent known quantities, never price, long gaps or existing events", () => {
  const row = target(ant[5]), start = row.at - 60000;
  const one = { at:start, quantity:100, price:1 }, two = { at:row.at, quantity:row.quantity, price:2 };
  assert.equal(buildLifecycle(row, [], [one,two]).changes[0].observed, true);
  assert.equal(buildLifecycle(row, [], [{...one,quantity:row.quantity},two]).changes.length, 0);
  assert.equal(buildLifecycle(row, [], [{...one,at:start-86400000},two]).changes.length, 0);
  assert.equal(buildLifecycle(row, [], [one,{at:start+30000,quantity:null},two]).changes.length, 0);
  assert.equal(buildLifecycle(row, ant, [{...one,quantity:17369.82},two]).changes.length, 3);
});

test("a missing sample or a known close keeps earlier trades out of a reopened position", () => {
  const current = target(ant[5]);
  const prior = change("old", "10 12:00:00", 0, 17369.82);
  const close = change("closed", "10 12:30:00", 17369.82, 0);
  const missing = [{ at: close.at, quantity: null }];
  for (const result of [buildLifecycle(current, [prior, ant[4]], missing), buildLifecycle(current, [prior, close, ant[4]])]) {
    assert.deepEqual(result.changes.map(c => c.id), [ant[4].id]);
    assert.equal(result.initial, null);
    assert.equal(result.durationMs, null);
    assert.equal(result.coverage, "partial");
  }
  const observed = buildLifecycle(target(ant[1]), [ant[1]]);
  assert.equal(observed.coverage, "partial");
  assert.equal(observed.durationMs, null);
});

test("invalid accounts, sides, references and arbitrary feeds are rejected before reaching the archive", async () => {
  const { GET } = await import("../app/api/positions/lifecycle/route.ts");
  const valid = { account:"aoying-binance", feed:"history", instrument:"BTCUSDT", id:"signal:458406", source:signal, side:"short" };
  for (const invalid of [{account:"other"}, {feed:"changes"}, {side:"both"}, {instrument:""}, {source:""}, {id:"x".repeat(301)}]) {
    const url = "https://example.com/api/positions/lifecycle?" + new URLSearchParams({ ...valid, ...invalid });
    assert.equal((await GET(new Request(url))).status, 400);
  }
});
