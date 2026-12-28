-- Private, read-only D1 report. Calendar days in Asia/Shanghai (UTC+8).
-- trader_switch, cta_click and Telegram link attribution are historical.
-- For new clicks, filter Workers Logs by logType = ux_event and group by event.
-- A day counts once per visitor. Acquisition device stays fixed for cohorts.
WITH active AS (
  SELECT DISTINCT visitor_key,date(substr(occurred_at,1,19),'+8 hours') AS day FROM product_events
), cohorts AS (
  SELECT day,first_device,visitor_key,day=first_day AS fresh,
    EXISTS(SELECT 1 FROM active x WHERE x.visitor_key=a.visitor_key AND x.day=date(a.day,'+1 day')) AS d1,
    EXISTS(SELECT 1 FROM active x WHERE x.visitor_key=a.visitor_key AND x.day=date(a.day,'+7 days')) AS d7
  FROM active a JOIN product_visitors USING(visitor_key)
), devices(by_device) AS (VALUES (0),(1)), daily AS (
  SELECT day,CASE WHEN by_device THEN first_device ELSE 'all' END AS device,
    count(*) AS dau,count(*) FILTER(WHERE fresh) AS new_users,
    count(*) FILTER(WHERE NOT fresh) AS returning_users,
    round(avg(d1) FILTER(WHERE fresh),4) AS d1,round(avg(d7) FILTER(WHERE fresh),4) AS d7
  FROM cohorts CROSS JOIN devices GROUP BY day,2
)
SELECT day,device,dau,new_users,returning_users,
  CASE WHEN date(day,'+1 day') < date('now','+8 hours') THEN d1 END AS d1,
  CASE WHEN date(day,'+7 days') < date('now','+8 hours') THEN d7 END AS d7
FROM daily ORDER BY day DESC,device;

-- Rolling 30 days. Do not add subtotals across platforms or devices.
WITH dimensions(by_account,by_device) AS (VALUES (0,0),(0,1),(1,0),(1,1))
SELECT trader,CASE WHEN by_account THEN coalesce(account_key,'topic/feed') ELSE 'all' END AS account,
  CASE WHEN by_device THEN device ELSE 'all' END AS device,
  count(DISTINCT visitor_key) FILTER(WHERE name='view') AS uv,
  count(DISTINCT visitor_key) FILTER(WHERE name='view' AND entry='default') AS default_uv,
  count(DISTINCT visitor_key) FILTER(WHERE name='trader_switch') AS switch_uv,
  count(DISTINCT visitor_key) FILTER(WHERE name='lifecycle') AS lifecycle_uv,
  count(*) FILTER(WHERE name='lifecycle') AS opens
FROM product_events CROSS JOIN dimensions
WHERE occurred_at>=strftime('%Y-%m-%dT%H:%M:%f000Z','now','-30 days') AND trader IS NOT NULL
GROUP BY trader,by_account,by_device,2,3 ORDER BY uv DESC,trader;

WITH devices(by_device) AS (VALUES (0),(1)),
e AS (SELECT CASE WHEN by_device THEN device ELSE 'all' END AS device,name,visitor_key
  FROM product_events CROSS JOIN devices WHERE occurred_at>=strftime('%Y-%m-%dT%H:%M:%f000Z','now','-30 days')),
counts AS (SELECT device,name,count(*) AS uses,count(DISTINCT visitor_key) AS uv FROM e GROUP BY device,name),
base AS (SELECT device,count(DISTINCT visitor_key) AS users FROM e GROUP BY device)
SELECT device,name,uses,uv,users,round(1.0*uv/nullif(users,0),4) AS usage_rate
FROM counts JOIN base USING(device) ORDER BY device,name;

-- Outbound clicks, independent of exchange-side registrations or trades.
SELECT page,location,exchange,symbol,count(*) AS clicks,count(DISTINCT visitor_key) AS uv
FROM product_events
WHERE name='cta_click' AND occurred_at>=strftime('%Y-%m-%dT%H:%M:%f000Z','now','-30 days')
GROUP BY page,location,exchange,symbol ORDER BY clicks DESC;

-- Same browser, session, account or subscription target. Count distinct starting users.
WITH steps(started,finished) AS (VALUES ('follow_visible','follow_start'),('follow_start','follow_success'),
  ('subscribe_start','subscribe_success'),('request_start','request_success')),
e AS (SELECT * FROM product_events WHERE occurred_at>=strftime('%Y-%m-%dT%H:%M:%f000Z','now','-30 days')),
funnel AS (
  SELECT a.device,started,finished,count(DISTINCT a.visitor_key) AS starts,count(DISTINCT b.visitor_key) AS successes
  FROM steps JOIN e a ON a.name=started LEFT JOIN e b ON b.name=finished AND a.visitor_key=b.visitor_key
    AND a.session_id=b.session_id AND a.account_key IS NOT DISTINCT FROM b.account_key
    AND a.target IS NOT DISTINCT FROM b.target AND b.occurred_at>=a.occurred_at
    AND (a.name!='subscribe_start' OR a.entry=b.entry)
  GROUP BY a.device,started,finished
)
SELECT *,round(1.0*successes/nullif(starts,0),4) AS conversion_rate FROM funnel ORDER BY device,started;

-- Eligible visitors per feature. Deduplicate both sides within the selected device.
WITH e AS (SELECT * FROM product_events WHERE occurred_at>=strftime('%Y-%m-%dT%H:%M:%f000Z','now','-30 days')),
rules(event,feature,pages) AS (
  VALUES ('view','trader_switch','["overview","history","timeline"]'),
    ('view','lifecycle','["overview","history","timeline","activity"]'),
    ('view','related_position','["timeline","activity"]'),
    ('follow_visible','follow_success',NULL),
    ('view','request_success','["request"]'),
    ('subscribe_start','subscribe_success',NULL)
),
eligible AS (
  SELECT DISTINCT e.device,e.visitor_key,r.feature
  FROM e JOIN rules r ON e.name=r.event
  WHERE r.pages IS NULL OR e.page IN (SELECT value FROM json_each(r.pages))
)
SELECT a.device,feature,count(DISTINCT a.visitor_key) AS eligible_uv,count(DISTINCT b.visitor_key) AS used_uv,
  round(1.0*count(DISTINCT b.visitor_key)/nullif(count(DISTINCT a.visitor_key),0),4) AS usage_rate
FROM eligible a LEFT JOIN e b ON b.visitor_key=a.visitor_key AND b.name=a.feature AND b.device=a.device
GROUP BY a.device,feature ORDER BY a.device,feature;

-- TG subscriptions currently present vs website-attributed creations. Deletions and
-- re-subscriptions change the stock, so this is not a count of unique Telegram users.
SELECT (SELECT count(*) FROM trader_subscriptions WHERE created_at>=strftime('%Y-%m-%dT%H:%M:%f000Z','now','-30 days')) AS remaining_recent_subscriptions,
  count(*) FILTER(WHERE name='subscribe_success' AND entry='telegram') AS website_attributed_creations
FROM product_events WHERE occurred_at>=strftime('%Y-%m-%dT%H:%M:%f000Z','now','-30 days');
