import { telegramCommands } from "./commands.ts";

export const inlinePlaceholder = "输入交易员或标的，例如 熬鹰、BTC";
export const telegramUpdateTypes = ["message", "callback_query", "inline_query"];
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
