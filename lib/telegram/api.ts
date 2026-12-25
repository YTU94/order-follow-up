export type TelegramResult = { ok: boolean; error_code?: number; parameters?: { retry_after?: number };
  result?: { id?: number; type?: string; username?: string } };

export async function telegramPost(token: string, method: "sendMessage" | "sendPhoto" | "getChat", body: object): Promise<TelegramResult> {
  if (!token) throw new Error("Telegram token not configured");
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000), cache: "no-store", redirect: "error" });
  return response.json();
}
