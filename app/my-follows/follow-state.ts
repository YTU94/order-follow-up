"use client";
import { restoreMarketData } from "../../lib/market-storage";
import { backup, clearBackup } from "../account-client";
import { useAccount } from "../account-context";
import { usageHeaders } from "../../lib/analytics/client";

import { useEffect, useRef, useState } from "react";
import type { FollowCount, FollowOverview, SimulatedFollow } from "../../lib/follows/types";

const followsEndpoint = "/api/simulated-follows";
const accountEndpoint = "/api/follow-account";
const empty: FollowOverview = { signedIn: false, telegramBound: false, telegramActive: false, follows: [] };
type Identity = Pick<FollowOverview, "signedIn" | "telegramBound" | "telegramActive"> & { backupToken?: string };
export function followKey(value: Pick<FollowCount, "traderId" | "symbol" | "side">) {
  return `${value.traderId}/${value.symbol}/${value.side}`;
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

export function useSimulatedFollows(sessionHint: boolean) {
  const { refreshAccount, sessionVersion } = useAccount();
  const [data, setData] = useState(empty);
  const [counts, setCounts] = useState<Map<string, number> | null>(null);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);
  const account = useRef(empty);
  const pendingRead = useRef<Promise<FollowOverview> | null>(null);
  const pendingAccount = useRef<Promise<void> | null>(null);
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
          void refreshAccount();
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

  useEffect(() => {
    if (!sessionHint && !sessionVersion && !backup()) return;
    let active = true;
    setLoading(true);
    void refresh().catch(error => { if (active) setStatus(followError(error)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [sessionHint, sessionVersion]);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${followsEndpoint}/counts`, { signal: controller.signal }).then(async response => {
      if (response.ok) {
        const { counts } = await response.json() as { counts: FollowCount[] };
        setCounts(new Map(counts.map(entry => [followKey(entry), entry.count])));
      }
    }).catch(() => {});
    return () => controller.abort();
  }, []);

  async function mutate(body: object, key: string | undefined) {
    const previous = account.current;
    const next = await request<FollowOverview>(followsEndpoint, body);
    apply(next);
    void refreshAccount();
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

  return { data, counts, status, loading, ensure, create, close, more, refresh };
}

export type SimulatedFollowWorkspace = ReturnType<typeof useSimulatedFollows>;
