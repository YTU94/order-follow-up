import { siteUrl } from "../lib/site-config.ts";
import {
  acceptsTelegramUpdates, inlinePlaceholder, readTelegramCommands, syncTelegramCommands, telegramSetupApi, telegramUpdateTypes,
} from "../lib/telegram/configure-inline.ts";

const token = process.env.TELEGRAM_BOT_TOKEN;
const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
const username = process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME;
const api = (method, body) => telegramSetupApi(token, method, body);
try {
  if (!token || !secret || !/^[A-Za-z0-9_-]{1,256}$/.test(secret) || !username) throw new Error("Missing or invalid Telegram configuration");
  const url = new URL("/api/telegram/webhook", siteUrl);
  if (url.protocol !== "https:") throw new Error("The webhook must have a public HTTPS URL");
  let bot = await api("getMe");
  if (bot.username.toLowerCase() !== username.toLowerCase()) throw new Error("Configured username does not match the token");
  if (!process.argv.includes("--check")) {
    const registered = await api("setWebhook", {
      url: url.href, secret_token: secret, allowed_updates: telegramUpdateTypes,
      max_connections: 1, drop_pending_updates: false,
    });
    if (registered !== true) throw new Error("Telegram did not confirm the webhook update");
    if (bot.supports_inline_queries !== true) {
      const enabled = await api("setMySettings", { supports_inline_queries: true, inline_query_placeholder: inlinePlaceholder });
      if (enabled !== true) throw new Error("Telegram did not confirm Inline Mode");
      bot = await api("getMe");
    }
  }
  const info = await api("getWebhookInfo");
  if (info.url !== url.href) throw new Error("Webhook URL mismatch");
  if (bot.supports_inline_queries !== true || !acceptsTelegramUpdates(info.allowed_updates)) {
    throw new Error("Telegram webhook update types or Inline Mode could not be confirmed");
  }
  const commands = process.argv.includes("--check")
    ? await readTelegramCommands(token) : (await syncTelegramCommands(token)).commands;
  console.log(JSON.stringify({bot:bot.username, webhook:info.url, updates:info.allowed_updates,
    pending:info.pending_update_count, inline:true, commands:commands.map(item => item.command)}));
} catch (error) {
  console.error(error instanceof TypeError ? "Telegram connection or website URL unavailable" : error.message);
  process.exitCode = 1;
}
