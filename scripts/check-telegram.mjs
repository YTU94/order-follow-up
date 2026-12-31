import { addOkx } from "./okx-fixture.mjs";
import assert from "node:assert/strict";
import { testD1 } from "./d1-fixture.mjs";
import { allTradersTarget, deepLink, targetById, appLink } from "../lib/telegram/targets.ts";
import { parseAction, processUpdate } from "../lib/telegram/webhook.ts";
import { followExitEvents, messageFor, observationEvents, prepareEvent, quantities, telegramEvents } from "../lib/telegram/events.ts";
import { profiles } from "../lib/catalog.ts";
import { enqueueD1 } from "../lib/telegram/d1-enqueue.ts";
import { marketJson, parseMarketJson } from "../lib/market-storage.ts";
import { deliverAlerts, deliverFollowExits } from "../lib/telegram/notifier.ts";
import { deliverWebhooks } from "../lib/notifications/delivery.ts";
import { encryptCredentials } from "../lib/notifications/credentials.ts";

const target = targetById("aoying");
assert.equal(deepLink(target.slug, "positionWatchUp_bot"), "https://t.me/positionWatchUp_bot?start=sub_aoying");
assert.equal(parseAction("threshold_btc_xingchen_20",true).threshold,20);
assert.equal(parseAction("threshold_btc_99",true).cmd,"help");
assert.equal(parseAction("/open_notif", false).cmd, "open_notif");
assert.equal(parseAction("/close_notif", false).cmd, "close_notif");
assert.equal(parseAction("/close_notif", true).cmd, "help");
assert.equal(targetById("long"),undefined);
assert.throws(()=>appLink("//example.org/other"));
const profile=profiles.find(p=>p.key==="aoying-binance"), stamp = Date.now();
const obs=(n,at)=>({source:"public",at:new Date(at).toISOString(),holdings:n?[{instrument:"BTCUSDT",side:"long",unit:"BTC",quantity:n}]:[]});
const prev=obs(100,stamp-120000), next=obs(80,stamp);
assert.deepEqual(observationEvents(profile,undefined,next),[]);
assert.deepEqual(observationEvents(profile,{...prev,source:"other"},next),[]);
const changes=observationEvents(profile,prev,next); assert.deepEqual(changes.map(e=>e.targetId),["aoying","btc"]);
const allEvents = telegramEvents(changes);
assert.deepEqual(allEvents.map(e => e.targetId), ["aoying", "btc", allTradersTarget]);
assert.equal(allEvents.at(-1).eventKey, changes[0].eventKey);
assert.equal(allEvents.at(-1).detailUrl, "/trader/aoying");
assert.equal(changes[0].changePct,-20);
assert.equal(observationEvents(profile,obs(0,stamp-3000),next)[0].changePct,100);
assert.equal(observationEvents(profile,prev,obs(0,stamp))[0].changePct,-100);
assert.equal(observationEvents(profile,prev,obs(120,stamp))[0].action,"加仓");
assert.equal(quantities({positions:[{quantity:null}]}),null);
const legacy = messageFor({ ...changes[0], position: undefined, targetName: "<trader>", summary: "<unsafe> &" });
assert.match(legacy.text, /【&lt;trader&gt;】.*【详情】<\/b>&lt;unsafe&gt; &amp;/s);
assert.ok(legacy.reply_markup.inline_keyboard[0][0].url.endsWith("/trader/aoying"));

const okx = addOkx();
const source = "OKX 公开接口";
const row = { id: "1", instrument: "ETH-USDT-SWAP", side: "short", unit: "张", quantity: 125,
  currency: "USDT", leverage: 10, entry: 3200, price: 3290, margin: 400, pnl: -112.5, roi: -.28125,
  openedAt: Date.parse("2026-12-15T14:20:00Z"), closedAt: null };
const at = "2026-12-15T15:14:00.000Z";
const before = { at: "2026-12-15T15:12:00.000Z", source, holdings: parseMarketJson(marketJson(quantities({ source, positions: [row] }))) };
const close = { at, source, holdings: [] };
const [closed, ethClosed] = observationEvents(okx, before, close);
assert.equal(closed.detailUrl, "/trader/aoying?platform=okx");
assert.equal(ethClosed.detailUrl, closed.detailUrl);
const card = messageFor(closed);
assert.equal(card.text, [
  "<b>【熬鹰 · OKX】</b>", "", "🚨 <b>平仓提醒</b>", "<b>【合约】</b>ETH-USDT-SWAP · 永续 · 10x",
  "<b>【方向】</b>做空 🟥", "<b>【持仓量】</b>125 → 0 张（-100%）", "<b>【开仓均价】</b>3,200 USDT",
  "<b>【平仓前标记价】</b>3,290 USDT", "<b>【平仓前保证金】</b>400.00 USDT",
  "<b>【平仓前浮动盈亏】</b>-112.50 USDT（-28.13%）", "<b>【开仓时间】</b>2026/12/15 22:20:00",
  "<b>【平仓前采样】</b>2026/12/15 23:12:00", "<b>【观察时间】</b>2026/12/15 23:14:00（北京时间）",
].join("\n"));
assert.deepEqual(card.link_preview_options, { is_disabled: true });
const assetCard = messageFor(ethClosed);
assert.match(assetCard.text, /【订阅】<\/b>ETH/);
assert.ok(assetCard.reply_markup.inline_keyboard[0][0].url.endsWith(closed.detailUrl));
const [reduced] = observationEvents(okx, before, { ...close, holdings: quantities({ source, positions: [{ ...row, quantity: 100, price: 3300 }] }) });
assert.match(messageFor(reduced).text, /【持仓量】<\/b>125 → 100 张（-20%）\n.*【标记价】<\/b>3,300 USDT/s);
const aggregated = { ...before, holdings: quantities({ source, positions: [row, { ...row, id: "2", quantity: 75 }] }) };
const aggregateCard = messageFor(observationEvents(okx, aggregated, close)[0]);
assert.match(aggregateCard.text, /【持仓量】<\/b>200 → 0 张（-100%）/);
assert.doesNotMatch(aggregateCard.text, /10x|标记价|开仓时间|浮动盈亏/);

assert.deepEqual(followExitEvents(changes), []);
const exits = followExitEvents(observationEvents(profile, prev, obs(50, stamp)));
assert.equal(exits.length, 1, "The trader and symbol subscription aliases must produce one follow exit alert");
assert.equal(exits[0].traderId, profile.key);
assert.equal(exits[0].side, "long");
assert.equal(followExitEvents(observationEvents(profile, prev, obs(0, stamp)))[0].action, "平仓");
const exitText = messageFor(exits[0], true);
assert.match(exitText.text, /逃顶提醒 · 减仓.*【持仓量】<\/b>100 → 50 BTC（-50%）/s);
assert.equal(new URL(exitText.reply_markup.inline_keyboard[0][0].url).pathname, "/my-follows");
assert.deepEqual(await processUpdate({update_id:2,message:{chat:{id:2,type:"group"},from:{id:3},text:"/start"}}),{});
const inline = await processUpdate({ update_id: 3, inline_query: { id: "fixture", query: "???" } });
assert.equal(inline.reply.method, "answerInlineQuery");
assert.equal(inline.reply.inline_query_id, "fixture");
assert.deepEqual(inline.reply.results, []);
console.log("Telegram targets, quantity changes, first observation, HTML and private chat checks passed.");

testD1("subscriptions, delivery retries, all-trader deduplication, mute and resume", async (t, { sql, client }) => {
  t.mock.property(process, "env", { ...process.env });
  process.env.NOTIFICATION_CREDENTIALS_KEY = "a".repeat(64);
  delete process.env.NOTIFICATION_CREDENTIALS_KEY_NEXT;
  const chat=7000021, from={id:chat,username:"test"}, privateChat={id:chat,type:"private"};
  let updateId=100;
  const command=text=>processUpdate({update_id:++updateId,message:{chat:privateChat,from,text}});
  const callback=data=>processUpdate({update_id:++updateId,callback_query:{id:"fixture",from,data,message:{chat:privateChat}}});
  assert.match((await command("/start")).reply.text,/欢迎/);
  await sql`INSERT INTO trader_subscriptions(chat_id,target_id) VALUES (${String(chat)},'road10m')`;
  assert.match((await command("/list")).reply.text,/没有订阅/);
  assert.match((await command("/start sub_aoying")).reply.text,/10%/);
  assert.equal((await callback("threshold_aoying_10")).reply.method,"answerCallbackQuery");
  assert.match((await command("/start sub_aoying")).reply.text,/10%/);
  assert.match((await command("/list")).reply.reply_markup.inline_keyboard[0][0].text,/10%/);
  const enqueue=async(pct,id)=>{
    const e=prepareEvent({...changes[0],changePct:pct,eventId:id,at:new Date().toISOString(),
      position:{...changes[0].position,before:100,after:100+pct}});
    await client.batch(enqueueD1([e], [], []));
  };
  const accepted=[];
  const sender=async(chat,event)=>{accepted.push(event.eventKey);return {ok:true};};
  await enqueue(9,"under");await deliverAlerts(sender);assert.deepEqual(accepted,[]);
  await enqueue(-10,"edge");await Promise.all([deliverAlerts(sender),deliverAlerts(sender)]);assert.deepEqual(accepted,["edge"]);
  await enqueue(5,"cooldown");await deliverAlerts(sender);assert.deepEqual(accepted,["edge"]);
  await enqueue(40,"blocked");await deliverAlerts(async()=>({ok:false,error_code:403}));
  assert.equal((await sql`SELECT is_active FROM telegram_subscribers WHERE chat_id=${String(chat)}`)[0].is_active,0);
  await command("/start");

  await enqueue(40, "lost-result");
  const batch = client.batch;
  const failed = t.mock.method(client, "batch", list => {
    if (list.some(({ text }) => text.includes("UPDATE telegram_deliveries SET finished"))) throw Error("fixture result write failed");
    return batch(list);
  });
  await assert.rejects(deliverAlerts(sender), /fixture result write failed/);
  failed.mock.restore();
  await sql`UPDATE trader_subscriptions SET lease_until='-infinity' WHERE chat_id=${String(chat)}`;
  assert.deepEqual(await deliverAlerts(sender), { claimed: 0, sent: 0, drain: false });
  assert.equal(accepted.filter(event => event === "lost-result").length, 1);

  await enqueue(40, "lost-response");
  await deliverAlerts(async () => { throw new Error("fixture Telegram timeout"); });
  const parked = await sql`SELECT event_key FROM telegram_deliveries WHERE NOT finished AND due_at='infinity'
    AND event_key IN ('lost-result','lost-response') ORDER BY event_key`;
  assert.deepEqual(parked.map(row => row.event_key), ["lost-response", "lost-result"]);

  await enqueue(40, "rate-limited");
  await deliverAlerts(async () => ({ ok: false, error_code: 429, parameters: { retry_after: 45 } }));
  const [retry] = await sql`SELECT due_at > strftime('%Y-%m-%dT%H:%M:%f000Z') AND due_at<>'infinity' AS scheduled
    FROM telegram_deliveries WHERE event_key='rate-limited'`;
  assert.equal(retry.scheduled, 1);
  await sql`UPDATE telegram_deliveries SET due_at='-infinity' WHERE event_key='rate-limited'`;
  assert.deepEqual(await deliverAlerts(sender), { claimed: 1, sent: 1, drain: false });
  assert.equal(accepted.at(-1), "rate-limited");

  assert.match((await callback("unsub_aoying")).reply.text,/取消/);
  assert.match((await command("/list")).reply.text,/没有/);

  await command("/start sub_aoying");
  await command("/start sub_btc");
  const open = await command("/open_notif");
  const openUpdateId = updateId;
  assert.match(open.reply.text, /全量通知/);
  assert.deepEqual(await processUpdate({ update_id: openUpdateId,
    message: { chat: privateChat, from, text: "/open_notif" } }), {});
  const [firstMode] = await sql`SELECT notification_mode,notifications_since FROM telegram_subscribers WHERE chat_id=${String(chat)}`;
  await command("/open_notif");
  assert.deepEqual((await sql`SELECT notification_mode,notifications_since FROM telegram_subscribers WHERE chat_id=${String(chat)}`)[0], firstMode);
  assert.equal(firstMode.notification_mode, "all");

  const enqueueAll = (id, pct = 1) => {
    const events = changes.map(e => prepareEvent({ ...e, position: undefined, changePct: pct, eventId: id, at: new Date().toISOString() }));
    return client.batch(enqueueD1(telegramEvents(events), [], []));
  };
  assert.equal((await enqueueAll("all-small"))[0].meta.changes, 1);
  assert.equal((await enqueueAll("all-small"))[0].meta.changes, 0);
  assert.equal((await enqueueAll("all-large", 25))[0].meta.changes, 1);
  assert.deepEqual(await deliverAlerts(sender), { claimed: 1, sent: 2, drain: false });
  assert.deepEqual(accepted.slice(-2), ["all-small","all-large"]);
  assert.equal((await enqueueAll("before-mute"))[0].meta.changes, 1);

  const [owner] = await sql`SELECT id,tg_username FROM users WHERE tg_chat_id=${String(chat)}`;
  assert.equal(owner.tg_username,"test");
  await sql`INSERT INTO user_follows(id,user_id,trader_id,position_ref,symbol,side,entry_price,virtual_margin,created_at)
    VALUES('follow',${owner.id},'aoying-binance','fixture','BTCUSDT','long','30000','1000','-infinity')`;
  const enqueueExit = id => {
    const event = prepareEvent({ ...exits[0], eventId: id, at: new Date().toISOString() });
    return client.batch(enqueueD1([], [], [event]));
  };
  assert.equal((await enqueueExit("follow-before-mute"))[2].meta.changes, 1);
  const stopped = await command("/close_notif");
  assert.match(stopped.reply.text, /已关闭/);
  assert.match((await command("/list")).reply.text, /关闭/);
  assert.deepEqual(await processUpdate({ update_id: openUpdateId, message: { chat: privateChat, from, text: "/open_notif" } }), {});
  assert.equal((await enqueueAll("while-muted"))[0].meta.changes, 0);
  assert.equal((await enqueueExit("follow-while-muted"))[2].meta.changes, 0);
  assert.equal((await deliverAlerts(sender)).claimed, 0);
  assert.equal((await deliverFollowExits(sender)).claimed, 0);
  await command("/open_notif");
  assert.equal((await deliverAlerts(sender)).claimed, 0);
  assert.equal((await deliverFollowExits(sender)).claimed, 0);
  await command("/close_notif");
  assert.match((await command("/start sub_aoying")).reply.text, /已订阅/);
  assert.match((await command("/list")).reply.text, /专题订阅/);
  const credentials = encryptCredentials({url:"https://example.invalid"}, String(chat), "discord");
  await sql`INSERT INTO notification_channels(chat_id,provider,credentials,credential_hash,target_id,revision)
    VALUES(${String(chat)},'discord',${credentials},'fixture','aoying','v1')`;
  await sql`INSERT INTO notification_deliveries(channel_id,revision,event_key,event,occurred_at)
    SELECT id,revision,'unknown','{"action":"开仓","changePct":100}',strftime('%Y-%m-%dT%H:%M:%f000Z') FROM notification_channels`;
  const unknown = async () => ({status:"unknown"});
  assert.equal((await deliverWebhooks(unknown)).claimed, 1);
  assert.equal((await deliverWebhooks(unknown)).claimed, 0);
  assert.equal((await sql`SELECT NOT finished AND due_at='infinity' AS parked FROM notification_deliveries`)[0].parked, 1);
});
