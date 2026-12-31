"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { anonymousAccount, type AccountView } from "../lib/account";
import { useLanguage } from "./language";
import { TelegramLoginDialog } from "./telegram-login-dialog";
import { backup, clearBackup, postAccount } from "./account-client";

type AccountContextValue = {
  account: AccountView; failed: boolean; sessionVersion: number;
  refreshAccount: () => Promise<void>; login: () => void; logout: () => Promise<void>;
};
const AccountContext = createContext<AccountContextValue | null>(null);

export function useAccount() {
  return useContext(AccountContext)!;
}

export function useAccountName() {
  const { account: { user, state } } = useAccount();
  const { t } = useLanguage();
  if (user) return user.username || user.firstName ? user.displayName : t("Telegram 用户");
  return state === "guest" ? t("游客 · 未同步") : t("未登录");
}

export function AccountProvider({ children }: { children: ReactNode }) {
  const admin = usePathname() === "/admin";
  const [account, setAccount] = useState(anonymousAccount);
  const [failed, setFailed] = useState(false);
  const [sessionVersion, setSessionVersion] = useState(0);
  const [loginOpen, setLoginOpen] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);

  const refreshAccount = useCallback(async () => {
    if (admin) return;
    pending.current?.abort();
    if (document.hidden) {
      document.addEventListener("visibilitychange", refreshAccount, { once: true });
      return;
    }
    const controller = pending.current = new AbortController();
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
      const read = () => fetch("/api/me", { cache: "no-store", signal });
      let response = await read();
      if (response.ok && response.headers.has("X-Account-Upgrade")) {
        await postAccount("upgrade", signal);
        clearBackup(backup());
        setSessionVersion(v => v + 1);
        response = await read();
      }
      if (!response.ok) throw Error();
      const view: AccountView = await response.json();
      if (controller.signal.aborted) return;
      setAccount(view);
      setFailed(false);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    }
  }, [admin]);

  const resetSession = useCallback(() => {
    setAccount(anonymousAccount);
    setSessionVersion(v => v + 1);
    return refreshAccount();
  }, [refreshAccount]);

  useEffect(() => {
    if (admin) {
      setLoginOpen(false);
      return;
    }
    void refreshAccount();
    if ("BroadcastChannel" in window) {
      channel.current = new BroadcastChannel("pw.account");
      channel.current.onmessage = () => { setLoginOpen(false); void resetSession(); };
    }
    return () => {
      document.removeEventListener("visibilitychange", refreshAccount);
      channel.current?.close();
      pending.current?.abort();
    };
  }, [admin, refreshAccount, resetSession]);

  const sessionChanged = useCallback(async () => {
    clearBackup(backup());
    channel.current?.postMessage("changed");
    await resetSession();
  }, [resetSession]);

  async function logout() {
    await postAccount("logout");
    await sessionChanged();
  }

  return <AccountContext.Provider value={{ account, failed, sessionVersion, refreshAccount, login: () => setLoginOpen(true), logout }}>
    {children}
    {loginOpen && !admin && <TelegramLoginDialog onSuccess={sessionChanged} onClose={() => setLoginOpen(false)} />}
  </AccountContext.Provider>;
}
