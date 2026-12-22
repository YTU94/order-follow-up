import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { db } from "../db.ts";
import { d1, statement as st } from "../d1.ts";
import { notificationKey, verificationKeys } from "../notifications/credentials.ts";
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
  const telegramBound = row.telegram_bound === true || row.telegram_bound === 1;
  return { id: row.id, telegramBound, telegramActive: telegramBound && (row.is_tg_active === true || row.is_tg_active === 1) };
}

export async function activeFollowAccount(id: string | null): Promise<FollowAccount | null> {
  if (!id) return null;
  const sqlite = d1();
  const [row] = await (sqlite ? sqlite.query(st`SELECT id,tg_chat_id IS NOT NULL AS telegram_bound,is_tg_active
    FROM users WHERE id=${id} AND merged_into IS NULL`) : db()`SELECT id,tg_chat_id IS NOT NULL AS telegram_bound,is_tg_active
    FROM users WHERE id=${id}::uuid AND merged_into IS NULL`);
  return accountFrom(row);
}

export async function createFollowAccount(): Promise<FollowAccount> {
  const id = randomUUID();
  const sqlite = d1(), hash = digest(followBackupToken(id));
  await (sqlite ? sqlite.query(st`INSERT INTO users(id,recovery_digest) VALUES (${id},${hash})`) :
    db()`INSERT INTO users(id,recovery_digest) VALUES(${id}::uuid,${hash})`);
  return { id, telegramBound: false, telegramActive: false };
}

export async function restoreFollowAccount(token: unknown): Promise<FollowAccount | null> {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const hash = digest(token);
  const sqlite = d1();
  const rows = await (sqlite ? sqlite.query(st`SELECT id,tg_chat_id IS NOT NULL AS telegram_bound,is_tg_active
    FROM users WHERE (recovery_digest=${hash} OR recovery_digest_alt=${hash}) AND merged_into IS NULL LIMIT 2`) :
    db()`SELECT id,tg_chat_id IS NOT NULL AS telegram_bound,is_tg_active
    FROM users WHERE (recovery_digest=${hash} OR recovery_digest_alt=${hash}) AND merged_into IS NULL LIMIT 2`);
  return rows.length === 1 ? accountFrom(rows[0]) : null;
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
  const sqlite = d1();
  const [row] = await (sqlite ? sqlite.query(st`INSERT INTO tg_bind_tokens(token,anonymous_user_id,browser_digest,expires_at)
    SELECT ${digest(token)},id,${digest(proof)},strftime('%Y-%m-%dT%H:%M:%f000Z','now',${`+${followBindingSeconds} seconds`})
    FROM users WHERE id=${account.id} AND merged_into IS NULL RETURNING token`) : db()`INSERT INTO tg_bind_tokens(token,anonymous_user_id,browser_digest,expires_at)
    SELECT ${digest(token)},id,${digest(proof)},now()+make_interval(secs=>${followBindingSeconds})
    FROM users WHERE id=${account.id}::uuid AND merged_into IS NULL RETURNING token`);
  if (!row) return null;
  return { url: `https://t.me/${bot}?start=bind_${token}`, confirmationCode: comparisonCode(key, token),
    cookie: privateCookie(request, bindingCookie, `${token}.${proof}`, followBindingSeconds) };
}

export async function prepareFollowConfirmation(token: string, chatId: string) {
  const key = notificationKey();
  if (!key || !/^[A-Za-z0-9_-]{32}$/.test(token) || !/^[1-9]\d{0,15}$/.test(chatId)) return null;
  const sqlite = d1();
  const [row] = await (sqlite ? sqlite.query(st`SELECT token FROM tg_bind_tokens
    WHERE token=${digest(token)} AND expires_at>strftime('%Y-%m-%dT%H:%M:%f000Z') AND bound_user_id IS NULL`) :
    db()`SELECT token FROM tg_bind_tokens WHERE token=${digest(token)} AND expires_at>now() AND bound_user_id IS NULL`);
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
  const sqlite = d1();
  if (sqlite) {
    const hash = digest(token);
    const pair = st`WITH pair AS (SELECT anonymous_user_id AS source,bound_user_id AS destination FROM tg_bind_tokens
      WHERE token=${hash} AND tg_chat_id=${chatId} AND expires_at>strftime('%Y-%m-%dT%H:%M:%f000Z')
        AND bound_user_id<>anonymous_user_id)`;
    const results = await sqlite.batch([
      st`UPDATE tg_bind_tokens SET tg_chat_id=${chatId},bound_user_id=COALESCE((SELECT id FROM users WHERE tg_chat_id=${chatId}),anonymous_user_id)
        WHERE token=${hash} AND expires_at>strftime('%Y-%m-%dT%H:%M:%f000Z') AND bound_user_id IS NULL
          AND EXISTS (SELECT 1 FROM users WHERE id=anonymous_user_id AND merged_into IS NULL AND (tg_chat_id IS NULL OR tg_chat_id=${chatId}))`,
      st`UPDATE users SET tg_chat_id=${chatId},tg_username=${name},is_tg_active=1
        WHERE changes()>0 AND id=(SELECT bound_user_id FROM tg_bind_tokens WHERE token=${hash} AND tg_chat_id=${chatId})`,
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
      st`SELECT EXISTS (SELECT 1 FROM user_follows f JOIN users u ON u.id=f.user_id
        WHERE f.user_id=b.bound_user_id AND f.status='OPEN' AND f.notify_on_exit AND u.is_tg_active) AS wake
        FROM tg_bind_tokens b WHERE b.token=${hash} AND b.tg_chat_id=${chatId} AND b.bound_user_id IS NOT NULL
          AND b.expires_at>strftime('%Y-%m-%dT%H:%M:%f000Z')`,
    ]);
    const row = results.at(-1)?.results[0];
    return row ? { wake: Boolean(row.wake) } : null;
  }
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
  const sqlite = d1();
  let row;
  if (sqlite) {
    const token = digest(paired[1]), proof = digest(paired[2]);
    const [, result] = await sqlite.batch([
      st`UPDATE tg_bind_tokens SET redeemed_at=strftime('%Y-%m-%dT%H:%M:%f000Z')
        WHERE token=${token} AND browser_digest=${proof} AND anonymous_user_id=${source} AND bound_user_id IS NOT NULL
          AND redeemed_at IS NULL AND expires_at>strftime('%Y-%m-%dT%H:%M:%f000Z')`,
      st`SELECT b.bound_user_id,u.id,u.tg_chat_id IS NOT NULL AS telegram_bound,u.is_tg_active
        FROM tg_bind_tokens b LEFT JOIN users u ON u.id=b.bound_user_id AND u.merged_into IS NULL
        WHERE b.token=${token} AND b.browser_digest=${proof} AND b.anonymous_user_id=${source} AND b.expires_at>strftime('%Y-%m-%dT%H:%M:%f000Z')`,
    ]);
    row = result.results[0];
  } else [row] = await db()`WITH paired AS (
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
