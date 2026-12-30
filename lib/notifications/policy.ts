import type { Alert } from "../telegram/events.ts";
import { fullNumber } from "../numbers.ts";

export type NotificationOptions = { notifyLifecycle?: boolean | null; notifyPositionChange?: boolean | null };
export function notificationOptions(settings: NotificationOptions) {
  return { notifyLifecycle: settings.notifyLifecycle !== false, notifyPositionChange: settings.notifyPositionChange !== false };
}

export function cooldownSeconds(value = process.env.NOTIFICATION_COOLDOWN_SECONDS) {
  const seconds = Number(value?.trim() || 120);
  return Number.isSafeInteger(seconds) && seconds >= 0 && seconds <= 86400 ? seconds : 120;
}

export type Anchors = Record<string, { lastNotifiedQty: number; at?: number; openedAt?: number | null; unit: string; pending?: string }>;
export const positionKey = (event: Alert) => JSON.stringify([event.traderId, event.symbol, event.side]);
export const lifecycle = (event: Alert) => event.action === "开仓" || event.action === "平仓" || event.action === "反手";

// Seed from the preceding observation. Only an accepted send advances the notification anchor.
export function assess(event: Alert, anchors: Anchors, threshold: number, cooldownMs: number, options: NotificationOptions = {},
  now = Date.parse(event.at)): { alert?: Alert; due?: number } {
  const key = positionKey(event), p = event.position;
  const { notifyLifecycle, notifyPositionChange } = notificationOptions(options);
  if (lifecycle(event)) {
    if (event.action === "反手") delete anchors[positionKey({ ...event, side: event.side === "long" ? "short" : "long" })];
    delete anchors[key];
    if (p?.after) anchors[key] = { lastNotifiedQty: p.after, openedAt: p.snapshot?.openedAt, unit: p.unit };
    return notifyLifecycle ? { alert: event } : {};
  }
  if (!notifyPositionChange) return {};
  if (!p || !(p.before > 0)) return Math.abs(event.changePct) >= threshold ? { alert: event } : {};
  const openedAt = p.snapshot?.openedAt;
  if (anchors[key]?.unit !== p.unit || (openedAt && anchors[key].openedAt && anchors[key].openedAt !== openedAt)) {
    anchors[key] = { lastNotifiedQty: p.before, openedAt, unit: p.unit };
  }
  const { lastNotifiedQty: before, at } = anchors[key];
  const changePct = (p.after - before) / before * 100;
  const magnitude = Math.abs(changePct);
  if (!magnitude || magnitude + 1e-10 < threshold) return {};
  const due = (at ?? 0) + cooldownMs;
  const cooling = at !== undefined && now < due;
  if (cooling && magnitude + 1e-10 < Math.max(threshold * 2, 30)) return { due };
  const kind = changePct > 0 ? "add" : "reduce";
  const summary = `${p.accountName} · ${p.platform} · ${event.side === "long" ? "多仓" : "空仓"} · ${fullNumber.format(before)} → ${fullNumber.format(p.after)} ${p.unit}`;
  return { alert: { ...event, kind, action: kind === "add" ? "加仓" : "减仓", changePct, summary,
    position: { ...p, before }, breakCooldown: cooling } };
}

export function notified(anchors: Anchors, event: Alert, at = Date.parse(event.at)) {
  const p = event.position;
  if (p?.after) anchors[positionKey(event)] = { lastNotifiedQty: p.after, openedAt: p.snapshot?.openedAt, unit: p.unit, at };
  else delete anchors[positionKey(event)];
}
