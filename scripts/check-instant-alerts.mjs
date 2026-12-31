import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { profiles } from "../lib/catalog.ts";
import { withD1, d1Timestamp } from "../lib/d1.ts";
import { encryptCredentials } from "../lib/notifications/credentials.ts";
import { deliverWebhooks } from "../lib/notifications/delivery.ts";
import { assess, cooldownSeconds, notificationOptions, notified } from "../lib/notifications/policy.ts";
import { observe } from "../lib/telegram/poller.ts";
import { deliverAlerts } from "../lib/telegram/notifier.ts";
import { samplePositions } from "../lib/telegram/observations.ts";
import { binanceReplaySource } from "../lib/model.ts";
import { GET, POST } from "../app/api/notifications/route.ts";

const profile = profiles.find(p => p.key === "aoying-okx");
const webhook = "https://oapi.dingtalk.com/robot/send?access_token=" + "a".repeat(64);
const legacy = { webhook, keyword: "DT", thresholdPct: 5 };
const position = (asset, quantity, side = "long") => ({ id: asset, instrument: asset + "-USDT-SWAP", unit: "张", quantity,
  side, currency: "USDT", entry: 53, leverage: 5, margin: 5, openedAt: null });
const snapshot = (at, positions) => ({ source: "OKX 公开接口", updatedAt: new Date(at).toISOString(), positions, account: { equity: 1000, currency: "USDT" } });

function fixture(t, run) {
  t.mock.property(process, "env", { ...process.env, SITE_URL: "https://example.com", NOTIFICATION_CREDENTIALS_KEY: "8a".repeat(32),
    TELEGRAM_BOT_TOKEN: "fixture" });
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../cloudflare/database/schema.sql", import.meta.url), "utf8"));
  t.after(() => db.close());
  const query = ({ text, params }) => db.prepare(text).all(...params);
  const sql = { query: async stmt => query(stmt), batch: async list => list.map(stmt => {
    const results = query(stmt);
    return { results, meta: db.prepare("SELECT changes() AS changes").get() };
  }) };
  const start = Date.now() - 600_000;
  const created = d1Timestamp(new Date(start - 60000).toISOString());
  const add = (chat, provider, settings) => db.prepare(`INSERT INTO notification_channels
    (chat_id,provider,credentials,credential_hash,target_id,min_change_pct,revision,created_at,last_notified_at)
    VALUES(?,?,?,'fixture','aoying',?,'v1',?,?)`).run(chat,provider,encryptCredentials(settings,chat,provider),String(settings.thresholdPct ?? 10),created,created);
  add("123", "dingtalk", legacy);
  const messages = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    messages.push({ url, ...JSON.parse(init.body) });
    return Response.json({ errcode: 0 });
  });
  const diff = (minute, before, after) => observe(profile,true,false,{
    before: snapshot(start + minute * 60000 - 30000,before), after: snapshot(start + minute * 60000,after),
  });
  const tick = async (...args) => { await diff(...args); await deliverWebhooks(); };
  return withD1(sql, () => run({ db, messages, diff, tick, add, created }));
}

test("legacy DT 5% subscription sends BTC at 12:00, a tiny ZEC open at 12:02 and +100% at 12:03", t => fixture(t, async ({ tick,messages }) => {
  const btc = position("BTC", 110), zec = position("ZEC", 10);
  await tick(0,[position("BTC",100)],[btc]);
  await tick(2,[btc],[btc,zec]);
  assert.equal(messages.length,2);
  assert.match(messages[0].markdown.text,/100 → 110/);
  assert.match(messages[1].markdown.text,/🆕【新开头仓】熬鹰 · OKX \| 开多 ZEC/);
  assert.match(messages[1].markdown.text,/【DT】[\s\S]*开仓均价[\s\S]*北京时间[\s\S]*trader\/aoying/);
  assert.match(messages[1].markdown.text,/保证金占权益.*0.5%/);
  assert.equal(messages[1].url,webhook);
  await tick(2.5,[btc,zec],[btc,position("ZEC",10.4)]);
  assert.equal(messages.length,2);
  await tick(3,[btc,position("ZEC",10.4)],[btc,position("ZEC",20)]);
  assert.match(messages[2].markdown.text,/🔥【加仓确认】[\s\S]*10 → 20 张（\+100%）/);
  await tick(3,[btc,position("ZEC",10.4)],[btc,position("ZEC",20)]);
  assert.equal(messages.length,3);
}));

test("cold baseline, cumulative steps, aggregate opens, a flip and a close share the signed DingTalk sender", t => fixture(t, async ({ tick,db,messages,add }) => {
  db.exec("DELETE FROM notification_channels");
  add("124","dingtalk",{ url: webhook, secret:"SEC-test", keyword:"盯仓", thresholdPct:5 });
  const btc = quantity => position("BTC",quantity);
  await tick(0,[btc(100)],[btc(102)]);
  await tick(1,[btc(102)],[btc(104)]);
  assert.equal(messages.length,0);
  await tick(2,[btc(104)],[btc(105)]);
  assert.match(messages[0].markdown.text,/100 → 105 张（\+5%）/);
  const tiny = position("ZEC",0.00001), eth=position("ETH",9);
  await tick(2.5,[btc(105)],[btc(105),tiny,eth]);
  assert.equal(messages.length,2);
  assert.equal(messages[1].markdown.text.match(/新开头仓/g).length,2);
  await tick(3,[btc(105),tiny,eth],[btc(105),position("ZEC",1,"short")]);
  assert.equal(messages.length,3);
  assert.match(messages[2].markdown.text,/反手/);
  assert.match(messages[2].markdown.text,/平仓提醒/);
  assert.doesNotMatch(messages[2].markdown.text,/新开头仓/);
  for (const message of messages) {
    assert.match(message.markdown.text,/【盯仓】/);
    assert.match(message.url,/&timestamp=\d+&sign=./);
  }
}));

test("one robot shared by two subscriptions receives one aggregate with both keywords", t => fixture(t, async ({ add,tick,messages }) => {
  add("998","dingtalk",{url:webhook,keyword:"仓位"});
  await tick(0,[],[position("BTC",2),position("ZEC",1)]);
  assert.equal(messages.length,1);
  assert.match(messages[0].markdown.text,/【DT】/);
  assert.match(messages[0].markdown.text,/【仓位】/);
}));

test("a later net change cancels a deferred increase and preserves the accepted quantity", t => fixture(t, async ({ db,tick,messages }) => {
  const btc = qty => [position("BTC",qty)];
  await tick(0,[],btc(100));
  await tick(1,btc(100),btc(110));
  assert.equal(messages.length,1);
  assert.equal(db.prepare("SELECT count(*) n FROM notification_deliveries WHERE NOT finished").get().n,1);
  await tick(1.5,btc(110),btc(99));
  assert.equal(messages.length,1);
  await tick(2,btc(99),btc(95));
  assert.match(messages[1].markdown.text,/100 → 95 张（-5%）/);
}));

test("overlapping deliveries isolate a stalled hook and 500, and never replay accepted or uncertain sends", t => fixture(t, async ({ db,add,diff,created }) => {
  add("125","bark",{url:"https://api.day.app/abcdefghijklmno"});
  add("126","pushplus",{token:"a".repeat(32)});
  db.exec("INSERT INTO telegram_subscribers(chat_id) VALUES('123')");
  db.prepare("INSERT INTO trader_subscriptions(chat_id,target_id,created_at) VALUES('123','aoying',?)").run(created);
  const { promise, reject } = Promise.withResolvers();
  const sent = [];
  globalThis.fetch.mock.mockImplementation(async (url, init) => {
    assert.ok(init.signal instanceof AbortSignal);
    const host = new URL(url).host;
    sent.push(host);
    if (host === "api.day.app") return promise;
    if (host === "www.pushplus.plus") return new Response("",{status:500});
    return Response.json({errcode:0,ok:true});
  });
  await diff(0,[],[position("ZEC",1)]);
  const delivery = Promise.all([deliverWebhooks(),deliverAlerts(),deliverWebhooks(),deliverAlerts()]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent.sort(),["api.day.app","api.telegram.org","oapi.dingtalk.com","www.pushplus.plus"]);
  reject(new DOMException("timeout","TimeoutError"));
  await delivery;
  await deliverWebhooks();
  await deliverAlerts();
  assert.equal(sent.length,4);
  assert.equal(db.prepare("SELECT count(*) n FROM notification_deliveries WHERE NOT finished AND due_at='infinity'").get().n,2);
}));

test("sliding robot budget leaves the 21st lifecycle event queued", t => fixture(t, async ({ tick,db,messages }) => {
  const positions = [];
  for (let i=0;i<21;i++) {
    const previous = [...positions];
    positions.push(position("C"+i,1));
    await tick(i/10, previous, positions);
  }
  assert.equal(messages.length,20);
  assert.equal(db.prepare("SELECT count(*) n FROM notification_deliveries WHERE NOT finished AND due_at<>'infinity'").get().n,1);
}));

test("subscription flags survive reopening, edits keep a 5% threshold and keyword, new channels default to 10%", t => fixture(t, async ({ db }) => {
  const url = "https://example.com/api/notifications";
  assert.equal((await GET(new Request(url))).headers.has("set-cookie"), false);
  let device = "";
  const request = data => POST(new Request(url,{ method:"POST", headers:{Cookie:device,Origin:"https://example.com","Content-Type":"application/json"},
    body: JSON.stringify({action:"save",device:true,provider:"dingtalk",targetIds:["aoying"],...data}) }));
  const created = await request({url:webhook,keyword:"提醒"});
  device = created.headers.getSetCookie()[0].split(";")[0];
  const initial = (await created.json()).channels[0];
  assert.equal(initial.minChangePct,10);
  assert.equal(initial.notifyLifecycle && initial.notifyPositionChange,true);
  const edit = { id:initial.id,url:"",minChangePct:5,notifyLifecycle:false };
  assert.equal((await request({...edit,notifyPositionChange:false})).status,400);
  assert.equal((await request({...edit,notifyLifecycle:"false"})).status,400);
  assert.equal((await request(edit)).status,200);
  const saved = (await (await GET(new Request(url,{headers:{Cookie:device}}))).json()).channels[0];
  assert.deepEqual([saved.minChangePct,saved.keyword,saved.notifyLifecycle,saved.notifyPositionChange],[5,"提醒",false,true]);
  assert.ok(db.prepare("SELECT count(*) n FROM notification_channels").get().n);
}));

test("replay needs verified evidence and matching settlement, options and exact break threshold work independently", () => {
  assert.equal(cooldownSeconds("45"),45);
  assert.deepEqual(notificationOptions({notifyPositionChange:null,notifyLifecycle:null}),{notifyPositionChange:true,notifyLifecycle:true});
  const row = { ...position("BTC",10), openedAt:1000, sizeEvidence:"verified" };
  const sample = (t,positions,prev,settled={}) => samplePositions(profile,{...snapshot(t,positions),source:binanceReplaySource,replay:{settled}},prev);
  const first = sample(1000,[]);
  const pending = sample(2000,[{...row,sizeEvidence:"pending"}],first.next);
  assert.equal(pending.events.length,0);
  assert.equal(sample(2500,[row],pending.next).events[0].kind,"open");
  const opened = sample(2000,[row],first.next);
  const [open] = opened.events;
  assert.equal(open.kind,"open");
  assert.equal(open.estimated,true);
  assert.equal(sample(3000,[],opened.next).events.length,0);
  assert.equal(sample(3000,[],opened.next,{"BTC-USDT-SWAP:long":1000}).events[0].kind,"close");
  const anchors = {};
  assert.equal(assess(open,anchors,100,120000,{notifyLifecycle:false}).alert,undefined);
  notified(anchors,open);
  const [add] = sample(3000,[{...row,quantity:13}],opened.next).events;
  assert.equal(assess(add,anchors,5,120000).alert.breakCooldown,true);
  assert.equal(assess(add,anchors,20,120000).due,122000);
  assert.equal(assess(add,anchors,5,120000,{notifyPositionChange:false}).alert,undefined);
});
