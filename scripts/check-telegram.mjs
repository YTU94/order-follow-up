import assert from "node:assert/strict";
import { neonConfig } from "@neondatabase/serverless";
import { allTradersTarget, deepLink, targetById, appLink } from "../lib/telegram/targets.ts";
import { parseAction, processUpdate } from "../lib/telegram/webhook.ts";
import { followExitEvents, messageFor, observationEvents, prepareEvent, quantities, telegramEvents } from "../lib/telegram/events.ts";
import { profiles } from "../lib/catalog.ts";
import { db } from "../lib/db.ts";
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

const okx = profiles.find(p => p.key === "aoying-okx");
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
assert.equal(inline.wake, undefined);
assert.equal(inline.reply.method, "answerInlineQuery");
assert.equal(inline.reply.inline_query_id, "fixture");
assert.deepEqual(inline.reply.results, []);
console.log("Telegram targets, quantity changes, first observation, HTML and private chat checks passed.");

if (process.argv.includes("--db")) {
  if (!process.env.TELEGRAM_TEST_DATABASE_URL) throw Error("Supply an isolated migrated TELEGRAM_TEST_DATABASE_URL");
  process.env.DATABASE_URL=process.env.TELEGRAM_TEST_DATABASE_URL;
  const sql=db();
  const [{n}]=await sql`SELECT count(*)::int AS n FROM telegram_subscribers`;
  assert.equal(n,0,"Use an empty test database, never a live subscriber database");
  assert.equal((await sql`SELECT count(*)::int AS n FROM notification_channels`)[0].n, 0);
  process.env.NOTIFICATION_CREDENTIALS_KEY = "a".repeat(64);
  delete process.env.NOTIFICATION_CREDENTIALS_KEY_NEXT;
  const chat=7000021, from={id:chat,username:"test"}, privateChat={id:chat,type:"private"};
  let updateId=100;
  let followUserId;
  const command=text=>processUpdate({update_id:++updateId,message:{chat:privateChat,from,text}});
  const callback=data=>processUpdate({update_id:++updateId,callback_query:{id:"fixture",from,data,message:{chat:privateChat}}});
  try {
    assert.match((await command("/start")).reply.text,/欢迎/);
    await sql`INSERT INTO trader_subscriptions(chat_id,target_id) VALUES (${chat},'road10m')`;
    assert.match((await command("/list")).reply.text,/没有订阅/);
    assert.match((await command("/start sub_aoying")).reply.text,/5%/);
    assert.equal((await callback("threshold_aoying_10")).reply.method,"answerCallbackQuery");
    assert.match((await command("/start sub_aoying")).reply.text,/10%/);
    assert.match((await command("/list")).reply.reply_markup.inline_keyboard[0][0].text,/10%/);
    const enqueue=async(pct,id)=>{
      const e=prepareEvent({...changes[0],changePct:pct,eventId:id,at:new Date().toISOString()});
      await db()`SELECT telegram_enqueue(${JSON.stringify([e])}::jsonb)`;
    };
    const accepted=[];
    const sender=async(chat,event)=>{accepted.push(event.eventKey);return {ok:true};};
    await enqueue(9,"under");await deliverAlerts(sender);assert.deepEqual(accepted,[]);
    await enqueue(-10,"edge");await Promise.all([deliverAlerts(sender),deliverAlerts(sender)]);assert.deepEqual(accepted,["edge"]);
    await enqueue(90,"cooldown");await deliverAlerts(sender);assert.deepEqual(accepted,["edge"]);
    await db()`UPDATE trader_subscriptions SET last_notified_at=now()-interval '16 minutes' WHERE chat_id=${chat}`;
    await enqueue(40,"blocked");await deliverAlerts(async()=>({ok:false,error_code:403}));
    assert.equal((await db()`SELECT is_active FROM telegram_subscribers WHERE chat_id=${chat}`)[0].is_active,false);
    await command("/start");

    await enqueue(40, "lost-result");
    const originalFetch = neonConfig.fetchFunction;
    const fetchDb = originalFetch ?? globalThis.fetch;
    neonConfig.fetchFunction = async (url, options) => {
      const { queries } = JSON.parse(options.body);
      if (queries?.some(({ query }) => query.includes("UPDATE telegram_deliveries SET finished"))) {
        throw new Error("fixture result write failed");
      }
      return fetchDb(url, options);
    };
    try {
      await assert.rejects(deliverAlerts(sender), /fixture result write failed/);
    } finally {
      neonConfig.fetchFunction = originalFetch;
    }
    await sql`UPDATE trader_subscriptions SET lease_until=now()-interval '1 second' WHERE chat_id=${chat}`;
    assert.deepEqual(await deliverAlerts(sender), { claimed: 0, sent: 0, drain: false });
    assert.equal(accepted.filter(event => event === "lost-result").length, 1);

    await enqueue(40, "lost-response");
    await deliverAlerts(async () => { throw new Error("fixture Telegram timeout"); });
    const parked = await sql`SELECT event_key FROM telegram_deliveries WHERE NOT finished AND due_at='infinity'
      AND event_key IN ('lost-result','lost-response') ORDER BY event_key`;
    assert.deepEqual(parked.map(row => row.event_key), ["lost-response", "lost-result"]);

    await enqueue(40, "rate-limited");
    await deliverAlerts(async () => ({ ok: false, error_code: 429, parameters: { retry_after: 45 } }));
    const [retry] = await sql`SELECT due_at > now() AND isfinite(due_at) AS scheduled
      FROM telegram_deliveries WHERE event_key='rate-limited'`;
    assert.equal(retry.scheduled, true);
    await sql`UPDATE telegram_deliveries SET due_at=now() WHERE event_key='rate-limited'`;
    assert.deepEqual(await deliverAlerts(sender), { claimed: 1, sent: 1, drain: false });
    assert.equal(accepted.at(-1), "rate-limited");

    assert.match((await callback("unsub_aoying")).reply.text,/取消/);
    assert.match((await command("/list")).reply.text,/没有/);

    await command("/start sub_aoying");
    await command("/start sub_btc");
    const open = await command("/open_notif");
    const openUpdateId = updateId;
    assert.equal(open.wake, true);
    assert.match(open.reply.text, /全量通知/);
    assert.deepEqual(await processUpdate({ update_id: openUpdateId,
      message: { chat: privateChat, from, text: "/open_notif" } }), { wake: true });
    const [firstMode] = await sql`SELECT notification_mode,notifications_since FROM telegram_subscribers WHERE chat_id=${chat}`;
    await command("/open_notif");
    assert.deepEqual((await sql`SELECT notification_mode,notifications_since FROM telegram_subscribers WHERE chat_id=${chat}`)[0], firstMode);
    assert.equal(firstMode.notification_mode, "all");

    const enqueueAll = (id, pct = 1) => {
      const events = changes.map(e => prepareEvent({ ...e, changePct: pct, eventId: id, at: new Date().toISOString() }));
      return sql`SELECT telegram_enqueue(${JSON.stringify(telegramEvents(events))}::jsonb) AS queued`;
    };
    // Postgres stores microseconds; keep the fixture's event time after the mode switch.
    await sql`SELECT pg_sleep(0.01)`;
    assert.equal(Number((await enqueueAll("all-small"))[0].queued), 1);
    assert.equal(Number((await enqueueAll("all-small"))[0].queued), 0);
    assert.equal(Number((await enqueueAll("all-large", 25))[0].queued), 1);
    assert.deepEqual(await deliverAlerts(sender), { claimed: 1, sent: 1, drain: true });
    assert.equal(accepted.at(-1), "all-small");
    await sql`UPDATE trader_subscriptions SET last_notified_at=now()-interval '2 seconds' WHERE target_id=${allTradersTarget}`;
    assert.deepEqual(await deliverAlerts(sender), { claimed: 1, sent: 1, drain: true });
    assert.equal(accepted.at(-1), "all-large");
    assert.equal(Number((await enqueueAll("before-mute"))[0].queued), 1);

    const [followUser] = await sql`INSERT INTO users(tg_chat_id,recovery_digest) VALUES(${chat},repeat('a',64)) RETURNING id`;
    followUserId = followUser.id;
    await sql`INSERT INTO user_follows(user_id,trader_id,position_ref,symbol,side,entry_price,virtual_margin,created_at)
      VALUES(${followUser.id},'aoying-binance','fixture','BTCUSDT','long',30000,1000,now()-interval '1 minute')`;
    const enqueueExit = id => {
      const event = prepareEvent({ ...exits[0], eventId: id, at: new Date().toISOString() });
      return sql`SELECT follow_exit_enqueue(${JSON.stringify([event])}::jsonb) AS queued`;
    };
    assert.equal(Number((await enqueueExit("follow-before-mute"))[0].queued), 1);
    const stopped = await command("/close_notif");
    assert.equal(stopped.wake, false);
    assert.match(stopped.reply.text, /已关闭/);
    assert.equal((await command("/list")).wake, false);
    assert.deepEqual(await processUpdate({ update_id: openUpdateId, message: { chat: privateChat, from, text: "/open_notif" } }), {});
    assert.equal(Number((await enqueueAll("while-muted"))[0].queued), 0);
    assert.equal(Number((await enqueueExit("follow-while-muted"))[0].queued), 0);
    assert.equal((await deliverAlerts(sender)).claimed, 0);
    assert.equal((await deliverFollowExits(sender)).claimed, 0);
    await command("/open_notif");
    assert.equal((await deliverAlerts(sender)).claimed, 0);
    assert.equal((await deliverFollowExits(sender)).claimed, 0);
    await command("/close_notif");
    assert.match((await command("/start sub_aoying")).reply.text, /已订阅/);
    assert.match((await command("/list")).reply.text, /专题订阅/);
    const credentials = encryptCredentials({url:"https://example.invalid"}, String(chat), "discord");
    await sql`WITH channel AS (
      INSERT INTO notification_channels(chat_id,provider,credentials,credential_hash,target_id)
      VALUES(${chat},'discord',${credentials},repeat('a',64),'aoying') RETURNING id, revision
    ) INSERT INTO notification_deliveries(channel_id,revision,event_key,event,occurred_at)
      SELECT id,revision,'unknown','{}',now() FROM channel`;
    const unknown = async () => ({status:"unknown"});
    assert.equal((await deliverWebhooks(unknown)).claimed, 1);
    assert.equal((await deliverWebhooks(unknown)).claimed, 0);
    assert.equal((await sql`SELECT NOT finished AND due_at='infinity' AS parked FROM notification_deliveries`)[0].parked, true);
    console.log("Database verified subscriptions, delivery retries, all-trader deduplication, mute and resume.");
  } finally {
    await sql`DELETE FROM notification_channels WHERE chat_id=${chat}`;
    if (followUserId) {
      await sql`DELETE FROM follow_exit_deliveries WHERE follow_id IN (SELECT id FROM user_follows WHERE user_id=${followUserId})`;
      await sql`DELETE FROM user_follows WHERE user_id=${followUserId}`;
      await sql`DELETE FROM users WHERE id=${followUserId}`;
    }
    await db()`DELETE FROM telegram_subscribers WHERE chat_id=${chat}`;
    await db()`DELETE FROM telegram_updates WHERE update_id BETWEEN 101 AND ${updateId}`;
  }
}
