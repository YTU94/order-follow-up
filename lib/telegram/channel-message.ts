import { traderHref } from "../site.ts";
import { assetOf, binanceReplaySource, type Snapshot } from "../model.ts";
import { percent, sharePercent } from "../numbers.ts";
import { appLink, botLink } from "./targets.ts";
import { escapeHtml, positionAlertContent, type Alert } from "./events.ts";
import { telegramPost } from "./api.ts";
import { reportKey, reportRows } from "./channel-report.ts";
import type { Consensus } from "../consensus.ts";

const beijing = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short", hourCycle: "h23" });

function message(title: string, lines: string[], at: number, account?: string) {
  const bot = botLink();
  const buttons = [account ? { text: "查看仓位过程", url: appLink(traderHref(account)) }
    : { text: "查看多空共识", url: appLink("/#position-consensus") }];
  if (bot) buttons.push({ text: "定制专属提醒", url: bot });
  return {
    parse_mode: "HTML", disable_web_page_preview: true, link_preview_options: { is_disabled: true },
    text: [`<b>${escapeHtml(title)}</b>`, ...lines.map(escapeHtml), `北京时间 ${beijing.format(at)} (UTC+8)`].join("\n"),
    reply_markup: { inline_keyboard: [buttons] },
  };
}

export type ChannelMessage = ReturnType<typeof message> & { photo?: string };

export function positionMessage(events: Alert[], snapshot: Snapshot) {
  const opening = events.find(e => e.action === "开仓");
  const reverse = opening && events.some(e => e.action === "平仓");
  const event = opening ?? events[0];
  const side = event.side === "long" ? "多" : "空";
  const action = reverse ? "反向开" + side + "仓" : opening ? "新开" + side + "仓" : event.action;
  const { subject, fields, heading } = positionAlertContent(event);
  const estimated = snapshot.source === binanceReplaySource || snapshot.estimated;
  const title = (heading || `${side === "多" ? "🟢" : "🔴"} ${subject} | ${action} ${assetOf(event.symbol)}`) + (estimated ? "（推算）" : "");
  const marginEstimated = estimated || event.position?.snapshot?.marginEstimated;
  const lines = fields.filter(([name]) => !["观察时间", "开仓时间"].includes(name))
    .map(([name, value]) => `${name}${marginEstimated && name.endsWith("保证金") ? "（估算）" : ""} ${value}`);
  for (const other of events.filter(e => e !== event)) {
    const size = positionAlertContent(other).fields.find(([label]) => label === "持仓量");
    lines.push(`${other.side === "long" ? "多" : "空"}仓${other.action} ${size?.[1] ?? ""}`);
  }
  const perf = snapshot.performance?.days === 30 && snapshot.performance.state === "fresh" ? snapshot.performance : undefined;
  const wins = perf?.winOrders ?? snapshot.closed30d;
  lines.push(`近 30 天胜率 ${wins?.total ? sharePercent.format(wins.wins / wins.total) : "—"} · 收益率 ${perf ? percent.format(perf.rate) : "—"}`);
  return message(title, lines, Date.parse(event.at), event.traderId);
}

export type Counts = { long: number; short: number; both: number };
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

export async function sendChannelMessage(token: string, id: string, payload: ChannelMessage | { text: string; photo?: never }, exclude?: string) {
  if (!validChannelId(id)) throw Error("Invalid channel");
  // Supergroups also use -100 IDs. Resolve and pin a channel ID before sending.
  const chat = await telegramPost(token, "getChat", { chat_id: id });
  if (!chat.ok) return chat;
  const chat_id = chat.result?.id;
  if (chat.result?.type !== "channel" || !Number.isSafeInteger(chat_id) || !validChannelId(String(chat_id))) throw Error("Expected a channel");
  if (exclude && (String(chat_id) === exclude || ("@" + chat.result.username).toLowerCase() === exclude.toLowerCase())) {
    throw Error("Test channel matches production");
  }
  if (!("parse_mode" in payload)) return telegramPost(token, "sendMessage", { chat_id, text: payload.text });
  const { photo, ...body } = payload;
  if (photo && body.text.length <= 1024) {
    const result = await telegramPost(token, "sendPhoto", { chat_id, photo, caption: body.text,
      parse_mode: body.parse_mode, reply_markup: body.reply_markup });
    if (result.ok || result.error_code !== 400) return result;
    console.warn({ event: "tg_channel_photo_rejected", code: 400 });
  }
  return telegramPost(token, "sendMessage", { chat_id, ...body });
}
