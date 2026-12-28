import { createHash } from "node:crypto";
import { profiles } from "../catalog.ts";
import { summarizePositions } from "../consensus.ts";
import { marketJson } from "../market-storage.ts";
import { binanceReplaySource } from "../model.ts";
import { d1, d1Json, statement as st } from "../d1.ts";
import { savedCloses, type SavedPositions } from "../saved-positions.ts";
import { sampleMaxAge, traderCheckMaxAge, readTraderArchiveProgress } from "../trader-archive.ts";
import { traderSlug } from "../topics.ts";
import { telegramPost } from "./api.ts";
import { aggregateHoldings, observationEvents, type Observation } from "./events.ts";
import { consensusMessage, dailyMessage, positionMessage, sendChannelMessage, validChannelId,
  type ChannelMessage, type Counts } from "./channel-message.ts";

type Settings = { id: string; token: string; cooldown: number; threshold: number; cron: string };
type Env = Record<string, string | undefined>;
export function channelSettings(env: Env): Settings | undefined {
  const id = env.TG_CHANNEL_ID?.trim(), token = env.TELEGRAM_BOT_TOKEN;
  if (String(env.TG_CHANNEL_ENABLED) !== "true" || !token || !id || !validChannelId(id)) return;
  const cooldown = Number(env.TG_CHANNEL_COOLDOWN_SECONDS?.trim() || 300);
  const threshold = Number(env.TG_CHANNEL_MIN_CHANGE_PCT?.trim() || 20);
  if (!Number.isSafeInteger(cooldown) || cooldown < 0 || cooldown > 86400 || !Number.isFinite(threshold) || threshold < 0) {
    throw Error("Invalid channel settings");
  }
  return { id, token, cooldown: cooldown * 1000, threshold, cron: env.TG_CHANNEL_DAILY_REPORT_CRON?.trim() || "0 9 * * *" };
}

export function reportDue(cron: string, time: number) {
  const match = /^([0-5]?\d)\s+((?:[01]?\d|2[0-3])(?:,(?:[01]?\d|2[0-3]))*)\s+\*\s+\*\s+\*$/.exec(cron);
  if (!match) {
    console.warn({ event: "tg_channel_invalid_daily_cron" });
    return false;
  }
  const local = new Date(time + 8 * 3600_000);
  return Number(match[1]) === local.getUTCMinutes() && match[2].split(",").map(Number).includes(local.getUTCHours());
}

type Progress = Awaited<ReturnType<typeof readTraderArchiveProgress>>;
type Pending = { key: string; message: ChannelMessage; since: number; attempts: number; before?: Observation; counts?: Counts };
type State = {
  access?: string;
  lastPushAt?: string;
  lastError?: string;
  accounts: Record<string, Observation & { unknown: string[]; waiting?: Record<string, Observation> }>;
  coverage?: string;
  consensus: Record<string, Counts>;
  pending: Record<string, Pending>;
  cooldown: Record<string, { until: number; anchor?: Observation }>;
  retryAt?: number;
  sent: Record<string, number>;
};
const ttl = 30 * 60_000;
const fresh = (stamp: string, now: number, max: number) => Date.parse(stamp) <= now + 60000 && now - Date.parse(stamp) < max;
const empty = { long: 0, short: 0, both: 0 };
const agreement = (counts: Counts) => counts.long >= 2 || counts.short >= 2;

function bySymbol(observation: Observation, symbol: string): Observation {
  return { at: observation.at, source: observation.source, holdings: observation.holdings.filter(row => row.instrument === symbol) };
}

function advanceChannel(state: State, settings: Settings, progress: Progress, now: number, yesterday?: SavedPositions) {
  const saved: SavedPositions = {};
  const pending: State["pending"] = {};
  const accounts: State["accounts"] = {};
  const anchors = new Set<string>();
  const queue = (scope: string, signature: string, message: ChannelMessage, base?: Pick<Pending, "before" | "counts">) => {
    const key = scope + ":" + signature;
    if (state.sent[key]) return;
    const prev = state.pending[scope];
    pending[scope] = { key, message, since: prev?.since ?? now, attempts: prev?.key === key ? prev.attempts : 0, ...base };
  };
  for (const profile of profiles) {
    const entry = progress.get(profile.key);
    if (!entry || entry.current.state !== "fresh") continue;
    const { checkedAt, current: { snapshot } } = entry;
    const { source, updatedAt: at, positions } = snapshot;
    if (!fresh(checkedAt, now, traderCheckMaxAge) || !fresh(at, now, sampleMaxAge(source)) ||
        snapshot.nextCursor || (source === "OKX 公开接口" && positions.length >= 100)) continue;
    const prev = state.accounts[profile.key];
    if (prev && Date.parse(prev.at) > Date.parse(at)) continue;
    saved[profile.key] = { ...snapshot, state: "fresh", checkedAt };
    const groups = new Map<string, typeof positions>();
    for (const row of positions) {
      if (row.closedAt != null || row.quantity === 0) continue;
      if (!groups.has(row.instrument)) groups.set(row.instrument, []);
      groups.get(row.instrument)!.push(row);
    }
    const next: State["accounts"][string] = { at, source, holdings: [], unknown: [] };
    for (const [symbol, rows] of groups) {
      // A provisional size or correction is a new baseline, never a trade alert.
      const provisional = source === binanceReplaySource && rows.some(r => r.corrected || (r.sizeEvidence && r.sizeEvidence !== "verified"));
      const holdings = provisional ? null : aggregateHoldings(rows);
      if (holdings) next.holdings.push(...holdings);
      else next.unknown.push(symbol);
    }
    accounts[profile.key] = next;
    if (!prev || prev.source !== source || Date.parse(at) - Date.parse(prev.at) > traderCheckMaxAge) continue;
    const prefix = `position:${profile.key}:`;
    const symbols = new Set([...groups.keys(), ...prev.holdings.map(row => row.instrument), ...Object.keys(prev.waiting ?? {}),
      ...Object.keys(state.pending).filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length))]);
    for (const symbol of symbols) {
      const scope = prefix + symbol;
      const after = bySymbol(next, symbol);
      if (source === binanceReplaySource) {
        const waiting = prev.waiting?.[symbol];
        const observed = waiting ?? bySymbol(prev, symbol);
        const missing = observed.holdings.filter(old => !after.holdings.some(row => row.side === old.side));
        const confirmed = (old: Observation["holdings"][number]) => {
          const opened = snapshot.replay?.settled[old.instrument + ":" + old.side];
          return opened && old.metrics?.openedAt && Math.abs(opened - old.metrics.openedAt) <= 1000;
        };
        if (next.unknown.includes(symbol) || missing.some(old => !confirmed(old))) {
          if (observed.holdings.length && fresh(observed.at, now, traderCheckMaxAge)) {
            (next.waiting ??= {})[symbol] = observed;
          }
          if (!next.unknown.includes(symbol)) next.unknown.push(symbol);
          continue;
        }
        // A recovered observation resets the baseline. Only a matching settlement can end a gap.
        if (waiting && !missing.length) continue;
      }
      if (next.unknown.includes(symbol) || (prev.unknown.includes(symbol) && !prev.waiting?.[symbol])) continue;
      anchors.add(scope);
      const before = prev.waiting?.[symbol] ?? state.pending[scope]?.before ?? state.cooldown[scope]?.anchor ?? bySymbol(prev, symbol);
      const events = observationEvents(profile, before, after).filter(event => event.targetId === traderSlug(profile));
      const significant = events.filter(e => e.action === "开仓" || e.action === "平仓" || Math.abs(e.changePct) > settings.threshold + 1e-9);
      if (!significant.length) continue;
      const signature = significant.map(e => [e.action, e.side, e.position!.before, e.position!.after].join("/")).join(",");
      queue(scope, before.at + ":" + signature, positionMessage(significant, snapshot), { before });
    }
  }
  state.accounts = accounts;

  const { current } = summarizePositions(saved, now, yesterday);
  const coverage = JSON.stringify(current.accounts.filter(a => a.state === "fresh").map(a => [a.key, a.source]));
  const counts: State["consensus"] = Object.fromEntries(current.instruments.filter(row => row.kind !== "flat")
    .map(({ instrument, long, short, both }) => [instrument, { long, short, both }]));
  if (!current.unknown && coverage === state.coverage) {
    const symbols = new Set([...Object.keys(counts), ...Object.keys(state.consensus),
      ...Object.keys(state.pending).filter(key => key.startsWith("consensus:")).map(key => key.slice(10))]);
    for (const symbol of symbols) {
      const scope = "consensus:" + symbol;
      const before = state.pending[scope]?.counts ?? state.consensus[symbol] ?? empty;
      const after = counts[symbol] ?? empty;
      if ((!agreement(before) && !agreement(after)) || (before.long === after.long && before.short === after.short)) continue;
      queue(scope, [state.pending[scope]?.since ?? now, before.long, before.short, after.long, after.short].join(":"),
        consensusMessage(symbol, before, after, now), { counts: before });
    }
  }
  state.coverage = current.unknown ? undefined : coverage;
  state.consensus = counts;
  if (state.pending.daily) pending.daily = state.pending.daily;
  if (yesterday && current.included) queue("daily", String(Math.floor(now / 60000)), dailyMessage(current));

  for (const [scope, item] of Object.entries(pending)) if (now - item.since > ttl) delete pending[scope];
  for (const [scope, entry] of Object.entries(state.cooldown)) {
    if (entry.until <= now) delete state.cooldown[scope];
    else if (!anchors.has(scope)) delete entry.anchor;
  }
  for (const [key, until] of Object.entries(state.sent)) if (until <= now) delete state.sent[key];
  state.pending = pending;
}

export function channelKey(id: string) {
  return "job/telegram-channel/v1/" + createHash("sha256").update(id.toLowerCase()).digest("hex");
}

// One compact broadcast per minute. Recompute queued changes from their original baseline so round trips disappear.
export async function channelTick(settings: Settings, scheduledTime: number, now = Date.now()) {
  const sql = d1()!;
  const key = channelKey(settings.id);
  const lease = crypto.randomUUID(), slot = new Date(Math.floor(scheduledTime / 60000) * 60000).toISOString();
  const [row] = await sql.query(st`INSERT INTO watch_feed(feed_key,refresh_after,lease_id,lease_until)
    SELECT ${key},${slot},${lease},strftime('%Y-%m-%dT%H:%M:%fZ','now','+45 seconds')
    WHERE EXISTS(SELECT 1 FROM d1_cutover WHERE id=1 AND accepting_writes=1)
    ON CONFLICT(feed_key) DO UPDATE SET refresh_after=excluded.refresh_after,lease_id=excluded.lease_id,lease_until=excluded.lease_until
    WHERE watch_feed.refresh_after<excluded.refresh_after AND watch_feed.lease_until<=strftime('%Y-%m-%dT%H:%M:%fZ')
    RETURNING packet`);
  if (!row) return;
  const state: State = row.packet ? d1Json(row.packet) : { accounts: {}, consensus: {}, pending: {}, sent: {}, cooldown: {} };
  const save = async (release: boolean) => (await sql.query(st`UPDATE watch_feed SET packet=${marketJson(state)},
    lease_until=CASE WHEN ${release} THEN '-infinity' ELSE lease_until END, collected_at=strftime('%Y-%m-%dT%H:%M:%fZ')
    WHERE feed_key=${key} AND lease_id=${lease} AND lease_until>strftime('%Y-%m-%dT%H:%M:%fZ')
    AND EXISTS(SELECT 1 FROM d1_cutover WHERE id=1 AND accepting_writes=1) RETURNING 1`)).length;
  // Check publication rights with the private binding before recording a baseline. No test post is needed.
  if (state.access !== "ready" && (state.retryAt ?? 0) <= now) {
    const bot = await telegramPost(settings.token, "getMe", {});
    const member = bot.ok && bot.result?.id && bot.result.username === process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME
      ? await telegramPost(settings.token, "getChatMember", { chat_id: settings.id, user_id: bot.result.id }) : undefined;
    const error = member?.error_code ?? bot.error_code;
    state.access = error ? "telegram_" + error : !member ? "bot_mismatch" :
      member.ok && member.result?.status === "administrator" && member.result.can_post_messages === true ? "ready" : "cannot_post";
    if (state.access !== "ready") {
      const delay = member?.parameters?.retry_after ?? bot.parameters?.retry_after ?? 60;
      state.retryAt = Date.now() + Math.max(60, delay) * 1000;
      console.warn({ event: "tg_channel_access_failed", reason: state.access });
    }
  }
  if (state.access !== "ready") {
    await save(true);
    return;
  }
  const progress = await readTraderArchiveProgress();
  const yesterday = reportDue(settings.cron, scheduledTime) ? (await savedCloses(now).catch(() => {
    console.warn({ event: "tg_channel_closing_read_failed" });
    return { yesterday: {} };
  })).yesterday : undefined;
  advanceChannel(state, settings, progress, now, yesterday);
  const scope = Object.keys(state.pending).filter(k => !state.cooldown[k])
    .sort((a,b) => a === "daily" ? -1 : b === "daily" ? 1 : state.pending[a].since - state.pending[b].since)[0];
  if (!scope || (state.retryAt ?? 0) > now) {
    await save(true);
    return;
  }

  // Reserve before the network call. Only a confirmed rejection is safe to retry.
  const item = state.pending[scope];
  delete state.pending[scope];
  state.sent[item.key] = now + ttl;
  if (scope !== "daily" && settings.cooldown) {
    const [, account, symbol] = scope.split(":");
    state.cooldown[scope] = { until: now + settings.cooldown,
      anchor: item.before && bySymbol(state.accounts[account], symbol) };
  }
  state.lastError = "delivery_unconfirmed";
  if (!await save(false)) return;
  const result = await sendChannelMessage(settings.token, settings.id, item.message).catch(() => undefined);
  if (result?.ok === true) {
    state.lastPushAt = new Date(Date.now()).toISOString();
    delete state.lastError;
  } else {
    const code = result?.error_code;
    if (code) state.lastError = "telegram_" + code;
    if (code === 403) state.access = "cannot_post";
    console.warn({ event: "tg_channel_delivery_failed", kind: scope.split(":")[0], code: code ?? "unknown", attempt: item.attempts + 1 });
    if (result?.ok === false && code && (code === 429 || code >= 500)) {
      state.retryAt = Date.now() + Math.max(1, Number(result.parameters?.retry_after) || 60) * 1000;
      if (++item.attempts <= 2) {
        delete state.sent[item.key];
        delete state.cooldown[scope];
        state.pending[scope] = item;
      }
    }
  }
  await save(true);
}
