-- 仅用于已核对目录和视图的新主账户。将全部 <key> 替换为同一账户键。
-- 任务保持暂停。仅在新任务或未启动的 hold 任务下补建空基线。
INSERT INTO cf_jobs(job,owner,slot) VALUES ('<key>','hold',-1)
ON CONFLICT(job) DO NOTHING;

INSERT INTO watch_feed(feed_key,packet)
SELECT 'job/trader-position-archive/<key>', json_object(
  'checkedAt',strftime('%Y-%m-%dT%H:%M:%fZ','now'),
  'current',json_object('state','unavailable','snapshot',NULL)
) FROM cf_jobs WHERE job='<key>' AND owner='hold' AND slot=-1
ON CONFLICT(feed_key) DO NOTHING;
