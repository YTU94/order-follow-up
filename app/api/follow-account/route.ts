import { activeFollowAccount, createFollowAccount, finishFollowBinding, followAccountId, followBackupToken, followBindingPending,
  followBindingSeconds, followBotUsername, followSessionCookie, publicFollowAccount,
  restoreFollowAccount, startFollowBinding } from "../../../lib/follows/identity.ts";
import { notificationKey } from "../../../lib/notifications/credentials.ts";
import { notificationJson as json, readNotificationInput, sameOrigin } from "../../../lib/notifications/http.ts";
import { databaseAvailable } from "../../../lib/db.ts";

type Account = Awaited<ReturnType<typeof createFollowAccount>>;

function signedIn(request: Request, account: Account, fields: Record<string, unknown> = {}, extraCookies: string[] = []) {
  return json({ ...publicFollowAccount(account), ...fields, backupToken: followBackupToken(account.id) }, 200,
    [followSessionCookie(request, account.id), ...extraCookies]);
}

export async function GET(request: Request) {
  try {
    const account = await activeFollowAccount(followAccountId(request));
    return json({ ...publicFollowAccount(account), ...(followBindingPending(request) ? { bindingPending: true } : {}) }, 200,
      account ? [followSessionCookie(request, account.id)] : []);
  } catch {
    return json({ error: "service_unavailable" }, 503);
  }
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return json({ error: "invalid_origin" }, 403);
  const input = await readNotificationInput(request);
  const action = input?.action;
  if (action !== "init" && action !== "restore" && action !== "bind" && action !== "bind-status") {
    return json({ error: "invalid_input" }, 400);
  }
  if (!notificationKey() || !databaseAvailable()) return json({ error: "service_unavailable" }, 503);
  try {
    if (action === "bind-status") {
      const result = await finishFollowBinding(request);
      return result.status === "bound" ? signedIn(request, result.account, { status: result.status }, [result.clearCookie]) : json(result);
    }
    const existing = await activeFollowAccount(followAccountId(request));
    if (action === "restore") {
      const account = existing ?? await restoreFollowAccount(input?.backupToken);
      return account ? signedIn(request, account) : json({ error: "invalid_backup" }, 401);
    }
    if (action === "init") return signedIn(request, existing ?? await createFollowAccount());
    const bot = followBotUsername();
    if (!bot) return json({ error: "service_unavailable" }, 503);
    const account = existing ?? await createFollowAccount();
    const started = await startFollowBinding(request, account, bot);
    return started ? signedIn(request, account, { url: started.url, expiresIn: followBindingSeconds,
      confirmationCode: started.confirmationCode }, [started.cookie]) :
      json({ error: "account_changed" }, 409);
  } catch {
    console.warn("Follow account access unavailable");
    return json({ error: "service_unavailable" }, 503);
  }
}
