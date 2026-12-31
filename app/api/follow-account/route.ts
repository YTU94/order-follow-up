import { d1 } from "../../../lib/d1.ts";
import { cloudCookies, createFollowAccount, currentSession, finishFollowBinding, followBackupToken, followBindingPending,
  followBindingSeconds, followBotUsername, followSessionCookie, publicFollowAccount,
  restoreFollowAccount, startFollowBinding, upgradeSession } from "../../../lib/follows/identity.ts";
import { notificationKey } from "../../../lib/notifications/credentials.ts";
import { logoutCookies, notificationJson as json, readNotificationInput, sameOrigin } from "../../../lib/notifications/http.ts";

type Account = Awaited<ReturnType<typeof createFollowAccount>>;

function signedIn(request: Request, account: Account) {
  return json({ ...publicFollowAccount(account), ...(!account.chatId && { backupToken: followBackupToken(account.id) }) }, 200,
    [followSessionCookie(request, account.id)]);
}

export async function GET(request: Request) {
  try {
    const { account, legacy, legacyProfile } = await currentSession(request);
    if (legacyProfile) return json({ signedIn: true, ...legacyProfile });
    return json({ ...publicFollowAccount(account), ...(followBindingPending(request) ? { bindingPending: true } : {}) }, 200,
      account && !legacy ? [followSessionCookie(request, account.id)] : []);
  } catch {
    return json({ error: "service_unavailable" }, 503);
  }
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return json({ error: "invalid_origin" }, 403);
  const input = await readNotificationInput(request);
  const action = input?.action;
  if (action === "logout") return json(publicFollowAccount(null), 200, logoutCookies(request));
  if (action !== "upgrade" && action !== "init" && action !== "restore" && action !== "bind" && action !== "bind-status") {
    return json({ error: "invalid_input" }, 400);
  }
  if (!notificationKey() || !d1()) return json({ error: "service_unavailable" }, 503);
  try {
    if (action === "bind-status") {
      const result = await finishFollowBinding(request, input?.confirmationCode);
      if (result.status !== "bound") return json(result);
      return json({ ...publicFollowAccount(result.account), status: result.status, merged: result.merged },
        200, cloudCookies(request, result.account.id));
    }
    const session = await currentSession(request);
    const existing = session.account;
    if (action === "upgrade" || session.legacy || (session.chat && session.device)) {
      if (!session.source && session.legacy && input?.backupToken) {
        session.source = (await restoreFollowAccount(input.backupToken))?.id ?? null;
      }
      const result = await upgradeSession(session);
      if (!result) return json({ error: "login_required" }, 401);
      if (action === "bind") return await bind(request, result.account);
      return json({ ...publicFollowAccount(result.account), merged: result.merged }, 200, cloudCookies(request, result.account.id));
    }
    if (action === "restore") {
      const account = existing ?? await restoreFollowAccount(input?.backupToken);
      return account ? signedIn(request, account) : json({ error: "invalid_backup" }, 401);
    }
    if (action === "init") return signedIn(request, existing ?? await createFollowAccount());
    return await bind(request, existing ?? await restoreFollowAccount(input?.backupToken));
  } catch {
    console.warn("Follow account access unavailable");
    return json({ error: "service_unavailable" }, 503);
  }
}

async function bind(request: Request, existing: Account | null) {
  const bot = followBotUsername();
  if (!bot) return json({ error: "service_unavailable" }, 503);
  const account = existing ?? await createFollowAccount();
  const started = await startFollowBinding(request, account, bot);
  if (!started) return json({ error: "account_changed" }, 409);
  const cookies = account.chatId ? cloudCookies(request, account.id, started.cookie) : [followSessionCookie(request, account.id), started.cookie];
  return json({ ...publicFollowAccount(account), url: started.url, expiresIn: followBindingSeconds,
    confirmationCode: started.confirmationCode }, 200, cookies);
}
