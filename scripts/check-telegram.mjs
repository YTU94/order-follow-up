import assert from "node:assert/strict";
import { neonConfig } from "@neondatabase/serverless";
import { deepLink, targetById, appLink } from "../lib/telegram/targets.ts";
import { parseAction, processUpdate } from "../lib/telegram/webhook.ts";
import { followExitEvents, messageFor, observationEvents, prepareEvent, quantities } from "../lib/telegram/events.ts";
import { profiles } from "../lib/catalog.ts";
import { db } from "../lib/db.ts";
import { marketJson, parseMarketJson } from "../lib/market-storage.ts";
import { deliverAlerts } from "../lib/telegram/notifier.ts";

process.env.NEXT_PUBLIC_APP_URL ||= "https://example.com";
const target = targetById("aoying");
assert.equal(deepLink(target.slug, "positionWatchUp_bot"), "https://t.me/positionWatchUp_bot?start=sub_aoying");
assert.equal(parseAction("threshold_btc_xingchen_20",true).threshold,20);
assert.equal(parseAction("threshold_btc_99",true).cmd,"help");
assert.equal(targetById("long"),undefined);
assert.throws(()=>appLink("//example.org/other"));
const profile=profiles.find(p=>p.key==="aoying-binance"), stamp = Date.now();
const obs=(n,at)=>({source:"public",at:new Date(at).toISOString(),holdings:n?[{instrument:"BTCUSDT",side:"long",unit:"BTC",quantity:n}]:[]});
const prev=obs(100,stamp-120000), next=obs(80,stamp);
assert.deepEqual(observationEvents(profile,undefined,next),[]);
assert.deepEqual(observationEvents(profile,{...prev,source:"other"},next),[]);
const changes=observationEvents(profile,prev,next); assert.deepEqual(changes.map(e=>e.targetId),["aoying","btc"]);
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
assert.ok(assetCard.reply_markup.inline_keyboard[0][0].url.endsWith("/watch/eth"));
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
  const chat=7000021, from={id:chat,username:"test"}, privateChat={id:chat,type:"private"};
  let updateId=100;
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
    assert.deepEqual(await deliverAlerts(sender), { claimed: 0, sent: 0 });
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
    assert.deepEqual(await deliverAlerts(sender), { claimed: 1, sent: 1 });
    assert.equal(accepted.at(-1), "rate-limited");

    assert.match((await callback("unsub_aoying")).reply.text,/取消/);
    assert.match((await command("/list")).reply.text,/没有/);
    console.log("Database verified subscriptions, concurrent sends, cooldown, 403, ambiguous outcomes and rate-limit retries.");
  } finally {
    await db()`DELETE FROM telegram_subscribers WHERE chat_id=${chat}`;
    await db()`DELETE FROM telegram_updates WHERE update_id BETWEEN 101 AND ${updateId}`;
  }
}
