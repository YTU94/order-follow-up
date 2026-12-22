import { parameterized, type D1, type Statement, type Value } from "./d1.ts";

const queries = {
  feedPacket: `SELECT packet, refresh_after > strftime('%Y-%m-%dT%H:%M:%f000Z') AS valid
      FROM watch_feed WHERE feed_key=?`,
  traderProgress: `SELECT packet FROM watch_feed WHERE feed_key=?`,
  traderProgressBatch: `SELECT feed_key,packet FROM watch_feed
    WHERE feed_key IN (SELECT value FROM json_each(?))`,
  binanceCollectorHealth: `SELECT feed_key,packet->>'$.snapshot.checkedAt' AS book_ms,
    packet->>'$.history.updatedAt' AS history_at FROM watch_feed WHERE feed_key IN (SELECT value FROM json_each(?))`,
  traderHealthProgress: `SELECT feed_key,packet FROM watch_feed WHERE feed_key IN
      (SELECT value FROM json_each(?))`,
  traderHealthCounts: `SELECT keys.value AS account_key,
      (SELECT count(*) FROM position_snapshots s WHERE s.account_key=keys.value) AS snapshots,
      (SELECT count(*) FROM position_events e WHERE e.account_key=keys.value AND e.source_event_id IS NOT NULL) AS events,
      (SELECT count(*) FROM position_events e WHERE e.account_key=keys.value AND e.source_event_id IS NOT NULL
        AND json_type(e.event,'$.close') IS NOT NULL) AS closes
      FROM json_each(?) keys`,
  eventPageProgress: `SELECT packet FROM watch_feed WHERE feed_key=?`,
  eventPageSources: `SELECT count(DISTINCT source) AS count,min(source) AS first FROM position_events
        WHERE ? AND account_key=? AND source_event_id IS NOT NULL AND json_type(event,'$.close') IS NOT NULL`,
  eventPage: `SELECT CAST(archive_id AS TEXT) AS id,event,recorded_at FROM position_events
        WHERE account_key=? AND source_event_id IS NOT NULL AND
          CASE WHEN ? THEN json_type(event,'$.close') IS NOT NULL
          ELSE json_type(event,'$.change') IS NOT NULL OR json_type(event,'$.leverage') IS NOT NULL END
          AND (? IS NULL OR (event_at,archive_id)<(
            SELECT event_at,archive_id FROM position_events WHERE archive_id=CAST(? AS INTEGER)
              AND account_key=? AND source_event_id IS NOT NULL))
        ORDER BY event_at DESC,archive_id DESC LIMIT ?`,
  lifecyclePosition: `SELECT (SELECT packet FROM watch_feed WHERE feed_key=?) AS progress,
      (SELECT packet->'snapshot' FROM watch_feed WHERE feed_key=?) AS book,
      (SELECT event->'close' FROM position_events WHERE ? AND account_key=?
        AND source_event_id IS NOT NULL AND source=? AND kind='close' AND event->>'$.close.id'=?
        ORDER BY event_at DESC,archive_id DESC LIMIT 1) AS closed`,
  lifecycleEvents: `SELECT source,event->'change' AS change,event->>'$.close.closedAt' AS closed_at FROM position_events
    WHERE account_key=? AND kind <> 'leverage' AND source_event_id IS NOT NULL
      AND event_at BETWEEN ? AND ?
      AND coalesce(event->'change',event->'close')->>'instrument'=?
      AND coalesce(event->'change',event->'close')->>'side'=?
      AND (NOT ? OR (source=? AND event->>'$.close.id'=?))
    ORDER BY event_at DESC,archive_id DESC LIMIT 500`,
  lifecycleSamples: `WITH recent AS (
      SELECT observed_at,snapshot FROM position_snapshots WHERE account_key=? AND source=?
        AND observed_at BETWEEN ? AND ? ORDER BY observed_at DESC LIMIT 500
    ) SELECT observed_at,CASE WHEN json_type(snapshot,'$.nextCursor') IS NULL
      AND (NOT ? OR json_array_length(snapshot,'$.positions')<100) THEN (
      SELECT CASE WHEN count(*)=1 THEN min(p.value) END FROM json_each(recent.snapshot,'$.positions') p
      WHERE p.value->>'instrument'=? AND p.value->>'side'=? AND p.value->>'unit'=?
        AND (NOT ? OR p.value->>'id'=?)
      ) END AS sample FROM recent ORDER BY observed_at`,
  consensusCloses: `SELECT day,feed_key,packet FROM watch_daily
    WHERE day IN (?,?) AND feed_key IN (SELECT value FROM json_each(?))`,
  timelineFeeds: `SELECT feed_key,CASE WHEN feed_key LIKE 'job/%' THEN packet->'$.current.snapshot' ELSE packet->'snapshot' END AS snapshot
      FROM watch_feed WHERE feed_key IN (SELECT value FROM json_each(?))`,
  timelineEvents: `SELECT account_key AS account,source,CAST(archive_id AS TEXT) AS id,recorded_at,event->'change' AS change,event->'close' AS closed
      FROM position_events WHERE account_key IN (SELECT value FROM json_each(?))
        AND source_event_id IS NOT NULL AND event_at>=? AND kind!='leverage'
      ORDER BY event_at DESC,archive_id DESC LIMIT 501`,
  timelinePosts: `SELECT channel,post_id,author,body,excerpt,url,linkable,posted_at,first_seen_at FROM public_statements
      WHERE trader=? AND posted_at>=? ORDER BY posted_at DESC,channel,post_id LIMIT 501`,
  traderTopicSamples: `SELECT account_key AS accountKey,source,event->'close' AS closed,event->'change' AS change
    FROM position_events WHERE account_key IN (SELECT value FROM json_each(?)) AND source_event_id IS NOT NULL
      AND event_at<=? AND (
        (event_at>=? AND kind='close' AND json_type(event,'$.close') IS NOT NULL)
        OR (event_at>=? AND source=? AND json_type(event,'$.change') IS NOT NULL)
      ) ORDER BY event_at,archive_id`,
  positionBook: `SELECT packet,(SELECT packet->'$.current.snapshot' FROM watch_feed
            WHERE feed_key=?) AS positions
          FROM watch_feed WHERE feed_key=?`,
};

export function publicStatement(name: keyof typeof queries, ...values: Value[]): Statement {
  return parameterized(queries[name],...values);
}

const restricted = new Map(Object.values(queries).map(text => [
  text,
  text.replace(/\b(watch_feed|watch_daily|position_events|position_snapshots|public_statements)\b/g, "site_$1"),
]));

export function restrictArchiveStatement(stmt: Statement, collector = false) {
  const sql = restricted.get(stmt.text);
  if (!sql) return;
  return {text:collector ? sql.replace(/\bsite_watch_feed\b/g,"collector_watch_feed") : sql,params:stmt.params};
}

export function archiveReader(client: D1): D1 {
  function read({text,params}: Statement) {
    const scoped = restrictArchiveStatement({text,params});
    if (!scoped || !Array.isArray(params) || params.length !== scoped.text.split("?").length-1 ||
        params.some(value => value !== null && !(typeof value === "string" && value.length <= 8192) &&
          !(typeof value === "number" && Number.isFinite(value)))) throw Error("Invalid archive read");
    return scoped;
  }
  return {
    query: stmt => client.query(read(stmt)),
    batch: list => {
      if (!Array.isArray(list) || list.length < 1 || list.length > 4) throw Error("Invalid archive read batch");
      return client.batch(list.map(read));
    },
  };
}
