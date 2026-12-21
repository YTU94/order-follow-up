const legacyOrigin = "https://aoying-position-watch.vercel.app";
const appCookie = /^__Host-pw_(?:follow_(?:session|binding)|notification_(?:device|login|session)|usage)=/;

export function reject(status) {
  return new Response(null, { status, headers: { "Cache-Control": "no-store" } });
}

export async function legacyApi(request, form) {
  const url = new URL(request.url);
  const post = request.method === "POST";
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
  target.pathname = url.pathname;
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
}
