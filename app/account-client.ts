const backupKey = "position-watch.follow-recovery";

export function backup(value?: string) {
  try {
    if (value) localStorage.setItem(backupKey, value);
    return localStorage.getItem(backupKey);
  } catch { return null; }
}

export function clearBackup(value: string | null) {
  try { if (value && localStorage.getItem(backupKey) === value) localStorage.removeItem(backupKey); } catch { /* Storage can be disabled. */ }
}

export async function postAccount(action: "bind" | "bind-status" | "upgrade" | "logout", signal?: AbortSignal, confirmationCode?: string) {
  const timeout = AbortSignal.timeout(10000);
  const response = await fetch("/api/follow-account", { method: "POST", cache: "no-store",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, confirmationCode, ...((action === "bind" || action === "upgrade") && { backupToken: backup() }) }) });
  if (!response.ok) throw Error("account_unavailable");
  return response.json();
}
