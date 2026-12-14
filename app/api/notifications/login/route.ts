import { finishNotificationLogin, loginLifetimeSeconds, notificationLoginCode, notificationSession,
  sessionLifetimeSeconds, startNotificationLogin } from "../../../../lib/notifications/auth.ts";
import { notificationCookie, notificationJson as json, readNotificationCookie, readNotificationInput, sameOrigin } from "../../../../lib/notifications/http.ts";

export async function POST(request: Request) {
  if (!sameOrigin(request)) return json({ error: "invalid_origin" }, 403);
  const input = await readNotificationInput(request);
  if (input?.action === "start") {
    const login = startNotificationLogin();
    return login ? json({ url: login.url }, 200, [notificationCookie(request, "login", login.cookie, loginLifetimeSeconds)]) :
      json({ error: "service_unavailable" }, 503);
  }
  if (input?.action !== "finish") return json({ error: "invalid_input" }, 400);
  const code = notificationLoginCode(readNotificationCookie(request, "login"));
  if (!code) return json({ error: "login_expired" }, 400);
  try {
    const chatId = await finishNotificationLogin(code);
    if (!chatId) return json({ error: "login_pending" }, 409);
    return json({ signedIn: true }, 200, [
      notificationCookie(request, "session", notificationSession(chatId), sessionLifetimeSeconds),
      notificationCookie(request, "login", "", 0),
    ]);
  } catch {
    console.warn("Notification registration unavailable");
    return json({ error: "service_unavailable" }, 503);
  }
}
