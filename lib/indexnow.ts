export const indexNowKey = /^[a-zA-Z0-9-]{8,128}$/;

export function indexNowResponse(path: string, method: string, key?: string) {
  if (!key || !indexNowKey.test(key) || path !== `/${key}.txt`) return;
  if (method !== "GET" && method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  return new Response(method === "HEAD" ? null : key, {
    headers: { "Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": "noindex" },
  });
}
