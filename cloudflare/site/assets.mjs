import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import next from "next";
import { topics } from "../../lib/topics.ts";

// The covers contain no market data. Rendering a PNG per request exceeds Workers Free CPU.
const app = next({ dev: false, hostname: "127.0.0.1" });
await app.prepare();
const server = createServer(app.getRequestHandler());
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  const dir = process.argv[2] ?? ".open-next/assets/share";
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
