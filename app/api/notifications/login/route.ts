import { cloudCookies, currentSession, followBindingPending, upgradeSession } from "../../../../lib/follows/identity.ts";
import { finishNotificationLogin, notificationLoginCode } from "../../../../lib/notifications/auth.ts";
import { notificationJson as json, readNotificationCookie, readNotificationInput, sameOrigin } from "../../../../lib/notifications/http.ts";
import { POST as account } from "../../follow-account/route.ts";

export async function POST(request: Request) {
  if (!sameOrigin(request)) return json({ error: "invalid_origin" }, 403);
  const input = await readNotificationInput(request);
  if (input?.action !== "start" && input?.action !== "finish") return json({ error: "invalid_input" }, 400);
  // Old clients use the same confirmation flow. Only previously issued hooks_ links can still be redeemed.
  if (input.action === "start" || followBindingPending(request)) {
    const action = input.action === "start" ? "bind" : "bind-status";
    const response = await account(new Request(request, { body: JSON.stringify({ action }) }));
    if (action === "bind-status" && response.ok && (await response.clone().json()).status !== "bound") {
      return json({ error: "login_pending" }, 409);
    }
    return response;
  }
  const code = notificationLoginCode(readNotificationCookie(request, "login"));
  if (!code) return json({ error: "login_expired" }, 400);
  try {
    const chatId = await finishNotificationLogin(code);
    if (!chatId) return json({ error: "login_pending" }, 409);
    const result = await upgradeSession(await currentSession(request), chatId);
    if (!result) return json({ error: "account_changed" }, 409);
    return json({ signedIn: true, merged: result.merged }, 200, cloudCookies(request, result.account.id));
  } catch {
    console.warn("Notification registration unavailable");
    return json({ error: "service_unavailable" }, 503);
  }
}
