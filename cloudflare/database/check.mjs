import { addOkx, okxSchema } from "../../scripts/okx-fixture.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { archiveReader, publicStatement, restrictArchiveStatement } from "../../lib/d1-public.ts";
import { withD1 } from "../../lib/d1.ts";
import { listTraderRequests } from "../../lib/trader-request-store.ts";
import { GET as activity } from "../../app/api/activity/route.ts";
import { GET as positions } from "../../app/api/positions/route.ts";
import "./statements.mjs";
import { snapshot, verify } from "./snapshot.mjs";

const catalog = [{
  name: "example",
  columns: [{ name: "account_id", required: true }, { name: "event_id", required: true }, { name: "payload", required: false }],
  primary_key: ["account_id", "event_id"],
}];

test("preserves exact values, verifies all rows, and rejects table or content changes", () => {
  const rows = [["some'one", "9007199254740993", null], ["交易员", "2", '{"body":"\' );\n--","amount":0.000000000000012345}']];
  const { manifest, dump } = snapshot(catalog, [rows], {
    sequences: [{ sequencename: "example_id_seq", start_value: "1", last_value: "9007199254740995" }],
  });
  verify(manifest, dump);
  assert.throws(() => verify(manifest, dump.replace("9007199254740993", "9007199254740992")), /content mismatch/);
  assert.throws(() => verify(manifest, dump.replace(", NULL);", ", 'null');")), /content mismatch/);
  assert.throws(() => verify(manifest, dump.replace("9007199254740995", "9007199254740994")), /manifest differs/);
  assert.throws(() => verify(manifest, dump + "CREATE TABLE extra (id INT);"), /tables differ/);
  assert.throws(() => verify(manifest, dump + "ATTACH DATABASE ':memory:' AS other;"), /Could not load/);
  assert.throws(() => snapshot(catalog, [[["a", "2", "x".repeat(100_000)]]]), /statement length exceeded/);
});

test("request history reads only the public nomination summary through the site's archive binding", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  const reader = archiveReader({ async query({ text, params }) { return db.prepare(text).all(...params); } });
  const list = () => withD1(reader, listTraderRequests);
  assert.deepEqual(await list(), []);
  const first = "2026-12-15T06:32:43.305Z", latest = "2026-12-16T10:30:00.000Z";
  const insert = db.prepare("INSERT INTO trader_tracking_requests VALUES (?,?,?,?,?,?)");
  insert.run("okx", "10D55B51A3A16F9D", null, first, 1, null);
  insert.run("binance", "5346049371556180737", "先及格", first, 2, latest);
  assert.deepEqual(await list(), [
    { platform: "binance", traderId: "5346049371556180737", name: "先及格", submissionCount: 2, lastSubmittedAt: latest },
    { platform: "okx", traderId: "10D55B51A3A16F9D", name: null, submissionCount: 1, lastSubmittedAt: first },
  ]);
  for (const text of ["SELECT * FROM trader_tracking_requests", "SELECT signature FROM trader_request_challenges"]) {
    assert.throws(() => reader.query({ text, params: [] }), /Invalid archive read/);
  }
});

test("one indexed archive query serves an account switch, preserving sources, mixed close events and cursors", async t => {
  addOkx(t);
  const db = new DatabaseSync(":memory:");
  const original = process.env;
  process.env = { ...original, CF_ARCHIVE_READER: "1" };
  t.after(() => { db.close(); process.env = original; });
  db.exec(okxSchema());
  db.exec(readFileSync(new URL("./event-page-indexes.sql", import.meta.url), "utf8"));
  let queries = 0;
  const client = archiveReader({ async query({ text, params }) { queries++; return db.prepare(text).all(...params); } });
  const time = new Date().toISOString(), now = Date.parse(time), source = "OKX 公开接口";
  const row = { id: "current", instrument: "BTC-USDT-SWAP", side: "long", quantity: 0.000023, unit: "BTC", openedAt: now - 5000, entry: 100 };
  const current = { state: "fresh", snapshot: { positions: [row], source, updatedAt: time } };
  const progress = { checkedAt: time, current, history: { source, updatedAt: time, ready: true, state: "fresh" } };
  const feed = db.prepare("INSERT INTO watch_feed(feed_key,packet) VALUES(?,?)");
  for (const account of ["aoying-okx", "liuyuan"]) feed.run("job/trader-position-archive/" + account, JSON.stringify(progress));
  feed.run("copy-trades/liuyuan", JSON.stringify({ state: "fresh", snapshot: { checkedAt: now, trades: [
    { instrument: "BTCUSDT", side: "long", unit: "BTC", quantity: 0.1, increase: true, at: now },
  ] } }));
  const insert = db.prepare("INSERT INTO position_events(account_key,source,source_event_id,kind,event_at,event) VALUES(?,?,?,?,?,?)");
  for (let i = 1; i <= 34; i++) {
    const id = String(i), at = now - 1000, kind = i === 34 ? "leverage" : "close";
    const event = { id, source: i === 3 ? "监测平仓记录" : source, kind, at };
    if (i % 2 && kind === "close") event.close = { ...row, id, closedAt: at };
    if ((i % 2 === 0 || i === 33) && kind === "close") event.change = { id, kind, instrument: row.instrument, at };
    if (kind === "leverage") event.leverage = { instrument: row.instrument, side: "long", before: 2, after: 3 };
    insert.run("aoying-okx", event.source, id, kind, time, JSON.stringify(event));
  }
  const get = async (account, feed, cursor = "") => {
    const url = "https://example.test/api/positions?" + new URLSearchParams({ account, feed, cursor });
    return (await withD1(client, () => positions(new Request(url)))).json();
  };
  const overview = await get("aoying-okx", "overview");
  assert.equal(queries, 1);
  assert.equal(overview.current.state, "fresh");
  assert.deepEqual(overview.current.snapshot.positions[0]._units.quantity, ["23", 6]);
  assert.deepEqual(overview.changes.snapshot.changes.slice(0, 3).map(row => row.id), ["34", "33", "32"]);
  assert.ok(overview.changes.snapshot.trades.some(trade => !trade.increase));
  const binance = await get("liuyuan", "overview");
  assert.equal(queries, 2);
  assert.equal(binance.changes.snapshot.trades[0].instrument, "BTCUSDT");
  const first = await get("aoying-okx", "history");
  assert.equal(queries, 3);
  assert.equal(first.snapshot.source, "公开历史归档");
  const next = await get("aoying-okx", "history", first.snapshot.nextCursor);
  assert.equal(queries, 4);
  assert.deepEqual([...first.snapshot.positions, ...next.snapshot.positions].map(row => row.id),
    Array.from({ length: 17 }, (_, i) => String(33 - 2 * i)));
  assert.deepEqual((await get("liuyuan", "history", first.snapshot.nextCursor)).snapshot.positions, []);
  assert.deepEqual((await get("aoying-okx", "changes")).snapshot, overview.changes.snapshot);
  for (const [name, index, args] of [["historyPage", "settlement", []], ["changesPage", "changes", []], ["overviewPage", "settlement", [true]]]) {
    const { text, params } = restrictArchiveStatement(publicStatement(name, "aoying-okx", null, ...args));
    const plan = db.prepare("EXPLAIN QUERY PLAN " + text).all(...params).map(row => row.detail).join("\n");
    assert.match(plan, new RegExp("USING INDEX position_events_" + index + "_page"));
    assert.doesNotMatch(plan, /SCAN position_events|TEMP B-TREE FOR ORDER BY/);
    assert.ok(db.prepare("EXPLAIN " + text).all(...params).every(op => !String(op.p4).startsWith("json_type(")), name);
  }
  const byKind = db.prepare("EXPLAIN QUERY PLAN SELECT archive_id FROM site_position_events WHERE account_key=? AND kind=? AND source_event_id IS NOT NULL ORDER BY event_at DESC,archive_id DESC").all("aoying-okx", "close");
  assert.match(byKind.map(row => row.detail).join("\n"), /USING INDEX position_events_archive_kind/);
});

test("history prices use the full fresh book on both pages and never substitute a monitored mark", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  t.mock.property(process, "env", { ...process.env, CF_ARCHIVE_READER: "1" });
  db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  let queries = 0;
  const client = archiveReader({ async query({ text, params }) { queries++; return db.prepare(text).all(...params); } });
  const get = async (feed, cursor = "") => {
    const url = "https://example.test/api/positions?" + new URLSearchParams({ account: "liuyuan", feed, cursor });
    return (await withD1(client, () => positions(new Request(url)))).json();
  };
  const now = Date.now(), time = new Date(now).toISOString();
  const feed = db.prepare("INSERT OR REPLACE INTO watch_feed(feed_key,packet) VALUES(?,?)");
  feed.run("job/trader-position-archive/liuyuan", JSON.stringify({ checkedAt: time, current: { state: "unsupported", snapshot: null },
    history: { source: "监测平仓记录", updatedAt: time, ready: true, state: "fresh" } }));
  const trades = [];
  const insert = db.prepare("INSERT INTO position_events(account_key,source,source_event_id,kind,event_at,event) VALUES(?,?,?,?,?,?)");
  for (let i = 0; i < 16; i++) {
    const id = String(i), at = now - i * 120000, source = i === 1 ? "币安仓位历史" : "监测平仓记录";
    const position = { instrument: "ETHUSDT", side: "short", unit: "ETH" };
    const change = { id, at, ...position, kind: "close", before: 2, after: 0 };
    const close = { id, ...position, closedAt: at, quantity: 2, price: 99 };
    insert.run("liuyuan", source, id, "close", new Date(at).toISOString(), JSON.stringify({ source, id, at, kind: "close", change, close }));
    if (i === 0 || i === 15) trades.push({ ...position, increase: false, quantity: 2, at: at - 73000, price: 120 + i });
  }
  const save = checkedAt => feed.run("copy-trades/liuyuan", JSON.stringify({ state: "fresh", snapshot: { checkedAt,
    trades: [...Array(20).fill({ ...trades[0], at: now, instrument: "BTCUSDT" }), ...trades] } }));
  save(now);
  const head = (await get("overview")).changes.snapshot;
  assert.equal(queries, 1);
  assert.equal(head.trades.length, 20);
  assert.deepEqual(head.changes.slice(0, 3).map(row => row.executionPrice), [120, 99, undefined]);
  const next = (await get("changes", head.nextCursor)).snapshot;
  assert.equal(queries, 2);
  assert.equal(next.changes[0].executionPrice, 135);
  assert.equal(next.trades, undefined);
  assert.deepEqual((await get("changes")).snapshot, head);
  save(now - 600000);
  assert.equal((await get("overview")).changes.snapshot.changes[0].executionPrice, undefined);
});

test("X keeps verified media, strips legacy URLs and pages only the selected account in one read", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  t.mock.property(process, "env", { ...process.env, CF_ARCHIVE_READER: "1" });
  db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  let calls = 0;
  const client = archiveReader({ async query({ text, params }) { calls++; return db.prepare(text).all(...params); } });
  const get = async (channel, cursor = 0) => (await withD1(client, () => activity(new Request(
    "https://example.test/api/activity?" + new URLSearchParams({channel,cursor}))))).json();
  const insert = db.prepare("INSERT INTO public_statements(channel,post_id,trader,author,body,excerpt,linkable,url,posted_at) VALUES(?,?,?,?,?,0,1,?,?)");
  const now = Date.now(), updatedAt = new Date(now).toISOString();
  for (const [channel,trader,author] of [["x","aoying","thankUcrypto"],["btc7875","btc_xingchen","btc7875"]]) {
    const url = "https://x.com/" + author + "/status/";
    const items = [{ id:"100000000",postedAt:now,url:url+"100000000",author:"@"+author,
      images:[channel === "x" ? "https://www.qwer22.com/old" : "https://pbs.twimg.com/media/good.jpg"] }];
    db.prepare("INSERT INTO watch_feed(feed_key,packet) VALUES(?,?)").run("activity/"+channel, JSON.stringify({
      state:"fresh",poll:{checkedAt:updatedAt},snapshot:{items,updatedAt,nextCursor:"70"},
      media:{"100000001":{images:["https://pbs.twimg.com/media/"+channel+".jpg"]},
        "100000002":{token:"private-token",failures:1},"100000003":{images:["https://www.qwer22.com/old"]},
        "100000032":{images:["https://pbs.twimg.com/media/older.jpg"]}} }));
    for (let i = 0; i < 33; i++) {
      const id = String(100000000+i);
      insert.run(channel,id,trader,"@"+author,author+" body",url+id,new Date(now-i*1000).toISOString());
    }
  }
  for (const channel of ["x","btc7875"]) {
    const head = (await get(channel)).snapshot;
    assert.equal(head.items.length,30);
    assert.equal(head.checkedAt,updatedAt);
    assert.equal(head.items[0].images.length,channel === "x" ? 0 : 1);
    assert.deepEqual(head.items[1].images,["https://pbs.twimg.com/media/"+channel+".jpg"]);
    assert.ok(!JSON.stringify(head).includes("private-token"));
    assert.ok(!JSON.stringify(head).includes("qwer22"));
    const next = (await get(channel,head.nextCursor)).snapshot;
    assert.deepEqual(next.items.at(-1).images,["https://pbs.twimg.com/media/older.jpg"]);
    const all = [...head.items,...next.items];
    assert.equal(next.nextCursor,undefined);
    assert.equal(all.length,33);
    assert.equal(new Set(all.map(i=>i.id)).size,33);
    assert.ok(all.every(i=>i.author===head.items[0].author));
  }
  assert.equal(calls,4);
  db.exec("INSERT INTO cf_jobs(job,owner) VALUES('x','cloudflare'); UPDATE d1_cutover SET accepting_writes=1");
  const enable = readFileSync(new URL("../collector/enable-x.sql",import.meta.url),"utf8");
  db.exec(enable);
  db.exec(enable);
  assert.equal(db.prepare("SELECT owner FROM cf_jobs WHERE job='btc7875'").get().owner,"cloudflare");
});

test("trader profiles bound archive reads, share only historical samples and retain failure fallback", async t => {
  addOkx(t);
  const { readTraderTopic } = await import("../../lib/topic-data.ts");
  const { findTopic } = await import("../../lib/topics.ts");
  const { traderProfile } = await import("../../lib/catalog.ts");
  const { d1Timestamp } = await import("../../lib/d1.ts");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  t.mock.property(process, "env", { ...process.env, CF_ARCHIVE_READER: "1" });
  const now = Date.parse("2026-12-20T08:00Z"), day = 86400000;
  t.mock.timers.enable({ apis: ["Date"], now });
  db.exec(okxSchema());
  const feed = db.prepare("INSERT OR REPLACE INTO watch_feed(feed_key,packet) VALUES(?,?)");
  const trade = { instrument: "BTCUSDT", side: "long", quantity: 1, unit: "BTC", leverage: 5 };
  function progress(key, positions = [], ready = true) {
    const time = new Date().toISOString();
    feed.run("job/trader-position-archive/" + key, JSON.stringify({ checkedAt: time,
      current: { state: "fresh", snapshot: { positions, updatedAt: time } },
      history: { source: "公开平仓信号", updatedAt: time, ready, state: "fresh" } }));
  }
  const insert = db.prepare("INSERT INTO position_events(account_key,source,source_event_id,kind,event_at,event) VALUES(?,?,?,?,?,?)");
  function event(key, id, at, kind = "close") {
    const source = "公开平仓信号";
    const change = { ...trade, id, kind, at, before: kind === "open" ? 0 : 1, after: kind === "open" ? 1 : 0 };
    const close = kind === "close" ? { ...trade, id, closedAt: at } : undefined;
    insert.run(key, source, id, kind, d1Timestamp(new Date(at).toISOString()), JSON.stringify({ source, change, close }));
  }
  for (const key of ["aoying-binance", "aoying-okx", "sky"]) progress(key);
  event("aoying-binance", "start", now - 90 * day, "open");
  event("aoying-binance", "end", now - day);
  event("aoying-okx", "other", now - 30 * day);
  event("sky", "own", now);
  event("sky", "future", now + day);
  event("liuyuan", "unrelated", now);
  let samples = 0, history = 0, fail = false;
  const client = archiveReader({ async query({ text, params }) {
    if (text.includes("AS accountKey")) {
      samples++;
      if (fail) throw Error("archive unavailable");
      const plan = db.prepare("EXPLAIN QUERY PLAN " + text).all(...params).map(row => row.detail).join("\n");
      assert.match(plan, /position_events_archive_page .*account_key=\? AND event_at>\? AND event_at<\?/);
      assert.doesNotMatch(plan, /json_each/);
    }
    if (text.includes("min(source)")) history++;
    return db.prepare(text).all(...params);
  } });
  const read = (slug, closed = false, platform) => withD1(client, () =>
    readTraderTopic(findTopic(["trader", slug]), traderProfile(slug, platform), closed));
  const [first, concurrent] = await Promise.all([read("aoying"), read("aoying", false, "okx")]);
  assert.deepEqual(first.stats, concurrent.stats);
  assert.equal(first.stats.partial, false);
  assert.equal(first.stats.closed, 2);
  assert.equal(first.stats.medianMs, 89 * day);
  const overview = await withD1(client, () => positions(new Request("https://example.com/api/positions?account=aoying-okx&feed=overview&stats=1")));
  assert.equal(overview.status, 200);
  const data = await overview.json();
  assert.deepEqual(data.stats, JSON.parse(JSON.stringify(first.stats)));
  assert.equal(data.current.state, "fresh");
  assert.ok(data.changes.snapshot);
  assert.equal(data.closed, undefined);
  assert.deepEqual([samples, history], [1, 0]);
  t.mock.timers.tick(60_000);
  progress("aoying-binance", [trade]);
  progress("aoying-okx", [], false);
  const hit = await read("aoying");
  assert.equal(hit.stats.closed, 1);
  assert.equal(hit.stats.current, 1);
  assert.equal(hit.stats.medianMs, null);
  assert.equal(hit.stats.partial, true);
  assert.deepEqual([samples, history], [1, 0]);
  assert.equal((await read("aoying", true)).closed.snapshot.positions[0].id, "end");
  assert.deepEqual([samples, history], [1, 1]);
  assert.equal((await read("sky")).stats.closed, 1);
  assert.deepEqual([samples, history], [2, 1]);
  t.mock.timers.tick(60_000);
  fail = true;
  const degraded = await read("aoying");
  assert.equal(degraded.stats.partial, true);
  assert.equal(degraded.stats.closed, 1);
  assert.deepEqual([samples, history], [3, 3]);
  fail = false;
  progress("aoying-okx");
  event("aoying-binance", "late", now - 1000);
  const recovered = await read("aoying");
  assert.equal(recovered.stats.partial, false);
  assert.equal(recovered.stats.closed, 2);
  assert.deepEqual([samples, history], [4, 3]);
});

test("retired OKX snapshots stay archived but are not served or included in active accounts", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
    db.exec("INSERT INTO watch_feed(feed_key,packet) VALUES('job/trader-position-archive/aoying-okx','{}')");
    assert.equal(db.prepare("SELECT count(*) n FROM site_watch_feed").get().n, 0);
    assert.equal(db.prepare("SELECT count(*) n FROM watch_feed").get().n, 1);
    const response = await positions(new Request("https://example.test/api/positions?account=aoying-okx&feed=current"));
    assert.equal(response.status, 400);
  } finally { db.close(); }
});

test("onboarding seeds only a held job, preserves live progress and verifies all catalog view grants", async () => {
  const { profiles } = await import("../../lib/catalog.ts");
  const sql = name => readFileSync(new URL(name + ".sql", import.meta.url), "utf8");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(sql("schema"));
    for (const { key,platform } of profiles) {
      assert.match(key,/^[a-z0-9_-]+$/);
      const init = sql("trader-baseline").replaceAll("<key>",key);
      const check = db.prepare(sql("check-trader").replaceAll("<key>",key));
      db.exec(init);
      const row = check.get();
      assert.deepEqual([row.owner,row.slot,row.current_state,row.directions],["hold",-1,"unavailable",null]);
      assert.ok(Number.isFinite(Date.parse(row.checked_at)));
      db.prepare("INSERT INTO position_snapshots(account_key,source,observed_at,snapshot) VALUES(?,'test','now','{}')").run(key);
      db.prepare(`INSERT INTO position_events(account_key,source,source_event_id,kind,event_at,event)
        VALUES(?,'test','1','close','now','{"close":{}}')`).run(key);
      db.prepare("INSERT INTO watch_daily(day,feed_key,packet) VALUES(date('now','+8 hours','-1 day'),?,'{}')").run("consensus/close/"+key);
      assert.equal(check.get().snapshots,1);
      assert.equal(check.get().unique_closes,1);
      assert.ok(db.prepare("SELECT 1 FROM site_watch_daily WHERE feed_key=?").get("consensus/close/"+key));
      if (platform === "币安") {
        db.prepare("INSERT INTO watch_feed(feed_key,packet) VALUES(?,?)").run("copy-trades/"+key,'{"state":"fresh"}');
        assert.equal(check.get().book_state,"fresh");
      }
      db.prepare("UPDATE cf_jobs SET owner='cloudflare',slot=42 WHERE job=?").run(key);
      db.prepare("UPDATE watch_feed SET packet=? WHERE feed_key=?").run('{"history":{"cursor":"saved"}}',"job/trader-position-archive/"+key);
      db.exec(init);
      const saved = check.get();
      assert.deepEqual([saved.owner,saved.slot,saved.cursor],["cloudflare",42,"saved"]);
    }
  } finally { db.close(); }
});

test("close lookup seeks by JSON ID and a missing openedAt bounds events and samples to 90 days", async t => {
  const { readPositionLifecycle } = await import("../../lib/trader-archive.ts");
  const { profiles } = await import("../../lib/catalog.ts");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("./arch-p0-indexes.sql", import.meta.url), "utf8"));
  const profile = profiles.find(p => p.key === "btc_xingchen");
  const at = Date.parse("2026-11-01T00:00:00Z");
  const row = { id:"123", instrument:"BTC-USDT-SWAP", side:"long", unit:"BTC", quantity:1, closedAt:null, source:"OKX 公开接口" };
  const snapshot = { positions:[row], updatedAt:new Date(at).toISOString(), source:row.source };
  db.prepare("INSERT INTO watch_feed(feed_key,packet) VALUES(?,?)").run("job/trader-position-archive/" + profile.key,
    JSON.stringify({ current:{ state:"fresh", snapshot } }));
  const queries = [];
  const reader = archiveReader({ async query(stmt) {
    queries.push(stmt);
    return db.prepare(stmt.text).all(...stmt.params);
  } });
  assert.ok(await withD1(reader, () => readPositionLifecycle(profile, "current", row)));
  const [position, events, samples] = queries;
  const plan = db.prepare("EXPLAIN QUERY PLAN " + position.text).all(...position.params);
  assert.match(plan.map(p => p.detail).join(" "), /position_events_close_id.*<expr>=\?/);
  for (const lower of [events.params[1], samples.params[2]]) assert.equal(at - Date.parse(lower), 90 * 86400000);
});
