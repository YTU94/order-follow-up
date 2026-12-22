import { createHmac, randomInt } from "node:crypto";
import { createChallenge, verifySolution, type Payload } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { databaseAvailable } from "./db.ts";

const algorithm = "PBKDF2/SHA-256";

export function submissionKeys(scope: string) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !databaseAvailable()) return null;
  const derive = (purpose: string) => createHmac("sha256", secret).update(`${scope}/altcha/${purpose}`).digest("hex");
  return { hmacSignatureSecret: derive("challenge"), hmacKeySignatureSecret: derive("solution") };
}

type Keys = NonNullable<ReturnType<typeof submissionKeys>>;

export function submissionChallenge(keys: Keys) {
  return createChallenge({
    ...keys, deriveKey, algorithm, cost: 2000, counter: randomInt(1000, 3001),
    expiresAt: new Date(Date.now() + 5 * 60_000),
  });
}

export function sameSubmissionOrigin(request: Request) {
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  const protocol = request.headers.get("x-forwarded-proto") === "https" ? "https:" : url.protocol;
  return request.headers.get("origin") === `${protocol}//${host}`;
}

export async function readSubmission(request: Request): Promise<Record<string, unknown> | null> {
  const limit = 4096;
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" ||
      Number(request.headers.get("content-length")) > limit || !request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function checkSubmissionProof(value: unknown, keys: Keys) {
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
