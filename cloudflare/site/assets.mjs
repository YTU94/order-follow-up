import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { siteName, siteUrl } from "../../lib/site.ts";

// Next's HTML and client chunks must come from the same build. Never save HTML or API data.
const pages = ["/", "/history", "/activity", "/sources", "/notifications", "/my-follows",
  "/request-trader", "/watch/btc", "/trader/liuyuan", "/strategy/short"];
const chunks = new Set();
const assets = new URL("./assets/", import.meta.url);

async function get(path, type) {
  const response = await fetch(siteUrl + path, { redirect: "error", signal: AbortSignal.timeout(20000) });
  assert.equal(response.status, 200, path);
  assert.ok(response.headers.get("content-type")?.startsWith(type), path);
  return response;
}

for (const page of pages) {
  const html = await (await get(page, "text/html")).text();
  assert.ok(html.includes(siteName), page);
  for (const [, path] of html.matchAll(/(?:href|src)="(\/_next\/static\/immutable\/chunks\/[\w-]+\.(?:css|js))"/g)) {
    chunks.add(path);
  }
}
assert.ok([...chunks].some(p => p.endsWith(".js")) && [...chunks].some(p => p.endsWith(".css")));
await mkdir(new URL("_next/static/immutable/chunks/", assets), { recursive: true });
for (const path of chunks) {
  const res = await get(path, path.endsWith(".js") ? "application/javascript" : "text/css");
  assert.match(res.headers.get("cache-control") ?? "", /\bimmutable\b/);
  await writeFile(new URL(path.slice(1), assets), new Uint8Array(await res.arrayBuffer()));
}
await writeFile(new URL("_headers", assets), "/_next/static/immutable/*\n  Cache-Control: public, max-age=31536000, immutable\n");
console.log(`Collected ${chunks.size} immutable assets across ${pages.length} page types`);
