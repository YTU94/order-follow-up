import { canonicalResponse } from "./lib/canonical";
import { indexNowResponse } from "./lib/indexnow";
import { retiredActivityRedirect } from "./lib/retired-activity";
import { NextResponse, type NextRequest } from "next/server";
import { legacyTraderUrl } from "./lib/site";

// shortcut: keep the Edge runtime until OpenNext supports Node proxy on Workers without experimental bundling.
export function middleware(request: NextRequest) {
  const url = new URL(request.url);
  const preview = process.env.VERCEL_ENV === "preview";
  const response = canonicalResponse(request, url, preview) ?? indexNowResponse(url.pathname, request.method, process.env.INDEXNOW_KEY);
  if (response) return response;
  if (request.nextUrl.pathname === "/admin" && !process.env.ADMIN_SECRET?.trim()) {
    return new NextResponse(null, { status: 503, headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" } });
  }
  if (!["GET", "HEAD"].includes(request.method)) return;
  const retired = retiredActivityRedirect(url);
  if (retired) return retired;
  const destination = legacyTraderUrl(url);
  if (destination) return NextResponse.redirect(destination, 301);
  if (preview) return NextResponse.next({ headers: { "X-Robots-Tag": "noindex, nofollow" } });
}
