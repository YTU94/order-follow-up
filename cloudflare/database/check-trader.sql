-- D1 只读。只改下一行的账户键。所有时间为 UTC。非币安账户的成交簿字段为空。
WITH target(k) AS (VALUES ('<key>')),
data AS (
  SELECT k, j.owner, j.slot, j.finished_at, j.state AS job_state, j.prior_at,
         j.prior_state, p.packet AS progress, b.packet AS book
  FROM target
  LEFT JOIN cf_jobs j ON j.job=k
  LEFT JOIN site_watch_feed p ON p.feed_key='job/trader-position-archive/'||k
  LEFT JOIN site_watch_feed b ON b.feed_key='copy-trades/'||k
),
rows AS (SELECT value AS r FROM data,json_each(progress,'$.current.snapshot.positions'))
SELECT k, owner, slot, finished_at, job_state, prior_at, prior_state,
  progress->>'$.checkedAt' AS checked_at,
  progress->>'$.current.state' AS current_state,
  progress->>'$.current.snapshot.source' AS source,
  progress->>'$.current.snapshot.updatedAt' AS sampled_at,
  book->>'$.state' AS book_state,
  book->>'$.snapshot.baseline.portfolio' AS baseline_id,
  json_array_length(book,'$.snapshot.baseline.rows') AS baseline_directions,
  (SELECT count(*) FROM rows WHERE r->>'$.sizeEvidence'='verified') AS verified,
  (SELECT count(*) FROM rows WHERE r->>'$.sizeEvidence' IN ('peak','cost','window','realized','range')) AS estimated,
  (SELECT count(*) FROM rows WHERE r->>'$.quantity' IS NULL) AS unknown_size,
  datetime((book->>'$.snapshot.checkedAt')/1000.0,'unixepoch','subsec') AS book_at_utc,
  book->>'$.snapshot.orderTotal' AS order_total,
  book->>'$.snapshot.periodTotal' AS period_total,
  json_array_length(book,'$.snapshot.trades') AS retained_orders,
  json_array_length(book,'$.snapshot.periods') AS retained_periods,
  book->>'$.snapshot.completePeriods' AS complete_periods,
  progress->>'$.history.ready' AS history_ready,
  progress->>'$.history.state' AS history_state,
  progress->>'$.history.updatedAt' AS history_at,
  progress->>'$.history.cursor' AS cursor,
  progress->>'$.history.incomplete' AS history_incomplete,
  json_array_length(progress,'$.current.snapshot.positions') AS directions,
  (SELECT count(r->>'$.quantity') FROM rows) AS with_qty,
  (SELECT count(r->>'$.entry') FROM rows) AS with_entry,
  (SELECT count(r->>'$.price') FROM rows) AS with_price,
  (SELECT count(r->>'$.pnl') FROM rows) AS with_pnl,
  (SELECT count(r->>'$.margin') FROM rows) AS with_margin,
  (SELECT count(r->>'$.leverage') FROM rows) AS with_leverage,
  (SELECT count(r->>'$.estimatedLeverage') FROM rows) AS with_estimated_leverage,
  (SELECT count(r->>'$.firstIncreaseAt') FROM rows) AS with_first_increase,
  (SELECT count(r->>'$.openedAt') FROM rows) AS with_open_time,
  (SELECT min(observed_at) FROM site_position_snapshots WHERE account_key=k) AS first_sample,
  (SELECT count(*) FROM site_position_snapshots WHERE account_key=k) AS snapshots,
  (SELECT count(*) FROM site_position_events WHERE account_key=k AND json_type(event,'$.close')='object') AS closes,
  (SELECT count(DISTINCT source_event_id) FROM site_position_events WHERE account_key=k AND json_type(event,'$.close')='object') AS unique_closes,
  (SELECT group_concat(feed_key,', ') FROM watch_daily WHERE day=date('now') AND (
    feed_key='copy-trades/'||k OR feed_key GLOB 'positions/'||k||'/*' OR feed_key='changes/'||k OR feed_key GLOB 'changes/'||k||'/*')) AS saved_today_utc
FROM data;
