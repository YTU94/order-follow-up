const token = process.env.TELEGRAM_BOT_TOKEN;
const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
const username = process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME;
async function api(method, body = {}) {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST", headers: { "Content-Type":"application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
  });
  const data = await r.json();
  if (!data.ok) throw new Error(`Telegram ${method} failed (HTTP ${r.status})`);
  return data.result;
}
try {
  if (!token || !secret || !/^[A-Za-z0-9_-]{1,256}$/.test(secret) || !username) throw new Error("Missing or invalid Telegram configuration");
  const url = new URL("/api/telegram/webhook",process.env.NEXT_PUBLIC_APP_URL);
  if (url.protocol !== "https:") throw new Error("The webhook must have a public HTTPS URL");
  const bot = await api("getMe");
  if (bot.username.toLowerCase() !== username.toLowerCase()) throw new Error("Configured username does not match the token");
  if (!process.argv.includes("--check")) {
    await api("setWebhook", { url: url.href, secret_token: secret, allowed_updates: ["message","callback_query"], max_connections: 1, drop_pending_updates: false });
  }
  const info = await api("getWebhookInfo");
  if (info.url !== url.href) throw new Error("Webhook URL mismatch");
  console.log(JSON.stringify({bot:bot.username, webhook:info.url, updates:info.allowed_updates, pending:info.pending_update_count}));
} catch (error) {
  console.error(error instanceof TypeError ? "Telegram connection or website URL unavailable" : error.message);
  process.exitCode = 1;
}
