import { logFailure } from "../../lib/log-failure.ts";
import { GET as health } from "../../app/api/health/route.ts";
import { canonicalResponse } from "../../lib/canonical.ts";
import { indexNowResponse } from "../../lib/indexnow.ts";
import { adminApi } from "../../lib/admin/api.ts";
import { retiredActivityRedirect } from "../../lib/retired-activity.ts";
import { profiles } from "../../lib/catalog.ts";
import { legacyTraderUrl, siteUrl, traderHref } from "../../lib/site.ts";
import { GET as consensus } from "../../app/api/consensus/route.ts";
import { GET as positions } from "../../app/api/positions/route.ts";
import { GET as lifecycle } from "../../app/api/positions/lifecycle/route.ts";
import { GET as timeline } from "../../app/api/trader-timeline/route.ts";
import { GET as activity } from "../../app/api/activity/route.ts";
import { POST as telemetry } from "../../app/api/telemetry/route.ts";
import { withD1 } from "../../lib/d1.ts";
import { getBotType } from "next/dist/shared/lib/router/utils/is-bot.js";

const archive = new Map([
  ["/api/consensus", consensus], ["/api/positions", positions], ["/api/positions/lifecycle", lifecycle],
  ["/api/trader-timeline", timeline], ["/api/activity", activity],
]);
const limited = new Set(["/api/notifications", "/api/notifications/login", "/api/follow-account", "/api/analytics", "/api/positions/lifecycle"]);
const forms = new Set([
  "/api/notifications", "/api/notifications/login", "/api/follow-account", "/api/simulated-follows", "/api/analytics",
  "/api/position-follows", "/api/trader-requests",
]);

const noStore = "private, no-store";
const revalidate = "public, max-age=0, must-revalidate, no-transform";
const freshSeconds = 20, staleSeconds = 60;
const publicApi = `public, max-age=10, s-maxage=${freshSeconds}, stale-while-revalidate=${staleSeconds}, no-transform`;
const storedAt = "X-Aoying-Cached-At";
const publicPages = /^\/(?:history|activity(?:\/[\w-]+)?|sources|(?:trader|watch|strategy)\/[\w-]+)?$/;
const overviews = new Map([["/", "home"], ...profiles.map(p => [traderHref(p.key), p.key])]);

function publicRequest(request, url) {
  const headers = request.headers;
  return ["GET", "HEAD"].includes(request.method) && !headers.has("cookie") && !headers.has("authorization") &&
    !headers.has("range") && !headers.has("rsc") && !url.searchParams.has("_rsc") && !headers.get("accept")?.includes("text/x-component") &&
    ![...headers.keys()].some(name => /^(?:next-|x-nextjs-|x-middleware-|x-forwarded-host$)/i.test(name));
}

function publicCacheKey(url, read, version, backend, variant) {
  if (!read) {
    if (!publicPages.test(url.pathname)) return;
    const tabs = url.searchParams.getAll("tab");
    const trader = url.pathname.startsWith("/trader/");
    const allowed = trader ? ["closed", "changes", "trades"] : url.pathname === "/history" ? ["changes", "trades"] : [];
    if (tabs.length && (tabs.length !== 1 || !allowed.includes(tabs[0]))) return;
    const platforms = url.searchParams.getAll("platform");
    if (platforms.length && (url.pathname !== "/trader/aoying" || platforms.length !== 1 || platforms[0] !== "okx")) return;
    if ([...url.searchParams.keys()].some(key => !["account", "symbol", "tab", "platform"].includes(key))) return;
  }
  return url.origin + "/.aoying-cache/" + version + "/" + backend + "/" + variant + url.pathname + url.search;
}

function privateResponse(result, method) {
  const response = new Response(method === "HEAD" ? null : result.body, result);
  response.headers.set("Cache-Control", noStore);
  for (const name of ["CDN-Cache-Control", "Cloudflare-CDN-Cache-Control"]) response.headers.delete(name);
  return response;
}

function reject(status) {
  return new Response(null, { status, headers: { "Cache-Control": noStore } });
}

const pages = /^\/(?:history|activity(?:\/[\w-]+)?|sources|notifications|my-follows|request-trader|(?:watch|trader|strategy)\/[\w-]+(?:\/(?:opengraph-image|twitter-image))?|cards\/[\w-]+\/[\w-]+|opengraph-image|twitter-image|llms\.txt|sitemap\.xml|robots\.txt|favicon\.ico)?$/;
export function site(renderer, commit) {
  return { async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const direct = canonicalResponse(request, url) ?? indexNowResponse(url.pathname, request.method, env.INDEXNOW_KEY);
    if (direct) return direct;
    const path = url.pathname;
    function unavailable(event, error) {
      logFailure(event, path.startsWith("/api/admin/") ? "/api/admin" : path, error);
      return reject(503);
    }
    if (path === "/api/telemetry") {
      if (request.method !== "POST") return reject(405);
      if (env.PRODUCT_ANALYTICS === "off" || request.headers.get("Origin") !== url.origin) return reject(204);
      try {
        const key = request.headers.get("cf-connecting-ip") ?? "unknown";
        if (env.TELEMETRY_LIMIT && !(await env.TELEMETRY_LIMIT.limit({ key })).success) return reject(204);
        return await telemetry(request);
      } catch (error) { logFailure("telemetry_failed", path, error); return reject(204); }
    }
    if (path === "/admin" || path.startsWith("/api/admin/")) {
      if (url.protocol === "http:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
        if (request.method !== "GET" && request.method !== "HEAD") return reject(403);
        url.protocol = "https:";
        return Response.redirect(url.href, 308);
      }
      if (!env.ADMIN_SECRET?.trim()) return unavailable("admin_disabled");
      try {
        if (path === "/api/admin/login" && request.method === "POST" && env.ADMIN_LOGIN_LIMIT) {
          const key = request.headers.get("cf-connecting-ip") ?? "unknown";
          if (!(await env.ADMIN_LOGIN_LIMIT.limit({ key })).success) return reject(429);
        }
        if (path !== "/admin") {
          const handle = () => adminApi(request, env, env.PRIVATE_API);
          return privateResponse(await (env.D1_ARCHIVE ? withD1(env.D1_ARCHIVE, handle) : handle()), request.method);
        }
        if (request.method !== "GET" && request.method !== "HEAD") return reject(405);
        const result = privateResponse(await renderer.fetch(request, env, ctx), request.method);
        result.headers.set("X-Robots-Tag", "noindex, nofollow");
        result.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
        return result;
      } catch (error) { return unavailable("admin_failed", error); }
    }
    if (path.startsWith("/activity/") && (request.method === "GET" || request.method === "HEAD")) {
      const redirect = retiredActivityRedirect(url);
      if (redirect) return redirect;
    }
    // Keep the public document URL consistent with the sitemap and canonical link.
    if (url.protocol === "http:" && url.host === new URL(siteUrl).host &&
        (request.method === "GET" || request.method === "HEAD") &&
        (publicPages.test(path) || path === "/sitemap.xml" || path === "/robots.txt" || path === "/request-trader")) {
      url.protocol = "https:";
      return Response.redirect(url.href, 308);
    }
    const healthCheck = path === "/api/health";
    const check = healthCheck && url.searchParams.get("check");
    const read = healthCheck && check !== "polls" && check !== "archive" ? health : archive.get(path);
    const post = request.method === "POST";
    const form = forms.has(path);
    const page = pages.test(path);
    const webhook = path === "/api/telegram/webhook" && env.PRIVATE_API && env.BOT_INBOUND === "on";
    if (!read && !form && !healthCheck && path !== "/api/simulated-follows/counts" && !page && !webhook) return reject(404);
    if (post) {
      if (!form && !webhook) return reject(405);
      if (!webhook && request.headers.get("Origin") !== url.origin) return reject(403);
    } else if (webhook || (request.method !== "GET" && request.method !== "HEAD")) return reject(405);

    if (limited.has(path) && env.API_LIMIT) {
      try {
        const key = path + ":" + (request.headers.get("cf-connecting-ip") ?? "unknown");
        if (!(await env.API_LIMIT.limit({ key })).success) return reject(429);
      } catch (error) { return unavailable("api_limit_failed", error); }
    }

    const cover = path.match(/^\/(watch|trader)\/([\w-]+)\/(?:opengraph|twitter)-image$/) ??
      path.match(/^\/cards\/(watch|trader|strategy)\/([\w-]+)$/);
    if (cover || path === "/opengraph-image" || path === "/twitter-image") {
      const image = cover ? cover[1] + "-" + cover[2] : "home";
      const asset = new URL("/share/" + image + ".png", url);
      return env.ASSETS.fetch(new Request(asset, { method: request.method }));
    }

    if (page || read) {
      try {
        const native = env.DATABASE_BACKEND === "d1";
        const binding = env.CF_READER_DATABASE_URL;
        if (process.env.CF_ARCHIVE_READER !== "1" || (native && !env.D1_ARCHIVE)) return unavailable("reader_unavailable");
        if (!native) {
          const dsn = new URL(binding);
          if (binding !== process.env.DATABASE_URL || !["postgres:", "postgresql:"].includes(dsn.protocol) || !dsn.password ||
              dsn.username !== "aoying_cf_public_reader" || !dsn.hostname.endsWith(".neon.tech") ||
              dsn.searchParams.get("sslmode") !== "require") return unavailable("reader_invalid");
        }
        const backend = native ? "d1" : "neon";
        const shared = !healthCheck && publicRequest(request, url);
        if (shared && path === "/") {
          const destination = legacyTraderUrl(url);
          if (destination) return Response.redirect(destination.href, 301);
        }
        const variant = read ? "json" : getBotType(request.headers.get("user-agent") ?? "") ?? "browser";
        const overview = shared && variant === "browser" && overviews.get(path + url.search);
        if (overview && env.ASSETS && env.PRODUCT_ANALYTICS !== "off") {
          const asset = new URL("/_overviews/" + overview + ".html", url);
          const result = await env.ASSETS.fetch(new Request(asset, { method: request.method }));
          if (result.status === 200 && result.headers.get("Content-Type")?.startsWith("text/html")) {
            return new Response(result.body, { headers: {
              "Content-Type": "text/html; charset=utf-8", "Cache-Control": revalidate, "X-Aoying-Source": "cloudflare",
              "X-Aoying-Cache": "STATIC", "Vary": "Cookie, Authorization, User-Agent, Accept, RSC",
            } });
          }
        }
        const key = shared && publicCacheKey(url, read, env.CF_VERSION_METADATA?.id ?? commit, backend, variant);
        const cache = globalThis.caches?.default;
        // Initial overview requests must be as fresh as the original server-rendered document.
        const allowStale = read && !(read === positions && url.searchParams.get("feed") === "overview") &&
          !(read === consensus && url.searchParams.get("tracking") !== "1");
        const policy = allowStale ? publicApi : revalidate;
        async function fromOrigin(background = false) {
          const respond = () => read ? read(request) : renderer.fetch(request,
            native ? env : { ...env, DATABASE_URL: binding, CF_ARCHIVE_READER: "1" }, ctx);
          const result = await (native ? withD1(env.D1_ARCHIVE, respond) : respond());
          const response = privateResponse(result, request.method);
          response.headers.set("X-Aoying-Source", read ? backend : "cloudflare");
          const shareable = read ? /^public,\s*s-maxage=[1-9]\d*$/.test(result.headers.get("CDN-Cache-Control") ?? "") :
            result.headers.get("Content-Type")?.startsWith("text/html");
          if (!key || result.status !== 200 || !shareable || result.headers.has("Set-Cookie") || result.headers.get("Vary")?.split(/,\s*/).includes("*")) return response;
          response.headers.append("Vary", read ? "Cookie, Authorization" : "Cookie, Authorization, User-Agent, Accept, RSC");
          response.headers.set("Cache-Control", policy);
          response.headers.set("X-Aoying-Cache", "MISS");
          if (cache && request.method === "GET") {
            const copy = response.clone();
            copy.headers.set(storedAt, String(Date.now()));
            copy.headers.set("Cache-Control", "public, max-age=" + (freshSeconds + (allowStale ? staleSeconds : 0)));
            const write = cache.put(key, copy).catch(error => logFailure("cache_write_failed", path, error));
            if (ctx && !background) ctx.waitUntil(write);
            else await write;
          }
          return response;
        }
        const hit = key && await cache?.match(key).catch(() => undefined);
        if (hit && hit.headers.has(storedAt)) {
          const age = Math.max(0, Math.floor((Date.now() - Number(hit.headers.get(storedAt))) / 1000));
          const fresh = age < freshSeconds;
          if (fresh || (allowStale && age < freshSeconds + staleSeconds && ctx)) {
            if (!fresh && request.method === "GET") ctx.waitUntil(fromOrigin(true).catch(error => logFailure("cache_refresh_failed", path, error)));
            const response = new Response(request.method === "HEAD" ? null : hit.body, hit);
            response.headers.delete(storedAt);
            response.headers.set("Age", String(age));
            response.headers.set("Cache-Control", policy);
            response.headers.set("X-Aoying-Cache", fresh ? "HIT" : "STALE");
            return response;
          }
        }
        return await fromOrigin();
      } catch (error) {
        return unavailable("site_read_failed", error);
      }
    }
    // Never replay failed requests or forward cookies to a different host.
    if (!env.PRIVATE_API) return unavailable("private_unavailable");
    try {
      if (check === "polls" && url.searchParams.has("sha")) {
        const versionId = env.CF_VERSION_METADATA?.id;
        const headers = { "Cache-Control": "no-store" };
        if (!versionId || !commit || commit !== url.searchParams.get("sha")) {
          return Response.json({ ok: false, state: "deployment_mismatch", commit, versionId }, { status: 409, headers });
        }
        const polls = await env.PRIVATE_API.fetch(request);
        return Response.json({ ...await polls.json(), commit, versionId }, { status: polls.status, headers });
      }
      return privateResponse(await env.PRIVATE_API.fetch(request), request.method);
    }
    catch (error) { return unavailable("private_request_failed", error); }
  } };
}
