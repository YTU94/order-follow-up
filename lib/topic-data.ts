import { publicStatement } from "./d1-public.ts";
import { databaseAvailable, db } from "./db";
import { d1, d1Json, d1Timestamp } from "./d1.ts";
import type { Profile } from "./catalog";
import type { Feed, Reading } from "./model";
import { hasHistory } from "./site";
import { matchesTopic, topicProfiles, type Topic } from "./topics";
import { binanceSignalSource, summarizeTraderStats, tradingStyle, traderSignalDays, traderStatsDays, type TraderSampleRow } from "./trader-stats";
import { overviewFeed, positionFeed } from "./upstream";

export async function readTopic(topic: Topic, selected?: { key: string; current: Promise<Reading> }) {
  return Promise.all(topicProfiles(topic).map(async profile => {
    async function read(feed: Feed): Promise<Reading> {
      const reading = await (feed === "current" && selected?.key === profile.key ? selected.current : positionFeed(profile, feed));
      if (!reading.snapshot || topic.kind === "trader" && feed === "current") return reading;
      const positions = reading.snapshot.positions.filter(row => matchesTopic(topic, row))
        .sort((a, b) => (b.closedAt ?? b.openedAt ?? 0) - (a.closedAt ?? a.openedAt ?? 0));
      return { ...reading, snapshot: { ...reading.snapshot, positions } };
    }
    const [current, history] = await Promise.all([read("current"), hasHistory(profile) ? read("history") : null]);
    return { profile, current, history };
  }));
}
export type TopicAccounts = Awaited<ReturnType<typeof readTopic>>;

async function readArchivedSamples(topic: Topic, from: number, to: number) {
  if (!databaseAvailable()) return null;
  // shortcut: signal matching looks back 90 days, extend the range if longer reported lifecycles are needed.
  const signalFrom = new Date(to - traderSignalDays * 86_400_000).toISOString();
  const keys = topicProfiles(topic).map(profile => profile.key);
  const sqlite=d1();
  if(sqlite) return (await sqlite.query(publicStatement("traderTopicSamples", JSON.stringify(keys), d1Timestamp(new Date(to).toISOString()), d1Timestamp(new Date(from).toISOString()), d1Timestamp(signalFrom), binanceSignalSource))).map(row=>({accountKey:row.accountKey,source:row.source,closed:d1Json(row.closed),change:d1Json(row.change)})) as TraderSampleRow[];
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

export async function readTraderTopic(topic: Topic, profile: Profile) {
  const to = Date.now();
  const from = to - traderStatsDays * 86_400_000;
  const overview = overviewFeed(profile);
  const [accounts, archived, { current, changes }] = await Promise.all([
    readTopic(topic, { key: profile.key, current: overview.then(data => data.current) }),
    readArchivedSamples(topic, from, to).catch(() => null), overview,
  ]);
  const rows = archived ?? accounts.flatMap(({ profile, history }) => {
    const snapshot = history?.snapshot;
    return snapshot?.positions.map(closed => ({ accountKey: profile.key, source: closed.source ?? snapshot.source, closed, change: null })) ?? [];
  });
  const snapshots = accounts.flatMap(({ current }) => current.snapshot ? [current.snapshot] : []);
  const stats = summarizeTraderStats(snapshots, rows, from, to);
  const partial = archived === null || accounts.some(({ current, history }) =>
    current.state !== "fresh" || (history !== null && history.state !== "fresh"));
  const closed = accounts.find(account => account.profile.key === profile.key)?.history ?? undefined;
  const tags = tradingStyle(stats, accounts.length === 1 && current.state === "fresh" ? current.snapshot.closed30d : undefined);
  return { closed, current, changes, stats: { ...stats, tags, partial } };
}

export type TraderStats = Awaited<ReturnType<typeof readTraderTopic>>["stats"];
