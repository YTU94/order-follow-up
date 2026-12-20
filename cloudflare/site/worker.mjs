import { siteUrl } from "../../lib/site.ts";

const reads = new Set([
  "/api/positions", "/api/positions/lifecycle", "/api/consensus", "/api/activity",
  "/api/trader-timeline", "/api/health", "/api/simulated-follows/counts",
]);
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
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const post = request.method === "POST";
    const form = forms.has(path);
    const metric = metrics.test(path);
    const chunk = chunks.test(path);
    // Never expose the scheduler, queue consumer or bot webhook on this hostname.
    if (!form && !metric && !chunk && !reads.has(path) && !pages.test(path)) return reject(404);
    if (post) {
      if (!form && !metric) return reject(405);
      if (request.headers.get("Origin") !== url.origin) return reject(403);
    } else if (request.method !== "GET" && request.method !== "HEAD") return reject(405);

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
        cache: "no-store", signal: AbortSignal.timeout(25000),
      });
    } catch {
      return reject(502);
    }
    const response = new Response(upstream.body, upstream);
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
