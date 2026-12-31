import { anonymousAccount, telegramProfile, type AccountView } from "../../../lib/account.ts";
import { statement as st } from "../../../lib/d1.ts";
import { sessionOwner } from "../../../lib/follows/identity.ts";
import { notificationJson as json } from "../../../lib/notifications/http.ts";
import { allTradersTarget } from "../../../lib/telegram/targets.ts";

export async function GET(request: Request) {
  try {
    const { source, legacy, device, select } = sessionOwner(request);
    if (!source && !legacy && !device) return json(anonymousAccount);
    const [row] = await select(st`,
      s.notification_mode AS mode, EXISTS(SELECT 1 FROM notification_accounts WHERE chat_id=chat) AS registered,
      (SELECT count(DISTINCT provider) FROM notification_channels WHERE chat_id=COALESCE(chat,${device})) AS hooks,
      (SELECT count(*) FROM trader_subscriptions WHERE chat_id=chat AND target_id<>${allTradersTarget}) AS topics,
      (SELECT count(*) FROM user_follows WHERE user_id=u.id AND status='OPEN') AS follows,
      EXISTS(SELECT 1 FROM user_follows WHERE user_id=u.id) AS has_records`);
    const view: AccountView = {
      state: row.chat ? "authenticated" : row.hooks || row.has_records ? "guest" : "anonymous",
      user: row.chat ? telegramProfile(row) : null,
      assets: { webhooks: row.hooks, tgMode: row.mode, tgTopics: row.topics, openFollows: row.follows },
    };
    const response = json(view);
    if (row.chat && (legacy || device || !row.registered)) response.headers.set("X-Account-Upgrade", "1");
    return response;
  } catch {
    return json({ error: "service_unavailable" }, 503);
  }
}
