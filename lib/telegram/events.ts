import { fullMoney as money, fullNumber as number, percent, percentagePoints, valueText } from "../numbers.ts";
import { assetOf, binanceReplaySource, type Holding, type Position, type PositionChange, type Snapshot } from "../model.ts";
import { compareHoldings } from "../position-changes.ts";
import { traderSlug } from "../topics.ts";
import { profiles, type Profile } from "../catalog.ts";
import { followInstrument } from "../position-follow.ts";
import { myFollowsPath, traderHref } from "../site.ts";
import { allTradersTarget, appLink, targetById } from "./targets.ts";

type PositionMetrics = Pick<Position, "currency" | "leverage" | "entry" | "price" | "margin" | "marginEstimated" | "pnl" | "roi" | "openedAt" | "openingSource">;
type ObservedHolding = Holding & { metrics?: PositionMetrics };
type PositionDetails = Pick<PositionChange, "before" | "after" | "unit"> & {
  accountName: string;
  platform: Profile["platform"];
  snapshot?: PositionMetrics & { at: string };
};

export type PositionEvent = {
  targetId: string; targetName: string; action: "开仓" | "加仓" | "减仓" | "平仓";
  symbol: string; changePct: number; summary: string; detailUrl: string; at?: string; eventId?: string;
  traderId?: string; side?: Holding["side"]; position?: PositionDetails;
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

const holdingKey = ({ instrument, side }: Pick<Holding, "instrument" | "side">) => `${instrument}:${side}`;

export function quantities(snapshot: Snapshot): ObservedHolding[] | null {
  if (snapshot.source === binanceReplaySource || snapshot.nextCursor || (snapshot.source === "OKX 公开接口" && snapshot.positions.length >= 100)) return null;
  return aggregateHoldings(snapshot.positions);
}

export function aggregateHoldings(positions: Position[]) {
  const rows = new Map<string, ObservedHolding>(), ids = new Set<string>();
  for (const row of positions) {
    const { id, instrument, side, unit, quantity } = row;
    if (!side || !unit || quantity === null || !Number.isFinite(quantity) || quantity <= 0 || ids.has(id)) return null;
    ids.add(id);
    const holding = { instrument, side, unit, quantity };
    const key = holdingKey(holding), previous = rows.get(key);
    if (previous) {
      if (previous.unit !== unit) return null;
      // The total size spans multiple positions, so individual prices and P&L do not describe it.
      rows.set(key, { ...holding, quantity: previous.quantity + quantity });
    } else {
      const { currency, leverage, entry, price, margin, pnl, roi, openedAt, openingSource } = row;
      rows.set(key, { ...holding, metrics: { currency, leverage, entry, price, margin, pnl, roi, openedAt, openingSource,
        ...(row.marginEstimated && { marginEstimated: true }) } });
    }
  }
  return [...rows.values()];
}

export type Observation = { at: string; source: string; holdings: ObservedHolding[] };
export function observationEvents(profile: Profile, previous: Observation | undefined, next: Observation): Alert[] {
  const at = Date.parse(next.at), before = previous && Date.parse(previous.at);
  if (!previous || !before || previous.source !== next.source || at <= before || at - before > 30 * 60000) return [];
  const changes = compareHoldings({ id: previous.at, at: before, holdings: previous.holdings }, { id: next.at, at, holdings: next.holdings });
  if (!changes.length) return [];
  const oldHoldings = new Map(previous.holdings.map(row => [holdingKey(row), row]));
  const newHoldings = new Map(next.holdings.map(row => [holdingKey(row), row]));
  return changes.flatMap(change => {
    const pct = change.before === 0 ? 100 : 100 * (change.after - change.before) / change.before;
    const trader = targetById(traderSlug(profile))!, asset = targetById(assetOf(change.instrument).toLowerCase());
    const closed = change.kind === "close";
    const metrics = (closed ? oldHoldings : newHoldings).get(holdingKey(change))?.metrics;
    const position: PositionDetails = {
      accountName: profile.name, platform: profile.platform, before: change.before, after: change.after, unit: change.unit,
      snapshot: metrics && { ...metrics, at: closed ? previous.at : next.at },
    };
    return [trader, ...(asset?.kind === "watch" ? [asset] : [])].map(target => prepareEvent({
      targetId: target.slug, targetName: target.name, action: actions[change.kind], symbol: change.instrument, changePct: pct,
      summary: `${profile.name} · ${profile.platform} · ${change.side === "long" ? "多仓" : "空仓"} · ${number.format(change.before)} → ${number.format(change.after)} ${change.unit}`,
      detailUrl: traderHref(profile.key), at: next.at, eventId: profile.key + ":" + change.id,
      traderId: profile.key, side: change.side, position,
    }));
  });
}

export function telegramEvents(events: Alert[]): Alert[] {
  const allTraders = events.filter(event => targetById(event.targetId)?.kind === "trader")
    .map(event => ({ ...event, targetId: allTradersTarget }));
  return [...events, ...allTraders];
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

export const escapeHtml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const field = (label: string, value: string) => `<b>【${label}】</b>${escapeHtml(value)}`;
const beijingTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "medium", hourCycle: "h23",
});
const actionIcon = { 开仓: "🆕", 加仓: "➕", 减仓: "➖", 平仓: "🚨" };
export const positionDetailsLabel = "查看完整持仓与图表";

function positionFields(event: Alert, { before, after, unit, snapshot }: PositionDetails, pct: string) {
  const { action, side, symbol } = event;
  const perp = symbol.endsWith("-SWAP");
  const leverage = snapshot?.leverage;
  const contract = [symbol, perp && "永续", leverage != null && leverage > 0 && `${number.format(leverage)}x`]
    .filter(Boolean).join(" · ");
  const fields: [string, string][] = [["合约", contract]];
  if (side) fields.push(["方向", side === "long" ? "做多 🟩" : "做空 🟥"]);
  fields.push(["持仓量", `${number.format(before)} → ${number.format(after)} ${unit}（${pct}）`]);
  if (!snapshot) return fields;

  const { currency, entry, price, margin, pnl, roi, openedAt, openingSource } = snapshot;
  const quote = perp ? /^[A-Z0-9]+-([A-Z0-9]+)-SWAP$/.exec(symbol)?.[1] : /(USDT|USDC)(?:_\d{6})?$/.exec(symbol)?.[1];
  const priceText = (value: number) => number.format(value) + (quote ? ` ${quote}` : "");
  const prefix = action === "平仓" ? "平仓前" : "";
  if (entry !== null && entry > 0) fields.push(["开仓均价", priceText(entry)]);
  if (price !== null && price > 0) fields.push([`${prefix}标记价`, priceText(price)]);
  if (margin !== null && currency) fields.push([`${prefix}保证金`, `${money.format(margin)} ${currency}`]);
  if (pnl !== null && currency) {
    const rate = roi === null ? "" : `（${percent.format(roi)}）`;
    fields.push([`${prefix}浮动盈亏`, `${valueText(pnl, money, true)} ${currency}${rate}`]);
  }
  if (openedAt) fields.push(["开仓时间", beijingTime.format(openedAt) + (openingSource === "币安最新交易记录" ? "（推算）" : "")]);
  if (prefix) fields.push(["平仓前采样", beijingTime.format(new Date(snapshot.at))]);
  return fields;
}

export function positionAlertContent(event: Alert, followExit = false) {
  const pct = `${percentagePoints.format(event.changePct)}%`;
  const position = event.position;
  const subject = position ? `${position.accountName} · ${position.platform}` : event.targetName;
  const fields: [string, string][] = position ? positionFields(event, position, pct) :
    [["合约", event.symbol], ["数量变动", pct], ["详情", event.summary]];
  if (position && !followExit && targetById(event.targetId)?.kind === "watch") fields.push(["订阅", event.targetName]);
  fields.push([position ? "观察时间" : "事件时间", `${beijingTime.format(new Date(event.at))}（北京时间）`]);
  return { subject, fields, title: followExit ? `逃顶提醒 · ${event.action}` : `${event.action}提醒`, icon: followExit ? "🚨" : actionIcon[event.action] };
}

export function messageFor(event: Alert, followExit = false) {
  const { subject, title, icon, fields } = positionAlertContent(event, followExit);
  const button = followExit ? { text: "查看我的跟单", url: appLink(myFollowsPath) } : { text: positionDetailsLabel, url: appLink(event.detailUrl) };
  return {
    parse_mode: "HTML", text: [`<b>【${escapeHtml(subject)}】</b>`, "", `${icon} <b>${escapeHtml(title)}</b>`,
      ...fields.map(([label, value]) => field(label, value))].join("\n"),
    link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: [[button]] },
  };
}
