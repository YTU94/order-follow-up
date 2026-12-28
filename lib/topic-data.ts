import { getCache } from "../cloudflare/site/cache.mjs";
import { traderProgress, traderSummary } from "./trader-archive.ts";
import { publicStatement } from "./d1-public.ts";
import { databaseAvailable, db } from "./db.ts";
import { d1, d1Json, d1Timestamp, type D1 } from "./d1.ts";
import type { Profile } from "./catalog";
import type { Feed, Reading } from "./model";
import { hasHistory } from "./site.ts";
import { matchesTopic, topicProfiles, type Topic } from "./topics.ts";
import { binanceSignalSource, summarizeTraderStats, tradingStyle, traderSignalDays, traderStatsDays, type TraderSampleRow } from "./trader-stats.ts";
import { overviewFeed, positionFeed } from "./upstream.ts";

export async function readTopic(topic: Topic, selected?: {
  key: string; overview: ReturnType<typeof overviewFeed>; archived: ReturnType<typeof readArchivedSamples>; showClosed: boolean;
}) {
  return Promise.all(topicProfiles(topic).map(async profile => {
    const active = profile.key === selected?.key;
    const archive = selected && d1() && process.env.CF_ARCHIVE_READER === "1";
    const summary = active ? selected.overview : archive
      ? traderProgress(profile).then(traderSummary).catch(() => traderSummary()) : undefined;
    async function read(feed: Feed): Promise<Reading> {
      const reading = feed === "current" && summary ? (await summary).current : await positionFeed(profile, feed);
      if (!reading.snapshot || topic.kind === "trader" && feed === "current") return reading;
      const positions = reading.snapshot.positions.filter(row => matchesTopic(topic, row))
        .sort((a, b) => (b.closedAt ?? b.openedAt ?? 0) - (a.closedAt ?? a.openedAt ?? 0));
      return { ...reading, snapshot: { ...reading.snapshot, positions } };
    }
    async function readHistory() {
      if (!hasHistory(profile)) return null;
      // Only the closed tab and the archive failure fallback need actual history rows.
      if (archive && !(active && selected.showClosed) && await selected.archived) return null;
      return read("history");
    }
    const [current, history, status] = await Promise.all([read("current"), readHistory(), summary]);
    const historyState = history?.state ?? status?.historyState;
    return { profile, current, history, historyState };
  }));
}
export type TopicAccounts = Awaited<ReturnType<typeof readTopic>>;

type Sample = TraderSampleRow & { eventAt: string };
const pending = new Map<string, Promise<Sample[]>>();

async function d1Samples(sqlite: D1, keys: string[], from: string, to: string, signalFrom: string) {
  if (keys.length !== 1 && keys.length !== 2) throw Error("Unexpected trader accounts");
  const load = async () => {
    const stmt = publicStatement(keys.length === 1 ? "traderTopicSamples" : "traderTopicPair",
      ...keys, signalFrom, to, from, binanceSignalSource);
    return (await sqlite.query(stmt)).map(row => ({
      accountKey: row.accountKey, source: row.source, eventAt: row.eventAt,
      closed: d1Json(row.closed), change: d1Json(row.change),
    })) as Sample[];
  };
  if (process.env.CF_ARCHIVE_READER !== "1") return load();
  const key = `positions/trader-samples/v1/${traderStatsDays}/${traderSignalDays}/${keys.join(",")}`;
  const cache = getCache();
  const saved = await cache.get(key);
  let rows: Sample[];
  if (saved && saved.to <= to && Array.isArray(saved.rows)) rows = saved.rows;
  else {
    let task = pending.get(key);
    if (!task) {
      task = load().then(async rows => {
        await cache.set(key, { to, rows }, { ttl: 120 });
        return rows;
      }).finally(() => pending.delete(key));
      pending.set(key, task);
    }
    rows = await task;
  }
  // Reapply rolling bounds on hits so old signals cannot extend a holding period.
  return rows.filter(row => row.eventAt <= to && (row.eventAt >= from ||
    (row.eventAt >= signalFrom && row.source === binanceSignalSource && row.change !== null)));
}

async function readArchivedSamples(topic: Topic, from: number, to: number) {
  if (!databaseAvailable()) return null;
  // shortcut: signal matching looks back 90 days, extend the range if longer reported lifecycles are needed.
  const signalFrom = new Date(to - traderSignalDays * 86_400_000).toISOString();
  const keys = topicProfiles(topic).map(profile => profile.key);
  const sqlite = d1();
  if (sqlite) return d1Samples(sqlite, keys, d1Timestamp(new Date(from).toISOString()),
    d1Timestamp(new Date(to).toISOString()), d1Timestamp(signalFrom));
  return await db()`
    SELECT account_key AS "accountKey", source, event->'close' AS closed, event->'change' AS change
    FROM position_events
    WHERE account_key = ANY(${keys}::text[])
      AND source_event_id IS NOT NULL AND event_at <= ${new Date(to).toISOString()}::timestamptz
      AND (
        (event_at >= ${new Date(from).toISOString()}::timestamptz AND kind = 'close' AND event ? 'close')
        OR (event_at >= ${signalFrom}::timestamptz AND source = ${binanceSignalSource} AND event ? 'change')
      )
    ORDER BY event_at, archive_id` as TraderSampleRow[];
}

export async function readTraderTopic(topic: Topic, profile: Profile, showClosed: boolean) {
  const to = Date.now();
  const from = to - traderStatsDays * 86_400_000;
  const overview = overviewFeed(profile);
  const samples = readArchivedSamples(topic, from, to).catch(() => null);
  const [accounts, archived, { current, changes }] = await Promise.all([
    readTopic(topic, { key: profile.key, overview, archived: samples, showClosed }), samples, overview,
  ]);
  const rows = archived ?? accounts.flatMap(({ profile, history }) => {
    const snapshot = history?.snapshot;
    return snapshot?.positions.map(closed => ({ accountKey: profile.key, source: closed.source ?? snapshot.source, closed, change: null })) ?? [];
  });
  const snapshots = accounts.flatMap(({ current }) => current.snapshot ? [current.snapshot] : []);
  const stats = summarizeTraderStats(snapshots, rows, from, to);
  const partial = archived === null || accounts.some(({ current, historyState }) =>
    current.state !== "fresh" || (historyState !== undefined && historyState !== "fresh"));
  const closed = accounts.find(account => account.profile.key === profile.key)?.history ?? undefined;
  const tags = tradingStyle(stats, accounts.length === 1 && current.state === "fresh" ? current.snapshot.closed30d : undefined);
  return { closed, current, changes, stats: { ...stats, tags, partial } };
}

export type TraderStats = Awaited<ReturnType<typeof readTraderTopic>>["stats"];
