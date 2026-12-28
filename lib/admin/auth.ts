import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";

export type AdminEnv = Record<string, string | undefined>;
const cookie = "__Host-pw_admin";
const lifetime = 30 * 24 * 3600;
const digest = (value: string) => createHash("sha256").update(value).digest();
const sign = (secret: string, expires: string) =>
  createHmac("sha256", secret).update("pw/admin/v1/" + expires).digest("base64url");

export function loginCookie(secret: string, value: unknown) {
  if (!secret.trim() || typeof value !== "string" || !timingSafeEqual(digest(secret), digest(value))) return;
  const expires = String(Math.floor(Date.now() / 1000) + lifetime);
  return `${cookie}=${expires}.${sign(secret, expires)}; Path=/; Max-Age=${lifetime}; HttpOnly; Secure; SameSite=Strict`;
}

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;
let team: string | undefined;

export async function isAdmin(headers: Headers, env: AdminEnv) {
  const secret = env.ADMIN_SECRET;
  if (!secret?.trim()) return false;
  const session = headers.get("cookie")?.split(/;\s*/).find(c => c.startsWith(cookie + "="))?.slice(cookie.length + 1);
  const match = session?.match(/^(\d{10})\.([\w-]{43})$/);
  if (match && Number(match[1]) * 1000 > Date.now() &&
      timingSafeEqual(Buffer.from(match[2]), Buffer.from(sign(secret, match[1])))) return true;

  // The alternate Workers and Pages hosts can also receive client-supplied email headers.
  const email = headers.get("Cf-Access-Authenticated-User-Email")?.trim().toLowerCase();
  const token = headers.get("Cf-Access-Jwt-Assertion");
  const issuer = env.ADMIN_ACCESS_ISSUER, audience = env.ADMIN_ACCESS_AUD;
  if (!email || !token || !issuer || !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) || !audience ||
      !env.ADMIN_ACCESS_EMAILS?.split(",").some(item => item.trim().toLowerCase() === email)) return false;
  try {
    if (!jwks || team !== issuer) {
      jwks = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer));
      team = issuer;
    }
    const { payload } = await jwtVerify(token, jwks, { issuer, audience, algorithms: ["RS256"], requiredClaims: ["exp"] });
    return typeof payload.email === "string" && payload.email.toLowerCase() === email;
  } catch { return false; }
}
