import { conversion } from "../../../lib/analytics/server.ts";
import { db } from "../../../lib/db.ts";
import { notificationLoginCode, notificationSessionAccount } from "../../../lib/notifications/auth.ts";
import { decryptCredentials, encryptCredentials, hashCredentials } from "../../../lib/notifications/credentials.ts";
import { notificationCookie, notificationJson as json, readNotificationCookie, readNotificationInput, sameOrigin } from "../../../lib/notifications/http.ts";
import { parseNotificationCredentials, sendWebhookTest, type NotificationProvider } from "../../../lib/notifications/providers.ts";
import { wakePoll } from "../../../lib/telegram/schedule.ts";
import { targetById } from "../../../lib/telegram/targets.ts";

async function overview(chatId: string) {
  const rows = await db()`SELECT id,provider,target_id,min_change_pct,last_status,last_status_at
    FROM notification_channels WHERE chat_id=${chatId}::bigint ORDER BY provider`;
  return json({ signedIn: true, channels: rows.map(row => ({
    id: String(row.id), provider: row.provider, targetId: row.target_id, minChangePct: Number(row.min_change_pct),
    lastStatus: row.last_status, lastStatusAt: row.last_status_at,
  })) });
}

export async function GET(request: Request) {
  const chatId = notificationSessionAccount(readNotificationCookie(request, "session"));
  if (!chatId) return json({ signedIn: false, channels: [],
    loginPending: Boolean(notificationLoginCode(readNotificationCookie(request, "login"))) });
  try {
    return await overview(chatId);
  } catch {
    return json({ error: "service_unavailable" }, 503);
  }
}

async function saveChannel(request: Request, chatId: string, input: Record<string, unknown>) {
  const { targetId, minChangePct = 5 } = input;
  if (typeof targetId !== "string" || !targetById(targetId) || typeof minChangePct !== "number" ||
      !Number.isInteger(minChangePct) || minChangePct < 1 || minChangePct > 100) return json({ error: "invalid_input" }, 400);
  const settings = parseNotificationCredentials(input.provider, input.url, input.secret);
  if (!settings) return json({ error: "invalid_destination" }, 400);
  const provider = input.provider as NotificationProvider;
  const credentials = encryptCredentials(settings, chatId, provider);
  const credentialHash = hashCredentials(settings, chatId, provider);
  const [saved] = await db()`INSERT INTO notification_channels(chat_id,provider,credentials,credential_hash,target_id,min_change_pct)
    VALUES(${chatId}::bigint,${provider},${credentials},${credentialHash},${targetId},${minChangePct})
    ON CONFLICT(chat_id,provider) DO UPDATE SET credentials=EXCLUDED.credentials,credential_hash=EXCLUDED.credential_hash,
      target_id=EXCLUDED.target_id,min_change_pct=EXCLUDED.min_change_pct,created_at=now(),revision=gen_random_uuid(),
      last_notified_at=NULL,last_status=NULL,last_status_at=NULL,lease=NULL,lease_until=NULL
    WHERE (notification_channels.credential_hash,notification_channels.target_id,notification_channels.min_change_pct)
      IS DISTINCT FROM (EXCLUDED.credential_hash,EXCLUDED.target_id,EXCLUDED.min_change_pct)
    RETURNING id,(xmax=0) AS inserted`;
  if (saved?.inserted) conversion(request,"subscribe_success",String(saved.id),undefined,targetId);
  try {
    await wakePoll();
  } catch {
    return json({ error: "poll_unavailable" }, 503);
  }
  return overview(chatId);
}

async function testChannel(chatId: string, id: string) {
  // Reserve a per-account test slot independently of configuration or delivery attempts.
  const [row] = await db()`WITH destination AS (
    SELECT provider,credentials FROM notification_channels WHERE chat_id=${chatId}::bigint AND id=${id}::bigint
  ), reserved AS (
    UPDATE notification_accounts SET next_test_at=now()+interval '1 minute'
    WHERE chat_id=${chatId}::bigint AND next_test_at<=now() AND EXISTS (SELECT 1 FROM destination) RETURNING chat_id
  ) SELECT provider,credentials,EXISTS(SELECT 1 FROM reserved) AS allowed FROM destination`;
  if (!row) return json({ error: "channel_not_found" }, 404);
  if (!row.allowed) return json({ error: "test_rate_limited" }, 429);
  const status = await sendWebhookTest(row.provider, decryptCredentials(row.credentials, chatId, row.provider));
  return json({ status });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return json({ error: "invalid_origin" }, 403);
  const input = await readNotificationInput(request);
  if (input?.action === "logout") return json({ signedIn: false, channels: [], loginPending: false }, 200, [
    notificationCookie(request, "session", "", 0), notificationCookie(request, "login", "", 0),
  ]);
  const chatId = notificationSessionAccount(readNotificationCookie(request, "session"));
  if (!chatId) return json({ error: "login_required" }, 401);
  try {
    if (input?.action === "save") return await saveChannel(request, chatId, input);
    if (!input || !["test", "remove"].includes(String(input.action)) || typeof input.id !== "string" ||
        !/^[1-9]\d{0,18}$/.test(input.id) || BigInt(input.id) > 9223372036854775807n) return json({ error: "invalid_input" }, 400);
    if (input.action === "test") return await testChannel(chatId, input.id);
    await db()`DELETE FROM notification_channels WHERE chat_id=${chatId}::bigint AND id=${input.id}::bigint`;
    return await overview(chatId);
  } catch {
    console.warn("Notification channel operation failed");
    return json({ error: "service_unavailable" }, 503);
  }
}
