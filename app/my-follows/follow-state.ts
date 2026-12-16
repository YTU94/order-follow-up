"use client";
import { restoreMarketData } from "../../lib/market-storage";
import { usageHeaders } from "../../lib/analytics/client";

import { useEffect, useRef, useState } from "react";
import type { FollowCount, FollowOverview, SimulatedFollow } from "../../lib/follows/types";

const followsEndpoint = "/api/simulated-follows";
const accountEndpoint = "/api/follow-account";
const backupKey = "position-watch.follow-recovery";
const pairingKey = "position-watch.follow-pairing";
const empty: FollowOverview = { signedIn: false, telegramBound: false, telegramActive: false, follows: [] };
type Identity = Pick<FollowOverview, "signedIn" | "telegramBound" | "telegramActive"> & { backupToken?: string };
type Binding = Identity & { url: string; expiresIn: number; confirmationCode: string };
type BindingStatus = Identity & { status: "pending" | "expired" | "bound" };

export function followKey(value: Pick<FollowCount, "traderId" | "symbol" | "side">) {
  return `${value.traderId}/${value.symbol}/${value.side}`;
}

function backup(value?: string) {
  try {
    if (value) localStorage.setItem(backupKey, value);
    return localStorage.getItem(backupKey);
  } catch { return null; }
}

function clearBackup(value: string) {
  try { if (localStorage.getItem(backupKey) === value) localStorage.removeItem(backupKey); } catch { /* Storage can be disabled. */ }
}

function pairingDeadline(value?: number) {
  try {
    if (value) sessionStorage.setItem(pairingKey, String(value));
    if (value === 0) sessionStorage.removeItem(pairingKey);
    return Number(sessionStorage.getItem(pairingKey));
  } catch { return 0; }
}

async function request<T>(url: string, body?: object) {
  const response = await fetch(url, {
    method: body ? "POST" : "GET", cache: "no-store", signal: AbortSignal.timeout(10_000),
    ...(body ? { headers: { ...usageHeaders(), "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const result = restoreMarketData(await response.json());
  if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "service_unavailable");
  return result as T;
}

export function followError(error: unknown) {
  const code = error instanceof Error ? error.message : "";
  return ({
    invalid_input: "请检查跟单金额或仓位。",
    target_unavailable: "此仓位暂不可跟单，请刷新后重试。",
    follow_limit: "模拟跟单记录已达上限。",
    follow_not_found: "未找到这笔跟单，请重新打开面板。",
    account_changed: "账户状态已变化，请刷新后重试。",
  } as Record<string, string>)[code] ?? "暂时无法读取或保存跟单，请重试。";
}

export function useSimulatedFollows(enabled: boolean, sessionHint: boolean, bindingHint: boolean) {
  const [data, setData] = useState(empty);
  const [counts, setCounts] = useState<Map<string, number> | null>(null);
  const [binding, setBinding] = useState<Binding | null>(null);
  const [deadline, setDeadline] = useState(0);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);
  const account = useRef(empty);
  const pendingRead = useRef<Promise<FollowOverview> | null>(null);
  const pendingAccount = useRef<Promise<void> | null>(null);
  const checking = useRef(false);
  const loaded = useRef(false);

  function apply(next: FollowOverview) {
    account.current = next;
    setData(next);
  }

  function refresh() {
    if (pendingRead.current) return pendingRead.current;
    const read = (async () => {
      let next = await request<FollowOverview>(followsEndpoint);
      const token = next.signedIn ? null : backup();
      if (token) {
        try {
          const restored = await request<Identity>(accountEndpoint, { action: "restore", backupToken: token });
          backup(restored.backupToken);
          next = await request<FollowOverview>(followsEndpoint);
        } catch (error) {
          if (!(error instanceof Error) || error.message !== "invalid_backup") throw error;
          clearBackup(token);
        }
      }
      loaded.current = true;
      apply(next);
      return next;
    })();
    pendingRead.current = read;
    void read.finally(() => { if (pendingRead.current === read) pendingRead.current = null; }).catch(() => {});
    return read;
  }

  function ensure() {
    if (pendingAccount.current) return pendingAccount.current;
    const signingIn = (async () => {
      if (!account.current.signedIn && (pendingRead.current || sessionHint || backup()) && !loaded.current) await refresh();
      if (account.current.signedIn) return;
      const identity = await request<Identity>(accountEndpoint, { action: "init" });
      backup(identity.backupToken);
      apply({ ...account.current, signedIn: identity.signedIn, telegramBound: identity.telegramBound, telegramActive: identity.telegramActive });
    })();
    pendingAccount.current = signingIn;
    void signingIn.finally(() => { if (pendingAccount.current === signingIn) pendingAccount.current = null; }).catch(() => {});
    return signingIn;
  }

  function endBinding(message: string) {
    pairingDeadline(0);
    setDeadline(0);
    setBinding(null);
    setStatus(message);
  }

  async function checkBinding() {
    if (checking.current) return;
    checking.current = true;
    try {
      const result = await request<BindingStatus>(accountEndpoint, { action: "bind-status" });
      if (result.status === "expired") endBinding("绑定链接已过期，请重新打开 Telegram。");
      if (result.status === "bound") {
        await pendingRead.current?.catch(() => {});
        backup(result.backupToken);
        endBinding("Telegram 已绑定，跟单记录已同步。");
        try { await refresh(); } catch (error) { setStatus(followError(error)); }
      }
      return result.status;
    } catch (error) {
      if (error instanceof Error && error.message === "account_changed") endBinding(followError(error));
    } finally {
      checking.current = false;
    }
  }

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const boot = async () => {
      const expires = pairingDeadline();
      if (bindingHint) {
        const state = await checkBinding();
        if (active && state === "pending") setDeadline(expires > Date.now() ? expires : Date.now() + 300_000);
        if (state === "bound") return;
      }
      if (!active || (!sessionHint && !backup())) return;
      setLoading(true);
      try { await refresh(); }
      catch (error) { if (active) setStatus(followError(error)); }
      finally { if (active) setLoading(false); }
    };
    void boot();
    return () => { active = false; };
  }, [enabled, sessionHint, bindingHint]);

  useEffect(() => {
    if (!enabled || !deadline) return;
    let timer: number | undefined;
    let active = true;
    let delay = 4000;
    const loop = () => {
      if (!active || document.hidden) return;
      if (Date.now() >= deadline) {
        void checkBinding().then(state => { if (!state || state === "pending") endBinding("绑定链接已过期，请重新打开 Telegram。"); });
        return;
      }
      timer = window.setTimeout(async () => {
        const state = await checkBinding();
        if (state === "bound" || state === "expired") return;
        delay = Math.min(delay * 2, 30_000);
        loop();
      }, Math.min(delay, deadline - Date.now()));
    };
    const onVisibility = () => {
      window.clearTimeout(timer);
      if (!document.hidden) {
        void checkBinding().then(state => { if (state !== "bound" && state !== "expired") loop(); });
      }
    };
    loop();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, deadline]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    fetch(`${followsEndpoint}/counts`, { signal: controller.signal }).then(async response => {
      if (response.ok) {
        const { counts } = await response.json() as { counts: FollowCount[] };
        setCounts(new Map(counts.map(entry => [followKey(entry), entry.count])));
      }
    }).catch(() => {});
    return () => controller.abort();
  }, [enabled]);

  async function beginBinding() {
    setStatus("");
    await pendingAccount.current;
    if ((sessionHint || backup()) && !loaded.current) await refresh();
    const next = await request<Binding>(accountEndpoint, { action: "bind" });
    backup(next.backupToken);
    const expires = Date.now() + next.expiresIn * 1000;
    pairingDeadline(expires);
    setBinding(next);
    setDeadline(expires);
  }

  async function mutate(body: object, key: string | undefined) {
    const previous = account.current;
    const next = await request<FollowOverview>(followsEndpoint, body);
    apply(next);
    if (!key) return;
    const exists = (value: FollowOverview) => value.follows.some(row => row.status === "OPEN" && followKey(row) === key);
    const delta = Number(exists(next)) - Number(exists(previous));
    if (!delta) return;
    setCounts(value => {
      if (!value) return value;
      const updated = new Map(value);
      updated.set(key, Math.max(0, (updated.get(key) ?? Number(exists(previous))) + delta));
      return updated;
    });
  }

  async function create(traderId: string, positionRef: string, virtualMargin: number, notifyOnExit: boolean) {
    await ensure();
    const [symbol, side] = positionRef.split(":");
    await mutate({ action: "create", traderId, positionRef, virtualMargin, notifyOnExit }, `${traderId}/${symbol}/${side}`);
  }

  async function close(id: string) {
    const row = account.current.follows.find(row => row.id === id);
    await mutate({ action: "close", id }, row && followKey(row));
  }

  async function more() {
    const previous = account.current;
    if (!previous.nextCursor) return;
    const next = await request<FollowOverview>(`${followsEndpoint}?before=${encodeURIComponent(previous.nextCursor)}`);
    if (account.current !== previous) return;
    const rows = new Map<string, SimulatedFollow>(previous.follows.map(row => [row.id, row]));
    for (const row of next.follows) rows.set(row.id, row);
    apply({ ...next, follows: [...rows.values()] });
  }

  return { data, counts, binding, bindingPending: Boolean(deadline), status, loading, ensure, create, close, more, beginBinding, checkBinding, refresh };
}

export type SimulatedFollowWorkspace = ReturnType<typeof useSimulatedFollows>;
