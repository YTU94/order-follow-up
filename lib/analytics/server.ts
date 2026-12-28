import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { databaseAvailable, db } from "../db.ts";
import { d1, d1Timestamp, statement as st } from "../d1.ts";
import { channels, profiles } from "../catalog.ts";
import { traderSlug } from "../topics.ts";
import { targetById } from "../telegram/targets.ts";
import { privateCookie, readPrivateCookie } from "../notifications/http.ts";

const cookie = "pw_usage";
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const days90 = 90 * 86400;
export const enabled = () => process.env.CF_PRIVATE_SERVICE === "1" && process.env.PRODUCT_ANALYTICS !== "off" &&
  databaseAvailable() && !!process.env.CRON_SECRET;

function hash(value: string) {
  return createHmac("sha256", process.env.PRODUCT_ANALYTICS_SECRET || process.env.CRON_SECRET!).update("product/v1/" + value).digest("base64url");
}

export function identify(request: Request) {
  if (!enabled()) return;
  const value=readPrivateCookie(request,cookie);
  if (!value || value === "excluded."+hash("excluded")) return;
  const [id, expires, mac] = value.split(".");
  if (!id || !uuid.test(id) || !(Number(expires) > Date.now()) || !mac || !/^[\w-]{43}$/.test(mac)) return;
  if (!timingSafeEqual(Buffer.from(hash(id + "." + expires)), Buffer.from(mac))) return;
  return hash("visitor/" + id);
}

export function device(request: Request) {
  const ua = request.headers.get("user-agent") || "";
  if (/bot|spider|crawl|headless|preview|lighthouse|playwright/i.test(ua) || /prefetch/.test(request.headers.get("sec-purpose") ?? "")) return null;
  return !ua ? "unknown" : /mobile|iphone|ipad|android/i.test(ua) ? "mobile" : "desktop";
}

export async function preference(request: Request, action: "accept" | "reject" | "exclude") {
  const current = identify(request);
  const sqlite = d1();
  if (action !== "accept") {
    if (current) await (sqlite ? sqlite.query(st`DELETE FROM product_visitors WHERE visitor_key=${current}`) :
      db()`DELETE FROM product_visitors WHERE visitor_key=${current}`);
    return privateCookie(request, cookie, action === "exclude" ? "excluded."+hash("excluded") : "", action === "exclude" ? days90 : 0);
  }
  if (current) return;
  const id = randomUUID(), value = id + "." + (Date.now() + days90 * 1000);
  const today = new Date(Date.now() + 28800000).toISOString().slice(0,10);
  const key=hash("visitor/" + id), type=device(request);
  await (sqlite ? sqlite.query(st`INSERT INTO product_visitors VALUES (${key},${today},${today},${type})`) :
    db()`INSERT INTO product_visitors VALUES (${key},${today},${today},${type})`);
  return privateCookie(request, cookie, value + "." + hash(value), days90);
}

const pages = ["overview","history","activity","sources","follows","notifications","request","trader","watch","strategy","timeline"];
const allowed = ["view","trader_switch","lifecycle","history","activity","follow_visible","follow_start","subscribe_start","request_start","related_position","cta_click"];
const entries = ["default","direct","link","manual","empty","available","unsupported","telegram","channel","current","history","timeline"];
export function parseEvents(body: Record<string, unknown>) {
  const { events, session } = body;
  if (typeof session !== "string" || !uuid.test(session) || !Array.isArray(events) || !events.length || events.length > 8) return;
  const rows = [];
  for (const event of events) {
    if (!event || typeof event !== "object") return;
    const { id,name,page,at,account,channel,target,entry,location,exchange,symbol } = event;
    const profile = profiles.find(p => p.key === account);
    const feed = channels.find(c => c.key === channel);
    if (typeof id !== "string" || !uuid.test(id) || !allowed.includes(name) || !pages.includes(page) ||
        !Number.isSafeInteger(at) || at < Date.now()-1800000 || at > Date.now()+30000 ||
        (account !== undefined && !profile) || (channel !== undefined && !feed) ||
        (target !== undefined && !targetById(target)) || (entry !== undefined && !entries.includes(entry))) return;
    if (name === "cta_click") {
      const validSymbol = typeof symbol === "string" && /^[A-Z0-9\p{Script=Han}]{1,32}$/u.test(symbol);
      if (!["position_row","footer"].includes(location) || !["okx","binance"].includes(exchange) ||
          !(validSymbol || (location === "footer" && symbol === null))) return;
      rows.push({ id,name,page,location,exchange,symbol,at:new Date(at).toISOString() });
      continue;
    }
    const owner = channel === "btc7875" ? "btc_xingchen" : channel === "x" || channel === "statements" ? "aoying" : null;
    const trader = channel ? owner : profile ? traderSlug(profile) : targetById(target)?.kind === "trader" ? target : null;
    rows.push({ id,name,page,account:channel ? null : account,trader,channel,target,entry,at:new Date(at).toISOString() });
  }
  return { session, rows };
}

export async function saveBatch(key: string, type: string, batch: NonNullable<ReturnType<typeof parseEvents>>) {
  const sqlite = d1();
  if (sqlite) {
    const expired = d1Timestamp(new Date(Date.now()-60_000).toISOString());
    const rows = JSON.stringify(batch.rows.map(row => ({...row,at:d1Timestamp(row.at)})));
    const [permission] = await sqlite.batch([
      st`SELECT EXISTS (SELECT 1 FROM product_visitors WHERE visitor_key=${key} AND
        (SELECT count(*) FROM product_events WHERE visitor_key=${key} AND received_at>${expired})<120) AS accepted`,
      st`WITH permitted AS MATERIALIZED (SELECT visitor_key FROM product_visitors v WHERE visitor_key=${key} AND
        (SELECT count(*) FROM product_events WHERE visitor_key=v.visitor_key AND received_at>${expired})<120)
        INSERT INTO product_events(event_id,visitor_key,session_id,device,name,page,account_key,trader,channel,target,entry,location,exchange,symbol,occurred_at)
        SELECT item.value->>'id',visitor_key,${batch.session},${type},item.value->>'name',item.value->>'page',item.value->>'account',
          item.value->>'trader',item.value->>'channel',item.value->>'target',item.value->>'entry',
          item.value->>'location',item.value->>'exchange',item.value->>'symbol',item.value->>'at'
        FROM permitted CROSS JOIN json_each(${rows}) item WHERE true ON CONFLICT DO NOTHING`,
      st`UPDATE product_visitors SET last_day=date('now','+8 hours')
        WHERE visitor_key=${key} AND last_day<date('now','+8 hours') AND changes()>0`,
    ]);
    return Boolean(permission.results[0]?.accepted);
  }
  const [result] = await db()`WITH permitted AS (
    SELECT visitor_key FROM product_visitors WHERE visitor_key=${key} AND
      (SELECT count(*) FROM product_events WHERE visitor_key=${key} AND received_at>now()-interval '1 minute') < 120
  ), saved AS (
    INSERT INTO product_events(event_id,visitor_key,session_id,device,name,page,account_key,trader,channel,target,entry,location,exchange,symbol,occurred_at)
    SELECT id,visitor_key,${batch.session}::uuid,${type},name,page,account,trader,channel,target,entry,location,exchange,symbol,at
    FROM permitted CROSS JOIN jsonb_to_recordset(${JSON.stringify(batch.rows)}::jsonb)
    AS x(id uuid,name text,page text,account text,trader text,channel text,target text,entry text,location text,exchange text,symbol text,at timestamptz)
    ON CONFLICT DO NOTHING RETURNING visitor_key
  ), touch AS (
    UPDATE product_visitors SET last_day=(now() AT TIME ZONE 'Asia/Shanghai')::date
    WHERE visitor_key IN (SELECT visitor_key FROM saved) AND last_day < (now() AT TIME ZONE 'Asia/Shanghai')::date
  ) SELECT EXISTS(SELECT 1 FROM permitted) AS accepted`;
  return result.accepted;
}

// Analytics must never affect business transactions, webhook acknowledgments or delivery retries.
export const analyticsContext = new AsyncLocalStorage<{ waitUntil(task: Promise<unknown>): void }>();
function background(write: () => Promise<unknown>) {
  const pending = Promise.resolve().then(write).catch(() => console.warn("Product conversion unavailable"));
  try { analyticsContext.getStore()?.waitUntil(pending); } catch { /* The request may have ended. */ }
}

export function conversion(request: Request, name: "follow_success" | "subscribe_success" | "request_success",
  unique: string, account?: string, target?: string) {
  if (process.env.CF_PRIVATE_SERVICE !== "1") return;
  const key = identify(request), session = request.headers.get("x-usage-session"), type = device(request);
  if (!key || !type || !session || !uuid.test(session)) return;
  const profile = profiles.find(p => p.key === account);
  const trader = profile ? traderSlug(profile) : target && targetById(target)?.kind === "trader" ? target : null;
  const page = name === "follow_success" ? "follows" : name === "subscribe_success" ? "notifications" : "request";
  const sqlite = d1();
  if (sqlite) {
    background(() => sqlite.batch([
      st`INSERT INTO product_events(event_id,visitor_key,session_id,device,name,page,account_key,trader,target,entry,occurred_at,conversion_key)
        SELECT ${randomUUID()},visitor_key,${session},${type},${name},${page},${account ?? null},${trader},${target ?? null},
          ${target ? "channel" : null},strftime('%Y-%m-%dT%H:%M:%f000Z'),${hash(name + "/" + unique)}
        FROM product_visitors WHERE visitor_key=${key} ON CONFLICT DO NOTHING`,
      st`UPDATE product_visitors SET last_day=date('now','+8 hours')
        WHERE visitor_key=${key} AND last_day<date('now','+8 hours') AND changes()>0`,
    ]));
    return;
  }
  background(() => db()`WITH saved AS (
    INSERT INTO product_events(event_id,visitor_key,session_id,device,name,page,account_key,trader,target,entry,occurred_at,conversion_key)
    SELECT gen_random_uuid(),visitor_key,${session},${type},${name},${page},${account ?? null},${trader},${target ?? null},
      ${target ? "channel" : null}, now(),${hash(name + "/" + unique)} FROM product_visitors WHERE visitor_key=${key}
    ON CONFLICT DO NOTHING RETURNING visitor_key
  ) UPDATE product_visitors SET last_day=(now() AT TIME ZONE 'Asia/Shanghai')::date
    WHERE visitor_key IN (SELECT visitor_key FROM saved) AND last_day < (now() AT TIME ZONE 'Asia/Shanghai')::date`);
}

export function telegramConversion(token: string, target: string) {
  if (process.env.CF_PRIVATE_SERVICE !== "1" || !enabled() || !uuid.test(token)) return;
  const sqlite = d1();
  if (sqlite) {
    background(() => sqlite.query(st`INSERT INTO product_events(event_id,visitor_key,session_id,device,name,page,trader,target,entry,occurred_at,conversion_key)
      SELECT ${randomUUID()},visitor_key,session_id,device,'subscribe_success',page,trader,target,'telegram',
        strftime('%Y-%m-%dT%H:%M:%f000Z'),${hash("tg/"+token)} FROM product_events
      WHERE event_id=${token} AND name='subscribe_start' AND entry='telegram' AND target=${target}
        AND received_at>strftime('%Y-%m-%dT%H:%M:%f000Z','now','-10 minutes') ON CONFLICT DO NOTHING`));
    return;
  }
  background(() => db()`INSERT INTO product_events(event_id,visitor_key,session_id,device,name,page,trader,target,entry,occurred_at,conversion_key)
    SELECT gen_random_uuid(),visitor_key,session_id,device,'subscribe_success',page,trader,target,'telegram',now(),${hash("tg/"+token)}
    FROM product_events WHERE event_id=${token} AND name='subscribe_start' AND entry='telegram'
      AND target=${target} AND received_at > now()-interval '10 minutes'
    ON CONFLICT DO NOTHING`);
}
