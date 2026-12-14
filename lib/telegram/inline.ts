import { getCache } from "@vercel/functions";
import { profiles, type Profile } from "../catalog.ts";
import { db } from "../db.ts";
import { assetOf, type Position, type Reading, type Snapshot } from "../model.ts";
import { valueText } from "../numbers.ts";
import { pageHref } from "../site.ts";
import { readTraderArchiveProgress, traderCheckMaxAge } from "../trader-archive.ts";
import { appLink } from "./targets.ts";

export type InlineQuery = { id?: string; query?: string; offset?: string; from?: { is_bot?: boolean } };
type InlinePosition = Pick<Position, "instrument" | "side" | "quantity" | "unit" | "leverage">;
type SavedPosition = {
  state: Reading["state"];
  checkedAt: string | null;
  updatedAt?: string;
  source?: Snapshot["source"];
  positions?: InlinePosition[];
};
type SavedPositions = Record<string, SavedPosition | undefined>;
type InlineDependencies = { cache?: Pick<ReturnType<typeof getCache>, "get" | "set">; now?: () => number };

const cacheKey = "telegram/inline/positions/v1";
const cacheSeconds = 45;
const archiveTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short", hourCycle: "h23",
});
const aliases: Record<string, readonly string[]> = {
  "aoying-okx": ["熬鹰", "熬鹰资本", "欧易", "熬鹰okx"],
  "aoying-binance": ["熬鹰", "熬鹰资本", "binance", "熬鹰币安"],
  btc_xingchen: ["星辰", "binance"],
  liuyuan: ["鎏渊", "binance"],
  chaodi_jiedao: ["binance", "孙满仓"],
};

async function savedLiuyuanPosition(): Promise<SavedPosition | undefined> {
  const [row] = await db()`SELECT packet, collected_at FROM watch_feed WHERE feed_key = 'positions/liuyuan/current/telegram'`;
  if (!row?.packet) return;
  return snapshotForInline(row.packet as Reading, row.collected_at ? new Date(row.collected_at).toISOString() : null);
}

function snapshotForInline({ state, snapshot }: Reading, checkedAt: string | null): SavedPosition {
  return {
    state, checkedAt, updatedAt: snapshot?.updatedAt, source: snapshot?.source,
    positions: Array.isArray(snapshot?.positions) ? snapshot.positions.map(({ instrument, side, quantity, unit, leverage }) =>
      ({ instrument, side, quantity, unit, leverage })) : undefined,
  };
}

async function readSavedPositions(): Promise<SavedPositions> {
  if (!process.env.DATABASE_URL) return {};
  const [exchange, liuyuan] = await Promise.allSettled([readTraderArchiveProgress(), savedLiuyuanPosition()]);
  const positions: SavedPositions = {};
  if (exchange.status === "fulfilled") {
    for (const [key, progress] of exchange.value) {
      if (progress?.current) positions[key] = snapshotForInline(progress.current, progress.checkedAt);
    }
  }
  if (liuyuan.status === "fulfilled" && liuyuan.value) positions.liuyuan = liuyuan.value;
  return positions;
}

async function savedPositions(cache: InlineDependencies["cache"]) {
  try {
    cache ??= getCache();
    const saved = await cache.get(cacheKey);
    if (saved) return saved as SavedPositions;
  } catch {
    // A cache failure falls back to a read of saved snapshots.
  }
  const saved = await readSavedPositions();
  if (Object.keys(saved).length) await cache?.set(cacheKey, saved, { ttl: cacheSeconds }).catch(() => undefined);
  return saved;
}

function contractKey(symbol: string) {
  return symbol.toUpperCase().replace(/-SWAP$/, "").replaceAll("-", "");
}

function positionLine(position: InlinePosition) {
  const direction = position.side === "long" ? "多" : position.side === "short" ? "空" : "方向未公开";
  const quantity = position.quantity === null ? "数量未公开" : `${valueText(position.quantity)} ${position.unit.slice(0, 24)}`.trim();
  const leverage = position.leverage === null ? "" : ` · ${valueText(position.leverage)}×`;
  return `${position.instrument.slice(0, 48)} · ${direction} · ${quantity}${leverage}`;
}

function article(profile: Profile, position: SavedPosition | undefined, symbol: string | undefined, now: number) {
  const title = `${profile.name} · ${profile.platform}`;
  const rows = position?.positions;
  const observedAt = Date.parse(position?.updatedAt ?? "");
  const checkedAt = Date.parse(position?.checkedAt ?? "");
  const stale = position?.state === "stale" || !Number.isFinite(checkedAt) || now - checkedAt >= traderCheckMaxAge;
  let description = position?.state === "unsupported" ? "仓位查询暂不受支持" : "暂无可用仓位快照";
  const lines = [title];
  if (rows && Number.isFinite(observedAt)) {
    const selected = symbol ? rows.filter(row => assetOf(row.instrument.toUpperCase()) === symbol || contractKey(row.instrument) === contractKey(symbol)) : rows;
    const result = selected.length ? `${symbol ? symbol + " " : ""}公开仓位 ${selected.length} 笔` :
      symbol ? `快照中无 ${symbol} 公开仓位` : "快照中无公开仓位";
    const status = stale ? "数据延迟 · 上次快照" : position?.state === "quiet" ? "频道暂无新快照" : "最近公开快照";
    description = `${status} · ${result}`;
    lines.push(status, result, ...selected.slice(0, 3).map(positionLine));
    if (selected.length > 3) lines.push(`另有 ${selected.length - 3} 笔，查看完整仓位。`);
    lines.push(`来源 ${position?.source}`, `快照时间 ${archiveTime.format(observedAt)}（北京时间）`);
  } else {
    lines.push(description);
  }
  const url = appLink(pageHref("overview", profile.key));
  return {
    type: "article", id: profile.key, title, description,
    input_message_content: { message_text: lines.join("\n"), link_preview_options: { is_disabled: true } },
    reply_markup: { inline_keyboard: [
      [{ text: "查看完整仓位", url }, { text: "账户主页", url: profile.url }],
      [{ text: "继续查询", switch_inline_query_current_chat: "" }],
    ] },
  };
}

export async function answerInlineQuery(inline: InlineQuery, deps: InlineDependencies = {}) {
  if (typeof inline.id !== "string" || !inline.id.length || inline.id.length > 128 || inline.from?.is_bot) return;
  const reply = { method: "answerInlineQuery", inline_query_id: inline.id, cache_time: cacheSeconds, is_personal: false, next_offset: "" };
  const input = typeof inline.query === "string" ? inline.query.trim() : "";
  if (inline.offset || input.length > 48) return { ...reply, results: [] };
  const query = input.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
  const matched = query ? profiles.filter(profile =>
    [profile.key, profile.name.toLowerCase(), profile.platform.toLowerCase(), ...(aliases[profile.key] ?? [])].includes(query),
  ) : profiles;
  const symbol = !matched.length && /^[a-z0-9]{1,32}(?:-[a-z0-9]{1,12}){0,2}$/.test(query) ? query.toUpperCase() : undefined;
  if (!matched.length && !symbol) return { ...reply, results: [] };
  const saved = await savedPositions(deps.cache);
  const now = (deps.now ?? Date.now)();
  const candidates = symbol ? profiles : matched;
  return { ...reply, results: candidates.slice(0, 5).map(profile => article(profile, saved[profile.key], symbol, now)) };
}
