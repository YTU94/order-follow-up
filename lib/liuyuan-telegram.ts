import { cache } from "react";
import { liuyuanChannel, liuyuanChannelUrl, liuyuanSource } from "./catalog.ts";
import { decimal, isoTime, timeMs, type Position, type PositionChange, type Reading, type Snapshot } from "./model.ts";

export const telegramCursor = /^tg:[1-9]\d{0,9}$/;
export const telegramRecentMs = 4 * 60_000;
const channelPost = new RegExp('data-post="' + liuyuanChannel + '/([1-9]\\d{0,9})"');
const publicHeader = "【鎏渊(公域)币安实盘】";
const tradeHeading = /^(?:\S+[ \t]+)?(开仓|加仓|减仓|平仓)[ \t]*·[ \t]*([A-Z0-9_-]{1,32}(?:USDT|USDC))(?: 永续[ \t]*·[ \t]*(?:做|平)(多|空)|[ \t]*·[ \t]*成交笔数待确认)[ \t]*$/m;
const tradeLine = /^(?:\S+[ \t]+)?(?:开仓|加仓|减仓|平仓)[ \t]*·/m;
const kinds = { 开仓: "open", 加仓: "add", 减仓: "reduce", 平仓: "close" } as const;
type Report = { id: string; text: string; postedAt: string; excerpt?: boolean };
export type LiuyuanEvent = { messageId: number; change: PositionChange; close?: Position };

function fields(text: string) {
  const entries = [...text.matchAll(/【([^】\n]+)】[ \t]*([^【\n]*)/g)];
  return new Map(entries.map(([, key, value]) => [key, value.trim()]));
}

function amount(text = "") {
  const match = /^([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)[ \t]+([A-Z0-9]{1,32}|张)(?=\s|[·(]|$)/.exec(text);
  const value = decimal(match?.[1]?.replaceAll(",", ""));
  return match && value !== null ? { value, unit: match[2] } : null;
}

function money(text: string | undefined, currency: string) {
  const number = amount(text);
  return number?.unit === currency ? number.value : null;
}

function roi(text: string | undefined) {
  const percentage = decimal(text?.match(/\(([+-]?[\d,.]+)%\)/)?.[1]?.replaceAll(",", ""));
  return percentage === null ? null : percentage / 100;
}

function beijingTime(text = "") {
  const match = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}:\d{2}:\d{2})\s*\(北京时间\)$/m.exec(text);
  return match ? timeMs(match[1] + "-" + match[2] + "-" + match[3] + "T" + match[4] + "+08:00") : null;
}

async function telegramHtml(url: URL) {
  const response = await fetch(url, {
    headers: { Accept: "text/html" },
    redirect: "error",
    signal: AbortSignal.timeout(7000),
    cache: "no-store",
  });
  if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) throw new Error("Telegram preview unavailable");
  return response.text();
}

const entities: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function normalizedText(text: string) {
  return text.replace(/&(#(?:x[\da-f]{1,6}|\d{1,7})|amp|lt|gt|quot|apos|nbsp);/gi, (entity, key: string) => {
    if (key[0] !== "#") return entities[key.toLowerCase()] ?? entity;
    const code = /^#x/i.test(key) ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  }).replace(/\r\n?/g, "\n").normalize("NFKC").trim();
}

async function publicPostText(id: string) {
  const html = await telegramHtml(new URL(`/${liuyuanChannel}/${id}`, liuyuanChannelUrl));
  if (!html.includes(`data-telegram-post="${liuyuanChannel}/${id}"`)) return null;
  const description = /<meta\s+property="og:description"\s+content="([^"]*)"/.exec(html)?.[1];
  return description ? normalizedText(description) : null;
}

const readPage = cache(async (cursor?: string) => {
  const url = new URL(liuyuanChannelUrl);
  if (cursor) url.searchParams.set("before", cursor.slice(3));
  const html = await telegramHtml(url);
  const parts = html.split(channelPost);
  if (parts.length === 1) throw new Error("Telegram preview has no channel posts");
  const reports = new Map<string, Report>();
  const unreadable = new Set<number>();
  const ignored: number[] = [];
  const fallback: Promise<void>[] = [];
  let newestPostId = 0;
  for (let i = 1; i < parts.length; i += 2) {
    const id = parts[i], item = parts[i + 1];
    newestPostId = Math.max(newestPostId, Number(id));
    const body = /class="tgme_widget_message_text\b[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(item)?.[1];
    const postedAt = /<time datetime="([^"]+)"/.exec(item)?.[1];
    if (!body || !postedAt) {
      if (/\b(?:text_not_supported_wrap|message_media_not_supported_wrap)\b/.test(item)) {
        unreadable.add(Number(id));
        if (postedAt) fallback.push(publicPostText(id).then(text => {
          if (!text) return;
          if (text.startsWith(publicHeader + "\n")) reports.set(id, { id, text, postedAt, excerpt: text.endsWith("...") });
          else ignored.push(Number(id));
          unreadable.delete(Number(id));
        }).catch(() => { /* Keep the ID unresolved when the single-post page is unavailable. */ }));
      }
      continue;
    }
    const text = normalizedText(body.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, ""));
    if (text.startsWith(publicHeader + "\n")) reports.set(id, { id, text, postedAt });
    else if (text) ignored.push(Number(id));
  }
  await Promise.all(fallback);
  const older = /<a\b[^>]*\bdata-before="([1-9]\d{0,9})"/.exec(html)?.[1];
  const nextCursor = older && (!cursor || Number(older) < Number(cursor.slice(3))) ? "tg:" + older : undefined;
  return { reports: [...reports.values()].sort((a, b) => Number(b.id) - Number(a.id)), unreadable: [...unreadable], ignored, newestPostId, nextCursor };
});

export type LiuyuanPageReader = typeof readPage;

export function createLiuyuanReader(): LiuyuanPageReader {
  let head: ReturnType<LiuyuanPageReader> | undefined;
  return cursor => cursor ? readPage(cursor) : head ??= readPage();
}

function holdings(report: Report) {
  const count = /^(?:当前持仓\s*·\s*(\d+)\s*个|【持仓数量】\s*(\d+))[ \t]*$/m.exec(report.text);
  if (!count) return null;
  const rows = report.text.slice(count.index + count[0].length).split(
    /^([A-Z0-9_-]{1,32}(?:USDT|USDC))(?: 永续)?\s*·\s*(?:做)?(多|空)(?:\s*·\s*(?:全仓|逐仓))?[ \t]*$/m,
  );
  if ((rows.length - 1) / 3 !== Number(count[1] ?? count[2])) return null;
  const positions = new Map<string, Position>();
  for (let i = 1; i < rows.length; i += 3) {
    const instrument = rows[i], side = rows[i + 1] === "多" ? "long" : "short";
    const data = fields(rows[i + 2]);
    const quantity = amount(data.get("持仓量"));
    const id = instrument + ":" + side;
    if (!quantity || quantity.value <= 0 || positions.has(id)) return null;
    const currency = instrument.slice(-4), pnl = data.get("浮动收益");
    const leverage = decimal(data.get("实际杠杆")?.match(/^(\d+(?:\.\d+)?)x\b/i)?.[1]);
    positions.set(id, {
      id, instrument, side, currency, unit: quantity.unit, leverage, quantity: quantity.value,
      entry: money(data.get("持仓均价"), currency), price: money(data.get("标记价格"), currency),
      margin: null, pnl: money(pnl, currency), roi: roi(pnl), openedAt: null, closedAt: null,
    });
  }
  const timestamp = fields(report.text).get("持仓快照");
  const at = timestamp === undefined ? timeMs(report.postedAt) : beijingTime(timestamp);
  if (at === null || at > Date.now() + 60_000) return null;
  return { updatedAt: isoTime(at), positions: [...positions.values()], source: liuyuanSource, telegramPostId: report.id };
}

function trade(report: Report): LiuyuanEvent | null | undefined {
  const header = tradeHeading.exec(report.text);
  if (!header) return tradeLine.test(report.text) ? null : undefined;
  const end = report.text.search(/^当前持仓\s*·|^【持仓快照】/m);
  const info = end < 0 ? report.text : report.text.slice(0, end);
  const at = beijingTime(info);
  const data = fields(info);
  const direction = header[3] ?? /^(?:做|平)(多|空)(?:\s|$)/.exec(data.get("方向") ?? "")?.[1];
  const kind = kinds[header[1] as keyof typeof kinds];
  const previous = amount(data.get(kind === "close" ? "平仓量" : "原仓位"));
  const current = amount(data.get(kind === "open" ? "开仓量" : "现仓位"));
  const before = kind === "open" ? 0 : previous?.value;
  const after = kind === "close" ? 0 : current?.value;
  const unit = (previous ?? current)?.unit;
  if (!direction || at === null || at > Date.now() + 60_000 || before === undefined || after === undefined ||
      !unit || (previous && current && previous.unit !== current.unit) || before < 0 || after < 0 ||
      (kind === "open" && after === 0) || (kind === "close" && (before === 0 || !data.get("平仓量")?.includes("已全部平仓"))) ||
      (kind === "add" && (before === 0 || after <= before)) || (kind === "reduce" && (after === 0 || after >= before))) return null;
  const change: PositionChange = {
    id: "tg:" + report.id, instrument: header[2], side: direction === "多" ? "long" : "short", kind, before, after, unit, at,
  };
  const event: LiuyuanEvent = { messageId: Number(report.id), change };
  if (kind === "close") {
    const currency = change.instrument.slice(-4), pnl = data.get("本次已实现盈亏");
    event.close = {
      id: change.id, instrument: change.instrument, side: change.side, currency, unit: change.unit, quantity: change.before,
      entry: money(data.get("平仓前持仓均价"), currency), price: money(data.get("本次平仓均价"), currency),
      pnl: money(pnl, currency), roi: roi(pnl), leverage: null, margin: null, openedAt: null, closedAt: change.at,
    };
  }
  return event;
}

export async function liuyuanEventPage(cursor?: string, read: LiuyuanPageReader = readPage) {
  const { reports, unreadable, ignored, newestPostId, nextCursor } = await read(cursor);
  if (cursor && newestPostId >= Number(cursor.slice(3))) throw new Error("Telegram returned an out-of-order page");
  const events: LiuyuanEvent[] = [], unparsed = [...unreadable], resolved = [...ignored];
  for (const report of reports) {
    const event = trade(report);
    if (event) events.push(event);
    if (event === null) unparsed.push(Number(report.id));
    else resolved.push(Number(report.id));
  }
  return { events, unparsed, resolved, newestPostId, nextCursor };
}

export async function liuyuanPositions(previous?: Snapshot | null, read: LiuyuanPageReader = readPage): Promise<Reading> {
  const { reports, unreadable } = await read();
  let lastIncomplete = Math.max(0, ...unreadable);
  let sawSavedExcerpt = false;
  const previousPostId = Number(previous?.telegramPostId ?? 0);
  for (const report of reports) {
    const id = Number(report.id);
    const snapshot = holdings(report);
    if (!snapshot) {
      if (/^(?:当前持仓\s*·|【持仓(?:快照|数量)】)/m.test(report.text) || tradeLine.test(report.text)) {
        lastIncomplete = Math.max(id, lastIncomplete);
        sawSavedExcerpt ||= id === previousPostId && report.excerpt === true;
      }
      continue;
    }
    if (previous && (snapshot.updatedAt < previous.updatedAt || id < previousPostId)) {
      break;
    }
    if (lastIncomplete > id) return { state: "stale", snapshot };
    // Older archived snapshots only have the observation time.
    const unchanged = (!previousPostId || report.id === previous?.telegramPostId) && snapshot.updatedAt === previous?.updatedAt;
    const recent = Date.now() - Date.parse(report.postedAt) <= telegramRecentMs;
    return { state: unchanged || !recent ? "quiet" : "fresh", snapshot };
  }
  if (previous) return { state: sawSavedExcerpt && lastIncomplete <= previousPostId ? "quiet" : "stale", snapshot: previous };
  throw new Error("Telegram preview has no complete holdings snapshot");
}
