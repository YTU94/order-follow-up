import { createHmac, randomInt } from "node:crypto";
import { createChallenge, verifySolution, type Payload } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { profiles } from "../../../lib/catalog.ts";
import { consumeTraderChallenge, saveTraderRequest } from "../../../lib/trader-request-store.ts";
import { parseTraderRequestIdentity, verifyTraderRequest } from "../../../lib/trader-request-verification.ts";

const challengeLifetime = 5 * 60_000;
const maxBodyBytes = 4096;
const algorithm = "PBKDF2/SHA-256";

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function secrets() {
  const secret = process.env.CRON_SECRET;
  if (!secret || !process.env.DATABASE_URL) return null;
  const derive = (purpose: string) => createHmac("sha256", secret).update(`trader-requests/altcha/${purpose}`).digest("hex");
  return { hmacSignatureSecret: derive("challenge"), hmacKeySignatureSecret: derive("solution") };
}

export async function GET() {
  const keys = secrets();
  if (!keys) return json({ error: "service_unavailable" }, 503);
  return json(await createChallenge({
    ...keys, deriveKey, algorithm, cost: 2000, counter: randomInt(1000, 3001),
    expiresAt: new Date(Date.now() + challengeLifetime),
  }));
}

async function readSubmission(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" ||
      Number(request.headers.get("content-length")) > maxBodyBytes || !request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBodyBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown> | null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

async function checkCaptcha(value: unknown, keys: NonNullable<ReturnType<typeof secrets>>) {
  if (typeof value !== "string" || value.length > 2048 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  try {
    const proof = JSON.parse(Buffer.from(value, "base64").toString("utf8")) as Payload | null;
    const signature = proof?.challenge?.signature;
    const expiry = proof?.challenge?.parameters?.expiresAt;
    if (!proof || typeof signature !== "string" || !/^[0-9a-f]{64}$/.test(signature) ||
        typeof expiry !== "number" || !Number.isSafeInteger(expiry) || expiry * 1000 <= Date.now() ||
        proof.challenge.parameters.algorithm !== algorithm || !proof.solution) return null;
    const { verified } = await verifySolution({ ...keys, deriveKey, challenge: proof.challenge, solution: proof.solution });
    return verified ? { signature, expiresAt: new Date(expiry * 1000) } : null;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  const protocol = request.headers.get("x-forwarded-proto") === "https" ? "https:" : url.protocol;
  if (request.headers.get("origin") !== `${protocol}//${host}`) return json({ error: "invalid_origin" }, 403);
  const input = await readSubmission(request);
  const identity = parseTraderRequestIdentity(input?.platform, input?.traderId);
  if (!identity) return json({ error: "invalid_input" }, 400);
  const keys = secrets();
  if (!keys) return json({ error: "service_unavailable" }, 503);
  const captcha = await checkCaptcha(input?.captcha, keys);
  if (!captcha) return json({ error: "captcha_invalid" }, 400);

  try {
    // Spend the proof before calling the exchange, including when the exchange rejects the ID.
    if (!await consumeTraderChallenge(captcha.signature, captcha.expiresAt)) return json({ error: "captcha_reused" }, 409);
    const result = await verifyTraderRequest(identity);
    if (result.state === "not_found") return json({ error: "trader_not_found" }, 404);
    if (result.state !== "verified") return json({ error: "platform_unavailable" }, 503);
    const tracked = profiles.some(profile => identity.platform === "okx" ? profile.okxCode === identity.traderId :
      profile.platform === "币安" && profile.url.endsWith(`/lead-details/${identity.traderId}`));
    if (tracked) return json({ status: "already_tracked", traderName: result.name });
    const saved = await saveTraderRequest({ ...identity, name: result.name });
    return json({ status: saved ? "submitted" : "duplicate", traderName: result.name }, saved ? 201 : 200);
  } catch (error) {
    console.warn("Trader tracking request failed", error instanceof Error ? error.name : "UnknownError");
    return json({ error: "service_unavailable" }, 503);
  }
}
