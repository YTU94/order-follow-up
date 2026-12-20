import { siteUrl } from "../../lib/site.ts";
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
const chunks = /^\/_next\/static\/[\w/-]+\.(?:js|css|woff2?)$/;
const metrics = /^\/_vercel\/(?:insights|speed-insights)\/(?:script\.js|view|event|vitals)$/;
const appCookie = /^__Host-pw_(?:follow_(?:session|binding)|notification_(?:device|login|session)|usage)=/;

function reject(status) {
  return new Response(null, { status, headers: { "Cache-Control": "no-store" } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const read = archive.get(path);
    const post = request.method === "POST";
    const form = forms.has(path);
    const metric = metrics.test(path);
    const chunk = chunks.test(path);
    // Never expose the scheduler, queue consumer or bot webhook on this hostname.
    if (!read && !form && !metric && !chunk && !reads.has(path) && !pages.test(path)) return reject(404);
    if (post) {
      if (!form && !metric) return reject(405);
      if (request.headers.get("Origin") !== url.origin) return reject(403);
    } else if (request.method !== "GET" && request.method !== "HEAD") return reject(405);

    // Only the first page of active channels is archived.
    const unarchived = read === activity &&
      (Number(url.searchParams.get("cursor")) > 0 || url.searchParams.get("channel") === "position");
    let stale;
    if (read && !unarchived) {
      try {
        const binding = env.CF_READER_DATABASE_URL;
        const dsn = new URL(binding);
        if (binding !== process.env.DATABASE_URL || process.env.CF_ARCHIVE_READER !== "1" ||
            !["postgres:", "postgresql:"].includes(dsn.protocol) || !dsn.password ||
            dsn.username !== "aoying_cf_public_reader" || !dsn.hostname.endsWith(".neon.tech") ||
            dsn.searchParams.get("sslmode") !== "require") return reject(503);
        const result = await read(request);
        result.headers.set("Cache-Control", "private, no-store");
        result.headers.set("X-Aoying-Source", "neon");
        if (request.method === "HEAD") return new Response(null, result);
        if (read !== activity || !result.ok || (await result.clone().json()).state !== "stale") return result;
        // Keep the last public snapshot if the on-demand collector cannot refresh it.
        stale = result;
      } catch {
        return reject(503);
      }
    }

    const headers = new Headers();
    for (const name of ["accept", "accept-language", "user-agent", "content-type", "sec-purpose",
      "rsc", "next-router-state-tree", "next-router-prefetch", "next-router-segment-prefetch", "next-url", "x-usage-session"]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    if (post) headers.set("Origin", siteUrl);
    if (form || path === "/my-follows") {
      const cookies = request.headers.get("Cookie")?.split(/;\s*/).filter(c => appCookie.test(c));
      if (cookies?.length) headers.set("Cookie", cookies.join("; "));
    }

    // Use a fixed upstream, including for new immutable chunks after a Vercel release.
    const target = new URL(siteUrl);
    target.pathname = path;
    target.search = url.search;
    let upstream;
    try {
      upstream = await fetch(target, {
        method: request.method, headers, body: request.body, redirect: "manual",
        cache: "no-store", signal: AbortSignal.timeout(stale ? 7000 : 25000),
      });
    } catch {
      return stale ?? reject(502);
    }
    if (stale && !upstream.ok) return stale;
    const response = new Response(upstream.body, upstream);
    response.headers.set("X-Aoying-Source", "vercel");
    const location = response.headers.get("Location");
    if (location) {
      const next = new URL(location, target);
      if (next.origin !== siteUrl) return reject(502);
      response.headers.set("Location", url.origin + next.pathname + next.search + next.hash);
    }
    response.headers.delete("Set-Cookie");
    if (form) {
      const cookies = upstream.headers.getSetCookie?.() ?? upstream.headers.getAll("Set-Cookie");
      for (const cookie of cookies) {
        if (appCookie.test(cookie)) response.headers.append("Set-Cookie", cookie);
      }
    }
    if (!chunk || !upstream.ok) response.headers.set("Cache-Control", "private, no-store");
    return response;
  },
};
