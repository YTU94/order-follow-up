import { createHmac, timingSafeEqual } from "node:crypto";
import { collect, lookup, SourceError } from "../src/binance.js";

function reply(status, body) {
  const json = JSON.stringify(body);
  if (Buffer.byteLength(json) > 1024 * 1024) return reply(502, { error: "oversize" });
  return new Response(json, { status, headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" } });
}
const denied = () => reply(403, { error: "denied" });

// Bound the body before parsing it, including requests without Content-Length.
async function readBody(request) {
  const chunks = [];
  let size = 0;
  if (!request.body || !/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? "")) return;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > 1024) return;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Short timestamp window across instances, duplicate suppression within a warm instance.
// Replays cannot write state. Never rely on this cache for cross-instance exclusion.
const seen = new Map();

export async function handle(request, env, send = fetch) {
  if (request.method !== "POST") return reply(405, { error: "method" });
  const signature = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("authorization") ?? "");
  if (!signature) return denied();
  let raw, input;
  try {
    raw = await readBody(request);
    input = JSON.parse(raw);
  } catch { return denied(); }
  const byName = input?.op === "search" || input?.op === "detail";
  const key = byName ? env.BN_LOOKUP_KEY : env.BN_READER_KEY;
  const now = Date.now();
  if (!/^[a-f0-9]{64}$/.test(key ?? "") || !Number.isSafeInteger(input?.at) ||
      Math.abs(now - input.at) > 30_000 || typeof input.nonce !== "string" || !/^[a-f0-9]{32}$/.test(input.nonce)) return denied();
  const expected = createHmac("sha256", key).update("binance-reader/v1\n" + raw).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature[1], "hex"))) return denied();
  for (const [nonce, expires] of seen) if (expires < now) seen.delete(nonce);
  if (seen.has(input.nonce)) return reply(409, { error: "duplicate" });
  if (seen.size >= 120) return reply(429, { error: "busy" });
  seen.set(input.nonce, input.at + 30_000);
  try {
    const { at, nonce, ...query } = input;
    const result = await (byName ? lookup : collect)(query, send);
    if (!result) return reply(400, { error: "invalid_query" });
    return reply(200, { version: 1, nonce, sampledAt: now, ...result });
  } catch (error) {
    if (error instanceof SourceError) {
      const { endpoint, status, retryAfter, code } = error;
      return reply(status === 429 ? 429 : 502, { error: "source", endpoint, status, retryAfter, code });
    }
    return reply(502, { error: "unavailable" });
  }
}

export default { fetch: request => handle(request, process.env) };
