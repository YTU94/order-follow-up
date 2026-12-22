import { randomBytes, timingSafeEqual } from "node:crypto";
import { databaseAvailable, db } from "../db.ts";
import { d1, d1Timestamp, statement as st } from "../d1.ts";
import { notificationKey, signNotificationToken, verificationKeys } from "./credentials.ts";

export const loginLifetimeSeconds = 10 * 60;
export const sessionLifetimeSeconds = 30 * 24 * 60 * 60;
export const deviceLifetimeSeconds = 400 * 24 * 60 * 60;
const seconds = () => Math.floor(Date.now() / 1000);

function matches(received: string, expected: string) {
  const given = Buffer.from(received);
  const valid = Buffer.from(expected);
  return given.length === valid.length && timingSafeEqual(given, valid);
}

function activeUntil(expiry: string, maxAge: number) {
  const until = parseInt(expiry, 36);
  const now = seconds();
  return until > now && until <= now + maxAge ? until : null;
}

export function notificationLoginCode(cookie: string | undefined) {
  if (!cookie || !notificationKey()) return null;
  const match = /^([a-z0-9]{5,8})\.([\w-]{32})$/.exec(cookie);
  if (!match || !activeUntil(match[1], loginLifetimeSeconds)) return null;
  const material = `${match[1]}_${signNotificationToken("pair", cookie).slice(0, 22)}`;
  return `${material}_${signNotificationToken("proof", material).slice(0, 22)}`;
}

export function startNotificationLogin() {
  const bot = process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME;
  if (!bot || !/^[a-z0-9_]{5,32}$/i.test(bot) || !databaseAvailable() || !process.env.TELEGRAM_WEBHOOK_SECRET) return null;
  const cookie = `${(seconds() + loginLifetimeSeconds).toString(36)}.${randomBytes(24).toString("base64url")}`;
  const code = notificationLoginCode(cookie);
  return code ? { cookie, url: `https://t.me/${bot}?start=hooks_${code}` } : null;
}

export async function authorizeNotificationLogin(code: string, chatId: string) {
  const match = /^(([a-z0-9]{5,8})_[\w-]{22})_([\w-]{22})$/.exec(code);
  if (!match || !notificationKey() || !matches(match[3], signNotificationToken("proof", match[1]).slice(0, 22))) return false;
  const until = activeUntil(match[2], loginLifetimeSeconds);
  if (!until) return false;
  const sqlite = d1();
  if (sqlite) {
    const [row] = await sqlite.query(st`INSERT INTO notification_logins(code,chat_id,expires_at)
      VALUES(${code},${chatId},${d1Timestamp(new Date(until*1000).toISOString())})
      ON CONFLICT(code) DO UPDATE SET expires_at=notification_logins.expires_at
      WHERE notification_logins.chat_id=excluded.chat_id AND notification_logins.consumed_at IS NULL
        AND notification_logins.expires_at>strftime('%Y-%m-%dT%H:%M:%f000Z') RETURNING code`);
    return Boolean(row);
  }
  const sql = db();
  // The first Telegram account that authorizes this browser request owns it.
  const [row] = await sql`INSERT INTO notification_logins(code,chat_id,expires_at)
    VALUES(${code},${chatId}::bigint,to_timestamp(${until}))
    ON CONFLICT(code) DO UPDATE SET expires_at=notification_logins.expires_at
    WHERE notification_logins.chat_id=EXCLUDED.chat_id AND notification_logins.consumed_at IS NULL
      AND notification_logins.expires_at>now() RETURNING code`;
  return Boolean(row);
}

export async function finishNotificationLogin(code: string) {
  const sqlite = d1();
  if (sqlite) {
    const [, consumed] = await sqlite.batch([
      st`INSERT INTO notification_accounts(chat_id) SELECT chat_id FROM notification_logins
        WHERE code=${code} AND expires_at>strftime('%Y-%m-%dT%H:%M:%f000Z') AND consumed_at IS NULL ON CONFLICT DO NOTHING`,
      st`UPDATE notification_logins SET consumed_at=strftime('%Y-%m-%dT%H:%M:%f000Z')
        WHERE code=${code} AND expires_at>strftime('%Y-%m-%dT%H:%M:%f000Z') AND consumed_at IS NULL RETURNING chat_id`,
    ]);
    return consumed.results[0]?.chat_id ?? null;
  }
  const [row] = await db()`WITH consumed AS (
    UPDATE notification_logins SET consumed_at=now()
    WHERE code=${code} AND expires_at>now() AND consumed_at IS NULL RETURNING chat_id
  ), registered AS (
    INSERT INTO notification_accounts(chat_id) SELECT chat_id FROM consumed ON CONFLICT DO NOTHING
  ) SELECT chat_id FROM consumed`;
  return row ? String(row.chat_id) : null;
}

export function notificationSession(chatId: string) {
  const value = `${chatId}.${(seconds() + sessionLifetimeSeconds).toString(36)}`;
  return `${value}.${signNotificationToken("session", value)}`;
}

export function notificationSessionAccount(cookie: string | undefined) {
  if (!cookie || !notificationKey()) return null;
  const match = /^(([1-9]\d{0,15})\.([a-z0-9]{5,8}))\.([\w-]{43})$/.exec(cookie);
  if (!match || !activeUntil(match[3], sessionLifetimeSeconds) ||
      !verificationKeys().some(key => matches(match[4], signNotificationToken("session", match[1], key)))) return null;
  return match[2];
}

export function notificationDevice(id: string) {
  const value = `${id}.${(seconds() + deviceLifetimeSeconds).toString(36)}`;
  return `${value}.${signNotificationToken("device", value)}`;
}

export function notificationDeviceAccount(cookie: string | undefined) {
  if (!cookie || !notificationKey()) return null;
  const match = /^((-[1-9]\d{0,18})\.([a-z0-9]{5,8}))\.([\w-]{43})$/.exec(cookie);
  if (!match || !activeUntil(match[3], deviceLifetimeSeconds) ||
      !verificationKeys().some(key => matches(match[4], signNotificationToken("device", match[1], key)))) return null;
  return match[2];
}
