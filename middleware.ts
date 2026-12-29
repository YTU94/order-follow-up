import { retiredActivityRedirect } from "./lib/retired-activity";
import { NextResponse, type NextRequest } from "next/server";
import { legacyTraderUrl } from "./lib/site";

// shortcut: keep the Edge runtime until OpenNext supports Node proxy on Workers without experimental bundling.
export function middleware(request: NextRequest) {
  if (request.nextUrl.pathname === "/admin" && !process.env.ADMIN_SECRET?.trim()) {
    return new NextResponse(null, { status: 503, headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" } });
  }
  if (!["GET", "HEAD"].includes(request.method)) return;
  if (request.nextUrl.pathname.startsWith("/activity/")) return retiredActivityRedirect(new URL(request.url));
  const destination = legacyTraderUrl(new URL(request.url));
  if (destination) return NextResponse.redirect(destination, 301);
}

export const config = { matcher: ["/admin", "/activity/:channel", { source: "/", has: [{ type: "query", key: "account" }] }] };
