"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { anonymousAccount, type AccountView } from "../lib/account";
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
      const response = await fetch("/api/me", { cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) });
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
