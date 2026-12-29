import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import next from "next";
import { profiles } from "../../lib/catalog.ts";
import { defaultProfile, traderHref } from "../../lib/site.ts";
import { topics } from "../../lib/topics.ts";

// The covers contain no market data. Rendering a PNG per request exceeds Workers Free CPU.
process.env.CF_BUILD_OVERVIEWS = "1";
const app = next({ dev: false, hostname: "127.0.0.1" });
await app.prepare();
const server = createServer(app.getRequestHandler());
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  const dir = process.argv[2] ?? ".open-next/assets/share";
  if (!process.argv[2]) {
    const base = "http://127.0.0.1:" + server.address().port;
    const output = ".open-next/assets/_overviews";
    await mkdir(output, { recursive: true });
    for (const account of [null, ...profiles]) {
      const path = account ? traderHref(account.key) : "/";
      const response = await fetch(new URL(path, base), { redirect: "error", signal: AbortSignal.timeout(12000) });
      assert.equal(response.status, 200, path);
      const html = await response.text();
      assert.ok(html.includes(`data-account="${(account ?? defaultProfile).key}"`) && html.includes("正在读取仓位"), path);
      assert.ok(html.includes('href="/api/consensus"') && html.includes(account ? "feed=overview&amp;stats=1" : "feed=overview"), path);
      assert.doesNotMatch(html, /data-feed-state=|127\.0\.0\.1:|localhost:/);
      await writeFile(`${output}/${account?.key ?? "home"}.html`, html);
    }
    console.log("Static overview pages:", profiles.length + 1);
  }
  await mkdir(dir, { recursive: true });
  await writeFile(dir + "/home.png", await readFile(".next/server/app/opengraph-image.body"));
  for (const { kind, slug } of topics) {
    const url = new URL(`/cards/${kind}/${slug}`, "http://127.0.0.1:" + server.address().port);
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(12000) });
    assert.equal(response.status, 200, url.pathname);
    const png = Buffer.from(await response.arrayBuffer());
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
    await writeFile(`${dir}/${kind}-${slug}.png`, png);
  }
  console.log("Static share cards:", topics.length + 1);
} finally {
  server.close();
  await app.close();
}
