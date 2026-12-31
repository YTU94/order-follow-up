import { anonymousAccount, telegramProfile, type AccountView } from "../../../lib/account.ts";
import { requireD1, statement as st } from "../../../lib/d1.ts";
import { followAccountId } from "../../../lib/follows/identity.ts";
import { notificationDeviceAccount, notificationSessionAccount } from "../../../lib/notifications/auth.ts";
import { notificationJson as json, readNotificationCookie } from "../../../lib/notifications/http.ts";
import { allTradersTarget } from "../../../lib/telegram/targets.ts";

export async function GET(request: Request) {
  const follow = followAccountId(request);
  const session = notificationSessionAccount(readNotificationCookie(request, "session"));
  const device = notificationDeviceAccount(readNotificationCookie(request, "device"));
  if (!follow && !session && !device) return json(anonymousAccount);
  try {
    // A legacy notification session wins over an unrelated browser account. Never mix two Telegram users.
    const [row] = await requireD1().query(st`WITH owner AS (
      SELECT COALESCE(${session},(SELECT tg_chat_id FROM users WHERE id=${follow} AND merged_into IS NULL)) AS chat
    )
    SELECT chat IS NOT NULL AS authenticated, CASE WHEN u.id IS NULL THEN s.username ELSE u.tg_username END AS tg_username,
      u.tg_first_name,u.last_login_at,COALESCE(u.is_tg_active,1) AND COALESCE(s.is_active,1) AS is_tg_active,
      s.notification_mode AS mode,
      (SELECT count(DISTINCT provider) FROM notification_channels WHERE chat_id=COALESCE(chat,${device})) AS hooks,
      (SELECT count(*) FROM trader_subscriptions WHERE chat_id=chat AND target_id<>${allTradersTarget}) AS topics,
      (SELECT count(*) FROM user_follows WHERE user_id=u.id AND status='OPEN') AS follows,
      EXISTS(SELECT 1 FROM user_follows WHERE user_id=u.id) AS has_records
    FROM owner LEFT JOIN users u ON u.merged_into IS NULL AND
      (u.tg_chat_id=chat OR (chat IS NULL AND u.id=${follow}))
      LEFT JOIN telegram_subscribers s ON s.chat_id=chat`);
    const view: AccountView = {
      state: row.authenticated ? "authenticated" : row.hooks || row.has_records ? "guest" : "anonymous",
      user: row.authenticated ? telegramProfile(row) : null,
      assets: { webhooks: row.hooks, tgMode: row.mode, tgTopics: row.topics, openFollows: row.follows },
    };
    return json(view);
  } catch {
    return json({ error: "service_unavailable" }, 503);
  }
}
