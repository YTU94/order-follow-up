export const siteUrl = "https://linyi798.xyz";
const canonicalHost = new URL(siteUrl).hostname;

export function canonicalResponse(request: Request, url: URL) {
  const host = (request.headers.get("host") ?? url.host).toLowerCase().replace(/:\d+$/, "");
  if (host === canonicalHost) return;
  const headers = { "X-Robots-Tag": "noindex, nofollow" };
  if (url.pathname === "/robots.txt") {
    return new Response(request.method === "HEAD" ? null : "User-agent: *\nDisallow: /\n", {
      headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  if (["localhost", "127.0.0.1", "[::1]"].includes(host)) return;
  return new Response(null, { status: 301, headers: { ...headers, Location: siteUrl + url.pathname + url.search } });
}
