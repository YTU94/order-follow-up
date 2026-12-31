import { routeResponse } from "./lib/routes";
import { NextResponse, type NextRequest } from "next/server";

// shortcut: keep the Edge runtime until OpenNext supports Node proxy on Workers without experimental bundling.
export function middleware(request: NextRequest) {
  const url = new URL(request.url);
  const response = routeResponse(request, url, process.env.INDEXNOW_KEY);
  if (response) return response;
  if (request.nextUrl.pathname === "/admin" && !process.env.ADMIN_SECRET?.trim()) {
    return new NextResponse(null, { status: 503, headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" } });
  }
}
