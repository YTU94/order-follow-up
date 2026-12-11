import { liuyuanSource } from "./catalog";
import { db } from "./db";
import type { Feed, Reading } from "./model";
import { hasHistory } from "./site";
import { matchesTopic, topicProfiles, type Topic } from "./topics";
import { binanceSignalSource, summarizeTraderStats, traderSignalDays, traderStatsDays, type TraderSampleRow } from "./trader-stats";
import { positionFeed } from "./upstream";

export async function readTopic(topic: Topic) {
  return Promise.all(topicProfiles(topic).map(async profile => {
    async function read(feed: Feed): Promise<Reading> {
      const reading = await positionFeed(profile, feed);
      if (!reading.snapshot) return reading;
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
  if (!process.env.DATABASE_URL) return null;
  // shortcut: signal matching looks back 90 days, extend the range if longer reported lifecycles are needed.
  const signalFrom = new Date(to - traderSignalDays * 86_400_000).toISOString();
  return await db()`
    SELECT account_key AS "accountKey", source, event->'close' AS closed, event->'change' AS change
    FROM position_events
    WHERE account_key = ANY(${topicProfiles(topic).map(profile => profile.key)}::text[])
      AND event_at <= ${new Date(to).toISOString()}::timestamptz
      AND (
        (event_at >= ${new Date(from).toISOString()}::timestamptz AND kind = 'close' AND event ? 'close')
        OR (event_at >= ${signalFrom}::timestamptz AND source IN (${binanceSignalSource}, ${liuyuanSource}) AND event ? 'change')
      )
    ORDER BY event_at, message_id, archive_id` as TraderSampleRow[];
}

export async function readTraderTopic(topic: Topic) {
  const to = Date.now();
  const from = to - traderStatsDays * 86_400_000;
  const [accounts, archived] = await Promise.all([readTopic(topic), readArchivedSamples(topic, from, to).catch(() => null)]);
  const rows = archived ?? accounts.flatMap(({ profile, history }) => {
    const snapshot = history?.snapshot;
    return snapshot?.positions.map(closed => ({ accountKey: profile.key, source: closed.source ?? snapshot.source, closed, change: null })) ?? [];
  });
  const snapshots = accounts.flatMap(({ current }) => current.snapshot ? [current.snapshot] : []);
  const stats = summarizeTraderStats(snapshots, rows, from, to);
  const partial = archived === null || accounts.some(({ current, history }) =>
    (current.state !== "fresh" && current.state !== "quiet") || (history !== null && history.state !== "fresh"));
  return { accounts, stats: { ...stats, partial } };
}

export type TraderStats = Awaited<ReturnType<typeof readTraderTopic>>["stats"];
