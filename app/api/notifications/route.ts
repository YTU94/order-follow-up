import { logFailure } from "../../../lib/log-failure.ts";
import { conversion } from "../../../lib/analytics/server.ts";
import { d1, requireD1, statement as st } from "../../../lib/d1.ts";
import { deviceLifetimeSeconds, notificationDevice, notificationDeviceAccount, notificationLoginCode, notificationSessionAccount } from "../../../lib/notifications/auth.ts";
import { decryptCredentials, encryptCredentials, hashCredentials, notificationKey } from "../../../lib/notifications/credentials.ts";
import { defaultDingTalkKeyword, dingTalkKeyword } from "../../../lib/notifications/dingtalk.ts";
import { notificationCookie, notificationJson as json, readNotificationCookie, readNotificationInput, sameOrigin } from "../../../lib/notifications/http.ts";
import { notificationOptions } from "../../../lib/notifications/policy.ts";
import { notificationProviders, parseNotificationCredentials, sendWebhookTest, type NotificationProvider } from "../../../lib/notifications/providers.ts";
import { subscriptionTargetIds, targetById } from "../../../lib/telegram/targets.ts";

function savedOptions(credentials: string, chatId: string, provider: NotificationProvider) {
  try {
    const settings = decryptCredentials(credentials, chatId, provider);
    return { ...notificationOptions(settings), ...(provider === "dingtalk" && { keyword: dingTalkKeyword(settings.keyword) }) };
  } catch (error) {
    logFailure("notification_decrypt_failed", "/api/notifications", error);
    return { ...notificationOptions({}), ...(provider === "dingtalk" && { keyword: null }) };
  }
}

async function overview(request: Request, chatId: string) {
  const device = chatId.startsWith("-");
  const sqlite = requireD1();
  let rows: { id: string | number; provider: string; target_ids: string[]; min_change_pct: string | number;
    last_status: string | null; last_status_at: string | null; credentials: string }[] = [];
  const channels = await sqlite.query(st`SELECT CAST(id AS TEXT) AS id,provider,target_id,min_change_pct,last_status,last_status_at,credentials
      FROM notification_channels WHERE chat_id=${chatId} ORDER BY provider,notification_channels.id`);
  const grouped = new Map<string,{id:string;provider:string;target_ids:string[];min_change_pct:number;
    last_status:string|null;last_status_at:string|null;credentials:string}>();
  for (const c of channels) {
    const group = grouped.get(c.provider);
    if (!group) {
      grouped.set(c.provider,{ id:c.id,provider:c.provider,target_ids:[c.target_id],min_change_pct:Number(c.min_change_pct),
        last_status:c.last_status,last_status_at:c.last_status_at,credentials:c.credentials });
      continue;
    }
    group.target_ids.push(c.target_id);
    group.min_change_pct = Math.min(group.min_change_pct, Number(c.min_change_pct));
    if (c.last_status_at && (!group.last_status_at || c.last_status_at>group.last_status_at)) {
      group.last_status = c.last_status;
      group.last_status_at = c.last_status_at;
    }
  }
  rows = [...grouped.values()];
  return json({ signedIn: !device,
    ...(device && { loginPending: Boolean(notificationLoginCode(readNotificationCookie(request, "login"))) }),
    channels: rows.map(row => ({
      id: String(row.id), provider: row.provider, targetId: row.target_ids[0], targetIds: row.target_ids, minChangePct: Number(row.min_change_pct),
      ...savedOptions(row.credentials, chatId, row.provider as NotificationProvider),
      lastStatus: row.last_status, lastStatusAt: row.last_status_at,
    })) }, 200, device ? [notificationCookie(request, "device", notificationDevice(chatId), deviceLifetimeSeconds)] : []);
}

export async function GET(request: Request) {
  const chatId = notificationSessionAccount(readNotificationCookie(request, "session")) ??
    notificationDeviceAccount(readNotificationCookie(request, "device"));
  if (!chatId) return json({ signedIn: false, channels: [],
    loginPending: Boolean(notificationLoginCode(readNotificationCookie(request, "login"))) });
  try {
    if (!d1()) throw Error("D1 unavailable");
    return await overview(request, chatId);
  } catch (error) {
    logFailure("notification_read_failed", "/api/notifications", error);
    return json({ error: "service_unavailable" }, 503);
  }
}

async function saveChannel(request: Request, chatId: string | null, input: Record<string, unknown>) {
  const { targetIds = [input.targetId], notifyLifecycle, notifyPositionChange } = input;
  if ([notifyLifecycle, notifyPositionChange].some(flag => flag != null && typeof flag !== "boolean") ||
      (notifyLifecycle === false && notifyPositionChange === false)) return json({ error: "invalid_input" }, 400);
  if (!Array.isArray(targetIds) || !targetIds.length || targetIds.length > subscriptionTargetIds.length ||
      new Set(targetIds).size !== targetIds.length || !targetIds.every(id => typeof id === "string" &&
        (targetIds.length === 1 ? targetById(id) : targetById(id)?.kind === "trader"))) return json({ error: "invalid_input" }, 400);
  const provider = input.provider as NotificationProvider;
  if (!notificationProviders.includes(provider)) return json({ error: "invalid_destination" }, 400);
  const keyword = dingTalkKeyword(input.keyword);
  if (!keyword || (input.keyword !== undefined && provider !== "dingtalk")) return json({ error: "invalid_keyword" }, 400);
  const address = provider === "pushplus" ? input.token : input.url ?? input.webhook;
  const sqlite = requireD1();
  let existing;
  if (chatId && address === "" && !input.secret && typeof input.id === "string") {
    [existing] = await sqlite.query(st`SELECT credentials,credential_hash,min_change_pct FROM notification_channels
      WHERE chat_id=${chatId} AND provider=${provider} AND CAST(id AS TEXT)=${input.id}`);
    if (!existing) return json({ error: "channel_not_found" }, 404);
  }
  const minChangePct = input.minChangePct ?? input.thresholdPct ?? input.threshold ?? Number(existing?.min_change_pct ?? 10);
  if (typeof minChangePct !== "number" || !Number.isInteger(minChangePct) || minChangePct < 1 || minChangePct > 100) {
    return json({ error: "invalid_input" }, 400);
  }
  const stored = existing && chatId ? decryptCredentials(existing.credentials, chatId, provider) : undefined;
  const settings = stored ?? parseNotificationCredentials(provider, address, input.secret);
  if (!settings) return json({ error: "invalid_destination" }, 400);
  if (provider === "dingtalk" && input.keyword !== undefined) {
    if (keyword === defaultDingTalkKeyword) delete settings.keyword;
    else settings.keyword = keyword;
  }
  // Store only opt-outs in the existing encrypted settings. Unchanged legacy subscriptions retain their revision.
  for (const key of ["notifyLifecycle", "notifyPositionChange"] as const) {
    if (input[key] === false) settings[key] = false;
    else if (input[key] === true) delete settings[key];
  }
  const flags = notificationOptions(settings);
  if (!flags.notifyLifecycle && !flags.notifyPositionChange) return json({ error: "invalid_input" }, 400);
  if (!notificationKey() || !d1()) throw Error("Notification service unavailable");
  if (!chatId) {
    const [row] = await sqlite.query(st`UPDATE notification_device_sequence SET last_id=last_id-1
      WHERE id=1 RETURNING CAST(last_id AS TEXT) AS id`);
    chatId = String(row.id);
  }
  const credentialHash = hashCredentials(settings, chatId, provider);
  const credentials = credentialHash === existing?.credential_hash ? existing.credentials : encryptCredentials(settings, chatId, provider);
  // Serialize edits, keeping the queue and cooldown for each unchanged trader.
  let saved;
  const targets = JSON.stringify(targetIds.map(id=>[id,crypto.randomUUID()]));
  const [, , , inserted] = await sqlite.batch([
    st`INSERT INTO notification_accounts(chat_id) VALUES(${chatId}) ON CONFLICT DO NOTHING`,
    st`DELETE FROM notification_channels WHERE chat_id=${chatId} AND provider=${provider}
        AND target_id NOT IN (SELECT value->>0 FROM json_each(${targets}))`,
    st`UPDATE notification_channels SET credentials=${credentials},credential_hash=${credentialHash},min_change_pct=${String(minChangePct)},
        created_at=strftime('%Y-%m-%dT%H:%M:%f000Z'),revision=item.value->>1,last_notified_at=NULL,
        last_status=NULL,last_status_at=NULL,lease=NULL,lease_until=NULL
        FROM json_each(${targets}) item WHERE chat_id=${chatId} AND provider=${provider} AND target_id=item.value->>0
          AND (credential_hash<>${credentialHash} OR CAST(min_change_pct AS REAL)<>${minChangePct})`,
    st`INSERT INTO notification_channels(chat_id,provider,credentials,credential_hash,target_id,min_change_pct,revision,cooldown_minutes)
        SELECT ${chatId},${provider},${credentials},${credentialHash},value->>0,${String(minChangePct)},value->>1,2
        FROM json_each(${targets}) WHERE true ON CONFLICT(chat_id,provider,target_id) DO NOTHING
        RETURNING CAST(id AS TEXT) AS id,target_id,1 AS inserted`,
  ]);
  saved = inserted.results;
  for (const row of saved) if (row.inserted) conversion(request,"subscribe_success",String(row.id),undefined,row.target_id);
  return overview(request, chatId);
}

async function testChannel(chatId: string, id: string) {
  // Reserve a per-account test slot independently of configuration or delivery attempts.
  const sqlite = requireD1();
  let row;
  const [destination,reserved] = await sqlite.batch([
    st`SELECT provider,credentials FROM notification_channels WHERE chat_id=${chatId} AND id=CAST(${id} AS INTEGER)`,
    st`UPDATE notification_accounts SET next_test_at=strftime('%Y-%m-%dT%H:%M:%f000Z','now','+1 minute')
        WHERE chat_id=${chatId} AND next_test_at<=strftime('%Y-%m-%dT%H:%M:%f000Z') AND EXISTS (SELECT 1 FROM notification_channels
          WHERE chat_id=${chatId} AND id=CAST(${id} AS INTEGER)) RETURNING chat_id`,
  ]);
  const channel = destination.results[0];
  row = channel && { provider:channel.provider,credentials:channel.credentials,allowed:Boolean(reserved.results.length) };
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
  if (session ? input?.device === true : input?.device !== true) return json({ error: "login_required" }, 401);
  try {
    if (input?.action === "save" && (chatId || input.id == null)) return await saveChannel(request, chatId, input);
    if (!chatId) return json({ error: "login_required" }, 401);
    if (!input || !["test", "remove"].includes(String(input.action)) || typeof input.id !== "string" ||
        !/^[1-9]\d{0,18}$/.test(input.id) || BigInt(input.id) > 9223372036854775807n) return json({ error: "invalid_input" }, 400);
    if (input.action === "test") return await testChannel(chatId, input.id);
    const sqlite = requireD1();
    await sqlite.query(st`DELETE FROM notification_channels WHERE chat_id=${chatId} AND provider=(
      SELECT provider FROM notification_channels WHERE chat_id=${chatId} AND id=CAST(${input.id} AS INTEGER))`);
    return await overview(request, chatId);
  } catch (error) {
    logFailure("notification_write_failed", "/api/notifications", error);
    return json({ error: "service_unavailable" }, 503);
  }
}
