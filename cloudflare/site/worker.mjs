const legacyOrigin = "https://aoying-position-watch.vercel.app";
import { GET as consensus } from "../../app/api/consensus/route.ts";
import { GET as positions } from "../../app/api/positions/route.ts";
import { GET as lifecycle } from "../../app/api/positions/lifecycle/route.ts";
import { GET as timeline } from "../../app/api/trader-timeline/route.ts";
import { GET as activity } from "../../app/api/activity/route.ts";

const archive = new Map([
  ["/api/consensus", consensus], ["/api/positions", positions], ["/api/positions/lifecycle", lifecycle],
  ["/api/trader-timeline", timeline], ["/api/activity", activity],
]);
const reads = new Set(["/api/health", "/api/simulated-follows/counts"]);
const forms = new Set([
  "/api/notifications", "/api/notifications/login", "/api/follow-account",
  "/api/simulated-follows", "/api/position-follows", "/api/trader-requests", "/api/analytics",
]);
const pages = /^\/(?:history|activity(?:\/[\w-]+)?|sources|notifications|my-follows|request-trader|(?:watch|trader|strategy)\/[\w-]+(?:\/(?:opengraph-image|twitter-image))?|cards\/[\w-]+\/[\w-]+|opengraph-image|twitter-image|llms\.txt|sitemap\.xml|robots\.txt|favicon\.ico)?$/;
const appCookie = /^__Host-pw_(?:follow_(?:session|binding)|notification_(?:device|login|session)|usage)=/;

function reject(status) {
  return new Response(null, { status, headers: { "Cache-Control": "no-store" } });
}

export function site(renderer) {
  return { async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const read = archive.get(path);
    const post = request.method === "POST";
    const form = forms.has(path);
    const page = pages.test(path);
    const webhook = path === "/api/telegram/webhook" && env.PRIVATE_API && env.BOT_INBOUND === "on";
    if (!read && !form && !reads.has(path) && !page && !webhook) return reject(404);
    if (post) {
      if (!form && !webhook) return reject(405);
      if (!webhook && request.headers.get("Origin") !== url.origin) return reject(403);
    } else if (webhook || (request.method !== "GET" && request.method !== "HEAD")) return reject(405);

    const cover = path.match(/^\/(watch|trader)\/([\w-]+)\/(?:opengraph|twitter)-image$/) ??
      path.match(/^\/cards\/(watch|trader|strategy)\/([\w-]+)$/);
    if (cover || path === "/opengraph-image" || path === "/twitter-image") {
      const image = cover ? cover[1] + "-" + cover[2] : "home";
      const asset = new URL("/share/" + image + ".png", url);
      return env.ASSETS.fetch(new Request(asset, { method: request.method }));
    }

    if (page || read || (path === "/api/health" && url.searchParams.get("check") === "traders")) {
      try {
        const binding = env.CF_READER_DATABASE_URL;
        const dsn = new URL(binding);
        if (binding !== process.env.DATABASE_URL || process.env.CF_ARCHIVE_READER !== "1" ||
            !["postgres:", "postgresql:"].includes(dsn.protocol) || !dsn.password ||
            dsn.username !== "aoying_cf_public_reader" || !dsn.hostname.endsWith(".neon.tech") ||
            dsn.searchParams.get("sslmode") !== "require") return reject(503);
        const result = read ? await read(request) : await renderer.fetch(request,
          { ...env, DATABASE_URL: binding, CF_ARCHIVE_READER: "1" }, ctx);
        const response = new Response(request.method === "HEAD" ? null : result.body, result);
        response.headers.set("Cache-Control", "private, no-store");
        response.headers.set("X-Aoying-Source", read ? "neon" : "cloudflare");
        return response;
      } catch {
        return reject(503);
      }
    }
    if (env.PRIVATE_API) return env.PRIVATE_API.fetch(request);
    // Only the private API stays on the original host until its secrets are provisioned.
    const headers = new Headers();
    for (const name of ["accept", "accept-language", "user-agent", "content-type", "sec-purpose",
      "rsc", "next-router-state-tree", "next-router-prefetch", "next-router-segment-prefetch", "next-url", "x-usage-session"]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    if (post) headers.set("Origin", legacyOrigin);
    if (form) {
      const cookies = request.headers.get("Cookie")?.split(/;\s*/).filter(c => appCookie.test(c));
      if (cookies?.length) headers.set("Cookie", cookies.join("; "));
    }

    const target = new URL(legacyOrigin);
    target.pathname = path;
    target.search = url.search;
    let upstream;
    try {
      upstream = await fetch(target, {
        method: request.method, headers, body: request.body, redirect: "manual",
        cache: "no-store", signal: AbortSignal.timeout(25000),
      });
    } catch {
      return reject(502);
    }
    const response = new Response(upstream.body, upstream);
    response.headers.set("X-Aoying-Source", "vercel");
    const location = response.headers.get("Location");
    if (location) {
      const next = new URL(location, target);
      if (next.origin !== legacyOrigin) return reject(502);
      response.headers.set("Location", url.origin + next.pathname + next.search + next.hash);
    }
    response.headers.delete("Set-Cookie");
    if (form) {
      const cookies = upstream.headers.getSetCookie?.() ?? upstream.headers.getAll("Set-Cookie");
      for (const cookie of cookies) {
        if (appCookie.test(cookie)) response.headers.append("Set-Cookie", cookie);
      }
    }
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } };
}
