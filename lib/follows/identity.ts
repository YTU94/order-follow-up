import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { db } from "../db.ts";
import { notificationKey } from "../notifications/credentials.ts";
import { privateCookie, readPrivateCookie } from "../notifications/http.ts";

const followCookie = "pw_follow_session";
const bindingCookie = "pw_follow_binding";
export const followSessionCookieNames = [`__Host-${followCookie}`, followCookie] as const;
export const followBindingCookieNames = [`__Host-${bindingCookie}`, bindingCookie] as const;
const sessionMaxAge = 400 * 24 * 60 * 60;
export const followBindingSeconds = 300;
const uuid = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const sessionPattern = new RegExp(`^(${uuid})\\.([1-9]\\d{0,11})\\.([A-Za-z0-9_-]{43})$`);
const scope = "position-watch/follows";

type FollowAccount = { id: string; telegramBound: boolean; telegramActive: boolean };

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

function digest(secret: string) {
  return createHash("sha256").update(secret).digest("hex");
}

function sign(key: Buffer, purpose: "session" | "backup" | "telegram-code" | "telegram-confirm", material: string) {
  return createHmac("sha256", key).update(`${scope}/${purpose}/v1\0`).update(material).digest("base64url");
}

function comparisonCode(key: Buffer, token: string) {
  const bytes = Buffer.from(sign(key, "telegram-code", token), "base64url");
  return String(bytes.readUInt32BE(0) % 1_000_000).padStart(6, "0");
}

export function followAccountId(request: Request): string | null {
  const key = notificationKey();
  const token = readPrivateCookie(request, followCookie);
  const match = token?.match(sessionPattern);
  if (!key || !match) return null;
  const [, id, expires, signature] = match;
  if (Number(expires) <= nowSeconds()) return null;
  const expected = sign(key, "session", `${id}.${expires}`);
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) ? id : null;
}

export function followSessionCookie(request: Request, id: string) {
  const key = notificationKey();
  if (!key) throw new Error("Follow signing key unavailable");
  const payload = `${id}.${nowSeconds() + sessionMaxAge}`;
  return privateCookie(request, followCookie, `${payload}.${sign(key, "session", payload)}`, sessionMaxAge);
}

export function followBackupToken(id: string, key = notificationKey()) {
  if (!key) throw new Error("Follow signing key unavailable");
  return sign(key, "backup", id);
}

export function recoveryDigest(id: string, key = notificationKey()) {
  return digest(followBackupToken(id, key));
}

function accountFrom(row: Record<string, unknown> | undefined): FollowAccount | null {
  if (!row || typeof row.id !== "string") return null;
  const telegramBound = row.telegram_bound === true;
  return { id: row.id, telegramBound, telegramActive: telegramBound && row.is_tg_active === true };
}

export async function activeFollowAccount(id: string | null): Promise<FollowAccount | null> {
  if (!id) return null;
  const [row] = await db()`SELECT id,tg_chat_id IS NOT NULL AS telegram_bound,is_tg_active
    FROM users WHERE id=${id}::uuid AND merged_into IS NULL`;
  return accountFrom(row);
}

export async function createFollowAccount(): Promise<FollowAccount> {
  const id = randomUUID();
  await db()`INSERT INTO users(id,recovery_digest) VALUES(${id}::uuid,${recoveryDigest(id)})`;
  return { id, telegramBound: false, telegramActive: false };
}

export async function restoreFollowAccount(token: unknown): Promise<FollowAccount | null> {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const [row] = await db()`SELECT id,tg_chat_id IS NOT NULL AS telegram_bound,is_tg_active
    FROM users WHERE recovery_digest=${digest(token)} AND merged_into IS NULL`;
  return accountFrom(row);
}

export function publicFollowAccount(account: FollowAccount | null) {
  return { signedIn: account !== null, telegramBound: account?.telegramBound ?? false, telegramActive: account?.telegramActive ?? false };
}

export function followBotUsername() {
  const bot = process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME;
  return bot && /^[A-Za-z0-9_]{5,32}$/.test(bot) && process.env.TELEGRAM_WEBHOOK_SECRET ? bot : null;
}

export async function startFollowBinding(request: Request, account: FollowAccount, bot: string) {
  const key = notificationKey();
  if (!key) return null;
  const token = randomBytes(24).toString("base64url");
  const proof = randomBytes(24).toString("base64url");
  const [row] = await db()`INSERT INTO tg_bind_tokens(token,anonymous_user_id,browser_digest,expires_at)
    SELECT ${digest(token)},id,${digest(proof)},now()+make_interval(secs=>${followBindingSeconds})
    FROM users WHERE id=${account.id}::uuid AND merged_into IS NULL RETURNING token`;
  if (!row) return null;
  return { url: `https://t.me/${bot}?start=bind_${token}`, confirmationCode: comparisonCode(key, token),
    cookie: privateCookie(request, bindingCookie, `${token}.${proof}`, followBindingSeconds) };
}

export async function prepareFollowConfirmation(token: string, chatId: string) {
  const key = notificationKey();
  if (!key || !/^[A-Za-z0-9_-]{32}$/.test(token) || !/^[1-9]\d{0,15}$/.test(chatId)) return null;
  const [row] = await db()`SELECT token FROM tg_bind_tokens
    WHERE token=${digest(token)} AND expires_at>now() AND bound_user_id IS NULL`;
  if (!row) return null;
  const proof = sign(key, "telegram-confirm", `${token}.${chatId}`).slice(0, 22);
  return { code: comparisonCode(key, token), callback: `fbind_${token}.${proof}` };
}

export async function authorizeFollowBinding(token: string, proof: string, chatId: string, username?: string) {
  const key = notificationKey();
  if (!key || !/^[A-Za-z0-9_-]{32}$/.test(token) || !/^[A-Za-z0-9_-]{22}$/.test(proof) || !/^[1-9]\d{0,15}$/.test(chatId)) return null;
  const expected = sign(key, "telegram-confirm", `${token}.${chatId}`).slice(0, 22);
  if (!timingSafeEqual(Buffer.from(proof), Buffer.from(expected))) return null;
  const name = typeof username === "string" && /^[A-Za-z0-9_]{1,64}$/.test(username) ? username : null;
  const [row] = await db()`SELECT bind_follow_telegram(${digest(token)},${chatId}::bigint,${name}) AS wake`;
  return typeof row?.wake === "boolean" ? { wake: row.wake } : null;
}

function bindingProof(request: Request) {
  return readPrivateCookie(request, bindingCookie)?.match(/^([A-Za-z0-9_-]{32})\.([A-Za-z0-9_-]{32})$/);
}

export function followBindingPending(request: Request) {
  return Boolean(bindingProof(request) && followAccountId(request));
}

export async function finishFollowBinding(request: Request) {
  const paired = bindingProof(request);
  const source = followAccountId(request);
  if (!paired || !source) return { status: "expired" } as const;
  const [row] = await db()`WITH paired AS (
    SELECT token,bound_user_id FROM tg_bind_tokens
    WHERE token=${digest(paired[1])} AND browser_digest=${digest(paired[2])} AND anonymous_user_id=${source}::uuid AND expires_at>now()
  ), redeemed AS (
    UPDATE tg_bind_tokens t SET redeemed_at=now() FROM paired p
    WHERE t.token=p.token AND p.bound_user_id IS NOT NULL AND t.redeemed_at IS NULL
  ) SELECT p.bound_user_id,u.id,u.tg_chat_id IS NOT NULL AS telegram_bound,u.is_tg_active
    FROM paired p LEFT JOIN users u ON u.id=p.bound_user_id AND u.merged_into IS NULL`;
  if (!row) return { status: "expired" } as const;
  if (row.bound_user_id === null) return { status: "pending" } as const;
  const account = accountFrom(row);
  if (!account) return { status: "expired" } as const;
  // A reply that never reaches the same paired browser can be retried before expiry.
  return { status: "bound", account, clearCookie: privateCookie(request, bindingCookie, "", 0) } as const;
}
