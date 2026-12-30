import { profiles, traderSlug } from "../catalog.ts";
import { traderHref } from "../site.ts";
import { tgChannelUrl } from "../site-config.ts";
import { assetOf, binanceReplaySource, type Position, type Snapshot } from "../model.ts";
import { fullNumber, percent, percentagePoints, sharePercent } from "../numbers.ts";
import { appLink, botLink } from "./targets.ts";
import { escapeHtml, type Alert } from "./events.ts";
import { telegramPost } from "./api.ts";
import { reportKey, reportRows } from "./channel-report.ts";
import type { Consensus } from "../consensus.ts";

const beijing = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short", hourCycle: "h23" });
export const channelTime = (at: number) => new Date(at + 8 * 3600_000).toISOString().slice(5, 16).replace("-", "/").replace("T", " ");
export const channelLink = tgChannelUrl ? `📡 <a href="${escapeHtml(tgChannelUrl)}">仓位观察</a>` : "📡 仓位观察";
export const channelHtml = { parse_mode: "HTML", link_preview_options: { is_disabled: true } };

function message(title: string, lines: string[], at: number) {
  const bot = botLink();
  const buttons = [{ text: "查看多空共识", url: appLink("/#position-consensus") }];
  if (bot) buttons.push({ text: "定制专属提醒", url: bot });
  return {
    ...channelHtml,
    text: [`<b>${escapeHtml(title)}</b>`, ...lines.map(escapeHtml), `北京时间 ${beijing.format(at)} (UTC+8)`].join("\n"),
    reply_markup: { inline_keyboard: [buttons] },
  };
}

export type ChannelMessage = ReturnType<typeof message> & { photo?: string; disable_notification?: boolean };
export type Counts = { long: number; short: number; both: number };
export type PositionContext = Counts & { longSize: number; shortSize: number };
export type CardSnapshot = Pick<Snapshot, "source" | "estimated" | "performance" | "closed30d"> & {
  priorSignal?: ReturnType<typeof consensusSignal>;
};
export type Settlement = Pick<Position, "currency" | "pnl" | "roi">;

export function hashtag(value: string) {
  const clean = value.replace(/[^\p{L}\p{N}_]/gu, "");
  return clean ? "#" + clean : "";
}

const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const tiny = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4 });
const quantity = (n: number) => n < 1 ? tiny.format(n) : fullNumber.format(n);
const price = (n?: number | null) => n && n > 0 ? (n >= 10000 ? amount(n) : "$" + quantity(n)) : "—";
const dollars = (currency: string) => /^(USD|USDT|USDC)$/.test(currency);
const heavy = 50_000;

export function consensusSignal(context?: PositionContext) {
  if (!context) return;
  const { long, short, both, longSize, shortSize } = context;
  if (long && short) return Math.max(longSize, shortSize) >= heavy ? "split" : undefined;
  if (!both && Math.max(long, short) >= 2) return long ? "long" : "short";
}

function amount(n: number, signed = false) {
  const value = Math.abs(n);
  const text = value >= 10000 ? (value / 10000).toFixed(value >= 100000 ? 1 : 2) + "万" :
    value >= 100 ? whole.format(value) : value.toFixed(2);
  return (n < 0 ? "-" : signed && n > 0 ? "+" : "") + "$" + text;
}

export function positionSize(metrics: Pick<Position, "margin" | "price" | "entry" | "currency"> | undefined,
  size: number | null, unit: string, asset: string) {
  if (!metrics || !dollars(metrics.currency)) return;
  if (metrics.margin != null && metrics.margin > 0 && Number.isFinite(metrics.margin)) return metrics.margin;
  // Contract counts (张) are not base-asset quantities.
  const mark = metrics.price || metrics.entry;
  if (unit === asset && size && mark && mark > 0 && Number.isFinite(size * mark)) return size * mark;
}

function consensusLine(asset: string, { long, short, both }: Counts) {
  const prefix = `<b>${asset} 全站共识</b>：`;
  if (long && short) return `⚔️ ${prefix}<code>${long} 多 vs ${short} 空（多空分歧）</code>`;
  if (both) return `🧭 ${prefix}<code>${long} 多 · ${short} 空 · ${both} 双向</code>`;
  if (long + short >= 2) return `🔥 ${prefix}<code>${long || short} 人同向做${long ? "多" : "空"}</code>`;
  if (long + short === 1) return `🧭 ${prefix}<code>当前仅此 1 位持仓</code>`;
}

export function positionMessage(events: Alert[], snapshot: CardSnapshot, context?: PositionContext, settlement?: Settlement) {
  const event = events.find(e => e.action === "开仓") ?? events[0];
  const { side, position: p } = event;
  const closing = event.action === "开仓" ? events.find(e => e.action === "平仓") : undefined;
  const action = closing ? "反手" : event.action;
  const close = action === "平仓";
  const [icon, label] = {
    开仓: ["🚨", "新开头仓"], 反手: ["⚡", "反手"], 平仓: ["🏁", "全部平仓"],
    加仓: [side === "long" ? "🟢" : "🔴", "加仓"], 减仓: ["⚠️", "减仓"],
  }[action];
  const asset = assetOf(event.symbol), symbol = escapeHtml(asset);
  const profile = profiles.find(item => item.key === event.traderId);
  const slug = profile ? traderSlug(profile) : event.targetId;
  const trader = p?.accountName || event.targetName;
  const platform = p?.platform ?? profile?.platform ?? "";
  const m = p?.snapshot;
  const estimated = snapshot.source === binanceReplaySource || snapshot.estimated || event.estimated;
  const size = p && positionSize(m, close ? p.before : p.after, p.unit, asset);
  const large = size != null && size >= heavy;
  const signal = consensusSignal(context);
  const strong = signal && signal !== snapshot.priorSignal && snapshot.source !== binanceReplaySource;
  const silent = (action === "加仓" || action === "减仓") && !large && !strong;
  const tag = large ? "🔥 重仓异动" : size != null && size < 5000 ? (silent ? "🔕 小仓试探" : "🧪 小仓试探") :
    silent ? "📌 常规异动 🔕" : "📌 常规异动";
  const source = estimated ? "推算" : snapshot.source === "公开监测快照" ? "公开监测" : "官方实盘";
  const subtitle = m?.leverage && m.leverage > 0 ? `${fullNumber.format(m.leverage)}x · ${source}` : source;
  const direction = close ? "" : side === "long" ? "做多" : "做空";
  const fields: string[] = [];
  if (p) {
    const unit = escapeHtml(p.unit || asset);
    const before = quantity(closing?.position?.before ?? p.before), after = quantity(p.after);
    const change = action === "开仓" ? `新开 <code>${after} ${unit}</code>` :
      close ? `清仓 <code>${before} → 0 ${unit}</code>` :
      action === "反手" ? `<code>${before} → ${after} ${unit}</code> (${side === "long" ? "空转多" : "多转空"})` :
      `<code>${before} → ${after} ${unit}</code> (<b>${escapeHtml(percentagePoints.format(event.changePct))}%</b>)`;
    fields.push("变动：" + change);
  } else fields.push(escapeHtml(event.summary));
  if (m?.entry || m?.price) fields.push(`价格：均价 <code>${price(m.entry)}</code> → ${close ? "平仓前" : ""}标价 <code>${price(m.price)}</code>`);
  const basis = !m?.margin ? "仓位价值" : estimated || m.marginEstimated ? "估算保证金" : "保证金";
  if (size != null) fields.push(`规模：<b>${amount(size)}</b> <code>(${close ? "平仓前" : ""}${basis})</code>`);
  const result = close && settlement?.pnl != null ? settlement : m;
  if (result?.pnl != null && Number.isFinite(result.pnl) && dollars(result.currency)) {
    const title = result === settlement ? "已实现盈亏" : (close ? "平仓前" : "") + (result.pnl < 0 ? "浮亏" : "浮盈");
    const roi = result.roi != null ? ` <code>(${escapeHtml(percent.format(result.roi))})</code>` : "";
    fields.push(`${title}：<b>${amount(result.pnl, true)}</b>${roi}`);
  }
  const perf = snapshot.performance?.days === 30 && snapshot.performance.state === "fresh" ? snapshot.performance : undefined;
  const wins = perf?.winOrders ?? snapshot.closed30d;
  const winRate = wins?.total ? sharePercent.format(wins.wins / wins.total) : "—";
  const tags = [asset, trader, platform].map(hashtag).filter(Boolean).join(" ");
  const text = [
    `${icon} <b>${label}${direction} · ${symbol}</b>  |  <b>${escapeHtml(trader)}</b>（${escapeHtml(platform)}）`,
    `${tag} · <i>${escapeHtml(subtitle)}</i>\n`,
    `<blockquote>${fields.join("\n")}</blockquote>\n`,
    `📊 <b>近30天</b>：胜率 <code>${escapeHtml(winRate)}</code> · 收益 <code>${perf ? escapeHtml(percent.format(perf.rate)) : "—"}</code>`,
    context && consensusLine(symbol, context),
    `\n${tags} · ${channelTime(Date.parse(event.at))} · ${channelLink}`,
  ].filter(Boolean).join("\n");
  return { ...channelHtml, text, disable_notification: silent, reply_markup: { inline_keyboard: [[
    { text: "📊 仓位与历史 ↗", url: appLink(traderHref(event.traderId ?? slug) + "#" + encodeURIComponent(asset)) },
    { text: "🔔 定制提醒 ↗", url: appLink("/notifications?trader=" + encodeURIComponent(slug)) },
  ]] } };
}

export function consensusMessage(asset: string, before: Counts, after: Counts, now: number) {
  const lines = [`做多 ${before.long} → ${after.long} 人 · 做空 ${before.short} → ${after.short} 人`];
  if (before.both || after.both) lines.push(`双向持仓 ${before.both} → ${after.both} 人`);
  return message(`📊 多空共识变化 | ${asset}`, lines, now);
}

export function dailyMessage(summary: Consensus["current"]): ChannelMessage {
  const labels = { long: "🟢 同向做多", short: "🔴 同向做空", split: "⚖️ 多空分歧（多 / 空）" };
  const lines = reportRows(summary).map(({ kind, rows }) => labels[kind] + "\n" + (rows.join(" · ") || "暂无"));
  lines.push(`覆盖 ${summary.traders} 位交易员 · 括号内为较昨日收盘人数变化（${summary.compared} 个可比账户，— 表示无基线）`);
  return { ...message("📋 每日多空共识战报", lines, summary.asOf), photo: appLink("/cards/consensus/" + reportKey(summary)) };
}

export function validChannelId(id: string) {
  return /^(@[a-z][a-z0-9_]{4,31}|-100\d{6,13})$/i.test(id);
}

export async function resolveChannel(token: string, id: string, exclude?: string) {
  if (!validChannelId(id)) throw Error("Invalid channel");
  // Supergroups also use -100 IDs. Resolve and pin a channel ID before sending.
  const chat = await telegramPost(token, "getChat", { chat_id: id });
  if (!chat.ok) return chat;
  const chat_id = chat.result?.id;
  if (chat.result?.type !== "channel" || !Number.isSafeInteger(chat_id) || !validChannelId(String(chat_id))) throw Error("Expected a channel");
  if (exclude && (String(chat_id) === exclude || ("@" + chat.result.username).toLowerCase() === exclude.toLowerCase())) {
    throw Error("Test channel matches production");
  }
  return chat_id!;
}

export async function sendChannelMessage(token: string, id: string, payload: ChannelMessage | { text: string; photo?: never }, exclude?: string) {
  const chat_id = await resolveChannel(token, id, exclude);
  if (typeof chat_id !== "number") return chat_id;
  if (!("parse_mode" in payload)) return telegramPost(token, "sendMessage", { chat_id, ...channelHtml, text: escapeHtml(payload.text) });
  const { photo, ...body } = payload;
  if (photo && body.text.length <= 1024) {
    const result = await telegramPost(token, "sendPhoto", { chat_id, photo, caption: body.text,
      parse_mode: body.parse_mode, reply_markup: body.reply_markup });
    if (result.ok || result.error_code !== 400) return result;
    console.warn({ event: "tg_channel_photo_rejected", code: 400 });
  }
  return telegramPost(token, "sendMessage", { chat_id, ...body });
}
