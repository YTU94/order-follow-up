"use client";

import { profiles } from "../lib/catalog";
import { applyFeedPage, mergeChanges, type Packet } from "../lib/feed-page";
import type { ChangesPage } from "../lib/model";
import { acknowledge, advance, boundary, clearMessages, parseVisit, visitChanges, type Boundary, type Visit } from "../lib/return-visit";
import { fetchFeed } from "../lib/use-feed";

type Account = {
  visit: Visit; previous: Boundary; packet?: Packet<ChangesPage>; updated: number; loading?: boolean; failed?: boolean;
};
type Accounts = Readonly<Record<string, Account | undefined>>;
const prefix = "pw.watch.visit.";
const empty: Accounts = {};
// Only browser subscriptions, effects and user actions populate this tab's feed cache.
let accounts = empty;
const listeners = new Set<() => void>();
const requests = new Map<string, AbortController>();

export const serverVisits = () => empty;
export const currentVisits = () => accounts;

function update(key: string, account?: Account) {
  accounts = { ...accounts, [key]: account };
  for (const notify of listeners) notify();
}

function saved(key: string) {
  try { return parseVisit(localStorage.getItem(prefix + key)); } catch { return null; }
}

function persist(key: string, visit: Visit) {
  try {
    const value = JSON.stringify(visit);
    if (localStorage.getItem(prefix + key) !== value) localStorage.setItem(prefix + key, value);
  } catch { /* The in-memory marker still applies to this tab. */ }
}

// Serialize the whole read-modify-write so a poll in another tab cannot undo a click.
async function editVisit(key: string, edit: () => void) {
  try {
    if (navigator.locks) return await navigator.locks.request(prefix + key, edit);
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== "SecurityError") throw error;
  }
  edit();
}

function restore(key: string, visit: Visit) {
  const old = accounts[key];
  update(key, old ? { ...old, visit } : { visit, previous: visit.last, updated: 0 });
}

function onStorage(event: StorageEvent) {
  for (const { key } of profiles) {
    if (event.key !== null && event.key !== prefix + key) continue;
    const visit = saved(key);
    if (visit) restore(key, visit);
    else {
      requests.get(key)?.abort();
      requests.delete(key);
      update(key);
    }
  }
}

export function subscribeVisits(notify: () => void) {
  if (!listeners.size) {
    for (const { key } of profiles) {
      const visit = saved(key);
      if (visit) restore(key, visit);
    }
    window.addEventListener("storage", onStorage);
  }
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (!listeners.size) window.removeEventListener("storage", onStorage);
  };
}

function receive(key: string, incoming: Packet<ChangesPage>, cursor?: string) {
  const old = accounts[key];
  const failed = incoming.refreshFailed || !incoming.snapshot;
  const packet = failed && old?.packet?.snapshot ? { ...old.packet, state: "stale" as const } :
    incoming.paged ? incoming : applyFeedPage(old?.packet, incoming, cursor, mergeChanges);
  let visit = saved(key) ?? old?.visit;
  const previous = old?.previous ?? visit?.last;
  if (!cursor && !document.hidden && !failed && incoming.state === "fresh" && incoming.snapshot) {
    const latest = boundary(incoming.snapshot, visitChanges(incoming.snapshot));
    if (latest.at) {
      visit = visit ? { ...visit, last: advance(visit.last, latest) } : { last: latest, read: latest, since: latest };
      persist(key, visit);
    }
  }
  if (visit) update(key, { visit, previous: previous ?? visit.last, packet, failed,
    updated: cursor ? old?.updated ?? 0 : Date.now() });
}

export function observeOverview(key: string, packet: Packet<ChangesPage>) {
  requests.get(key)?.abort();
  requests.delete(key);
  void editVisit(key, () => receive(key, packet));
}

export async function loadVisit(key: string, cursor?: string) {
  const old = accounts[key];
  if (!old || requests.has(key)) return;
  const controller = new AbortController();
  requests.set(key, controller);
  update(key, { ...old, loading: true });
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const url = "/api/positions?account=" + encodeURIComponent(key);
    const packet = cursor ? await fetchFeed<Packet<ChangesPage>>(url + "&feed=changes&cursor=" + encodeURIComponent(cursor), controller.signal)
      : (await fetchFeed<{ changes: Packet<ChangesPage> }>(url + "&feed=overview", controller.signal)).changes;
    if (!Array.isArray(packet?.snapshot?.changes) || (cursor && packet.refreshFailed)) throw Error("Missing changes");
    await editVisit(key, () => {
      if (requests.get(key) === controller) receive(key, packet, cursor);
    });
  } catch {
    const current = accounts[key];
    if (requests.get(key) === controller && current) update(key, { ...current, loading: false, failed: true, updated: Date.now() });
  } finally {
    clearTimeout(timer);
    if (requests.get(key) === controller) requests.delete(key);
  }
}

export function refreshVisits(active?: string) {
  if (document.hidden) return;
  for (const { key } of profiles) {
    const entry = accounts[key];
    if (entry && key !== active && Date.now() - entry.updated >= 120_000) void loadVisit(key);
  }
}

function updateVisit(key: string, change: (visit: Visit) => Visit) {
  void editVisit(key, () => {
    const entry = accounts[key];
    if (!entry) return;
    const visit = change(saved(key) ?? entry.visit);
    persist(key, visit);
    update(key, { ...entry, visit });
  });
}

export function markVisit(key: string, changes: Parameters<typeof acknowledge>[1], through?: Boundary) {
  if (changes.length) updateVisit(key, visit => acknowledge(visit, changes, through));
}

export function clearVisit(key: string, latest?: Boundary) {
  updateVisit(key, visit => clearMessages(visit, latest));
}
