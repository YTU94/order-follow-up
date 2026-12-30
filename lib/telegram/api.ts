export type TelegramResult = { ok: boolean; error_code?: number; description?: string; parameters?: { retry_after?: number };
  result?: { id?: number; message_id?: number; type?: string; username?: string; status?: string; can_post_messages?: boolean } };

export async function telegramPost(token: string, method: "sendMessage" | "sendPhoto" | "getChat" | "getMe" | "getChatMember" |
  "editMessageText" | "pinChatMessage", body: object): Promise<TelegramResult> {
  if (!token) throw new Error("Telegram token not configured");
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(4500), cache: "no-store", redirect: "error" });
  return response.json();
}
