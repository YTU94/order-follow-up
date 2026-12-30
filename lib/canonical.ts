export const siteUrl = "https://linyi798.xyz";
export const legacyHost = "aoying-position-watch.vercel.app";
const canonicalHost = new URL(siteUrl).hostname;

export function canonicalResponse(request: Request, url: URL, preview = false) {
  const host = (request.headers.get("host") ?? url.host).toLowerCase().replace(/:\d+$/, "");
  if (host === canonicalHost) return;
  const noindex = { "X-Robots-Tag": "noindex, nofollow" };
  if (url.pathname === "/robots.txt" && host !== legacyHost) {
    return new Response(request.method === "HEAD" ? null : "User-agent: *\nDisallow: /\n", {
      headers: { ...noindex, "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  if (["localhost", "127.0.0.1", "[::1]"].includes(host)) return;
  const isPreview = host !== legacyHost && (preview || /-git-[^.]+\.vercel\.app$/.test(host));
  return new Response(null, {
    status: 301,
    headers: { Location: siteUrl + url.pathname + url.search, ...(isPreview && noindex) },
  });
}
