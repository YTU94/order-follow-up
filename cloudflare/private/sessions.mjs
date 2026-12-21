import { identify } from "../../lib/analytics/server.ts";
import { followAccountId } from "../../lib/follows/identity.ts";
import { notificationDeviceAccount, notificationSessionAccount } from "../../lib/notifications/auth.ts";
import { readNotificationCookie, readPrivateCookie } from "../../lib/notifications/http.ts";

// Only the original host can verify a pre-rotation signature. Choose before any write or cookie renewal.
export function needsLegacySession(request, path) {
  if (path === "/api/follow-account" || path === "/api/simulated-follows") {
    if (readPrivateCookie(request, "pw_follow_session") && !followAccountId(request)) return true;
  } else if (path === "/api/notifications") {
    const session = readNotificationCookie(request, "session");
    const device = readNotificationCookie(request, "device");
    if (session ? !notificationSessionAccount(session) : device && !notificationDeviceAccount(device)) return true;
  } else if (path !== "/api/analytics") return false;
  return request.method === "POST" && (path === "/api/analytics" || request.headers.has("x-usage-session")) &&
    Boolean(readPrivateCookie(request, "pw_usage")) && !identify(request);
}
