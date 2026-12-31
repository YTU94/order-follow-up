import { addOkx } from "../../scripts/okx-fixture.mjs";
import { siteUrl } from "../../lib/site-config.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { d1Client, d1Timestamp, statement as st, withD1 } from "../../lib/d1.ts";
import { parseEvents, saveBatch } from "../../lib/analytics/server.ts";
import { archiveReader, publicStatement } from "../../lib/d1-public.ts";
import { collectorLease, storedFeed } from "../../lib/archive.ts";
import { profiles, starChannel } from "../../lib/catalog.ts";
import { activeFollowAccount, authorizeFollowBinding, createFollowAccount, finishFollowBinding, followSessionCookie, prepareFollowConfirmation, startFollowBinding } from "../../lib/follows/identity.ts";
import { createSimulatedFollow, followOverview } from "../../lib/follows/store.ts";
import { encryptCredentials, decryptCredentials } from "../../lib/notifications/credentials.ts";
import { notificationDevice } from "../../lib/notifications/auth.ts";
import { deliverWebhooks } from "../../lib/notifications/delivery.ts";
import { enqueueD1 } from "../../lib/telegram/d1-enqueue.ts";
import { prepareEvent } from "../../lib/telegram/events.ts";
import { deliverAlerts, deliverFollowExits } from "../../lib/telegram/notifier.ts";
import { processUpdate } from "../../lib/telegram/webhook.ts";
import { pollSubscribers } from "../../lib/telegram/poller.ts";
import { readTraderPositions, saveTraderArchive, traderProgress } from "../../lib/trader-archive.ts";
import { consumeTraderChallenge, saveTraderRequest } from "../../lib/trader-request-store.ts";
import { xPost } from "../../lib/x-posts.ts";
import { savePosts, withWritableArchive } from "../../scripts/repair-btc7875.mjs";
import { registerHooks } from "node:module";
import { collectorDatabase } from "./gateway.mjs";

const mf = new Miniflare(convertV4MiniflareOptions({
  modules:true, script:"export default {fetch:()=>new Response('fixture')}", d1Databases:["DB"],
}));
let binding, client;
const env = { ...process.env };
const dbTime = delta => d1Timestamp(new Date(Date.now()+delta).toISOString());

before(async () => {
  binding = await mf.getD1Database("DB");
  client = d1Client(binding);
  const schema=readFileSync(new URL("./schema.sql",import.meta.url),"utf8");
  await binding.batch(schema.split(";").map(text=>text.trim()).filter(Boolean).map(text=>binding.prepare(text)));
  process.env.NOTIFICATION_CREDENTIALS_KEY="19".repeat(32);
  process.env.CF_PRIVATE_SERVICE="1";
});
after(async () => { await mf.dispose(); process.env=env; });

test("D1 deduplicates exchange clicks and erases them on withdrawal", async () => withD1(client, async () => {
  const key = "click-fixture";
  await client.query(st`INSERT INTO product_visitors VALUES (${key},'2026-12-25','2026-12-25','mobile')`);
  const batch = parseEvents({ session: crypto.randomUUID(), events: [
    { id:crypto.randomUUID(), name:"view", page:"overview", at:Date.now() },
    { id:crypto.randomUUID(), name:"cta_click", page:"overview", at:Date.now(), location:"position_row", exchange:"binance", symbol:"CL" },
    { id:crypto.randomUUID(), name:"cta_click", page:"overview", at:Date.now(), location:"footer", exchange:"okx", symbol:null },
  ]});
  for (let i=0; i<2; i++) assert.ok(await saveBatch(key, "mobile", batch));
  const read = () => client.query(st`SELECT name,location,exchange,symbol FROM product_events WHERE visitor_key=${key} ORDER BY rowid`);
  assert.deepEqual(await read(), [
    { name:"view", location:null, exchange:null, symbol:null },
    { name:"cta_click", location:"position_row", exchange:"binance", symbol:"CL" },
    { name:"cta_click", location:"footer", exchange:"okx", symbol:null },
  ]);
  await client.query(st`DELETE FROM product_visitors WHERE visitor_key=${key}`);
  assert.deepEqual(await read(), []);
}));

test("D1 rejects a failed batch and protects the archive reader", async () => {
  await assert.rejects(client.batch([
    st`INSERT INTO watch_feed(feed_key) VALUES ('job/private-fixture')`,
    st`INSERT INTO watch_feed(feed_key) VALUES ('job/private-fixture')`,
  ]));
  assert.equal((await client.query(st`SELECT 1 FROM watch_feed WHERE feed_key='job/private-fixture'`)).length,0);
  await client.query(st`INSERT INTO watch_feed(feed_key,packet) VALUES ('job/private-fixture','{"state":"fresh"}')`);
  assert.deepEqual(await archiveReader(client).query(publicStatement("feedPacket","job/private-fixture")),[]);
  assert.throws(()=>archiveReader(client).query(st`SELECT chat_id FROM notification_channels`),/Invalid archive read/);
  assert.throws(()=>collectorDatabase(binding).query(st`SELECT chat_id FROM notification_channels`),/scope/);
});

test("the collector cannot run old Vercel ownership queries or reassign jobs", () => {
  const collector = collectorDatabase(binding);
  assert.throws(() => collector.query(st`SELECT job FROM cf_jobs WHERE owner<>'vercel'`), /scope/);
  assert.throws(() => collector.batch([st`UPDATE cf_jobs SET owner='vercel'`]), /scope/);
});

test("D1 archives a lease once and consumes challenges only once", async () => withD1(client,async()=>{
  const key="activity/fixture";
  let loads=0;
  const read=()=>storedFeed(key,60,async()=>({state:"fresh",snapshot:{sample:++loads}}));
  assert.equal((await read()).snapshot.sample,1);
  assert.equal((await read()).snapshot.sample,1);
  assert.equal((await client.query(st`SELECT count(*) AS n FROM watch_daily WHERE feed_key=${key}`))[0].n,1);
  const verified=new Date(Date.now()+60_000);
  const claims=await Promise.all([consumeTraderChallenge("fixture",verified),consumeTraderChallenge("fixture",verified)]);
  assert.equal(claims.filter(Boolean).length,1);
  const save=()=>saveTraderRequest({platform:"binance",traderId:"fixture",name:"测试"});
  assert.deepEqual((await Promise.all([save(),save()])).sort(),[1,2]);
}));

test("manual repair writes the D1 feed, daily archive and public statement once", async t => {
  const previousEnv=process.env, originalFetch=fetch;
  process.env={...previousEnv,CLOUDFLARE_ACCOUNT_ID:"1".repeat(32),CLOUDFLARE_API_TOKEN:"fixture",
    D1_DATABASE_ID:"aabbccdd-eeff-0000-1111-223344556677"};
  t.after(()=>{ process.env=previousEnv; });
  t.mock.method(globalThis,"fetch",async (url,init) => {
    if (!String(url).startsWith("https://api.cloudflare.com/")) return originalFetch(url,init);
    assert.equal(url,`https://api.cloudflare.com/client/v4/accounts/${"1".repeat(32)}/d1/database/aabbccdd-eeff-0000-1111-223344556677/query`);
    assert.equal(init.headers.Authorization,"Bearer fixture");
    const {batch}=JSON.parse(init.body);
    return Response.json({success:true,result:await binding.batch(batch.map(({sql,params})=>binding.prepare(sql).bind(...params)))});
  });
  const post=xPost(starChannel, "1234567890123456789",Date.now()-1000,"Test post",[],false);
  assert.ok(post);
  await client.query(st`UPDATE d1_cutover SET accepting_writes=0`);
  await assert.rejects(withWritableArchive(()=>savePosts([post])),/writes are closed/);
  await client.query(st`UPDATE d1_cutover SET accepting_writes=1`);
  await withWritableArchive(()=>savePosts([post]));
  await withWritableArchive(()=>savePosts([post]));
  const key="activity/btc7875";
  const [feed]=await client.query(st`SELECT packet->>'$.snapshot.items[0].id' AS id FROM watch_feed WHERE feed_key=${key}`);
  const [daily]=await client.query(st`SELECT count(*) AS n FROM watch_daily WHERE feed_key=${key}`);
  const [statement]=await client.query(st`SELECT count(*) AS n,min(first_seen_at) AS seen FROM public_statements WHERE post_id=${post.id}`);
  assert.equal(feed.id,post.id);
  assert.equal(daily.n,1);
  assert.deepEqual(statement,{n:1,seen:null});
});

test("D1 trader archive compares the exact source packet and merges top-level event fields", async () => withD1(client,async()=>{
  const profile=profiles[0], time=new Date().toISOString();
  const progress={current:{state:"fresh",snapshot:{positions:[],source:"OKX 公开接口",updatedAt:time}},
    history:{source:"OKX 公开接口",ready:true,state:"fresh",updatedAt:time},checkedAt:time};
  const close={source:"OKX 公开接口",id:"fixture-close",kind:"close",at:Date.now(),close:{id:"fixture-close",entry:0.000013}};
  assert.equal((await saveTraderArchive(profile,undefined,progress,[progress.current.snapshot],[close])).saved,true);
  const previous=await traderProgress(profile);
  const second={...progress,checkedAt:new Date(Date.now()+20).toISOString()};
  const {close:_,...base}=close;
  const next={...base,change:{before:0.000023,after:0,at:close.at}};
  const results=await Promise.all([saveTraderArchive(profile,previous,second,[],[next]),saveTraderArchive(profile,previous,second,[],[next])]);
  assert.equal(results.filter(result=>result.saved).length,1);
  assert.equal((await readTraderPositions(profile,"history")).snapshot.positions[0].entry,0.000013);
  const [row]=await client.query(st`SELECT event FROM position_events WHERE source_event_id='fixture-close'`);
  assert.ok(JSON.parse(row.event).change);
}));

for (const key of ["sky", "smartstar1", "xingchen_yiqin"]) test(`${key} exposes committed positions and unique closes through the limited reader`, async () => {
  const profile = profiles.find(p => p.key === key), now = Date.now(), at = new Date(now).toISOString();
  const position = { id:"BTCUSDT:long", instrument:"BTCUSDT", unit:"BTC", side:"long", quantity:0.25, source:"币安成交推算" };
  const progress = { checkedAt:at, current:{ state:"fresh", snapshot:{ positions:[position], source:position.source, updatedAt:at } },
    history:{ source:"币安仓位历史", ready:true, state:"fresh", checkedAt:at, updatedAt:at } };
  const close = { source:"币安仓位历史", id:"fixture-" + key, kind:"close", at:now, close:{ ...position, closedAt:now } };
  await withD1(collectorDatabase(binding),async()=>{
    assert.equal((await saveTraderArchive(profile,undefined,progress,[progress.current.snapshot],[close])).saved,true);
    const prior=await traderProgress(profile);
    assert.equal((await saveTraderArchive(profile,prior,progress,[],[close])).events,0);
  });
  await withD1(archiveReader(client), async()=>{
    assert.equal((await readTraderPositions(profile,"current")).snapshot.positions[0].quantity,0.25);
    assert.deepEqual((await readTraderPositions(profile,"history")).snapshot.positions.map(row=>row.closedAt),[now]);
  });
});

test("D1 commits one progress write and skips identical event fields without losing corrections or a racing close", async () => {
  const profile = { key:"cost-fixture" }, time = Date.parse("2026-12-28T15:59:00Z");
  const sample = offset => {
    const checkedAt = new Date(time + offset).toISOString();
    return { checkedAt, current:{state:"fresh", snapshot:{source:"OKX 公开接口",positions:[],updatedAt:checkedAt}} };
  };
  const events = Array.from({length:100}, (_,i)=>({
    source:"OKX 公开接口", id:"cost-"+i, kind:"close", at:time-i, close:{id:"cost-"+i,entry:0.000013},
  }));
  const collector = collectorDatabase(binding);
  let meta;
  const measured = { ...collector, async batch(list) {
    const rows = await collector.batch(list);
    meta = rows.map(r=>r.meta);
    return rows;
  }};
  await withD1(measured,async()=>{
    const start=sample(-600000);
    const seed=await saveTraderArchive(profile,undefined,start,[],events);
    assert.equal(seed.events,100);
    const next=sample(-500000);
    assert.ok((await saveTraderArchive(profile,start,next,[],[])).saved);
    assert.deepEqual(meta.map(r=>r.rows_written),[1]);
    assert.equal((await saveTraderArchive(profile,next,sample(0),[],events)).events,0);
    assert.ok(meta.reduce((n,r)=>n+r.rows_read,0)<400);
    const fix = {...events[0],close:{...events[0].close,entry:2}};
    const late = sample(1000);
    assert.deepEqual(await saveTraderArchive(profile,next,late,[late.current.snapshot],[fix]),
      {saved:false,snapshots:0,events:0});
    const [daily] = await client.query(st`SELECT collected_at FROM watch_daily WHERE feed_key='consensus/close/cost-fixture'`);
    assert.equal(daily.collected_at,d1Timestamp(sample(0).checkedAt));
    assert.equal((await saveTraderArchive(profile,sample(0),late,[late.current.snapshot],[fix])).events,1);
    const [corrected] = await client.query(st`SELECT event->>'$.close.entry' AS entry FROM position_events WHERE source_event_id='cost-0'`);
    assert.equal(corrected.entry,2);
  });
});

test("a live account lease saves a feed once, and losing the slot prevents both feed and daily writes", async () => {
  const job="lease-test", slot=91;
  await client.query(st`INSERT INTO cf_jobs(job,owner,slot,leased_until) VALUES (${job},'cloudflare',${slot},${dbTime(55000)})`);
  const collector = collectorDatabase(binding);
  const writes = [];
  const measured = { ...collector, async batch(list) {
    const rows = await collector.batch(list);
    writes.push(...rows.map(r=>r.meta.rows_written));
    return rows;
  }};
  await withD1(measured,()=>collectorLease.run({job,slot},async()=>{
    const key="copy-trades/"+job, other="positions/"+job+"/binance-public";
    await client.query(st`INSERT INTO watch_feed(feed_key) VALUES (${key}),(${other})`);
    const load = async()=>({state:"fresh",snapshot:{sample:1}});
    assert.equal((await storedFeed(key,110,load)).state,"fresh");
    assert.equal((await storedFeed(key,110,()=>assert.fail("unexpected refresh"))).state,"fresh");
    assert.deepEqual(writes,[1,3]); // One feed update, plus the first daily row and its two indexes.
    await client.query(st`UPDATE watch_feed SET refresh_after='-infinity' WHERE feed_key=${key}`);
    assert.equal((await storedFeed(key,110,async()=>({state:"unavailable",snapshot:null}))).state,"stale");
    assert.deepEqual(writes.slice(-2),[1,0]);
    for (const change of [
      st`UPDATE cf_jobs SET leased_until='-infinity' WHERE job=${job}`,
      st`UPDATE cf_jobs SET leased_until=${dbTime(55000)},slot=slot+1 WHERE job=${job}`,
    ]) {
      const result=await storedFeed(other,50,async()=>{
        await client.query(change);
        return load();
      });
      assert.equal(result.state,"unavailable");
      assert.deepEqual(writes.slice(-2),[0,0]);
    }
    assert.deepEqual(await client.query(st`SELECT packet FROM watch_feed WHERE feed_key=${other}`),[{packet:null}]);
    assert.deepEqual(await client.query(st`SELECT 1 FROM watch_daily WHERE feed_key=${other}`),[]);
  }));
});

test("D1 merges paired follow accounts atomically and retains the duplicate as history", async () => withD1(client,async()=>{
  const source=await createFollowAccount(), target=await createFollowAccount();
  const chat="100001";
  await client.query(st`UPDATE users SET tg_chat_id=${chat} WHERE id=${target.id}`);
  const input={traderId:profiles[0].key,ref:"fixture",symbol:"BTCUSDT",side:"long",price:0.0000123,margin:1000};
  await createSimulatedFollow(target.id,{...input,notify:false});
  await createSimulatedFollow(source.id,{...input,notify:true});
  const pairing=await startFollowBinding(new Request(siteUrl),source,"fixture_bot");
  const token=pairing.url.split("bind_")[1];
  const confirmation=await prepareFollowConfirmation(token,chat);
  const proof=confirmation.callback.split(".")[1];
  assert.equal(await authorizeFollowBinding(token,proof,chat),true);
  assert.ok(await activeFollowAccount(source.id));
  const cookie=[pairing.cookie,followSessionCookie(new Request(siteUrl),source.id)].map(value=>value.split(";")[0]).join("; ");
  const device="-9876", settings={url:"https://api.day.app/fixture"};
  const sealed=encryptCredentials(settings,device,"bark");
  await client.query(st`INSERT INTO notification_channels(chat_id,provider,credentials,credential_hash,target_id,revision)
    VALUES(${device},'bark',${sealed},'old','aoying','rev')`);
  const prefix=siteUrl.startsWith("https:")?"__Host-":"";
  const browser=new Request(siteUrl,{headers:{cookie:cookie+"; "+prefix+"pw_notification_device="+notificationDevice(device)}});
  const result=await finishFollowBinding(browser,pairing.confirmationCode);
  assert.deepEqual(result.merged,{webhooks:1,follows:1});
  const [channel]=await client.query(st`SELECT credentials FROM notification_channels WHERE chat_id=${chat}`);
  assert.deepEqual(decryptCredentials(channel.credentials,chat,"bark"),settings);
  await client.query(st`DELETE FROM notification_channels WHERE chat_id=${chat}`);
  assert.equal(await activeFollowAccount(source.id),null);
  const overview=await followOverview(target.id);
  assert.equal(overview.follows.length,2);
  assert.equal(overview.follows[0].status,"OPEN");
  assert.equal(overview.follows[0].notifyOnExit,true);
  assert.equal(overview.follows[0].entryPrice,0.0000123);
  assert.equal(overview.follows[1].status,"CLOSED");
  assert.equal(await authorizeFollowBinding(token,proof,chat),true);
}));

test("safe D1 outbox claims and parks unknown outcomes across concurrent senders", async () => withD1(client,async()=>{
  const chat="100002", target="aoying", created=dbTime(-60_000);
  const alert=prepareEvent({targetId:target,targetName:"测试",symbol:"BTCUSDT",action:"减仓",summary:"测试",detailUrl:"/trader/aoying",
    changePct:-70,at:new Date().toISOString(),eventId:"fixture-outbox"});
  const creds={url:"https://api.day.app/fixture"};
  await client.batch([
    st`INSERT INTO telegram_subscribers(chat_id,created_at) VALUES(${chat},${created})`,
    st`INSERT INTO trader_subscriptions(chat_id,target_id,created_at) VALUES(${chat},${target},${created})`,
    st`INSERT INTO notification_channels(chat_id,provider,credentials,credential_hash,target_id,revision,created_at)
      VALUES (${chat},'bark',${encryptCredentials(creds,chat,"bark")},'fixture',${target},'fixture',${created})`,
    ...enqueueD1([alert],[alert],[]),
  ]);
  let telegram=0, webhooks=0;
  const sendTelegram=async()=>{telegram++;return {ok:true};};
  const sendWebhook=async()=>{webhooks++;return {status:"unknown"};};
  await Promise.all([deliverAlerts(sendTelegram),deliverAlerts(sendTelegram),deliverWebhooks(sendWebhook),deliverWebhooks(sendWebhook)]);
  assert.equal(telegram,1);
  assert.equal(webhooks,1);
  await deliverWebhooks(sendWebhook);
  assert.equal(webhooks,1);
  const [parked]=await client.query(st`SELECT due_at,finished FROM notification_deliveries WHERE event_key='fixture-outbox'`);
  assert.equal(parked.due_at,"infinity");
  assert.equal(parked.finished,0);
  const update={update_id:1024,message:{chat:{id:Number(chat),type:"private"},from:{id:Number(chat)},text:"/close_notif"}};
  const replies=await Promise.all([processUpdate(update),processUpdate(update)]);
  assert.equal(replies.filter(value=>value.reply).length,1);
  assert.deepEqual(await deliverFollowExits(async()=>({ok:true})),{claimed:0,sent:0});
}));

test("Binance supplements require both ownership and a live monitor lease, and refresh late closes", async t => {
  const { supplementOwned } = await import("../collector/jobs.mjs");
  const { refreshBinancePublic } = await import("../../lib/upstream.ts");
  const { readStored } = await import("../../lib/archive.ts");
  t.mock.property(process,"env",{...process.env,CF_COLLECTOR:"1",BN_READER_KEY:"fa".repeat(32)});
  const profile = profiles.find(p => p.key === "liuyuan");
  const key = "binance/" + profile.key, book = "copy-trades/" + profile.key;
  const extra = "positions/" + profile.key + "/binance-public";
  await client.query(st`INSERT INTO cf_jobs(job,owner,slot,leased_until)
    VALUES (${profile.key},'cloudflare',80,${dbTime(50000)}),(${key},'hold',-1,'-infinity')`);
  let count = 0;
  const requests = [];
  const now = Date.now();
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    assert.equal(url,"https://aoying-binance-reader.vercel.app/api/binance");
    const q=JSON.parse(opts.body);
    requests.push(q.size);
    const detail = { leadPortfolioId:q.id,portfolioType:"PUBLIC",positionShow:false };
    const orders = [{total:1,list:[{symbol:"ETHUSDT",orderUpdateTime:now-3000,executedQty:3,positionSide:"LONG",side:"SELL",avgPrice:2}]}];
    const close = {symbol:"ETHUSDT",side:"Long",opened:now-5000,closed:now-3000,status:"All Closed",closedVolume:3};
    const periods = [{total:count,list:count?[close]:[]}];
    return Response.json({...q,version:1,sampledAt:q.at,detail,orders,periods,performance:{timeRange:"30D",roi:1}});
  });
  await withD1(collectorDatabase(binding),async()=>{
    const owns = () => supplementOwned(profile,80);
    assert.equal(await owns(),false);
    await client.query(st`UPDATE cf_jobs SET owner='cloudflare' WHERE job=${key}`);
    assert.equal(await owns(),true);
    assert.equal(await supplementOwned(profile,81),false);
    assert.equal((await refreshBinancePublic(profile,owns)).book,"fresh");
    assert.equal((await readStored(book)).snapshot.periods.length,0);
    count=1;
    await client.query(st`UPDATE watch_feed SET refresh_after='-infinity' WHERE feed_key IN (${book},${extra})`);
    assert.equal((await refreshBinancePublic(profile,owns)).book,"fresh");
    assert.deepEqual(requests,[200,20]);
    assert.equal((await readStored(book)).snapshot.periods.length,1);
    await client.query(st`UPDATE cf_jobs SET owner='vercel' WHERE job=${key}`);
    assert.equal(await owns(),false);
    await client.query(st`UPDATE watch_feed SET refresh_after='-infinity' WHERE feed_key IN (${book},${extra})`);
    assert.notEqual((await refreshBinancePublic(profile,owns)).book,"fresh");
    assert.equal((await readStored(book)).snapshot.periods.length,1);
  });
});

test("Eth Sun keeps monitored changes separate from paginated Binance settlements and repeated backfills", async t => {
  const { collectTrader } = await import("../../lib/trader-collector.ts");
  const { refreshBinancePublic } = await import("../../lib/upstream.ts");
  const { readTraderChanges } = await import("../../lib/trader-archive.ts");
  const { observationEvents, quantities } = await import("../../lib/telegram/events.ts");
  t.mock.property(process,"env",{...process.env,CF_COLLECTOR:"1",BN_READER_KEY:"ab".repeat(32)});
  const profile = profiles.find(p => p.key === "chaodi_jiedao"), key=profile.key;
  const now=Date.now(), source="公开监测快照", iso=ms=>new Date(ms).toISOString();
  const row = {symbol:"ETHUSDT",side:"Short",opened:now-600000,closed:now-300000,status:"All Closed",
    positionId:"1001", closedVolume:3, closingPnl:4, avgCost:100, avgClosePrice:99, leverage:10, roi:0.1};
  const partial = {...row,closed:null,status:"Partially Closed"};
  const list = [row,...Array.from({length:99},(_,i)=>({...partial,positionId:String(i+1)})),
    {...row,positionId:"1002",opened:now-900000,closed:now-700000,closingPnl:-1}];
  let fail=false, flat=false;
  const pages=[];
  t.mock.method(globalThis,"fetch",async (url,opts)=>{
    if (url.endsWith("/leader-positions")) return Response.json({leaders:{[key]:{
      key, observedAt:iso(flat ? now : now-1000), positions:flat ? [] : [{symbol:"ETHUSDT",side:"SHORT",quantity:2}]
    }}});
    assert.equal(url,"https://aoying-binance-reader.vercel.app/api/binance");
    const q=JSON.parse(opts.body);
    assert.equal(q.id,profile.url.split("/").at(-1));
    const reply = extra=>Response.json({...q,version:1,sampledAt:q.at,...extra});
    if (q.op==="snapshot") return reply({detail:{leadPortfolioId:q.id,portfolioType:"PUBLIC",positionShow:false},
      orders:[{total:0,list:[]}],periods:[{total:list.length,list}],performance:{timeRange:"30D",roi:1}});
    assert.equal(q.op,"history");
    pages.push(q.pageNumber);
    if(fail && q.pageNumber===2) return new Response(null,{status:503});
    return reply({history:{total:list.length,list:list.slice((q.pageNumber-1)*100,q.pageNumber*100)}});
  });
  const previous={checkedAt:iso(now-2000),current:{state:"fresh",snapshot:{source,updatedAt:iso(now-2000),
    positions:[{instrument:"ETHUSDT",unit:"ETH",side:"short",quantity:2}]}}};
  const observed={id:"fixture-observed",source,at:row.closed+60000,kind:"close"};
  observed.change={...observed,observed:true,instrument:"ETHUSDT",unit:"ETH",side:"short",before:3,after:0};
  const observation = ({current:{snapshot:s}})=>({at:s.updatedAt,source:s.source,holdings:quantities(s)});
  await withD1(collectorDatabase(binding),async()=>{
    await saveTraderArchive(profile,undefined,previous,[],[observed]);
    assert.equal((await refreshBinancePublic(profile,async()=>true)).book,"fresh");
    const tick=async()=>{
      const prior=await traderProgress(profile);
      if(prior.history) prior.history.checkedAt=iso(now-300000);
      const result=await collectTrader(profile,prior);
      assert.equal(result.saved,true);
      return result;
    };
    fail=true;
    assert.equal((await tick()).history,"stale");
    fail=false;
    assert.equal((await tick()).backfilled,true);
    assert.equal((await tick()).events,0);
    assert.deepEqual(pages,[1,2,1,2,1,2]);
    const saved=await traderProgress(profile);
    assert.equal(saved.current.snapshot.source,source);
    assert.equal(saved.current.snapshot.closed30d.wins,1);
    assert.equal(saved.current.snapshot.closed30d.total,2);
    assert.deepEqual(observationEvents(profile,observation(previous),observation(saved)),[]);
    const closed=await readTraderPositions(profile,"history");
    assert.equal(closed.state,"fresh");
    assert.deepEqual(closed.snapshot.positions.map(p=>p.id),["1001","1002"]);
    assert.deepEqual((await readTraderChanges(profile)).snapshot.changes.map(c=>c.id),[observed.id]);
    flat=true;
    assert.equal((await tick()).events,1);
    assert.equal((await readTraderChanges(profile)).snapshot.changes.length,2);
    assert.equal(observationEvents(profile,observation(saved),observation(await traderProgress(profile)))
      .filter(e=>e.targetId===key && e.action==="平仓").length,1);
    // The main job can read the expired 110 s cache just before the 120 s supplement finishes.
    const { collectPositions } = await import("../../lib/upstream.ts");
    const { readStored } = await import("../../lib/archive.ts");
    const book = "copy-trades/" + key;
    for (const [state,age,expected] of [["fresh",120000,row.closed],["stale",120000,undefined],
        ["fresh",360000,undefined],["fresh",-60000,undefined]]) {
      const packet = {state,snapshot:{trades:[],orderTotal:0,completePeriods:true,checkedAt:now-age,
        periods:[{instrument:"ETHUSDT",side:"short",closedAt:row.closed}],baseline:{portfolio:profile.url.split("/").at(-1),rows:[]}}};
      await client.query(st`UPDATE watch_feed SET refresh_after='-infinity',packet=${JSON.stringify(packet)} WHERE feed_key=${book}`);
      assert.equal((await readStored(book)).state,"stale");
      assert.equal((await collectPositions(profile,"current")).snapshot.lastSettlement?.at,expected);
    }
  });
});

test("the scheduled handler dispatches owned jobs through ctx.exports and skips the retired queue", async t => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      return name === "cloudflare:workers"
        ? {url:"data:text/javascript,export class WorkerEntrypoint {}", shortCircuit:true}
        : next(name,context);
    },
  });
  t.after(() => hooks.deregister());
  const {default: worker} = await import("../collector/worker.mjs");
  await client.query(st`INSERT INTO cf_jobs(job,owner) VALUES
    ('sky','cloudflare'),('shuangfantian','vercel'),('trader-recovery','cloudflare'),('telegram','cloudflare'),('btc7875','cloudflare'),('x','hold'),('chat','cloudflare')`);
  const env = {COLLECTOR_MODE:"production", D1_COLLECTOR:collectorDatabase(binding)};
  for (const slot of [0, 1]) {
    const calls = [];
    const ctx = {exports:{Collector:{execute:async (job, minute) => calls.push([job,minute])}}};
    await worker.scheduled({cron:"* * * * *", scheduledTime:slot * 60000}, env, ctx);
    assert.ok(calls.every(([,minute]) => minute === slot));
    const rows = calls.map(([job]) => job);
    assert.equal(new Set(rows).size, rows.length);
    assert.ok(rows.includes("sky"));
    assert.equal(rows.includes("chat"),slot===0);
    for (const job of ["telegram","btc7875"]) assert.equal(rows.includes(job), slot === 1);
    for (const job of ["trader-recovery","shuangfantian","x"]) assert.ok(!rows.includes(job));
  }
  addOkx(t);
  await client.query(st`INSERT OR REPLACE INTO cf_jobs(job,owner) VALUES ('consensus','cloudflare'),('aoying-okx','cloudflare')`);
  const calls = [], extra = Promise.withResolvers();
  const ctx = {exports:{Collector:{async execute(job, slot, retry, primaryDone) {
    if (job === "aoying-okx") {
      calls.push("primary");
      await primaryDone();
      await extra.promise;
      calls.push("extra");
    } else if (job === "consensus") {
      calls.push("consensus");
      extra.resolve();
    }
  }}}};
  await worker.scheduled({cron:"* * * * *", scheduledTime:60000},
    {...env, FAST_POSITION_ACCOUNTS:"aoying-okx", FAST_POSITION_SECONDS:"20"}, ctx);
  assert.deepEqual(calls,["primary","consensus","extra"]);
  await client.query(st`DELETE FROM cf_jobs WHERE job IN ('consensus','aoying-okx')`);
});

test("Worker polls send one Telegram and one webhook alert for a committed position change", async () => withD1(client, async () => {
  const chat = "100021", target = "btc_xingchen", created = dbTime(-120_000);
  const profile = profiles.find(p => p.key === target);
  const credentials = encryptCredentials({url:"https://api.day.app/fixture"},chat,"bark");
  await client.batch([
    st`INSERT INTO telegram_subscribers(chat_id,created_at) VALUES(${chat},${created})`,
    st`INSERT INTO trader_subscriptions(chat_id,target_id,created_at) VALUES(${chat},${target},${created})`,
    st`INSERT INTO notification_channels(chat_id,provider,credentials,credential_hash,target_id,revision,created_at)
      VALUES (${chat},'bark',${credentials},'poll',${target},'poll',${created})`,
  ]);
  const sent = [];
  const tick = () => pollSubscribers(async (telegram, webhooks) => {
    assert.ok(telegram && webhooks);
    await deliverAlerts(async () => { sent.push("telegram"); return {ok:true}; });
    await deliverWebhooks(async () => { sent.push("webhook"); return {status:"sent"}; });
    return {sent:sent.length};
  });
  for (const quantity of [2, 1]) {
    const at = new Date(Date.now() - quantity * 30000).toISOString();
    const snapshot = {source:"公开监测快照",updatedAt:at,positions:[
      {id:"btc",instrument:"BTCUSDT",side:"long",unit:"BTC",quantity},
    ]};
    const progress = {current:{state:"fresh",snapshot},checkedAt:at};
    assert.ok((await saveTraderArchive(profile,await traderProgress(profile),progress,[snapshot],[])).saved);
    await tick();
    if (quantity === 2) assert.deepEqual(sent, []);
  }
  await tick();
  assert.deepEqual(sent, ["telegram","webhook"]);
}));

test("admin health reads only keyed feeds, the job list and the write gate, and caches for 30 s", async t => {
  const { adminHealth } = await import("../../lib/admin/health.ts");
  const { channelKey } = await import("../../lib/telegram/channel.ts");
  const env = { TG_CHANNEL_ENABLED:"true", TG_CHANNEL_ID:"@test_channel", TELEGRAM_BOT_TOKEN:"private" };
  const now = Date.now(), checked = new Date(now).toISOString();
  const lags = [180, 181, 600, 601, 0, 10];
  await client.query(st`UPDATE d1_cutover SET accepting_writes=1`);
  await client.query(st`INSERT OR REPLACE INTO cf_jobs(job,owner) VALUES ('telegram','cloudflare')`);
  await client.query(st`DELETE FROM watch_feed`);
  await client.query(st`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<2000)
    INSERT INTO watch_feed(feed_key) SELECT 'unrelated/'||i FROM n`);
  for (const [i, lag] of lags.entries()) {
    const snapshot = { updatedAt:new Date(now-lag*1000).toISOString(), positions:[{quantity:1},{quantity:0},{quantity:1,closedAt:1}] };
    const packet = { checkedAt:checked, current:{state:i===3?"stale":"fresh",snapshot} };
    await client.query(st`INSERT INTO watch_feed(feed_key,packet)
      VALUES (${"job/trader-position-archive/"+profiles[i].key},${JSON.stringify(packet)})`);
  }
  const state = {access:"ready",lastPushAt:checked,lastError:"telegram_429",pending:{private:"not public"},
    board:{updatedAt:checked,error:"pin_403",tg_pinned_consensus_message_id:1234}};
  await client.query(st`INSERT INTO watch_feed(feed_key,packet,collected_at)
    VALUES (${channelKey(env.TG_CHANNEL_ID)},${JSON.stringify(state)},${checked})`);
  await client.query(st`UPDATE cf_jobs SET leased_until=${dbTime(-5000)} WHERE job='telegram'`);
  const reads = [];
  const sql = { async batch(statements) {
    for (const stmt of statements) {
      assert.doesNotMatch(stmt.text, /position_events|position_snapshots|watch_daily|site_/);
      const plan = await client.query({...stmt,text:"EXPLAIN QUERY PLAN "+stmt.text});
      assert.ok(!plan.some(r=>/SCAN watch_feed/.test(r.detail)));
    }
    const rows = await client.batch(statements);
    reads.push(rows.map(r=>r.meta.rows_read));
    return rows;
  }};
  let clock = now;
  t.mock.method(Date,"now",()=>clock);
  const health = await adminHealth(sql,env,true);
  assert.deepEqual(health.accounts.map(a=>a.status),["ok","warn","warn","error","ok","ok","error","error"]);
  assert.equal(health.accounts[0].openPositionCount,1);
  assert.equal(health.accounts[6].openPositionCount,null);
  assert.equal(health.accounts[3].lagSeconds,601);
  assert.equal(health.jobs.find(j=>j.job==="telegram").stuck,true);
  assert.equal(health.d1_cutover.accepting_writes,true);
  assert.deepEqual(health.telegram,{channelEnabled:true,channelId:"@test_channel",lastPushAt:checked,lastError:"telegram_429",
    boardUpdatedAt:checked,boardStatus:"pin_403"});
  assert.doesNotMatch(JSON.stringify(health),/private|not public|positions"/);
  clock+=29999;
  assert.equal(await adminHealth(sql,env,false),health);
  assert.equal(reads.length,1);
  clock++;
  await adminHealth(sql,env,false);
  await adminHealth(sql,env,true);
  assert.equal(reads.length,3);
  console.log("D1 admin rows_read",reads[0]);
  assert.ok(reads[0].reduce((sum,n)=>sum+n,0) <= health.jobs.length + profiles.length + 2);
});

test("manual account retry honors the collector gate, owner and lease even in the same minute", async () => {
  const { runJob } = await import("../collector/jobs.mjs");
  const slot = Math.floor(Date.now()/60000);
  await client.query(st`UPDATE d1_cutover SET accepting_writes=1`);
  await client.query(st`INSERT OR REPLACE INTO cf_jobs(job,owner,slot) VALUES ('sky','cloudflare',${slot})`);
  await withD1(collectorDatabase(binding),async()=>{
    let calls=0;
    const work=async()=>{calls++;return "fresh";};
    const retry=()=>runJob("sky",slot,work,true);
    assert.equal(await runJob("sky",slot,work),"skipped");
    assert.equal(await retry(),"fresh");
    await client.query(st`UPDATE cf_jobs SET leased_until=${dbTime(30000)} WHERE job='sky'`);
    assert.equal(await retry(),"skipped");
    await client.query(st`UPDATE cf_jobs SET leased_until='-infinity',owner='hold' WHERE job='sky'`);
    assert.equal(await retry(),"skipped");
    await client.query(st`UPDATE cf_jobs SET owner='cloudflare' WHERE job='sky'`);
    await client.query(st`UPDATE d1_cutover SET accepting_writes=0`);
    assert.equal(await retry(),"skipped");
    assert.equal(calls,1);
  });
});

for (const total of [0, 600, 601, 801]) test(`replay collector reconciles cached marks and ${total} periods independently of the close archive`, async t => {
  const { handle } = await import("../../services/binance-reader/api/binance.js");
  const { collectTrader } = await import("../../lib/trader-collector.ts");
  const { readTraderArchiveHealth } = await import("../../lib/trader-archive.ts");
  const profile = profiles.find(p => p.key === "shuangfantian");
  const id = profile.url.split("/").at(-1), now = Date.now();
  const orders = Array.from({length:21}, (_, i) => ({symbol:i === 20 ? "CLUSDT" : "BTCUSDT",
    orderUpdateTime:now-1000-i,side:"BUY",positionSide:"LONG",executedQty:1,avgPrice:10}));
  const makePeriod = (_, i) => ({symbol:"ETHUSDT",side:"Long",
    opened:now-10000-i*1000,closed:now-9500-i*1000,status:"All Closed",positionId:String(i+1),closedVolume:1,closingPnl:1});
  const periods = Array.from({length:total},makePeriod);
  let prices = ["CLUSDT","BTCUSDT"];
  const ok = data => Response.json({code:"000000",success:true,data});
  const upstream = async (url, opts) => {
    if (url.includes("detail?")) return ok({leadPortfolioId:id,portfolioType:"PUBLIC",positionShow:false});
    if (url.includes("performance?")) return ok({roi:1,timeRange:"30D"});
    if (url.includes("premiumIndex")) return Response.json(prices.map(symbol => ({symbol,markPrice:11,time:now})));
    const {pageNumber:n,pageSize:s} = JSON.parse(opts.body);
    const list = url.includes("order-history") ? orders : periods;
    return ok({total:list.length,list:list.slice((n-1)*s,n*s)});
  };
  t.mock.property(process,"env",{...process.env,CF_COLLECTOR:"1",BN_READER_KEY:"fa".repeat(32)});
  const sizes = [];
  t.mock.method(globalThis,"fetch",async (url,opts) => {
    const q = JSON.parse(opts.body);
    if (q.op === "snapshot") sizes.push(q.size);
    return handle(new Request(url,opts),process.env,upstream);
  });
  await client.query(st`UPDATE d1_cutover SET accepting_writes=1`);
  await client.query(st`DELETE FROM watch_feed WHERE feed_key IN ('job/trader-position-archive/shuangfantian','copy-trades/shuangfantian')`);
  await client.query(st`DELETE FROM position_events WHERE account_key='shuangfantian'`);
  await client.query(st`DELETE FROM position_snapshots WHERE account_key='shuangfantian'`);
  await withD1(collectorDatabase(binding),async () => {
    await saveTraderArchive(profile,undefined,{checkedAt:new Date().toISOString(),current:{state:"unavailable",snapshot:null}},[],[]);
    const tick = async (refresh=false) => {
      if (refresh) await client.query(st`UPDATE watch_feed SET refresh_after='-infinity' WHERE feed_key='copy-trades/shuangfantian'`);
      assert.equal((await collectTrader(profile,await traderProgress(profile))).saved,true);
      return (await traderProgress(profile)).current;
    };
    await tick();
    const warm = await tick();
    const current = await tick(true);
    assert.equal(warm.state,total <= 800 ? "fresh" : "stale");
    assert.equal(current.state,total <= 800 ? "fresh" : "stale");
    assert.deepEqual(sizes,[200,20,total > 200 ? 200 : 20]);
    const { replay,positions } = current.snapshot;
    assert.equal(replay.periodTotal,total);
    assert.equal(replay.periods,Math.min(800,total));
    assert.equal(replay.completePeriods,total <= 800);
    if (total <= 800) assert.deepEqual(positions.map(p=>p.price),[11,11]);
    const health = (await withD1(client,readTraderArchiveHealth)).accounts[profile.key];
    if (total===600 || total===801) {
      const { GET } = await import("../../app/api/health/route.ts");
      const reader=archiveReader(client);
      const measured={async batch(list) {
        const results=await reader.batch(list);
        assert.ok(results.reduce((n,r)=>n+r.meta.rows_read,0)<100);
        return results;
      }};
      const res = await withD1(measured,()=>GET(new Request("https://example.test/api/health?check=traders")));
      const { snapshots,events,closes,...summary }=health;
      assert.deepEqual((await res.json()).accounts[profile.key],JSON.parse(JSON.stringify(summary)));
    }
    assert.equal(health.closes,total);
    assert.equal(health.backfillPending,false);
    assert.equal(health.ready,total <= 800);
    if (total > 800) assert.equal(health.snapshots,0);
    if (!total) {
      prices = ["BTCUSDT"];
      const partial = await tick();
      assert.equal(partial.snapshot.positions.find(p=>p.instrument==="CLUSDT").price,null);
      assert.equal(partial.snapshot.positions.find(p=>p.instrument==="BTCUSDT").price,11);
      assert.equal((await withD1(client,readTraderArchiveHealth)).accounts[profile.key].ready,false);
      prices = [];
      assert.equal((await tick()).state,"stale");
      prices = ["CLUSDT","BTCUSDT"];
      assert.equal((await tick()).state,"fresh");
      periods.push(...Array.from({length:801},makePeriod));
      await tick(true); // A larger period set invalidates the incremental book.
      const truncated = await tick(true);
      assert.equal(truncated.state,"stale");
      assert.equal(truncated.snapshot.replay.completePeriods,false);
      assert.equal(truncated.snapshot.positions.length,2);
    }
  });
});

test("consensus leases freeze episodes, settle after exit and expose only observed results", async () => {
  const { recordSignals, updateSignals } = await import("../collector/consensus.mjs");
  const { GET } = await import("../../app/api/consensus/route.ts");
  const migration = readFileSync(new URL("./consensus.sql",import.meta.url),"utf8");
  const schema = readFileSync(new URL("./schema.sql",import.meta.url),"utf8");
  assert.ok(schema.includes(migration.split("INSERT OR IGNORE")[0]));
  for(let i=0;i<2;i++) await binding.batch(migration.split(";").map(s=>s.trim()).filter(Boolean).map(s=>binding.prepare(s)));
  const now = Date.now(), slot=Math.floor(now/60000), entry=(slot+1)*60000;
  const account = {accountSlug:"one",exchange:"币安",contract:"BTCUSDT"};
  const live = (kind="long",score=71) => ({current:{asOf:now,instruments:[{instrument:"BTC",kind,traders:[account]}],
    recommendations:{BTC:{action:"strong_"+kind,confidenceScore:score,markPrice:100,tp:{price:103},sl:{price:96}}}},
    history:{one:{wins:4,total:5}}});
  const read = async()=>withD1(archiveReader(client),async()=>{
    const result=await GET(new Request("https://example.test/api/consensus?tracking=1"));
    assert.equal(result.status,200);
    const {snapshot}=await result.json();
    assert.doesNotMatch(JSON.stringify(snapshot),/traders|stats|accountSlug/);
    return snapshot.rows;
  });
  await client.query(st`UPDATE cf_jobs SET slot=${slot},leased_until=${dbTime(50000)} WHERE job='consensus'`);
  await withD1(collectorDatabase(binding),async()=>{
    await recordSignals(live(),now,slot-1);
    assert.equal((await read()).length,0);
    await recordSignals(live(),now,slot);
    await recordSignals(live("long",80),now,slot);
    await recordSignals(live("long",80),now+60000,slot);
    let [row]=await read();
    assert.equal(row.score,71);
    assert.equal(row.entry_at,entry);
    assert.equal(row.returns["4h"],null);
    await recordSignals(live("single"),now+120000,slot);
    await recordSignals(live(),now+180000,slot);
    assert.equal((await read()).length,1);
    let calls=0;
    const bars=async({symbol,start,end})=>{
      assert.equal(symbol,"BTCUSDT");
      calls++;
      return Array.from({length:(end-start)/60000},(_,i)=>{
        const t=start+i*60000;
        return [t,"100","104","99","102","0",t+59999];
      });
    };
    await updateSignals(entry+59999,bars);
    assert.equal(calls,0);
    assert.equal(await updateSignals(entry+60000,async()=>[]),false);
    assert.equal((await read())[0].next_at,entry);
    for(const n of [240,720,1219,1440,1500])await updateSignals(entry+n*60000,bars);
    assert.equal(calls,4);
    [row]=await read();
    assert.equal(row.firstTouch,"TP");
    assert.equal(row.progress.tp.at,entry);
    assert.equal(row.status,"complete");
    for(const h of [4,12,24])assert.ok(Math.abs(row.returns[h+"h"]-.02)<1e-10);
    await recordSignals(live(),now+86400000,slot);
    await recordSignals(live("long",81),now+2*86400000,slot);
    assert.equal((await read()).length,2);
    await recordSignals(live("short"),now+2*86400000+60000,slot);
    assert.equal((await read()).length,3);
    assert.equal(await updateSignals(entry+6*86400000,async()=>[]),false);
    assert.equal((await read())[0].status,"incomplete");
  });
});

test("live scoring reads committed snapshots only, rejecting future positions and missing accounts", async () => {
  const { liveConsensus } = await import("../../lib/consensus.ts");
  const read = () => withD1(collectorDatabase(binding), liveConsensus);
  const now = Date.now(), checkedAt = new Date(now).toISOString();
  const save = async (key, openedAt) => {
    const snapshot = { updatedAt:checkedAt, source:"公开监测快照", closed30d:{wins:40,total:50,updatedAt:checkedAt},
      positions:openedAt ? [{instrument:"BTCUSDT",side:"long",entry:100,price:100,quantity:1,openedAt}] : [] };
    const packet = JSON.stringify({checkedAt,current:{state:"fresh",snapshot}});
    await client.query(st`INSERT OR REPLACE INTO watch_feed(feed_key,packet) VALUES (${"job/trader-position-archive/"+key},${packet})`);
  };
  await client.query(st`DELETE FROM watch_feed`);
  await assert.rejects(read, /Incomplete consensus snapshot/);
  for (const p of profiles.filter(p=>!p.reconstructPositions)) await save(p.key,p.key==="liuyuan" ? now-1000 : null);
  await save("btc_xingchen",now+60000);
  await assert.rejects(read, /Incomplete consensus snapshot/);
  await save("btc_xingchen",now-1000);
  const {current}=await read();
  assert.equal(current.recommendations.BTC.action,"strong_long");
  assert.equal(current.recommendations.BTC.total,100);
});

test("collector bootstrap restores exact, fresh, open-cycle costs from only the requested daily book", async () => {
  const { archivedOpenPeriods } = await import("../../lib/trader-archive.ts");
  const { marketJson } = await import("../../lib/market-storage.ts");
  const cycle = {instrument:"ETHUSDT",side:"short",openedAt:100,updatedAt:200,closedAt:null,entry:7.00123456,closedVolume:0.001};
  const daily = (state,entry) => marketJson({state,snapshot:{periods:[{...cycle,entry},{...cycle,closedAt:210}]}});
  await client.query(st`INSERT OR REPLACE INTO watch_daily(day,feed_key,packet) VALUES
    (date('now','-2 days'),'copy-trades/sky',${daily("fresh",cycle.entry)}),
    (date('now','-1 day'),'copy-trades/sky',${daily("stale",9)}),
    (date('now','-2 days'),'copy-trades/smartstar1',${daily("fresh",10)})`);
  await withD1(collectorDatabase(binding),async()=>assert.deepEqual(await archivedOpenPeriods("sky","42"),[cycle]));
});

test("an OKX commit immediately dispatches through the private binding and an unchanged fast sample writes nothing", async t => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      return name === "cloudflare:workers" ? {url:"data:text/javascript,export class WorkerEntrypoint {}",shortCircuit:true} : next(name,context);
    },
  });
  t.after(() => hooks.deregister());
  const { Collector } = await import("../collector/worker.mjs");
  const { default: Private, Sender } = await import("../private/worker.mjs");
  const { collectTrader } = await import("../../lib/trader-collector.ts");
  const profile = addOkx(t);
  const chat = "981002", key = profile.key, created = dbTime(-60000);
  const settings = { webhook: "https://oapi.dingtalk.com/robot/send?access_token=" + "a".repeat(64), keyword:"DT",thresholdPct:5 };
  const env = { PRIVATE_MODE:"production", D1_DB:binding, CRON_SECRET:"fixture",
    TELEGRAM_WEBHOOK_SECRET:"fixture", TELEGRAM_BOT_TOKEN:"fixture", TG_CHANNEL_ENABLED:"true",TG_CHANNEL_ID:"@test_channel" };
  t.mock.property(process,"env",{...process.env, CF_COLLECTOR:"1", TELEGRAM_BOT_TOKEN:"fixture", NEXT_PUBLIC_TELEGRAM_BOT_USERNAME:"example_bot"});
  await client.batch([
    st`UPDATE d1_cutover SET accepting_writes=1`,
    st`INSERT OR REPLACE INTO cf_jobs(job,owner) VALUES (${key},'cloudflare'),('telegram','cloudflare')`,
    st`DELETE FROM watch_feed WHERE feed_key GLOB 'job/position-diff/*' OR feed_key='job/trader-position-archive/aoying-okx'`,
    st`DELETE FROM telegram_observations WHERE account=${key}`,
    st`INSERT INTO telegram_subscribers(chat_id,created_at) VALUES(${chat},${created})`,
    st`INSERT INTO trader_subscriptions(chat_id,target_id,created_at) VALUES(${chat},'aoying',${created})`,
    st`INSERT INTO notification_channels(chat_id,provider,credentials,credential_hash,target_id,revision,created_at)
      VALUES (${chat},'dingtalk',${encryptCredentials(settings,chat,"dingtalk")},'fixture','aoying','test',${created})`,
  ]);
  const at = new Date(Date.now()-30000).toISOString(), source="OKX 公开接口";
  const baseline = {current:{state:"fresh",snapshot:{source,updatedAt:at,positions:[]}}, checkedAt:at,
    history:{source,checkedAt:at,updatedAt:at,state:"fresh",ready:true}};
  await withD1(client, () => saveTraderArchive(profile,undefined,baseline,[],[]));
  const pending = [], messages = [];
  const sender = Object.assign(new Sender(), {env});
  const api = Object.assign(new Private(), {env,ctx:{exports:{Sender:sender}}});
  const collector = Object.assign(new Collector(), {
    env:{COLLECTOR_MODE:"production",D1_COLLECTOR:collectorDatabase(binding),PRIVATE_API:api},
    ctx:{waitUntil:promise => pending.push(promise)},
  });
  const requests = [];
  let elapsed;
  t.mock.method(globalThis,"fetch",async (url,init) => {
    if (url.includes("public-current-subpositions") && elapsed !== undefined) requests.push(elapsed);
    if (url.includes("public-current-subpositions")) return Response.json({code:"0", data:[
      {instId:"ZEC-USDT-SWAP",subPosId:"1",posSide:"long",subPos:"0.01",ccy:"USDT",margin:"5",openAvgPx:"10",lever:"5"},
    ]});
    if (url.includes("leader-positions")) return new Response(null,{status:503});
    if (url.endsWith("/getMe")) return Response.json({ok:true,result:{id:123,username:"example_bot"}});
    if (url.endsWith("/getChatMember")) return Response.json({ok:true,result:{status:"administrator",can_post_messages:true}});
    if (url.endsWith("/getChat")) return Response.json({ok:true,result:{id:-1001234567890,type:"channel"}});
    const body = JSON.parse(init.body);
    if (body.markdown || body.text) messages.push(body);
    return Response.json({errcode:0,ok:true});
  });
  assert.equal(await collector.retryAccount(key),"fresh");
  assert.equal(pending.length,1);
  await Promise.all(pending);
  assert.ok(messages.some(m => m.markdown?.text.includes("【DT】") && m.markdown.text.includes("新开头仓")));
  const [receipt] = await client.query(st`SELECT d.event->>'detectedAt' AS detected, d.event->>'acceptedAt' AS accepted,
    d.occurred_at AS sampled FROM notification_deliveries d JOIN notification_channels c ON c.id=d.channel_id
    WHERE c.chat_id=${chat} AND d.finished AND c.provider='dingtalk'`);
  assert.ok(Date.parse(receipt.detected) >= Date.parse(receipt.sampled));
  assert.ok(Date.parse(receipt.accepted) >= Date.parse(receipt.detected));
  for (const id of [chat,"-1001234567890"]) assert.ok(messages.some(m => String(m.chat_id)===id && m.text.includes("新开头仓")));
  assert.equal((await client.query(st`SELECT feed_key FROM watch_feed WHERE feed_key GLOB 'job/position-diff/*'`)).length,0);
  const count=messages.length;
  await api.positions(key);
  assert.equal(messages.length,count);
  const prior=await withD1(client,()=>traderProgress(profile));
  const readOnly = {query: () => assert.fail("stable sample queried D1"), batch: () => assert.fail("stable fast sample wrote D1")};
  const extra=await withD1(readOnly,()=>collectTrader(profile,prior,()=>assert.fail("duplicate dispatch"),true));
  assert.ok(extra.unchanged);
  const delays = [], clock = Date.now();
  elapsed = 0;
  t.mock.method(Date, "now", () => clock + elapsed);
  const originalScheduler = globalThis.scheduler;
  globalThis.scheduler = {wait: async delay => { delays.push(delay); elapsed += delay; }};
  t.after(() => { if (originalScheduler) globalThis.scheduler = originalScheduler; else delete globalThis.scheduler; });
  await client.query(st`UPDATE cf_jobs SET slot=-1 WHERE job=${key}`);
  const store = collector.env.D1_COLLECTOR;
  const writes = [];
  collector.env.D1_COLLECTOR = {
    query: stmt => {
      if (!stmt.text.trim().startsWith("SELECT")) writes.push([elapsed,stmt.text.trim().split(/\s+/)[1]]);
      return store.query(stmt);
    },
    batch: list => { writes.push([elapsed,"batch"]); return store.batch(list); },
  };
  Object.assign(collector.env, { FAST_POSITION_ACCOUNTS:key, FAST_POSITION_SECONDS:"20" });
  assert.equal(await collector.execute(key,Math.round(clock/60000)),"fresh");
  assert.deepEqual(delays,[20000,20000]);
  assert.deepEqual(requests,[0,20000,40000]);
  assert.deepEqual(writes,[[0,"cf_jobs"],[0,"batch"],[40000,"cf_jobs"]]);
  assert.equal(pending.length,1);
});

test("anonymous notification reads and invalid saves never touch D1, a valid save owns its test and edits", async t => {
  const { GET, POST } = await import("../../app/api/notifications/route.ts");
  const { notificationDeviceAccount } = await import("../../lib/notifications/auth.ts");
  const requests = [];
  const measured = {
    query(stmt) { requests.push(stmt.text); return client.query(stmt); },
    batch(stmts) { requests.push(...stmts.map(stmt => stmt.text)); return client.batch(stmts); },
  };
  const url = siteUrl + "/api/notifications";
  const get = (cookie = "") => withD1(measured, () => GET(new Request(url, { headers:{ cookie } })));
  const post = (body, cookie = "") => withD1(measured, () => POST(new Request(url, {
    method:"POST", headers:{ cookie, origin:siteUrl, "content-type":"application/json" },
    body:JSON.stringify({ device:true, ...body }),
  })));
  const save = { action:"save", provider:"bark", targetIds:["aoying"], url:"https://api.day.app/abcdefghijklmnopq" };
  const empty = await get();
  assert.equal(empty.headers.has("set-cookie"), false);
  assert.deepEqual(await empty.json(), { signedIn:false, channels:[], loginPending:false });
  for (const changes of [{ targetIds:[] }, { url:"https://example.invalid/webhook" }, { minChangePct:0 },
    { notifyLifecycle:false, notifyPositionChange:false }]) {
    const response = await post({ ...save, ...changes });
    assert.equal(response.status, 400);
    assert.equal(response.headers.has("set-cookie"), false);
  }
  for (const action of ["test","remove","save"]) assert.equal((await post({ ...save, action, id:"2" })).status, 401);
  assert.deepEqual(requests, []);
  const saved = await post(save);
  assert.equal(saved.status, 200);
  assert.match(requests[0], /^UPDATE notification_device_sequence/);
  const cookie = saved.headers.get("set-cookie").split(";")[0];
  assert.equal(notificationDeviceAccount(cookie.split("=")[1]), "-1");
  const body = await saved.json();
  assert.deepEqual(await (await get(cookie)).json(), body);
  const id = body.channels[0].id;
  const originalFetch = fetch;
  const deliveries = [];
  t.mock.method(globalThis, "fetch", async (target, options) => {
    if (target !== "https://api.day.app/push") return originalFetch(target, options);
    deliveries.push(JSON.parse(options.body));
    return Response.json({ code:200 });
  });
  assert.deepEqual(await (await post({ action:"test", id }, cookie)).json(), { status:"sent" });
  assert.equal(deliveries.length, 1);
  assert.equal((await post({ ...save, id, url:"", minChangePct:7 }, cookie)).status, 200);
  assert.equal(requests.filter(sql => sql.includes("notification_device_sequence")).length, 1);
});

async function privateWorker(t) {
  const hooks = registerHooks({
    resolve(name, context, next) {
      return name === "cloudflare:workers" ? {url:"data:text/javascript,export class WorkerEntrypoint {}",shortCircuit:true} : next(name,context);
    },
  });
  t.after(() => hooks.deregister());
  const { default: Private } = await import("../private/worker.mjs");
  const env = { PRIVATE_MODE:"production", D1_DB:binding, CRON_SECRET:"fixture",
    TELEGRAM_WEBHOOK_SECRET:"fixture", TELEGRAM_BOT_TOKEN:"fixture" };
  return Object.assign(new Private(), { env, ctx:{} });
}

test("private polls distinguish short mirror backoff from prolonged staleness and stalled jobs", async t => {
  const api = await privateWorker(t);
  const check = async status => {
    const result = await api.fetch(new Request(siteUrl + "/api/health?check=polls"));
    assert.equal(result.status, status);
    return result.json();
  };
  const packet = age => JSON.stringify({ poll:{ checkedAt:dbTime(-5000), failures:2 }, snapshot:{ updatedAt:dbTime(-age) } });
  for (const job of ["x","btc7875","telegram"]) {
    const state = job === "telegram" ? "idle" : "fresh";
    await client.query(st`INSERT OR REPLACE INTO cf_jobs(job,owner,state,prior_state,finished_at,prior_at)
      VALUES(${job},'cloudflare',${state},${state},${dbTime(-10000)},${dbTime(-130000)})`);
  }
  await client.query(st`INSERT OR REPLACE INTO watch_feed(feed_key,packet) VALUES('activity/x',${packet(300000)})`);
  await client.query(st`UPDATE cf_jobs SET state='stale' WHERE job='x'`);
  const degraded = await check(200);
  assert.deepEqual(degraded.degraded, ["x"]);
  assert.equal(degraded.infrastructureOk, true);
  await client.query(st`UPDATE watch_feed SET packet=${packet(1900000)} WHERE feed_key='activity/x'`);
  assert.equal((await check(503)).infrastructureOk, true);
  await client.query(st`UPDATE cf_jobs SET state='unavailable' WHERE job='x'`);
  assert.equal((await check(503)).infrastructureOk, true);
  await client.query(st`UPDATE cf_jobs SET state='fresh', prior_state='stale' WHERE job='x'`);
  assert.deepEqual((await check(200)).degraded, []);
  await client.query(st`UPDATE cf_jobs SET state='failed' WHERE job='telegram'`);
  assert.equal((await check(503)).infrastructureOk, false);
  await client.query(st`UPDATE cf_jobs SET state='idle',finished_at=${dbTime(-300000)} WHERE job='telegram'`);
  assert.equal((await check(503)).infrastructureOk, false);
});

test("daily cleanup drains bounded batches, protecting current snapshots, open trades and active signals", async t => {
  const api = await privateWorker(t);
  const old = dbTime(-130 * 86400000);
  const positions = [{ instrument:"BTCUSDT", side:"long", openedAt:Date.parse(old) }];
  await client.batch([
    st`UPDATE d1_cutover SET accepting_writes=1`,
    st`INSERT OR REPLACE INTO cf_jobs(job,owner,slot,leased_until) VALUES ('daily','cloudflare',41,${dbTime(60000)})`,
    st`INSERT INTO watch_feed(feed_key,packet) VALUES('job/trader-position-archive/expiry',
      ${JSON.stringify({ current:{ snapshot:{ positions } } })})`,
    st`INSERT INTO position_snapshots(account_key,source,observed_at,snapshot) VALUES
      ('expiry','fixture','2001-01-01','{}'),('expiry','fixture',${old},'{}'),('expiry','recent',${dbTime(0)},'{}')`,
    st`INSERT INTO position_events(account_key,source,source_event_id,kind,event_at,event)
      SELECT 'expiry','fixture',CAST(value AS TEXT),'close',${old},'{}' FROM json_each(${JSON.stringify(Array.from({length:501},(_,i)=>i))})`,
    st`INSERT INTO position_events(account_key,source,source_event_id,kind,event_at,event) VALUES
      ('expiry','fixture','old','open',${old},'{"change":{"instrument":"ETHUSDT","side":"long"}}'),
      ('expiry','fixture','active','open',${old},'{"change":{"instrument":"BTCUSDT","side":"long"}}'),
      ('expiry','fixture','recent','close',${dbTime(0)},'{}')`,
    st`INSERT INTO consensus_signals(asset,symbol,direction,issued_at,entry_at,next_at,decision,status,ended_at) VALUES
      ('expiry','old','long',1,60000,60000,'{}','complete',60000),
      ('expiry','open','long',2,60000,60000,'{}','complete',NULL),
      ('expiry','tracking','long',3,60000,60000,'{}','tracking',60000),
      ('expiry','recent','long',4,60000,60000,'{}','incomplete',${Date.now()})`,
  ]);
  await assert.rejects(api.cleanup(40), /lease expired/);
  const batches = [];
  api.env.D1_DB = { prepare: sql => binding.prepare(sql), async batch(statements) {
    const result = await binding.batch(statements);
    batches.push(result.map(r => r.meta.changes));
    return result;
  } };
  await api.cleanup(41);
  assert.deepEqual(batches.slice(1).map(rows => Math.max(...rows)), [250, 250, 2]);
  assert.deepEqual(await client.query(st`SELECT observed_at FROM position_snapshots WHERE account_key='expiry' AND source='fixture'`), [{ observed_at:old }]);
  assert.deepEqual(await client.query(st`SELECT source_event_id FROM position_events WHERE account_key='expiry' ORDER BY source_event_id`),
    [{source_event_id:"active"}, {source_event_id:"recent"}]);
  assert.deepEqual(await client.query(st`SELECT symbol FROM consensus_signals WHERE asset='expiry' ORDER BY symbol`),
    [{symbol:"open"}, {symbol:"recent"}, {symbol:"tracking"}]);
});

test("collector backfill cannot recreate expired history but keeps evidence for active openings", async () => {
  const key = "retention-fixture", now = Date.now(), source = "公开监测快照";
  const at = now - 121 * 86400000, checkedAt = new Date(now).toISOString();
  const change = { instrument:"BTCUSDT", side:"long" };
  const snapshot = { source, updatedAt:checkedAt, positions:[{ ...change, openedAt:at }] };
  const progress = { current:{ state:"fresh", snapshot }, checkedAt };
  const expired = { ...snapshot, updatedAt:new Date(at).toISOString() };
  const events = [
    { source, at, id:"expired", kind:"close" },
    { source, at, id:"old-open", kind:"open", change:{ ...change, side:"short" } },
    { source, at, id:"active", kind:"open", change },
    { source, at:now, id:"recent", kind:"close" },
  ];
  const result = await withD1(collectorDatabase(binding), () => saveTraderArchive({ key }, undefined, progress, [expired,snapshot], events));
  assert.deepEqual(result, { saved:true, snapshots:1, events:2 });
  assert.deepEqual(await client.query(st`SELECT source_event_id FROM position_events WHERE account_key=${key} ORDER BY source_event_id`),
    [{source_event_id:"active"}, {source_event_id:"recent"}]);
});
