import { GET as consensus } from "../../app/api/consensus/route.ts";
import { GET as positions } from "../../app/api/positions/route.ts";
import { GET as lifecycle } from "../../app/api/positions/lifecycle/route.ts";
import { GET as timeline } from "../../app/api/trader-timeline/route.ts";
import { GET as activity } from "../../app/api/activity/route.ts";
import { legacyDatabasePath, withD1 } from "../../lib/d1.ts";

const archive = new Map([
  ["/api/consensus", consensus], ["/api/positions", positions], ["/api/positions/lifecycle", lifecycle],
  ["/api/trader-timeline", timeline], ["/api/activity", activity],
]);
const reads = new Set(["/api/health", "/api/simulated-follows/counts"]);
const forms = new Set([
  "/api/notifications", "/api/notifications/login", "/api/follow-account", "/api/simulated-follows", "/api/analytics",
  "/api/position-follows", "/api/trader-requests",
]);

function reject(status) {
  return new Response(null, { status, headers: { "Cache-Control": "no-store" } });
}

const pages = /^\/(?:history|activity(?:\/[\w-]+)?|sources|notifications|my-follows|request-trader|(?:watch|trader|strategy)\/[\w-]+(?:\/(?:opengraph-image|twitter-image))?|cards\/[\w-]+\/[\w-]+|opengraph-image|twitter-image|llms\.txt|sitemap\.xml|robots\.txt|favicon\.ico)?$/;
export function site(renderer, commit) {
  return { async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === legacyDatabasePath) {
      if (request.method !== "POST" || !env.PRIVATE_API) return reject(404);
      try { return await env.PRIVATE_API.fetch(request); } catch { return reject(503); }
    }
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

    const check = path === "/api/health" && url.searchParams.get("check");
    if (page || read || check === "traders" || check === "collectors") {
      try {
        const native = env.DATABASE_BACKEND === "d1";
        const binding = env.CF_READER_DATABASE_URL;
        if (process.env.CF_ARCHIVE_READER !== "1" || (native && !env.D1_ARCHIVE)) return reject(503);
        if (!native) {
          const dsn = new URL(binding);
          if (binding !== process.env.DATABASE_URL || !["postgres:", "postgresql:"].includes(dsn.protocol) || !dsn.password ||
              dsn.username !== "aoying_cf_public_reader" || !dsn.hostname.endsWith(".neon.tech") ||
              dsn.searchParams.get("sslmode") !== "require") return reject(503);
        }
        const respond = () => read ? read(request) : renderer.fetch(request,
          native ? env : { ...env, DATABASE_URL: binding, CF_ARCHIVE_READER: "1" }, ctx);
        const result = await (native ? withD1(env.D1_ARCHIVE,respond) : respond());
        const response = new Response(request.method === "HEAD" ? null : result.body, result);
        response.headers.set("Cache-Control", "private, no-store, no-transform");
        response.headers.set("X-Aoying-Source", read ? native ? "d1" : "neon" : "cloudflare");
        return response;
      } catch {
        return reject(503);
      }
    }
    // Never replay failed requests or forward cookies to a different host.
    if (!env.PRIVATE_API) return reject(503);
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
      return await env.PRIVATE_API.fetch(request);
    }
    catch { return reject(503); }
  } };
}
