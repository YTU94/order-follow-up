import { legacyApi, reject } from "./legacy.mjs";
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
const privateForms = new Set([
  "/api/notifications", "/api/notifications/login", "/api/follow-account", "/api/simulated-follows", "/api/analytics",
]);
// Both exchange verification forms must issue and consume challenges on the same host.
const forms = new Set([...privateForms, "/api/position-follows", "/api/trader-requests"]);
const pages = /^\/(?:history|activity(?:\/[\w-]+)?|sources|notifications|my-follows|request-trader|(?:watch|trader|strategy)\/[\w-]+(?:\/(?:opengraph-image|twitter-image))?|cards\/[\w-]+\/[\w-]+|opengraph-image|twitter-image|llms\.txt|sitemap\.xml|robots\.txt|favicon\.ico)?$/;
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
    if (env.PRIVATE_API && path === "/api/simulated-follows/counts") {
      try {
        const result = await env.PRIVATE_API.fetch(request);
        if (result.ok) return result;
      } catch { /* Only the public count can be retried on the original host. */ }
    }
    if (path === "/api/health" || webhook || (env.PRIVATE_API && privateForms.has(path))) {
      try { return await env.PRIVATE_API.fetch(request); }
      catch { return reject(503); }
    }
    return legacyApi(request, form);
  } };
}
