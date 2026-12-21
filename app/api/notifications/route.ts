import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { conversion } from "../../../lib/analytics/server.ts";
import { db } from "../../../lib/db.ts";
import { deviceLifetimeSeconds, notificationDevice, notificationDeviceAccount, notificationLoginCode, notificationSessionAccount } from "../../../lib/notifications/auth.ts";
import { decryptCredentials, encryptCredentials, hashCredentials, notificationKey } from "../../../lib/notifications/credentials.ts";
import { defaultDingTalkKeyword, dingTalkKeyword } from "../../../lib/notifications/dingtalk.ts";
import { notificationCookie, notificationJson as json, readNotificationCookie, readNotificationInput, sameOrigin } from "../../../lib/notifications/http.ts";
import { notificationProviders, parseNotificationCredentials, sendWebhookTest, type NotificationProvider } from "../../../lib/notifications/providers.ts";
import { wakePoll } from "../../../lib/telegram/schedule.ts";
import { subscriptionTargetIds, targetById } from "../../../lib/telegram/targets.ts";

let schema: Promise<void> | undefined;

function prepareChannels() {
  return schema ??= (async () => {
    const sql = db();
    const [row] = await sql`SELECT to_regclass('notification_device_ids') IS NOT NULL AS ready`;
    if (!row.ready) await sql.query(await readFile(join(process.cwd(), "db/015-notification-subscriptions.sql"), "utf8"));
  })().catch(error => { schema = undefined; throw error; });
}

function savedDingTalkKeyword(credentials: string, chatId: string) {
  try {
    return dingTalkKeyword(decryptCredentials(credentials, chatId, "dingtalk").keyword);
  } catch {
    // Keep other channels and the option to replace or remove an unreadable webhook available.
    return null;
  }
}

async function overview(request: Request, chatId: string, fresh = false) {
  const device = chatId.startsWith("-");
  const rows = fresh ? [] : await db()`SELECT min(id) AS id,provider,array_agg(target_id ORDER BY id) AS target_ids,
      min(min_change_pct) AS min_change_pct, (array_agg(last_status ORDER BY last_status_at DESC NULLS LAST))[1] AS last_status,
      max(last_status_at) AS last_status_at,
      (array_agg(credentials ORDER BY id) FILTER (WHERE provider='dingtalk'))[1] AS ding_credentials
    FROM notification_channels WHERE chat_id=${chatId}::bigint GROUP BY provider ORDER BY provider`;
  return json({ signedIn: !device,
    ...(device && { loginPending: Boolean(notificationLoginCode(readNotificationCookie(request, "login"))) }),
    channels: rows.map(row => ({
      id: String(row.id), provider: row.provider, targetId: row.target_ids[0], targetIds: row.target_ids, minChangePct: Number(row.min_change_pct),
      ...(row.provider === "dingtalk" && { keyword: savedDingTalkKeyword(row.ding_credentials, chatId) }),
      lastStatus: row.last_status, lastStatusAt: row.last_status_at,
    })) }, 200, device ? [notificationCookie(request, "device", notificationDevice(chatId), deviceLifetimeSeconds)] : []);
}

export async function GET(request: Request) {
  if (!notificationKey() || !process.env.DATABASE_URL) return json({ error: "service_unavailable" }, 503);
  const chatId = notificationSessionAccount(readNotificationCookie(request, "session")) ??
    notificationDeviceAccount(readNotificationCookie(request, "device"));
  try {
    await prepareChannels();
    if (chatId) return await overview(request, chatId);
    // Reserve a browser ID before the first write so blocked cookies cannot create unmanaged subscriptions.
    const [row] = await db()`SELECT nextval('notification_device_ids') AS id`;
    return await overview(request, String(row.id), true);
  } catch {
    return json({ error: "service_unavailable" }, 503);
  }
}

async function saveChannel(request: Request, chatId: string, input: Record<string, unknown>) {
  const { targetIds = [input.targetId], minChangePct = 5 } = input;
  if (!Array.isArray(targetIds) || !targetIds.length || targetIds.length > subscriptionTargetIds.length ||
      new Set(targetIds).size !== targetIds.length || !targetIds.every(id => typeof id === "string" &&
        (targetIds.length === 1 ? targetById(id) : targetById(id)?.kind === "trader")) || typeof minChangePct !== "number" ||
      !Number.isInteger(minChangePct) || minChangePct < 1 || minChangePct > 100) return json({ error: "invalid_input" }, 400);
  const provider = input.provider as NotificationProvider;
  if (!notificationProviders.includes(provider)) return json({ error: "invalid_destination" }, 400);
  const keyword = dingTalkKeyword(input.keyword);
  if (!keyword || (input.keyword !== undefined && provider !== "dingtalk")) return json({ error: "invalid_keyword" }, 400);
  const address = provider === "pushplus" ? input.token : input.url;
  const sql = db();
  let existing;
  if (address === "" && !input.secret && typeof input.id === "string") {
    [existing] = await sql`SELECT credentials,credential_hash FROM notification_channels
      WHERE chat_id=${chatId}::bigint AND provider=${provider} AND id::text=${input.id}`;
    if (!existing) return json({ error: "channel_not_found" }, 404);
  }
  let credentials: string, credentialHash: string;
  if (existing && input.keyword === undefined) {
    credentials = existing.credentials;
    credentialHash = existing.credential_hash;
  } else {
    const stored = existing && decryptCredentials(existing.credentials, chatId, provider);
    const settings = parseNotificationCredentials(provider, stored?.url ?? address, stored?.secret ?? input.secret);
    if (!settings) return json({ error: "invalid_destination" }, 400);
    // Omit the default so existing subscriptions keep their credential hash and cooldown.
    if (keyword !== defaultDingTalkKeyword) settings.keyword = keyword;
    credentials = encryptCredentials(settings, chatId, provider);
    credentialHash = hashCredentials(settings, chatId, provider);
  }
  await prepareChannels();
  // Serialize edits, keeping the queue and cooldown for each unchanged trader.
  const [, , saved] = await sql.transaction([
    sql`INSERT INTO notification_accounts(chat_id) VALUES(${chatId}::bigint)
      ON CONFLICT(chat_id) DO UPDATE SET chat_id=EXCLUDED.chat_id`,
    sql`DELETE FROM notification_channels WHERE chat_id=${chatId}::bigint AND provider=${provider}
      AND target_id <> ALL(${targetIds}::text[])`,
    sql`INSERT INTO notification_channels(chat_id,provider,credentials,credential_hash,target_id,min_change_pct)
      SELECT ${chatId}::bigint,${provider},${credentials},${credentialHash},target,${minChangePct} FROM unnest(${targetIds}::text[]) AS target
      ON CONFLICT(chat_id,provider,target_id) DO UPDATE SET credentials=EXCLUDED.credentials,credential_hash=EXCLUDED.credential_hash,
        min_change_pct=EXCLUDED.min_change_pct,created_at=now(),revision=gen_random_uuid(),
        last_notified_at=NULL,last_status=NULL,last_status_at=NULL,lease=NULL,lease_until=NULL
      WHERE (notification_channels.credential_hash,notification_channels.min_change_pct)
        IS DISTINCT FROM (EXCLUDED.credential_hash,EXCLUDED.min_change_pct)
      RETURNING id,target_id,(xmax=0) AS inserted`,
  ]);
  for (const row of saved) if (row.inserted) conversion(request,"subscribe_success",String(row.id),undefined,row.target_id);
  try {
    await wakePoll();
  } catch {
    return json({ error: "poll_unavailable" }, 503);
  }
  return overview(request, chatId);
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
  const { status, reason } = await sendWebhookTest(row.provider, decryptCredentials(row.credentials, chatId, row.provider));
  return json({ status, reason });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return json({ error: "invalid_origin" }, 403);
  const input = await readNotificationInput(request);
  if (input?.action === "logout") return json({ signedIn: false, channels: [], loginPending: false }, 200, [
    notificationCookie(request, "session", "", 0), notificationCookie(request, "login", "", 0),
  ]);
  const session = notificationSessionAccount(readNotificationCookie(request, "session"));
  const chatId = session ?? notificationDeviceAccount(readNotificationCookie(request, "device"));
  // A login/logout in another tab must not redirect an edit to the other account.
  if (!chatId || (session ? input?.device === true : input?.device !== true)) return json({ error: "login_required" }, 401);
  try {
    if (input?.action === "save") return await saveChannel(request, chatId, input);
    if (!input || !["test", "remove"].includes(String(input.action)) || typeof input.id !== "string" ||
        !/^[1-9]\d{0,18}$/.test(input.id) || BigInt(input.id) > 9223372036854775807n) return json({ error: "invalid_input" }, 400);
    if (input.action === "test") return await testChannel(chatId, input.id);
    await db()`DELETE FROM notification_channels c USING notification_channels selected
      WHERE selected.chat_id=${chatId}::bigint AND selected.id=${input.id}::bigint
        AND c.chat_id=selected.chat_id AND c.provider=selected.provider`;
    return await overview(request, chatId);
  } catch {
    console.warn("Notification channel operation failed");
    return json({ error: "service_unavailable" }, 503);
  }
}
