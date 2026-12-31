import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { telegramNames, telegramProfile, type TelegramProfile } from "../account.ts";
import { requireD1, statement as st } from "../d1.ts";
import { notificationKey, verificationKeys } from "../notifications/credentials.ts";
import { privateCookie, readPrivateCookie } from "../notifications/http.ts";

const followCookie = "pw_follow_session";
const bindingCookie = "pw_follow_binding";
export const followSessionCookieNames = [`__Host-${followCookie}`, followCookie] as const;
const sessionMaxAge = 400 * 24 * 60 * 60;
export const followBindingSeconds = 300;
const uuid = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const sessionPattern = new RegExp(`^(${uuid})\\.([1-9]\\d{0,11})\\.([A-Za-z0-9_-]{43})$`);
const scope = "position-watch/follows";

type FollowAccount = { id: string; chatId: string | null; profile: TelegramProfile | null };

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
  const token = readPrivateCookie(request, followCookie);
  const match = token?.match(sessionPattern);
  if (!match) return null;
  const [, id, expires, signature] = match;
  if (Number(expires) <= nowSeconds()) return null;
  return verificationKeys().some(key => timingSafeEqual(Buffer.from(signature),
    Buffer.from(sign(key, "session", `${id}.${expires}`)))) ? id : null;
}

export function followSessionCookie(request: Request, id: string) {
  const key = notificationKey();
  if (!key) throw new Error("Follow signing key unavailable");
  const payload = `${id}.${nowSeconds() + sessionMaxAge}`;
  return privateCookie(request, followCookie, `${payload}.${sign(key, "session", payload)}`, sessionMaxAge);
}

export function followBackupToken(id: string) {
  const key = notificationKey();
  if (!key) throw new Error("Follow signing key unavailable");
  return sign(key, "backup", id);
}

function accountFrom(row: Record<string, unknown> | undefined): FollowAccount | null {
  if (!row || typeof row.id !== "string") return null;
  return { id: row.id, chatId: typeof row.tg_chat_id === "string" ? row.tg_chat_id : null,
    profile: row.tg_chat_id ? telegramProfile(row) : null };
}

export async function activeFollowAccount(id: string | null): Promise<FollowAccount | null> {
  if (!id) return null;
  const sqlite = requireD1();
  const [row] = await sqlite.query(st`SELECT id,tg_chat_id,tg_username,tg_first_name,is_tg_active,last_login_at
    FROM users WHERE id=${id} AND merged_into IS NULL`);
  return accountFrom(row);
}

export async function createFollowAccount(): Promise<FollowAccount> {
  const id = randomUUID();
  const sqlite = requireD1(), hash = digest(followBackupToken(id));
  await sqlite.query(st`INSERT INTO users(id,recovery_digest) VALUES (${id},${hash})`);
  return { id, chatId: null, profile: null };
}

export async function restoreFollowAccount(token: unknown): Promise<FollowAccount | null> {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const hash = digest(token);
  const sqlite = requireD1();
  const rows = await sqlite.query(st`SELECT id,tg_chat_id,tg_username,tg_first_name,is_tg_active,last_login_at
    FROM users WHERE (recovery_digest=${hash} OR recovery_digest_alt=${hash}) AND merged_into IS NULL LIMIT 2`);
  return rows.length === 1 ? accountFrom(rows[0]) : null;
}

export function publicFollowAccount(account: FollowAccount | null) {
  return { signedIn: account !== null, telegramBound: false, telegramActive: false, ...account?.profile };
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
  const sqlite = requireD1();
  const [row] = await sqlite.query(st`INSERT INTO tg_bind_tokens(token,anonymous_user_id,browser_digest,expires_at)
    SELECT ${digest(token)},id,${digest(proof)},strftime('%Y-%m-%dT%H:%M:%f000Z','now',${`+${followBindingSeconds} seconds`})
    FROM users WHERE id=${account.id} AND merged_into IS NULL RETURNING token`);
  if (!row) return null;
  return { url: `https://t.me/${bot}?start=bind_${token}`, confirmationCode: comparisonCode(key, token),
    cookie: privateCookie(request, bindingCookie, `${token}.${proof}`, followBindingSeconds) };
}

export async function prepareFollowConfirmation(token: string, chatId: string) {
  const key = notificationKey();
  if (!key || !/^[A-Za-z0-9_-]{32}$/.test(token) || !/^[1-9]\d{0,15}$/.test(chatId)) return null;
  const sqlite = requireD1();
  const [row] = await sqlite.query(st`SELECT token FROM tg_bind_tokens
    WHERE token=${digest(token)} AND expires_at>strftime('%Y-%m-%dT%H:%M:%f000Z') AND bound_user_id IS NULL`);
  if (!row) return null;
  const proof = sign(key, "telegram-confirm", `${token}.${chatId}`).slice(0, 22);
  return { code: comparisonCode(key, token), callback: `fbind_${token}.${proof}` };
}

// Never upgrade a reusable guest recovery token into a Telegram credential.
export function telegramUser(chatId: string, username?: string, firstName?: string, binding?: string, updateId?: string) {
  const names = telegramNames(username, firstName);
  const id = randomUUID();
  return st`INSERT INTO users(id,tg_chat_id,tg_username,tg_first_name,recovery_digest,last_login_at)
    SELECT ${id},${chatId},${names.username},${names.firstName},${digest(randomBytes(32).toString("hex"))},strftime('%Y-%m-%dT%H:%M:%f000Z')
    WHERE (${binding ?? null} IS NULL OR EXISTS (SELECT 1 FROM tg_bind_tokens b JOIN users u ON u.id=b.anonymous_user_id
      WHERE b.token=${binding ?? null} AND b.expires_at>strftime('%Y-%m-%dT%H:%M:%f000Z') AND b.bound_user_id IS NULL
        AND u.merged_into IS NULL AND (u.tg_chat_id IS NULL OR u.tg_chat_id=${chatId})))
      AND NOT EXISTS (SELECT 1 FROM telegram_updates WHERE update_id=${updateId ?? null})
    ON CONFLICT(tg_chat_id) DO UPDATE SET tg_username=excluded.tg_username,tg_first_name=excluded.tg_first_name,
      is_tg_active=1,last_login_at=excluded.last_login_at`;
}

export async function authorizeFollowBinding(token: string, proof: string, chatId: string, username?: string, firstName?: string) {
  const key = notificationKey();
  if (!key || !/^[A-Za-z0-9_-]{32}$/.test(token) || !/^[A-Za-z0-9_-]{22}$/.test(proof) || !/^[1-9]\d{0,15}$/.test(chatId)) return null;
  const expected = sign(key, "telegram-confirm", `${token}.${chatId}`).slice(0, 22);
  if (!timingSafeEqual(Buffer.from(proof), Buffer.from(expected))) return null;
  const sqlite = requireD1();
  const hash = digest(token);
  const pair = st`WITH pair AS (SELECT anonymous_user_id AS source,bound_user_id AS destination FROM tg_bind_tokens
      WHERE token=${hash} AND tg_chat_id=${chatId} AND expires_at>strftime('%Y-%m-%dT%H:%M:%f000Z')
        AND bound_user_id<>anonymous_user_id)`;
  const results = await sqlite.batch([
    telegramUser(chatId, username, firstName, hash),
    st`UPDATE tg_bind_tokens SET tg_chat_id=${chatId},bound_user_id=(SELECT id FROM users WHERE tg_chat_id=${chatId})
        WHERE token=${hash} AND expires_at>strftime('%Y-%m-%dT%H:%M:%f000Z') AND bound_user_id IS NULL
          AND EXISTS (SELECT 1 FROM users WHERE id=anonymous_user_id AND merged_into IS NULL AND (tg_chat_id IS NULL OR tg_chat_id=${chatId}))`,
    st`UPDATE telegram_subscribers SET is_active=1 WHERE chat_id=${chatId} AND changes()>0`,
    { ...pair, text: `${pair.text}
        UPDATE user_follows AS active SET notify_on_exit=1 FROM pair
        WHERE active.user_id=pair.destination AND active.status='OPEN' AND EXISTS (SELECT 1 FROM user_follows incoming
          WHERE incoming.user_id=pair.source AND incoming.status='OPEN' AND incoming.notify_on_exit
            AND (incoming.trader_id,incoming.symbol,incoming.side)=(active.trader_id,active.symbol,active.side))` },
    { ...pair, text: `${pair.text}
        UPDATE user_follows AS incoming SET status='CLOSED',closed_at=strftime('%Y-%m-%dT%H:%M:%f000Z') FROM pair
        WHERE incoming.user_id=pair.source AND incoming.status='OPEN' AND EXISTS (SELECT 1 FROM user_follows active
          WHERE active.user_id=pair.destination AND active.status='OPEN'
            AND (incoming.trader_id,incoming.symbol,incoming.side)=(active.trader_id,active.symbol,active.side))` },
    { ...pair, text: `${pair.text} UPDATE user_follows SET user_id=pair.destination FROM pair WHERE user_follows.user_id=pair.source` },
    { ...pair, text: `${pair.text} UPDATE users SET merged_into=pair.destination FROM pair WHERE users.id=pair.source AND users.merged_into IS NULL` },
    st`SELECT 1 FROM tg_bind_tokens b WHERE b.token=${hash} AND b.tg_chat_id=${chatId} AND b.bound_user_id IS NOT NULL
          AND b.expires_at>strftime('%Y-%m-%dT%H:%M:%f000Z')`,
  ]);
  return !!results.at(-1)?.results.length;
}

function bindingProof(request: Request) {
  return readPrivateCookie(request, bindingCookie)?.match(/^([A-Za-z0-9_-]{32})\.([A-Za-z0-9_-]{32})$/);
}

export function followBindingPending(request: Request) {
  return Boolean(bindingProof(request) && followAccountId(request));
}

export async function finishFollowBinding(request: Request, code?: unknown) {
  const paired = bindingProof(request);
  const source = followAccountId(request);
  const key = notificationKey();
  // Cookies are shared by tabs. Do not finish another tab's freshly generated QR login.
  if (!paired || !source || !key || (code !== undefined && code !== comparisonCode(key, paired[1]))) {
    return { status: "expired" } as const;
  }
  const sqlite = requireD1();
  const token = digest(paired[1]), proof = digest(paired[2]);
  const [, result] = await sqlite.batch([
    st`UPDATE tg_bind_tokens SET redeemed_at=strftime('%Y-%m-%dT%H:%M:%f000Z')
        WHERE token=${token} AND browser_digest=${proof} AND anonymous_user_id=${source} AND bound_user_id IS NOT NULL
          AND redeemed_at IS NULL AND expires_at>strftime('%Y-%m-%dT%H:%M:%f000Z')`,
    st`SELECT b.bound_user_id,u.id,u.tg_chat_id,u.tg_username,u.tg_first_name,u.last_login_at,u.is_tg_active
        FROM tg_bind_tokens b LEFT JOIN users u ON u.id=b.bound_user_id AND u.merged_into IS NULL
        WHERE b.token=${token} AND b.browser_digest=${proof} AND b.anonymous_user_id=${source} AND b.expires_at>strftime('%Y-%m-%dT%H:%M:%f000Z')`,
  ]);
  const row = result.results[0];
  if (!row) return { status: "expired" } as const;
  if (row.bound_user_id === null) return { status: "pending" } as const;
  const account = accountFrom(row);
  if (!account) return { status: "expired" } as const;
  // A reply that never reaches the same paired browser can be retried before expiry.
  return { status: "bound", account, clearCookie: privateCookie(request, bindingCookie, "", 0) } as const;
}
