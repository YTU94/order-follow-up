import { createHash } from "node:crypto";
import { profiles, usesBinanceHistory, type Profile } from "../catalog.ts";
import { tradeBookKey, type Period } from "../copy-trades.ts";
import { summarizePositions } from "../consensus.ts";
import { marketJson } from "../market-storage.ts";
import { assetOf, type Position, type Snapshot } from "../model.ts";
import { assess, cooldownSeconds, lifecycle, notified, positionKey, type Anchors } from "../notifications/policy.ts";
import { d1, d1Json, d1Timestamp, statement as st } from "../d1.ts";
import { savedCloses, type SavedPositions } from "../saved-positions.ts";
import { sampleMaxAge, traderCheckMaxAge, readTraderArchiveProgress } from "../trader-archive.ts";
import { traderSlug } from "../topics.ts";
import { telegramPost } from "./api.ts";
import type { Alert } from "./events.ts";
import { samplePositions, type Diff, type Sample } from "./observations.ts";
import { syncBoard, type BoardState } from "./channel-board.ts";
import { consensusMessage, consensusSignal, dailyMessage, positionMessage, positionSize, sendChannelMessage, validChannelId,
  type CardSnapshot, type ChannelMessage, type Counts, type PositionContext } from "./channel-message.ts";

type Settings = { id: string; token: string; cooldown: number; threshold: number; cron: string; board: boolean };
type Env = Record<string, string | undefined>;
export function channelSettings(env: Env): Settings | undefined {
  const id = env.TG_CHANNEL_ID?.trim(), token = env.TELEGRAM_BOT_TOKEN;
  if (String(env.TG_CHANNEL_ENABLED) !== "true" || !token || !id || !validChannelId(id)) return;
  const cooldown = Number(env.TG_CHANNEL_COOLDOWN_SECONDS?.trim() || cooldownSeconds(env.NOTIFICATION_COOLDOWN_SECONDS));
  const threshold = Number(env.TG_CHANNEL_MIN_CHANGE_PCT?.trim() || 20);
  if (!Number.isSafeInteger(cooldown) || cooldown < 0 || cooldown > 86400 || !Number.isFinite(threshold) || threshold < 0) {
    throw Error("Invalid channel settings");
  }
  return { id, token, cooldown: cooldown * 1000, threshold, board: String(env.TG_PINNED_BOARD_ENABLED) !== "false",
    cron: env.TG_CHANNEL_DAILY_REPORT_CRON?.trim() || "0 9 * * *" };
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
type Pending = { key: string; since: number; attempts: number; due?: number; counts?: Counts } &
  ({ event: Alert; card?: CardSnapshot } | { event?: never; message: ChannelMessage });
type State = {
  access?: string;
  lastPushAt?: string;
  lastError?: string;
  board?: BoardState;
  accounts: Record<string, Sample & { stale?: boolean }>;
  anchors?: Anchors;
  coverage?: string;
  consensus: Record<string, Counts>;
  pending: Record<string, Pending>;
  cooldown: Record<string, { until: number }>;
  retryAt?: number;
  sent: Record<string, number>;
};
const ttl = 30 * 60_000;
const fresh = (stamp: string, now: number, max: number) => Date.parse(stamp) <= now + 60000 && now - Date.parse(stamp) < max;
const empty = { long: 0, short: 0, both: 0 };
const agreement = (counts: Counts) => counts.long >= 2 || counts.short >= 2;

function advancePositions(state: State, settings: Settings, profile: Profile, snapshot: Snapshot, now: number) {
  const prev = state.accounts[profile.key];
  if (prev && Date.parse(prev.at) >= Date.parse(snapshot.updatedAt)) return;
  const sample = samplePositions(profile, snapshot, prev);
  if (!sample) return;
  state.accounts[profile.key] = sample.next;
  for (const event of sample.events) {
    if (event.targetId !== traderSlug(profile)) continue;
    const scope = "position:" + positionKey(event);
    delete state.pending[scope];
    if (event.action === "反手") {
      delete state.pending["position:" + positionKey({ ...event, side: event.side === "long" ? "short" : "long" })];
    }
    const key = event.eventKey;
    if (state.sent[key]) continue;
    const { alert, due } = assess(event, state.anchors ??= {}, settings.threshold, settings.cooldown, {}, now);
    if (!alert && !due) continue;
    const item = alert ?? assess(event, state.anchors, settings.threshold, 0).alert!;
    const { source, estimated, performance, closed30d } = snapshot;
    state.pending[lifecycle(event) ? "position:" + key : scope] = {
      key, card: { source, estimated, performance, closed30d }, event: item, since: now, attempts: 0, due,
    };
  }
}

function advanceChannel(state: State, settings: Settings, progress: Progress, now: number, yesterday?: SavedPositions) {
  const saved: SavedPositions = {};
  const pending: State["pending"] = {};
  const queue = (scope: string, signature: string, message: ChannelMessage, base?: Pick<Pending, "counts">) => {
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
    saved[profile.key] = { ...snapshot, state: "fresh", checkedAt };
    advancePositions(state, settings, profile, snapshot, now);
  }
  for (const [scope, item] of Object.entries(state.pending)) {
    if (item.event) pending[scope] = item;
  }

  for (const [account, sample] of Object.entries(state.accounts)) sample.stale = !saved[account];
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
    if (scope.startsWith("position:") || entry.until <= now) delete state.cooldown[scope];
  }
  for (const [key, until] of Object.entries(state.sent)) if (until <= now) delete state.sent[key];
  state.pending = pending;
  return { current, saved };
}

// The immediate RPC already holds the last minute's observations plus all incoming diffs.
function instantSummary(accounts: State["accounts"], now: number) {
  const saved: SavedPositions = {};
  for (const [key, sample] of Object.entries(accounts)) {
    if (sample.stale) continue;
    saved[key] = { state: "fresh", updatedAt: sample.at, checkedAt: sample.at, source: sample.source as Snapshot["source"],
      positions: sample.holdings.map(({ metrics, ...row }) => ({
        entry: null, price: null, leverage: null, margin: null, currency: "", pnl: null, openedAt: null, closedAt: null,
        ...metrics, ...row,
      })) };
  }
  return { current: summarizePositions(saved, now).current, saved };
}

function positionContext({ current, saved }: ReturnType<typeof advanceChannel>, symbol: string): PositionContext | undefined {
  const asset = assetOf(symbol);
  const row = current.instruments.find(item => item.instrument === asset);
  if (!row || row.kind === "flat") return;
  const { long, short, both } = row;
  const sizes = { long: 0, short: 0 };
  if (long && short) {
    for (const account of current.accounts) {
      if (account.state !== "fresh") continue;
      for (const p of saved[account.key]?.positions ?? []) {
        if (p.side && !p.closedAt && p.quantity !== 0 && assetOf(p.instrument) === asset) {
          sizes[p.side] += positionSize(p, p.quantity, p.unit, asset) ?? 0;
        }
      }
    }
  }
  return { long, short, both, longSize: sizes.long, shortSize: sizes.short };
}

async function settlementFor(event: Alert) {
  const previous = event.position?.snapshot;
  if (event.action !== "平仓" || !previous || !event.traderId || !event.side) return;
  const profile = profiles.find(p => p.key === event.traderId);
  if (profile?.platform === "币安" && profile.source === "leader" && !usesBinanceHistory(profile)) {
    if (!previous.openedAt) return;
    const [book] = await d1()!.query(st`SELECT packet->'$.snapshot.periods' AS periods FROM watch_feed
      WHERE feed_key=${tradeBookKey(profile.key)} AND packet->>'state'='fresh'`);
    const periods: Period[] = d1Json(book?.periods) ?? [];
    const matches = periods.filter(p => p.instrument === event.symbol && p.side === event.side &&
      p.openedAt === previous.openedAt && p.closedAt && p.closedAt >= Date.parse(previous.at) && p.closedAt <= Date.parse(event.at));
    if (matches.length === 1) return { currency: previous.currency, pnl: matches[0].pnl ?? null, roi: matches[0].roi ?? null };
    return;
  }
  // Public settlement signals lack an opening time. Require matching size and entry within this observation interval.
  const rows = await d1()!.query(st`SELECT event->'close' AS position FROM position_events
    WHERE account_key=${event.traderId} AND source_event_id IS NOT NULL AND kind='close'
      AND event_at BETWEEN ${d1Timestamp(previous.at)} AND ${d1Timestamp(event.at)}
      AND source IN ('币安仓位历史','OKX 公开接口','公开平仓信号')
      AND event->>'$.close.instrument'=${event.symbol} AND event->>'$.close.side'=${event.side}
      AND (event->>'$.close.openedAt'=${previous.openedAt ?? null} OR
        (source='公开平仓信号' AND event->>'$.close.quantity'=${event.position!.before} AND event->>'$.close.entry'=${previous.entry ?? null}))
      LIMIT 2`);
  if (rows.length === 1) return d1Json(rows[0].position) as Position;
}

export function channelKey(id: string) {
  return "job/telegram-channel/v1/" + createHash("sha256").update(id.toLowerCase()).digest("hex");
}

// Direct changes and the minute tick share the channel lease, pending queue and sent signatures.
export async function channelTick(settings: Settings, scheduledTime: number, now = Date.now(), diffs?: Diff[]) {
  const sql = d1()!;
  const key = channelKey(settings.id);
  const lease = crypto.randomUUID(), slot = diffs ? "-infinity" : new Date(Math.floor(scheduledTime / 60000) * 60000).toISOString();
  const [row] = await sql.query(st`INSERT INTO watch_feed(feed_key,refresh_after,lease_id,lease_until)
    SELECT ${key},${slot},${lease},strftime('%Y-%m-%dT%H:%M:%fZ','now','+45 seconds')
    WHERE EXISTS(SELECT 1 FROM d1_cutover WHERE id=1 AND accepting_writes=1)
    ON CONFLICT(feed_key) DO UPDATE SET refresh_after=max(watch_feed.refresh_after,excluded.refresh_after),lease_id=excluded.lease_id,lease_until=excluded.lease_until
    WHERE (watch_feed.refresh_after<excluded.refresh_after OR ${!!diffs}) AND watch_feed.lease_until<=strftime('%Y-%m-%dT%H:%M:%fZ')
    RETURNING packet`);
  if (!row) return false;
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
  for (const [scope, item] of Object.entries(state.pending)) {
    const account = item.event?.traderId;
    if (account && !profiles.some(p => p.key === account)) delete state.pending[scope];
  }
  const priorAccounts = { ...state.accounts };
  const changes: Diff[] = diffs ?? (await sql.query(st`SELECT packet FROM watch_feed WHERE feed_key GLOB 'job/position-diff/*'
    ORDER BY collected_at LIMIT 20`)).map(item => d1Json(item.packet));
  for (const diff of changes) {
    const profile = profiles.find(p => p.key === diff.account);
    if (!profile || !fresh(diff.after.updatedAt,now,ttl)) continue;
    const prev = state.accounts[profile.key];
    if (!prev || Date.parse(prev.at) < Date.parse(diff.before.updatedAt)) {
      const prior = samplePositions(profile,diff.before,prev);
      if (prior) {
        state.accounts[profile.key] = prior.next;
        priorAccounts[profile.key] ??= prior.next;
      }
    }
    advancePositions(state,settings,profile,diff.after,now);
  }
  let summary: ReturnType<typeof advanceChannel> | undefined;
  if (!diffs) {
    const progress = await readTraderArchiveProgress();
    const yesterday = reportDue(settings.cron, scheduledTime) ? (await savedCloses(now).catch(() => {
      console.warn({ event: "tg_channel_closing_read_failed" });
      return { yesterday: {} };
    })).yesterday : undefined;
    summary = advanceChannel(state, settings, progress, now, yesterday);
  }
  // Save the pre-batch signal through cooldowns and retries so an ongoing consensus doesn't ring again.
  let prior;
  for (const item of Object.values(state.pending)) {
    if (!item.event || !item.card || item.since !== now || lifecycle(item.event)) continue;
    prior ??= instantSummary(priorAccounts, now);
    item.card.priorSignal = consensusSignal(positionContext(prior, item.event.symbol));
  }
  const ready = Object.entries(state.pending).filter(([scope,item]) =>
    !state.cooldown[scope] && (item.due ?? 0) <= now && now - item.since <= ttl);
  const finish = async () => {
    if (settings.board && !diffs && summary && (state.retryAt ?? 0) <= now) {
      await syncBoard(state.board ??= {}, settings, summary.current, scheduledTime);
    }
    return !!await save(true);
  };
  if (!ready.length || (state.retryAt ?? 0) > now) return finish();
  const latest = summary ?? instantSummary(state.accounts, now);

  // Reserve before the network call. Only a confirmed rejection is safe to retry.
  for (const [scope,item] of ready) {
    delete state.pending[scope];
    state.sent[item.key] = now + ttl;
    if (scope.startsWith("consensus:")) state.cooldown[scope] = { until: now + 300_000 };
  }
  state.lastError = "delivery_unconfirmed";
  if (!await save(false)) return false;
  const results = await Promise.allSettled(ready.map(async ([,item]) => {
    if (!item.event) return sendChannelMessage(settings.token, settings.id, item.message);
    const settlement = await settlementFor(item.event).catch(() => {
      console.warn({ event: "tg_channel_settlement_unavailable" });
    });
    const message = positionMessage([item.event], item.card ?? { source: "公开监测快照" },
      positionContext(latest, item.event.symbol), settlement || undefined);
    return sendChannelMessage(settings.token, settings.id, message);
  }));
  delete state.lastError;
  for (const [index, [scope,item]] of ready.entries()) {
    const outcome = results[index];
    const result = outcome.status === "fulfilled" ? outcome.value : undefined;
    if (result?.ok === true) {
      state.lastPushAt = new Date(Date.now()).toISOString();
      if (item.event) notified(state.anchors ??= {}, item.event, now);
      continue;
    }
    const code = result?.error_code;
    state.lastError = code ? "telegram_" + code : "delivery_unconfirmed";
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
  return finish();
}
