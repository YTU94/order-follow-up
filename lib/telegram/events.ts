import { number, percentagePoints } from "../numbers.ts";
import { assetOf, type Holding, type Snapshot } from "../model.ts";
import { compareHoldings } from "../position-changes.ts";
import { traderSlug, topicPath } from "../topics.ts";
import { profiles, type Profile } from "../catalog.ts";
import { followInstrument } from "../position-follow.ts";
import { myFollowsPath } from "../site.ts";
import { appLink, targetById } from "./targets.ts";

export type PositionEvent = {
  targetId: string; targetName: string; action: "开仓" | "加仓" | "减仓" | "平仓";
  symbol: string; changePct: number; summary: string; detailUrl: string; at?: string; eventId?: string;
  traderId?: string; side?: Holding["side"];
};
export type Alert = PositionEvent & { at: string; eventKey: string };
export const actions = { open: "开仓", add: "加仓", reduce: "减仓", close: "平仓" } as const;

export function prepareEvent(event: PositionEvent): Alert {
  const target = targetById(event.targetId);
  if (!target || !Object.values(actions).includes(event.action) || !Number.isFinite(event.changePct) ||
    !event.symbol || !event.targetName || event.summary.length > 800) throw new Error("Invalid Telegram event");
  appLink(event.detailUrl);
  const at = new Date(event.at ?? Date.now()).toISOString();
  return { ...event, at, eventKey: event.eventId ?? [event.targetId,event.symbol,event.action,at].join(":") };
}

export function quantities(snapshot: Snapshot): Holding[] | null {
  if (snapshot.nextCursor || (snapshot.source === "OKX 公开接口" && snapshot.positions.length >= 100)) return null;
  const rows = new Map<string,Holding>(), ids = new Set<string>();
  for (const row of snapshot.positions) {
    if (!row.side || !row.unit || row.quantity === null || !Number.isFinite(row.quantity) || row.quantity <= 0 || ids.has(row.id)) return null;
    ids.add(row.id);
    const key = row.instrument + ":" + row.side, prev = rows.get(key);
    if (prev && prev.unit !== row.unit) return null;
    rows.set(key, { instrument: row.instrument, side: row.side, unit: row.unit, quantity: (prev?.quantity ?? 0) + row.quantity });
  }
  return [...rows.values()];
}

export type Observation = { at: string; source: string; holdings: Holding[] };
export function observationEvents(profile: Profile, previous: Observation | undefined, next: Observation): Alert[] {
  const at = Date.parse(next.at), before = previous && Date.parse(previous.at);
  if (!previous || !before || previous.source !== next.source || at <= before || at - before > 30 * 60000) return [];
  const changes = compareHoldings({ id: previous.at, at: before, holdings: previous.holdings }, { id: next.at, at, holdings: next.holdings });
  return changes.flatMap(change => {
    const pct = change.before === 0 ? 100 : 100 * (change.after - change.before) / change.before;
    const trader = targetById(traderSlug(profile))!, asset = targetById(assetOf(change.instrument).toLowerCase());
    return [trader, ...(asset?.kind === "watch" ? [asset] : [])].map(target => prepareEvent({
      targetId: target.slug, targetName: target.name, action: actions[change.kind], symbol: change.instrument, changePct: pct,
      summary: `${profile.name} · ${profile.platform} · ${change.side === "long" ? "多仓" : "空仓"} · ${number.format(change.before)} → ${number.format(change.after)} ${change.unit}`,
      detailUrl: topicPath(target), at: next.at, eventId: profile.key + ":" + change.id,
      traderId: profile.key, side: change.side,
    }));
  });
}

export function followExitEvents(events: Alert[]): Alert[] {
  return events.flatMap(event => {
    if (event.action !== "平仓" && !(event.action === "减仓" && event.changePct <= -50)) return [];
    if (event.side !== "long" && event.side !== "short") return [];
    const profile = profiles.find(item => item.key === event.traderId);
    if (!profile || event.targetId !== traderSlug(profile)) return [];
    const symbol = followInstrument(profile.platform, event.symbol);
    return symbol ? [{ ...event, symbol }] : [];
  });
}

const escapeHtml = (value: string) => value.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
export function messageFor(event: Alert, followExit = false) {
  const pct = percentagePoints.format(event.changePct);
  const time = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "medium", hour12: false }).format(new Date(event.at));
  const title = `${followExit ? "逃顶提醒 · " : ""}${event.action} · ${escapeHtml(event.symbol)}`;
  const context = followExit ? "\n公开仓位异动已触发提醒。请查看你的模拟跟单。" : "";
  const button = followExit ? { text: "查看我的跟单", url: appLink(myFollowsPath) } : { text: "查看完整持仓与图表", url: appLink(event.detailUrl) };
  return { parse_mode: "HTML", text: `<b>${title}</b>\n${escapeHtml(event.targetName)} · 仓位数量变动 ${escapeHtml(pct)}%\n${escapeHtml(event.summary)}\n${time}（北京时间）${context}`,
    reply_markup: { inline_keyboard: [[button]] } };
}
