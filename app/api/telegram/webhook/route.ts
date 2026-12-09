import { timingSafeEqual } from "node:crypto";
import { processUpdate, type Update } from "../../../../lib/telegram/webhook";
import { wakePoll } from "../../../../lib/telegram/schedule";

export async function POST(request: Request) {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const value = Buffer.from(request.headers.get("x-telegram-bot-api-secret-token") ?? "");
  if (!secret || value.length !== Buffer.byteLength(secret) || !timingSafeEqual(value, Buffer.from(secret))) return new Response(null, {status:401});
  if (Number(request.headers.get("content-length"))>65536) return new Response(null,{status:413});
  let update: Update;
  try {
    const raw = await request.text();
    if (raw.length>65536) return new Response(null,{status:413});
    update = JSON.parse(raw);
    if (!update || typeof update !== "object" || !Number.isSafeInteger(update.update_id)) throw new Error();
  } catch { return new Response(null,{status:400}); }
  try {
    const { wake, reply } = await processUpdate(update);
    if (wake) await wakePoll(update.update_id);
    // Telegram executes an API method returned in the webhook response.
    return reply ? Response.json(reply) : new Response(null,{status:200});
  } catch { return new Response("Retry later",{status:503}); }
}
