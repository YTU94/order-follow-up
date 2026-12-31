import test from "node:test";
import assert from "node:assert/strict";
import { device, parseEvents, identify, preference } from "../lib/analytics/server.ts";
import { choiceKey, setActive, trackEvent, usageHeaders } from "../lib/analytics/client.ts";
import { support, supportOptions } from "../lib/support.ts";

test("donation methods honor switches and show only configured USDT networks", () => {
  const config = structuredClone(support);
  config.binancePay.enabled = config.okxPay.enabled = true;
  config.usdtChains = [{ network: "BEP20", address: "" }, { network: "TRC20", address: "   " }];
  assert.deepEqual(supportOptions(config), { methods: ["binance_pay", "okx_pay"], chains: [] });
  config.binancePay.enabled = false;
  config.usdtChains[1].address = " example ";
  assert.deepEqual(supportOptions(config), { methods: ["okx_pay", "usdt_chain"], chains: [{ network: "TRC20", address: "example" }] });
  config.okxPay.enabled = false;
  config.usdtChains = [];
  assert.deepEqual(supportOptions(config).methods, []);
});

function telemetryBrowser(t) {
  const sendBeacon = t.mock.fn(() => true);
  const fallback = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }));
  const storage = new Map();
  for (const [key, value] of Object.entries({
    navigator: { sendBeacon }, location: new URL("https://example.test/history?account=sky#private"),
    document: { hidden: false, documentElement: { lang: "en" } },
    localStorage: { getItem: key => storage.get(key) },
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  }
  setActive(true);
  t.after(() => setActive(false));
  return { sendBeacon, fallback, storage };
}

test("exchange actions and trader switches share the anonymous default and honor opt-outs on each click", async t => {
  const { sendBeacon, fallback, storage } = telemetryBrowser(t);
  const actions = [
    { event: "switch_trader", trader: "aoying", exchange: "okx" },
    { event: "cta_exchange_click", exchange: "binance", trader: "sky", symbol: "BTC", location: "position_row" },
    { event: "cta_exchange_click", exchange: "okx", trader: "aoying", location: "register_card" },
    { event: "copy_ref_code", exchange: "binance", trader: "sky", location: "register_card" },
  ];
  assert.deepEqual(usageHeaders(), {});
  const other = { event: "consensus_drilldown", symbol: "BTC" };
  for (const value of ["", "reject", "exclude", "accept", "reject", "unknown"]) {
    storage.set(choiceKey, value);
    for (const action of [...actions, other]) trackEvent(action);
  }
  storage.set(choiceKey, "accept");
  document.hidden = true;
  trackEvent(actions[1]);
  document.hidden = false;
  setActive(false);
  trackEvent(actions[1]);
  const expected = [...actions, ...actions, other];
  assert.equal(sendBeacon.mock.callCount(), expected.length);
  assert.equal(fallback.mock.callCount(), 0);
  for (const [index, call] of sendBeacon.mock.calls.entries()) {
    const [url, body] = call.arguments;
    assert.equal(url, "/api/telemetry");
    assert.equal(body.type, "application/json");
    assert.deepEqual(JSON.parse(await body.text()), { ...expected[index], path: "/history", lang: "en" });
  }
});

test("donation clicks require consent and never include the page query", async t => {
  const { sendBeacon, storage } = telemetryBrowser(t);
  const actions = [
    { event: "donate_modal_open", source: "register_card" },
    { event: "donate_method_switch", method: "usdt_chain" },
    { event: "donate_action", method: "usdt_chain", action: "copy_address" },
  ];
  for (const value of ["", "accept", "reject", "exclude"]) {
    storage.set(choiceKey, value);
    for (const action of actions) trackEvent(action);
  }
  const bodies = await Promise.all(sendBeacon.mock.calls.map(async call => JSON.parse(await call.arguments[1].text())));
  assert.deepEqual(bodies, actions.map(action => ({ ...action, path: "/history", lang: "en" })));
});

test("a refused, missing or throwing beacon falls back once to a keepalive POST", async t => {
  const { fallback } = telemetryBrowser(t);
  const action = { event: "cta_exchange_click", trader: "aoying", exchange: "okx", symbol: "ZEC", location: "position_row" };
  for (const send of [() => false, undefined, () => { throw Error("unavailable"); }]) {
    navigator.sendBeacon = send;
    trackEvent(action);
  }
  assert.equal(fallback.mock.callCount(), 3);
  for (const { arguments: [url, init] } of fallback.mock.calls) {
    assert.equal(url, "/api/telemetry");
    assert.equal(init.method, "POST");
    assert.equal(init.keepalive, true);
    assert.equal(init.body.type, "application/json");
    assert.deepEqual(JSON.parse(await init.body.text()), { ...action, path: "/history", lang: "en" });
  }
});

test("analytics only accepts bounded client actions, never claimed successes or raw fields",()=>{
  const session=crypto.randomUUID();
  const event={id:crypto.randomUUID(),name:"view",page:"overview",account:"aoying-okx",at:Date.now()};
  const parse=fields=>parseEvents({session,events:[{...event,...fields}]});
  assert.equal(parse({}).rows[0].trader,"aoying");
  assert.equal(parse({channel:"btc7875"}).rows[0].trader,"btc_xingchen");
  assert.equal(parse({channel:"mute"}).rows[0].trader,null);
  assert.ok(!("text" in parse({text:"sensitive"}).rows[0]));
  for(const name of ["follow_success","request_success","subscribe_success"])assert.equal(parse({name}),undefined);
  assert.equal(parse({at:0}),undefined);
  assert.equal(parse({account:"invalid"}),undefined);
  assert.equal(parseEvents({session,events:Array(9).fill(event)}),undefined);
});
test("exchange clicks retain only bounded dimensions and never a raw link", () => {
  const session = crypto.randomUUID();
  const click = {id:crypto.randomUUID(), name:"cta_click", page:"overview", at:Date.now(),
    location:"position_row", exchange:"binance", symbol:"1000PEPE"};
  const parse = fields => parseEvents({session,events:[{...click,...fields}]})?.rows[0];
  assert.deepEqual(parse({href:"https://example.org", account:"liuyuan"}), {...click, at:new Date(click.at).toISOString()});
  assert.equal(parse({location:"footer", exchange:"okx", symbol:null}).symbol, null);
  for (const invalid of [{location:"other"}, {exchange:"unknown"}, {symbol:null}, {symbol:"A".repeat(33)}, {symbol:"BTC?ref=id"}])
    assert.equal(parse(invalid), undefined);
  assert.ok(!("symbol" in parse({name:"view"})));
});
test("automation, prefetch and unsigned visitors are excluded",async()=>{
  const request=headers=>new Request("https://example.org",{headers});
  assert.equal(device(request({"user-agent":"Googlebot"})),null);
  assert.equal(device(request({"sec-purpose":"prefetch"})),null);
  assert.equal(device(request({"user-agent":"iPhone"})),"mobile");
  assert.equal(identify(request({cookie:"__Host-pw_usage=forged"})),undefined);
  assert.match(await preference(request({}),"reject"),/Max-Age=0;.*HttpOnly/);
});

import { statementFrom, rememberStatement } from "../lib/statement-source.ts";
import { mentions, reconciledOrders, relatedPositions, timelinePage } from "../lib/trader-timeline.ts";

test("public archive preserves author text without exposing it to previews or attributing other speakers",()=>{
  const item={id:"123",author:"@btc7875",url:"https://x.com/btc7875/status/123",postedAt:Date.now(),preview:"BTC…"};
  assert.equal(statementFrom("btc7875",item,true).linkable,false);
  assert.equal(statementFrom("statements",item,true),undefined);
  rememberStatement(item,"BTC original",true);
  const saved=statementFrom("btc7875",item);
  assert.equal(saved.body,"BTC original");
  assert.equal(saved.linkable,false);
  assert.ok(!JSON.stringify(item).includes("original"));
});
test("only unambiguous asset mentions strictly inside a single known position qualify",()=>{
  const a={ref:{instrument:"BTCUSDT",side:"long",account:"aoying-binance"},start:10,end:30,confirmed:true};
  const b={...a,ref:{...a.ref,instrument:"BTC-USDT-SWAP",account:"aoying-okx"}};
  const post={body:"做多 BTC",at:20,linkable:true};
  assert.deepEqual(relatedPositions(post,[a]),[a.ref]);
  assert.deepEqual(relatedPositions(post,[a,b]),[]);
  assert.deepEqual(relatedPositions(post,[a,{...b,start:null,confirmed:false}]),[]);
  assert.deepEqual(relatedPositions({...post,at:30},[a,{...a,start:30,end:50}]),[]);
  assert.deepEqual(relatedPositions({...post,linkable:false},[a]),[]);
  assert.ok(!mentions("@BTC https://x.com/BTC WBTC","BTC"));
  assert.ok(!mentions("ANTHROPICUSDT","ANT"));
  assert.ok(mentions("开多 ANTUSDT","ANT"));
});
test("same-time pagination, multi-fill net changes and source deduplication",()=>{
  const rows=Array.from({length:25},(_,i)=>({at:1700000000000,id:"p:x:"+i}));
  const page=timelinePage(rows,null), next=timelinePage(rows,page.next);
  assert.equal(new Set([...page.items,...next.items].map(x=>x.id)).size,25);
  const change={id:"a",instrument:"ANTUSDT",unit:"ANT",side:"long",kind:"add",before:10,after:20,at:110};
  const events=[{id:"1",source:"公开平仓信号",account:"aoying-binance",change},
    {id:"2",source:"公开监测快照",account:"aoying-binance",change:{...change,id:"b",at:120,observed:true}}];
  assert.equal(reconciledOrders(events,[]).length,1);
  assert.equal(reconciledOrders(events,[{...change,after:15},{...change,before:15}]).length,0);
  assert.equal(reconciledOrders(events,[{...change,side:"short"}]).length,1);
});

import { acknowledge, advance, afterVisit, boundary, clearMessages, firstVisit, inboxRows, pageMissing, parseVisit, visitChanges, visitPage } from "../lib/return-visit.ts";
import { applyFeedPage, mergeChanges } from "../lib/feed-page.ts";
test("per-account baselines suppress backfill, refreshes and duplicates while retaining simultaneous new events",()=>{
  const row={id:"one",kind:"add",instrument:"MINIMAXUSDT",unit:"MINIMAX",side:"long",before:10,after:12,source:"公开平仓信号",at:500,recordedAt:1001};
  const sample={changes:[row,{...row,id:"snap",observed:true,source:"公开监测快照",at:510}]};
  const first=visitChanges(sample);
  assert.equal(first.length,1);
  const base=boundary(sample,first);
  assert.deepEqual(afterVisit(first,base),[]);
  assert.deepEqual(afterVisit(sample.changes,base),[]);
  const rows=[{...row,id:"late",at:100,recordedAt:2000},{...row,id:"new",at:500,recordedAt:1002},{...row,id:"second",at:600,recordedAt:1003}];
  assert.deepEqual(afterVisit(rows,base).map(c=>c.id),["new","second"]);
  const read=advance(base,boundary({changes:rows},rows));
  assert.deepEqual(afterVisit(rows,read),[]);
  assert.deepEqual(advance(read,base),read);
  assert.equal(pageMissing({changes:rows.slice(1),nextCursor:"db:1"},base),true);
  assert.equal(pageMissing({changes:rows,nextCursor:"db:1"},base),false);
  assert.equal(visitChanges({...sample,confirmed:[{...row,id:"bn:1",source:"币安最新交易记录"}]}).length,1);
  assert.equal(visitChanges({changes:[],trades:[{at:600,increase:true}]}).length,0);
  assert.equal(visitChanges({changes:[{...row,kind:"leverage"}]}).length,0);
});

test("a first visit ignores a late batch of old changes and counts subsequent openings", () => {
  const old = Array.from({ length: 25 }, (_, i) => ({ id: String(i), at: 200 + i, kind: "open",
    instrument: "OLD" + i, side: "long", unit: "BTC", before: 0, after: 1, source: "公开平仓信号" }));
  const visit = firstVisit({ checkedAt: 100, changes: [] }, 300);
  assert.deepEqual(visitPage({ changes: old }, visit, visit.last).rows, []);
  const next = { ...old[0], id: "next", at: 301 };
  const page = visitPage({ changes: [next, ...old] }, parseVisit(JSON.stringify(visit)), visit.last);
  assert.deepEqual(page.rows.map(r => [r.change.id, r.unread]), [["next", true]]);
});

test("the first inbox batch is read even when more than 100 changes share a timestamp", () => {
  const changes = Array.from({ length: 140 }, (_, i) => ({ id: String(i), at: 300, kind: "open",
    instrument: "OLD" + i, side: "long", unit: "BTC", before: 0, after: 1, source: "公开平仓信号" }));
  const page = { changes, nextCursor: "older" };
  const visit = parseVisit(JSON.stringify(firstVisit(page, 300)));
  const first = visitPage(page, visit, visit.last);
  assert.deepEqual(first.rows, []);
  assert.equal(first.moreUnread, false);
  const next = { ...changes[0], id: "next" };
  const updated = visitPage({ changes: [next, ...changes] }, visit, visit.last);
  assert.deepEqual(updated.rows.map(row => [row.change.id, row.unread]), [["next", true]]);
});

test("the inbox preserves legacy markers, individual reads and unread gaps between pages", () => {
  const marker = at => ({ at, seen: 0, ids: [] });
  const event = (id, at) => ({ id, at, kind: "open", side: "long", instrument: id + "USDT", unit: id,
    before: 0, after: 1, source: "公开平仓信号" });
  const old = { last: marker(200), read: marker(100) };
  const visit = parseVisit(JSON.stringify(old));
  assert.deepEqual(visit.since, old.read);
  for (const raw of [null, "invalid", "{}", JSON.stringify({ ...old, read: { ...old.read, ids: [1] } })]) {
    assert.equal(parseVisit(raw), null);
  }
  const newest = event("BTC", 300), middle = event("ETH", 200), oldest = event("SOL", 150);
  const head = { changes: [newest, middle], checkedAt: 300, nextCursor: "older" };
  const first = visitPage(head, visit, old.last);
  assert.equal(first.recent, 2);
  assert.equal(first.moreUnread, true);
  // A confirmed trade can subsequently replace the observation the visitor already read.
  const single = acknowledge(visit, [newest]);
  const withTrade = { ...head, confirmed: [{ ...newest, id: "trade", source: "币安最新交易记录" }] };
  assert.equal(visitPage(withTrade, single, old.last).rows.find(row => row.change.id === "trade").unread, false);
  const listed = acknowledge(single, [middle]);
  assert.deepEqual(listed.read, old.read);
  const full = { checkedAt: 300, changes: [newest, middle, oldest] };
  const combined = applyFeedPage({ state: "fresh", snapshot: head }, { state: "fresh", snapshot: { changes: [oldest] } }, "older", mergeChanges);
  const disjoint = { state: "fresh", snapshot: { checkedAt: 450, changes: [event("DOT", 450)], nextCursor: "gap" } };
  assert.deepEqual(applyFeedPage(combined, disjoint, undefined, mergeChanges), disjoint);
  const overlap = { state: "fresh", snapshot: { ...disjoint.snapshot, changes: [...disjoint.snapshot.changes, newest] } };
  const refreshed = applyFeedPage(combined, overlap, undefined, mergeChanges);
  assert.equal(refreshed.snapshot.checkedAt, 450);
  assert.equal(refreshed.snapshot.changes.length, 4);
  assert.equal(refreshed.snapshot.nextCursor, undefined);
  const next = visitPage(full, parseVisit(JSON.stringify(listed)), old.last);
  assert.deepEqual(next.rows.filter(row => row.unread).map(row => row.change.id), ["SOL"]);
  const other = visitPage({ changes: [{ ...newest, at: 250 }] }, visit, old.last);
  const stream = inboxRows([{ profile: { key: "one" }, data: next }, { profile: { key: "two" }, data: other }]);
  assert.deepEqual(stream.map(row => [row.profile.key, row.change.at, row.unread]),
    [["one", 300, false], ["two", 250, true], ["one", 200, false], ["one", 150, true]]);
  const all = acknowledge(listed, next.rows.map(row => row.change), next.latest);
  const simultaneous = visitPage({ ...full, changes: [...full.changes, event("XRP", 300), event("LATE", 50)] }, all, next.latest);
  assert.deepEqual(simultaneous.rows.filter(row => row.unread).map(row => row.change.id), ["XRP"]);
  assert.equal(simultaneous.rows.filter(row => !row.unread).length, 3);
  const baseline = { last: next.latest, read: next.latest, since: next.latest };
  assert.deepEqual(visitPage(full, baseline, baseline.last).rows, []);
});

test("clearing the inbox hides read, unread and older pages across reloads while keeping new events", () => {
  const start = { at: 100, seen: 0, ids: [] };
  const event = (id, at) => ({ id, at, kind: "open", side: "long", instrument: id + "USDT", unit: id,
    before: 0, after: 1, source: "公开平仓信号" });
  const head = { changes: [event("BTC", 300), event("ETH", 200)], checkedAt: 300, nextCursor: "older" };
  const visit = acknowledge({ last: start, read: start }, [head.changes[0]]);
  const page = visitPage(head, visit, start);
  assert.deepEqual(page.rows.map(row => row.unread), [false, true]);
  const cleared = parseVisit(JSON.stringify(clearMessages(visit, page.latest)));
  assert.deepEqual(cleared.readIds, []);
  const empty = visitPage(head, cleared, start);
  assert.deepEqual(empty.rows, []);
  assert.equal(empty.recent, 0);
  assert.equal(empty.moreRecent || empty.moreUnread || empty.older, false);
  const changes = [event("SOL", 400), event("XRP", 300), ...head.changes, event("DOT", 150)];
  const next = visitPage({ changes }, cleared, cleared.last);
  assert.deepEqual(next.rows.map(row => [row.change.id, row.unread]), [["SOL", true], ["XRP", true]]);
  assert.equal(next.recent, 2);
  assert.deepEqual(clearMessages(cleared, start).since, cleared.since);
  const leverageOnly = { ...head, changes: [{ ...event("BTC", 450), kind: "leverage" }] };
  assert.equal(visitPage(leverageOnly, cleared, start).older, true);
  assert.deepEqual(visitChanges(head), head.changes);
});

import { matchOrderEvidence } from "../lib/order-evidence.ts";
test("MINIMAX partial signals reconcile to a single complete fill only with continuous evidence",()=>{
  const source="公开平仓信号";
  const leg=(before,after,at)=>({id:String(at),source,kind:"add",instrument:"MINIMAXUSDT",side:"long",unit:"MINIMAX",at,before,after});
  const chain=[leg(5000,6367.68,1797279467000),leg(6367.68,6717.23,1797288524000),leg(6717.23,10000,1797289003000)];
  const order={...leg(5000,10000,1797288951506),source:"币安最新交易记录"};
  assert.equal(matchOrderEvidence(chain,[order])[0].events.length,3);
  assert.equal(visitChanges({changes:chain,confirmed:[order]}).length,1);
  assert.deepEqual(matchOrderEvidence(chain.slice(1),[order]),[]);
  assert.deepEqual(matchOrderEvidence(chain,[order,{...order}]),[]);
  assert.deepEqual(matchOrderEvidence(chain,[{...order,at:order.at-200000}]),[]);
  assert.deepEqual(matchOrderEvidence(chain,[{...order,side:"short"}]),[]);
});


test("Cloudflare owns opt-in, signed batches and withdrawal, other runtimes cannot record events", async t => {
  const { neonConfig } = await import("@neondatabase/serverless");
  const { POST } = await import("../app/api/analytics/route.ts");
  const env = process.env, previous = neonConfig.fetchFunction;
  process.env = { CF_PRIVATE_SERVICE:"1", DATABASE_URL:"postgres://test:fixture@test.invalid.neon.tech/db", CRON_SECRET:"fixture" };
  t.after(() => { process.env = env; neonConfig.fetchFunction = previous; });
  const queries = [];
  neonConfig.fetchFunction = async (_, {body}) => {
    queries.push(JSON.parse(body).query);
    return Response.json({ fields:[{name:"accepted",dataTypeID:16}], rows:[["t"]] });
  };
  const origin = "https://positions.example.com";
  const post = (data,cookie="") => POST(new Request(origin+"/api/analytics", {
    method:"POST", headers:{origin,cookie,"content-type":"application/json"}, body:JSON.stringify(data),
  }));
  const batch = { session:crypto.randomUUID(), events:[{id:crypto.randomUUID(), name:"view", page:"overview", at:Date.now()}] };
  assert.equal((await post(batch)).status,403);
  const consent = await post({action:"accept"});
  const cookie = consent.headers.get("set-cookie").split(";")[0];
  assert.match(cookie,/^__Host-pw_usage=/);
  assert.equal((await post(batch,cookie)).status,200);
  assert.equal((await post(batch,cookie+"x")).status,403);
  assert.equal((await post({action:"reject"},cookie)).status,200);
  assert.match(queries[0],/INSERT INTO product_visitors/);
  assert.match(queries[1],/ON CONFLICT DO NOTHING/);
  assert.match(queries[2],/DELETE FROM product_visitors/);
  delete process.env.CF_PRIVATE_SERVICE;
  assert.equal((await post(batch,cookie)).status,404);
  assert.equal(queries.length,3);
});
