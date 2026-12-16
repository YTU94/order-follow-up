-- Private, read-only. Calendar days in Asia/Shanghai. Only consenting browsers.
-- A day counts once per visitor. Acquisition device stays fixed for cohorts.
WITH active AS (
  SELECT DISTINCT visitor_key,(occurred_at AT TIME ZONE 'Asia/Shanghai')::date AS day FROM product_events
), cohorts AS (
  SELECT day,first_device,visitor_key,day=first_day AS fresh,
    EXISTS(SELECT FROM active x WHERE x.visitor_key=a.visitor_key AND x.day=a.day+1) AS d1,
    EXISTS(SELECT FROM active x WHERE x.visitor_key=a.visitor_key AND x.day=a.day+7) AS d7
  FROM active a JOIN product_visitors USING(visitor_key)
), daily AS (
  SELECT day,coalesce(first_device,'all') AS device,count(*) AS dau,count(*) FILTER(WHERE fresh) AS new_users,
    count(*) FILTER(WHERE NOT fresh) AS returning_users,
    round(avg(d1::int) FILTER(WHERE fresh),4) AS d1,round(avg(d7::int) FILTER(WHERE fresh),4) AS d7
  FROM cohorts GROUP BY day,ROLLUP(first_device)
)
SELECT day,device,dau,new_users,returning_users,
  CASE WHEN day+1 < (now() AT TIME ZONE 'Asia/Shanghai')::date THEN d1 END AS d1,
  CASE WHEN day+7 < (now() AT TIME ZONE 'Asia/Shanghai')::date THEN d7 END AS d7
FROM daily ORDER BY day DESC,device;

-- Rolling 30 days. Do not add subtotals across platforms or devices.
SELECT trader,CASE WHEN grouping(account_key)=1 THEN 'all' ELSE coalesce(account_key,'topic/feed') END AS account,
  coalesce(device,'all') AS device,
  count(DISTINCT visitor_key) FILTER(WHERE name='view') AS uv,
  count(DISTINCT visitor_key) FILTER(WHERE name='view' AND entry='default') AS default_uv,
  count(DISTINCT visitor_key) FILTER(WHERE name='trader_switch') AS switch_uv,
  count(DISTINCT visitor_key) FILTER(WHERE name='lifecycle') AS lifecycle_uv,
  count(*) FILTER(WHERE name='lifecycle') AS opens
FROM product_events WHERE occurred_at>=now()-interval '30 days' AND trader IS NOT NULL
GROUP BY trader,ROLLUP(account_key),ROLLUP(device) ORDER BY uv DESC,trader;

WITH e AS (SELECT * FROM product_events WHERE occurred_at>=now()-interval '30 days'),
counts AS (SELECT coalesce(device,'all') AS device,name,count(*) AS uses,count(DISTINCT visitor_key) AS uv
  FROM e GROUP BY ROLLUP(device),name),
base AS (SELECT coalesce(device,'all') AS device,count(DISTINCT visitor_key) AS users FROM e GROUP BY ROLLUP(device))
SELECT device,name,uses,uv,users,round(uv::numeric/nullif(users,0),4) AS usage_rate
FROM counts JOIN base USING(device) ORDER BY device,name;

-- Same browser, session, account or subscription target. Count distinct starting users.
WITH steps(started,finished) AS (VALUES ('follow_visible','follow_start'),('follow_start','follow_success'),
  ('subscribe_start','subscribe_success'),('request_start','request_success')),
e AS (SELECT * FROM product_events WHERE occurred_at>=now()-interval '30 days'),
funnel AS (
  SELECT a.device,started,finished,count(DISTINCT a.visitor_key) AS starts,count(DISTINCT b.visitor_key) AS successes
  FROM steps JOIN e a ON a.name=started LEFT JOIN e b ON b.name=finished AND a.visitor_key=b.visitor_key
    AND a.session_id=b.session_id AND a.account_key IS NOT DISTINCT FROM b.account_key
    AND a.target IS NOT DISTINCT FROM b.target AND b.occurred_at>=a.occurred_at
    AND (a.name!='subscribe_start' OR a.entry=b.entry)
  GROUP BY a.device,started,finished
)
SELECT *,round(successes::numeric/nullif(starts,0),4) AS conversion_rate FROM funnel ORDER BY device,started;

-- Eligible visitors per feature. Deduplicate both sides within the selected device.
WITH e AS (SELECT * FROM product_events WHERE occurred_at>=now()-interval '30 days'),
eligible AS (
  SELECT DISTINCT device,visitor_key,feature
  FROM e CROSS JOIN LATERAL unnest(ARRAY[
    CASE WHEN name='view' AND page IN ('overview','history','timeline') THEN 'trader_switch' END,
    CASE WHEN name='view' AND page IN ('overview','history','timeline','activity') THEN 'lifecycle' END,
    CASE WHEN name='view' AND page IN ('timeline','activity') THEN 'related_position' END,
    CASE WHEN name='follow_visible' THEN 'follow_success' END,
    CASE WHEN name='view' AND page='request' THEN 'request_success' END,
    CASE WHEN name='subscribe_start' THEN 'subscribe_success' END
  ]) f(feature) WHERE feature IS NOT NULL
)
SELECT a.device,feature,count(DISTINCT a.visitor_key) AS eligible_uv,count(DISTINCT b.visitor_key) AS used_uv,
  round(count(DISTINCT b.visitor_key)::numeric/nullif(count(DISTINCT a.visitor_key),0),4) AS usage_rate
FROM eligible a LEFT JOIN e b ON b.visitor_key=a.visitor_key AND b.name=a.feature AND b.device=a.device
GROUP BY a.device,feature ORDER BY a.device,feature;

-- TG subscriptions currently present vs website-attributed creations. Deletions and
-- re-subscriptions change the stock, so this is not a count of unique Telegram users.
SELECT (SELECT count(*) FROM trader_subscriptions WHERE created_at >= now()-interval '30 days') AS remaining_recent_subscriptions,
  count(*) FILTER(WHERE name='subscribe_success' AND entry='telegram') AS website_attributed_creations
FROM product_events WHERE occurred_at>=now()-interval '30 days';
