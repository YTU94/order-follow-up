import { rememberStatement } from "./statement-source.ts";
import { estimateBinanceMargin } from "./binance.ts";
import type { ActivitySource, Profile } from "./catalog.ts";
import { accountEquity, assetOf, decimal, isoTime, timeMs, type Activity, type ActivityReading, type Performance, type Position, type Reading } from "./model.ts";

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected source object");
  return value as Record<string, unknown>;
}

function list(value: unknown) {
  if (!Array.isArray(value) || value.length > 200) throw new Error("Invalid source list");
  return value as unknown[];
}

const symbolFormat = /^[A-Z0-9_-]{2,48}$/;
const currencyFormat = /^[A-Z0-9]{2,12}$/;
const nativePortfolio = "5075281354358777856";
export const positionAgeMs = 4 * 60_000;

function position(item: unknown, id?: string, positionTime: number | null = null, profile?: Profile): Position {
  const row = object(item);
  if (typeof row.symbol !== "string" || !symbolFormat.test(row.symbol) ||
      (row.side !== "LONG" && row.side !== "SHORT")) throw new Error("Invalid source position");
  const instrument = row.symbol;
  const side = row.side === "LONG" ? "long" : "short";
  const quantity = decimal(row.quantity);
  const currency = typeof row.currency === "string" && currencyFormat.test(row.currency) ? row.currency :
    instrument.includes("USDC") ? "USDC" : instrument.includes("USDT") ? "USDT" : "";
  const unit = row.unit === "张" || (typeof row.unit === "string" && currencyFormat.test(row.unit)) ? row.unit : assetOf(instrument);
  const entry = decimal(row.entryPrice);
  const price = decimal(row.markPrice);
  const leverage = decimal(row.leverage);
  const validEstimate = profile?.source === "native" && currency === "USDT" && quantity !== null && quantity > 0 &&
    entry !== null && entry > 0 && price !== null && price > 0 && leverage !== null && leverage >= 1;
  const margin = decimal(row.margin) ?? (currency === "USDT" ? decimal(row.marginUsdt) : null);
  const pnl = validEstimate ? quantity * (price - entry) * (side === "long" ? 1 : -1) : decimal(row.pnl ?? row.unrealizedPnl);
  const rate = decimal(row.pnlRate ?? row.returnRate);
  const openedAt = timeMs(row.openedAt);
  const result: Position = { id: id ?? `${instrument}:${side}:${openedAt ?? ""}`, instrument, side, currency, unit,
    leverage, quantity: quantity === null ? null : Math.abs(quantity), entry, price,
    margin, pnl: decimal(pnl), roi: rate === null ? null : rate / 100, openedAt, closedAt: positionTime };
  if (profile?.platform === "币安") estimateBinanceMargin(result);
  if (validEstimate && result.pnl !== null && result.margin) result.roi = decimal(result.pnl / result.margin);
  return result;
}

export function qwerPositions(payload: unknown, profile: Profile): Reading {
  const body = object(payload);
  let row: Record<string, unknown>;
  let retained = false;
  if (profile.source === "native") {
    const current = body.binanceAccount;
    const backup = body.lastBinanceAccountSnapshot;
    const usable = (value: unknown) => {
      const candidate = value as Record<string, unknown> | null;
      return candidate?.version === 1 && candidate.source === "aoying-binance" && candidate.portfolioId === nativePortfolio &&
        candidate.currency === "USDT" && candidate.nativePositionsComplete === true && Array.isArray(candidate.positions);
    };
    retained = !usable(current);
    row = object(retained && usable(backup) ? backup : current);
    if (!usable(row)) throw new Error("Incomplete Binance account snapshot");
  } else if (profile.source === "watch") {
    row = object(list(body.accounts).find(item => object(item).key === profile.sourceKey));
    if (row.status === "private") return { state: "unsupported", snapshot: null };
    if (row.status === "pending") throw new Error("Watch snapshot pending");
  } else {
    row = object(object(body.leaders)[profile.key]);
    if (row.key !== profile.key) throw new Error("Mismatched lead account");
  }
  if (!Array.isArray(row.positions)) throw new Error("Missing monitored positions");
  const updatedAt = isoTime(profile.source === "native" ? row.positionsObservedAt : row.observedAt);
  const estimated = profile.source === "native";
  const positions = list(row.positions).map((item, index) => position(item, `position-${index}`, null, profile));
  const stale = retained || row.stale === true || (profile.source === "watch" && row.status !== "ok") ||
    Date.now() - Date.parse(updatedAt) > positionAgeMs;
  const metrics = row.metrics as Record<string, unknown> | undefined;
  const embedded = (row.performance ?? metrics?.month) as Record<string, unknown> | undefined;
  const performance = embedded && performanceReading(embedded.rate, embedded.periodDays ?? embedded.windowDays, embedded.observedAt, stale);
  const balanceAt = timeMs(row.observedAt);
  const portfolioId = row.sourcePortfolioId ?? row.portfolioId;
  const samePortfolio = portfolioId == null || portfolioId === profile.url.split("/").at(-1);
  const account = samePortfolio && balanceAt && Math.abs(balanceAt - Date.parse(updatedAt)) <= positionAgeMs
    ? accountEquity(estimated ? row.accountMarginBalance : row.marginBalance, row.currency ?? "USDT") : undefined;
  return { state: stale ? "stale" : "fresh", snapshot: { updatedAt, positions, source: "公开监测快照", estimated, performance, account } };
}

export function qwerHistory(payload: unknown, key: string): Reading {
  const body = object(payload);
  if (body.source !== key || !Array.isArray(body.records)) throw new Error("Invalid monitored history");
  const records = list(body.records).map(object);
  const seen = new Set<string>();
  const positions: Position[] = [];
  for (const row of records) {
    if (row.event_type !== "CLOSE" || typeof row.event_id !== "string" || seen.has(row.event_id)) continue;
    const closedAt = timeMs(row.detected_at);
    if (closedAt === null) throw new Error("Missing close detection time");
    positions.push(position(row.position ?? { symbol: row.symbol, side: row.side, quantity: row.old_position, entryPrice: row.entry_price }, row.event_id, closedAt));
    seen.add(row.event_id);
  }
  const nextCursor = typeof body.nextCursor === "string" && /^[A-Za-z0-9_+=.:/-]{1,300}$/.test(body.nextCursor) ? body.nextCursor : undefined;
  return { state: "fresh", snapshot: { updatedAt: new Date().toISOString(), positions, source: "监测平仓记录", nextCursor } };
}

function performanceReading(value: unknown, window: unknown, time: unknown, stale: boolean): Performance | undefined {
  const rate = decimal(value);
  const days = decimal(window);
  const asOf = timeMs(time);
  if (rate === null || days === null || !Number.isInteger(days) || days < 0 || days > 365 || asOf === null || asOf > Date.now() + 60_000) return undefined;
  const updatedAt = new Date(asOf).toISOString();
  const delayed = stale || Date.now() - asOf > 6 * 60 * 60_000;
  return { rate: rate / 100, days, updatedAt, state: delayed ? "stale" : "fresh" };
}

export function qwerPerformance(payload: unknown, key: string): Performance | undefined {
  const row = object(object(object(payload).leaders)[key]);
  if (row.status !== "ok" && row.status !== "stale") return undefined;
  return performanceReading(row.rate, row.periodDays, row.updatedAt, row.status === "stale");
}

const promotions = /(?:\b(?:qq|wechat|whatsapp)\b|[QqＱｑ]{2}|二维码|二維碼|掃碼|扫码|邀请码|邀請碼|群号|群號|加群|进群|微信群|返佣|开户链接|注册返|首充|代理开户|广告|廣告|推广链接|qwer2[23]\.com|免费订阅|免費訂閱|查看更多热门KOL|飞书群|轉發來源|转发来源)/iu;
const xPost = /^https:\/\/(?:www\.)?x\.com\/thankUcrypto\/status\/(\d{8,24})(?:[?#].*)?$/i;

function plain(value: unknown) {
  return typeof value === "string" ? value.replace(/https?:\/\/\S+/g, " ").replace(/\s+/g, " ").trim() : "";
}

function withoutAttribution(value: unknown) {
  if (typeof value !== "string") return "";
  return value.normalize("NFKC").replace(/[【\[]\s*(?:转发来源|轉發來源)[^】\]\r\n]{0,420}[】\]]/gu, " ");
}

export function activityText(cleaned: string, paragraphs: boolean) {
  const lines = cleaned.split(/\r?\n/).filter(line => !promotions.test(line.replace(/[\s\p{Cf}]/gu, "")) &&
    !/^\s*(?:回复消息|回复内容)\s*[:：]\s*$/u.test(line));
  return paragraphs ? lines.map(plain).join("\n").replace(/\n{3,}/g, "\n\n").trim() : plain(lines.join(" "));
}

const mediaOrigin = "https://www.qwer22.com";
const sourcePrefix = /^https:\/\/(?:www\.)?qwer22\.com(?=\/)/i;
const signalImage = /^[a-f0-9]{64}\.(?:jpg|png|webp|gif)$/;

function activityImages(row: Record<string, unknown>, channel: ActivitySource, id: string) {
  const result = new Set<string>();
  if (channel.kind === "post") {
    for (const media of Array.isArray(row.media) ? row.media : []) {
      for (const value of [media?.url, media?.previewUrl]) {
        if (typeof value !== "string") continue;
        const path = value.replace(sourcePrefix, "");
        const match = /^\/api\/ao-ying\/x-media\?postId=(\d{8,24})&index=([0-3])$/.exec(path);
        if (match?.[1] !== id) continue;
        result.add(mediaOrigin + path);
        break;
      }
    }
  } else if (channel.kind === "signal") {
    for (const file of Array.isArray(row.media) ? row.media : []) {
      if (typeof file === "string" && signalImage.test(file)) result.add(mediaOrigin + "/api/ao-ying/trader-signal-media/" + file);
    }
  } else if (typeof row.image === "string") {
    const path = row.image.replace(sourcePrefix, "");
    if (/^\/api\/ao-ying\/media\?id=\d{1,24}$/.test(path)) result.add(mediaOrigin + path);
  }
  return [...result];
}

function statementContext(raw: unknown) {
  if (!Array.isArray(raw)) return undefined;
  const lines = [];
  for (const entry of raw.slice(0, 10)) {
    const text = activityText(withoutAttribution(entry?.text), false);
    const author = plain(entry?.senderName);
    if (text) lines.push({ author: author && !promotions.test(author) ? author.slice(0, 40) : "群成员", text });
  }
  return lines.length ? lines : undefined;
}

function positionBulletin(value: unknown) {
  if (typeof value !== "string") return undefined;
  const lines = value.normalize("NFKC");
  const count = decimal(/^持仓数量:[ \t]*(\d{1,4})[ \t]*$/m.exec(lines)?.[1]);
  const margin = /^总保证金:[ \t]*([+-]?\d+(?:\.\d+)? [A-Z0-9]{2,12})[ \t]*$/m.exec(lines)?.[1] ?? null;
  const pnl = /^总浮动收益:[ \t]*([+-]?\d+(?:\.\d+)? [A-Z0-9]{2,12})[ \t]*$/m.exec(lines)?.[1] ?? null;
  const pairs = lines.matchAll(/^\d+\.[ \t]*币种:[ \t]*([A-Z0-9_-]{2,48})(?:[ \t][^\n]*)?\r?\n方向:[ \t]*(做多|做空)(?=\s|$)/gm);
  const holdings = Array.from(pairs, match => ({ symbol: match[1], side: match[2] }));
  return count === null && margin === null && pnl === null && !holdings.length ? undefined : { count, margin, pnl, holdings };
}

export function qwerActivity(payload: unknown, channel: ActivitySource, offset = 0): ActivityReading {
  const body = object(payload);
  const key = channel.key;
  const messages = key === "statements" || key === "mute" || key === "position";
  const posts = key === "x";
  const field = posts ? "posts" : key === "statements" ? "messages" : key === "mute" ? "muteMessages" : key === "position" ? "positions" : "items";
  if (!messages && !posts && body.channel !== key) throw new Error("Mismatched signal channel");
  if (body.status !== "ok" && body.status !== "delayed" && body.status !== "stale") throw new Error("Activity source unavailable");
  const observedAt = body.lastSyncAt ?? body.observedAt ?? body.checkedAt;
  const updatedAt = isoTime(observedAt);
  const items: Activity[] = [];
  const usedIds = new Set<string>();
  const rows = list(body[field]).map(object);
  for (const row of rows) {
    const href = posts && typeof row.url === "string" ? xPost.exec(row.url) : null;
    const postedAt = timeMs(row.postedAt ?? row.at);
    const id = href?.[1] ?? row.id;
    if (postedAt === null || postedAt > Date.now() + 60_000 || (posts && !href) ||
        (typeof id !== "string" && typeof id !== "number") || String(id).length > 100 || usedIds.has(String(id))) continue;
    const caption = withoutAttribution(row.text);
    const text = [...activityText(caption, posts)];
    const images = activityImages(row, channel, String(id));
    const count = channel.kind === "signal" && typeof row.imageCount === "number" && Number.isSafeInteger(row.imageCount) ? row.imageCount : 0;
    const pendingImages = Math.max(0, count - images.length);
    if (!text.length && ((!href && !images.length && !pendingImages) || promotions.test(caption.replace(/[\s\p{Cf}]/gu, "")))) continue;
    const max = posts ? 88 : 68;
    const preview = text.slice(0, max).join("") + (text.length > max ? "…" : "");
    const claimedAuthor = plain(row.senderName ?? row.author);
    const author = posts ? "@thankUcrypto" : claimedAuthor && !promotions.test(claimedAuthor) ? claimedAuthor.slice(0, 40) : channel.name;
    const url = href ? `https://x.com/thankUcrypto/status/${href[1]}` : channel.source;
    items.push({ id: String(id), author, preview, postedAt, url, images: images.length ? images : undefined,
      pendingImages: pendingImages || undefined, context: key === "statements" ? statementContext(row.context) : undefined,
      bulletin: channel.kind === "broadcast" ? positionBulletin(row.text) : undefined });
    if(key==="x" || key==="statements") {
      const raw=String(row.text??"");
      rememberStatement(items.at(-1)!,activityText(raw,true),Boolean(row.forwarded || row.forwardFrom || row.isRetweet || row.quotedTweet));
    }
    usedIds.add(String(id));
  }
  const delayed = body.status !== "ok" || body.syncOnline === false || Date.now() - Date.parse(updatedAt) > 2 * 60 * 60_000;
  const hasMore = key === "mute" ? body.muteHasMore : key === "position" ? body.positionHasMore : body.hasMore;
  const next = offset + rows.length;
  const nextCursor = hasMore === true && rows.length > 0 && next <= 600 ? String(next) : undefined;
  return { state: delayed ? "stale" : "fresh", snapshot: { items, updatedAt, nextCursor } };
}
