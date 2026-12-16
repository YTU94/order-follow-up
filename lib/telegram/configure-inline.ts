import { db } from "../db.ts";
import { telegramCommands } from "./commands.ts";
import { appLink } from "./targets.ts";

const jobKey = "job/telegram-bot-v2";
export const inlinePlaceholder = "输入交易员或标的，例如 熬鹰、BTC";
export const telegramUpdateTypes = ["message", "callback_query", "inline_query"];
type Bot = { username?: string; supports_inline_queries?: boolean };
type Webhook = { url?: string; allowed_updates?: string[]; max_connections?: number; has_custom_certificate?: boolean };
type BotCommand = { command: string; description: string };
const privateScope = { scope: { type: "all_private_chats" } };

export class TelegramInlineSetupError extends Error {}

export async function telegramSetupApi<T>(token: string, method: string, body: object = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(new URL("https://api.telegram.org/bot" + token + "/" + method), {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new TelegramInlineSetupError("Telegram " + method + " unavailable");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.ok !== true || data.result === undefined) {
    throw new TelegramInlineSetupError("Telegram " + method + " failed (HTTP " + response.status + ")");
  }
  return data.result as T;
}

export function acceptsTelegramUpdates(updates: unknown) {
  if (updates === undefined) return true;
  if (!Array.isArray(updates) || !updates.every(value => typeof value === "string")) {
    throw new TelegramInlineSetupError("Invalid Telegram webhook update list");
  }
  // Telegram's default allowlist covers the bot's private commands, callbacks and inline queries.
  return updates.length === 0 || telegramUpdateTypes.every(type => updates.includes(type));
}

export async function readTelegramCommands(token: string) {
  const commands = await telegramSetupApi<BotCommand[]>(token, "getMyCommands", privateScope);
  return commands.length ? commands : telegramSetupApi<BotCommand[]>(token, "getMyCommands");
}

export async function syncTelegramCommands(token: string) {
  const previous = await readTelegramCommands(token);
  const missing = telegramCommands.filter(({ command }) => !previous.some(item => item.command === command));
  if (!missing.length) return { previous, commands: previous };
  const updated = await telegramSetupApi<boolean>(token, "setMyCommands", { ...privateScope, commands: [...previous, ...missing] });
  if (updated !== true) throw new TelegramInlineSetupError("Telegram did not confirm the command menu update");
  const commands = await telegramSetupApi<BotCommand[]>(token, "getMyCommands", privateScope);
  if (![...previous, ...missing].every(({ command }) => commands.some(item => item.command === command))) {
    throw new TelegramInlineSetupError("Telegram command menu could not be confirmed");
  }
  return { previous, commands };
}

function requireIdentity(bot: Bot, webhook: Webhook, username: string, url: string) {
  if (bot?.username?.toLowerCase() !== username.toLowerCase()) throw new TelegramInlineSetupError("Telegram bot username mismatch");
  if (webhook?.url !== url) throw new TelegramInlineSetupError("Telegram webhook URL mismatch");
}

async function enableInline(token: string, secret: string, username: string, url: string) {
  const read = () => Promise.all([
    telegramSetupApi<Bot>(token, "getMe"), telegramSetupApi<Webhook>(token, "getWebhookInfo"),
  ]);
  const [bot, webhook] = await read();
  requireIdentity(bot, webhook, username, url);
  const acceptsUpdates = acceptsTelegramUpdates(webhook.allowed_updates);
  if (acceptsUpdates && bot.supports_inline_queries === true) return;

  if (!acceptsUpdates) {
    const max = webhook.max_connections;
    if (webhook.has_custom_certificate !== false || typeof max !== "number" || !Number.isInteger(max) || max < 1 || max > 100) {
      throw new TelegramInlineSetupError("Telegram webhook certificate or connection limit could not be preserved");
    }
    const updated = await telegramSetupApi<boolean>(token, "setWebhook", {
      url, secret_token: secret, allowed_updates: [...new Set([...webhook.allowed_updates!, ...telegramUpdateTypes])],
      max_connections: max, drop_pending_updates: false,
    });
    if (updated !== true) throw new TelegramInlineSetupError("Telegram did not confirm the webhook update");
  }
  if (bot.supports_inline_queries !== true) {
    const enabled = await telegramSetupApi<boolean>(token, "setMySettings", {
      supports_inline_queries: true, inline_query_placeholder: inlinePlaceholder,
    });
    if (enabled !== true) throw new TelegramInlineSetupError("Telegram did not confirm Inline Mode");
  }
  const [confirmedBot, confirmedWebhook] = await read();
  requireIdentity(confirmedBot, confirmedWebhook, username, url);
  if (confirmedBot.supports_inline_queries !== true || !acceptsTelegramUpdates(confirmedWebhook.allowed_updates)) {
    throw new TelegramInlineSetupError("Telegram update types or Inline Mode could not be confirmed");
  }
}

export async function configureTelegramBot() {
  const { VERCEL_ENV, DATABASE_URL, TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: secret,
    NEXT_PUBLIC_TELEGRAM_BOT_USERNAME: username, NEXT_PUBLIC_APP_URL } = process.env;
  if (VERCEL_ENV !== "production" || !DATABASE_URL || !token || !secret || !username || !NEXT_PUBLIC_APP_URL) return true;
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(secret) || !/^[A-Za-z0-9_]{5,32}$/.test(username)) {
    throw new TelegramInlineSetupError("Invalid Telegram Inline configuration");
  }
  const url = appLink("/api/telegram/webhook");
  if (!url.startsWith("https://")) throw new TelegramInlineSetupError("Telegram webhook requires HTTPS");

  const sql = db();
  const lease = crypto.randomUUID();
  const [claimed] = await sql`
    INSERT INTO watch_feed (feed_key, lease_id, lease_until)
    VALUES (${jobKey}, ${lease}, now() + interval '90 seconds')
    ON CONFLICT (feed_key) DO UPDATE SET lease_id = EXCLUDED.lease_id, lease_until = EXCLUDED.lease_until
    WHERE watch_feed.packet IS NULL AND watch_feed.lease_until <= now()
    RETURNING feed_key`;
  if (!claimed) {
    const [row] = await sql`SELECT packet->>'configured'='true' AS configured FROM watch_feed WHERE feed_key=${jobKey}`;
    return row?.configured === true;
  }
  try {
    await enableInline(token, secret, username, url);
    const { previous, commands } = await syncTelegramCommands(token);
    const [saved] = await sql`
      UPDATE watch_feed SET packet = '{"configured":true}'::jsonb, collected_at = now(),
        lease_id = NULL, lease_until = '-infinity'
      WHERE feed_key = ${jobKey} AND lease_id = ${lease} RETURNING feed_key`;
    if (!saved) throw new TelegramInlineSetupError("Telegram Inline setup lease expired");
    console.info("Telegram bot commands verified", {
      bot: username, previous: previous.map(item => item.command), commands: commands.map(item => item.command),
    });
    return true;
  } catch (error) {
    await sql`UPDATE watch_feed SET lease_id = NULL, lease_until = '-infinity'
      WHERE feed_key = ${jobKey} AND lease_id = ${lease}`.catch(() => {});
    throw error;
  }
}
