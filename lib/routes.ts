import { canonicalResponse } from "./canonical.ts";
import { indexNowResponse } from "./indexnow.ts";
import { retiredActivityRedirect } from "./retired-activity.ts";
import { legacyTraderUrl, siteUrl } from "./site.ts";

// Only public documents may enter the shared HTML cache.
export const publicPages = /^\/(?:history|activity(?:\/[\w-]+)?|sources|(?:trader|watch|strategy)\/[\w-]+)?$/;
const otherPages = /^\/(?:notifications|my-follows|request-trader|(?:watch|trader|strategy)\/[\w-]+\/(?:opengraph-image|twitter-image)|cards\/[\w-]+\/[\w-]+|opengraph-image|twitter-image|llms\.txt|sitemap\.xml|robots\.txt|favicon\.ico)$/;

export function isPage(path: string) {
  return publicPages.test(path) || otherPages.test(path);
}

export function routeResponse(request: Request, url: URL, indexKey?: string, redirectAccount = true) {
  const direct = canonicalResponse(request, url) ?? indexNowResponse(url.pathname, request.method, indexKey);
  if (direct || !["GET", "HEAD"].includes(request.method)) return direct;
  const retired = retiredActivityRedirect(url);
  if (retired) return retired;
  const path = url.pathname;
  if (url.protocol === "http:" && url.host === new URL(siteUrl).host &&
      (publicPages.test(path) || path === "/sitemap.xml" || path === "/robots.txt" || path === "/request-trader")) {
    url.protocol = "https:";
    return Response.redirect(url.href, 308);
  }
  const retiredAccount = (path === "/" || path === "/history") && url.searchParams.getAll("account").join() === "aoying-okx";
  if (retiredAccount || (path === "/trader/aoying" && url.searchParams.getAll("platform").join() === "okx")) {
    const target = new URL(path === "/history" ? "/history" : "/trader/aoying", url);
    for (const key of ["tab", "symbol"]) {
      for (const value of url.searchParams.getAll(key)) target.searchParams.append(key, value);
    }
    return Response.redirect(target, 301);
  }
  if (redirectAccount && isPage(path)) {
    const destination = legacyTraderUrl(url);
    if (destination) return Response.redirect(destination, 301);
  }
}
