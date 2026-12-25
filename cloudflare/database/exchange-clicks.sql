-- Run once as a single D1 batch before deploying the private Worker.
CREATE TABLE product_events_new (
  event_id TEXT PRIMARY KEY, visitor_key TEXT NOT NULL REFERENCES product_visitors(visitor_key) ON DELETE CASCADE,
  session_id TEXT NOT NULL, device TEXT NOT NULL CHECK (device IN ('mobile','desktop','unknown')),
  name TEXT NOT NULL CHECK (name IN ('view','trader_switch','lifecycle','history','activity','follow_visible','follow_start',
    'subscribe_start','request_start','follow_success','subscribe_success','request_success','related_position','cta_click')),
  page TEXT NOT NULL, account_key TEXT, trader TEXT, channel TEXT, target TEXT, entry TEXT,
  occurred_at TEXT NOT NULL, received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z')), conversion_key TEXT UNIQUE,
  location TEXT, exchange TEXT, symbol TEXT
) STRICT;

INSERT INTO product_events_new(event_id,visitor_key,session_id,device,name,page,account_key,trader,channel,target,entry,occurred_at,received_at,conversion_key)
SELECT * FROM product_events;
DROP TABLE product_events;
ALTER TABLE product_events_new RENAME TO product_events;
CREATE INDEX product_events_time ON product_events(occurred_at);
CREATE INDEX product_events_by_visitor ON product_events(visitor_key,received_at);
