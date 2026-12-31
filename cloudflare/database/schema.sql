CREATE TABLE cf_jobs (
  job TEXT PRIMARY KEY, owner TEXT NOT NULL DEFAULT 'hold' CHECK (owner IN ('vercel','hold','cloudflare')),
  slot INTEGER NOT NULL DEFAULT -1, leased_until TEXT NOT NULL DEFAULT '-infinity',
  finished_at TEXT, state TEXT, prior_at TEXT, prior_state TEXT
) STRICT;
CREATE TABLE d1_cutover (id INTEGER PRIMARY KEY CHECK (id=1), accepting_writes INTEGER NOT NULL CHECK (accepting_writes IN (0,1))) STRICT;
INSERT INTO d1_cutover VALUES (1,0);

CREATE TABLE watch_feed (
  feed_key TEXT PRIMARY KEY, packet TEXT CHECK (json_valid(packet)), refresh_after TEXT NOT NULL DEFAULT '-infinity',
  lease_id TEXT, lease_until TEXT NOT NULL DEFAULT '-infinity', collected_at TEXT
) STRICT;
CREATE TABLE watch_daily (
  day TEXT NOT NULL, feed_key TEXT NOT NULL, collected_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z')),
  packet TEXT NOT NULL CHECK (json_valid(packet)), PRIMARY KEY (day, feed_key)
) STRICT;
CREATE INDEX watch_daily_by_feed ON watch_daily(feed_key,day);

CREATE TABLE position_events (
  account_key TEXT NOT NULL, source TEXT NOT NULL, message_id TEXT CHECK (CAST(message_id AS INTEGER)>0),
  kind TEXT NOT NULL CHECK (kind IN ('open','add','reduce','close','leverage')), event_at TEXT NOT NULL,
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z')), event TEXT NOT NULL CHECK (json_valid(event)),
  archive_id INTEGER PRIMARY KEY AUTOINCREMENT, source_event_id TEXT,
  CHECK ((message_id IS NULL) <> (source_event_id IS NULL)),
  UNIQUE (account_key,source,message_id), UNIQUE (account_key,source,source_event_id)
) STRICT;
CREATE INDEX position_events_archive_page ON position_events(account_key,event_at DESC,archive_id DESC)
  WHERE source_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS position_events_archive_kind ON position_events(account_key,kind,event_at DESC,archive_id DESC)
  WHERE source_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS position_events_settlement_page
  ON position_events(account_key,kind,(json_type(event,'$.close') IS NOT NULL),event_at DESC,archive_id DESC,source)
  WHERE source_event_id IS NOT NULL AND kind='close';
CREATE INDEX IF NOT EXISTS position_events_changes_page ON position_events(account_key,event_at DESC,archive_id DESC)
  WHERE source_event_id IS NOT NULL AND (kind IN ('open','add','reduce','leverage') OR (kind='close' AND json_type(event,'$.change') IS NOT NULL));
CREATE TABLE position_snapshots (
  account_key TEXT NOT NULL, source TEXT NOT NULL, observed_at TEXT NOT NULL,
  captured_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z')),
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot)), PRIMARY KEY (account_key,source,observed_at)
) STRICT;

CREATE INDEX IF NOT EXISTS position_events_close_id
  ON position_events(account_key,source,kind,message_id,event->>'$.close.id',event_at DESC,archive_id DESC)
  WHERE source_event_id IS NOT NULL AND kind='close';
CREATE INDEX IF NOT EXISTS position_events_expiry ON position_events(event_at);
CREATE INDEX IF NOT EXISTS position_snapshots_expiry ON position_snapshots(observed_at);

CREATE TABLE public_statements (
  channel TEXT NOT NULL, post_id TEXT NOT NULL, trader TEXT NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL,
  excerpt INTEGER NOT NULL CHECK (excerpt IN (0,1)), linkable INTEGER NOT NULL CHECK (linkable IN (0,1)),
  url TEXT NOT NULL, posted_at TEXT NOT NULL, first_seen_at TEXT, PRIMARY KEY (channel,post_id)
) STRICT;
CREATE INDEX statements_by_trader ON public_statements(trader,posted_at DESC,channel,post_id);

CREATE TABLE telegram_subscribers (
  id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL UNIQUE, username TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z')),
  notification_mode TEXT NOT NULL DEFAULT 'selected' CHECK (notification_mode IN ('selected','all','off')),
  notifications_since TEXT NOT NULL DEFAULT '-infinity'
) STRICT;
CREATE TABLE trader_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL REFERENCES telegram_subscribers(chat_id) ON DELETE CASCADE,
  target_id TEXT NOT NULL, min_change_pct TEXT NOT NULL DEFAULT '10' CHECK (CAST(min_change_pct AS REAL)>=0),
  cooldown_minutes INTEGER NOT NULL DEFAULT 2 CHECK (cooldown_minutes>=0), last_notified_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z')), lease TEXT, lease_until TEXT,
  UNIQUE(chat_id,target_id)
) STRICT;
CREATE INDEX trader_subscriptions_target ON trader_subscriptions(target_id);
CREATE TABLE telegram_updates (
  update_id TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z'))
) STRICT;
CREATE TABLE telegram_observations (
  account TEXT PRIMARY KEY, observed_at TEXT NOT NULL, source TEXT NOT NULL, holdings TEXT NOT NULL CHECK (json_valid(holdings))
) STRICT;
CREATE TABLE telegram_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT, subscription_id INTEGER NOT NULL REFERENCES trader_subscriptions(id) ON DELETE CASCADE,
  event_key TEXT NOT NULL, event TEXT NOT NULL CHECK (json_valid(event)), occurred_at TEXT NOT NULL,
  due_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z')), finished INTEGER NOT NULL DEFAULT 0 CHECK (finished IN (0,1)),
  UNIQUE(subscription_id,event_key)
) STRICT;
CREATE INDEX telegram_deliveries_pending ON telegram_deliveries(subscription_id,occurred_at DESC) WHERE NOT finished;

CREATE TABLE notification_accounts (
  chat_id TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z')),
  next_test_at TEXT NOT NULL DEFAULT '-infinity'
) STRICT;
CREATE TABLE notification_logins (
  code TEXT PRIMARY KEY, chat_id TEXT NOT NULL, expires_at TEXT NOT NULL, consumed_at TEXT
) STRICT;
CREATE INDEX notification_logins_expiry ON notification_logins(expires_at);
CREATE TABLE notification_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL CHECK (CAST(chat_id AS INTEGER)<>0),
  provider TEXT NOT NULL CHECK (provider IN ('discord','bark','feishu','dingtalk','pushplus')),
  credentials TEXT NOT NULL, credential_hash TEXT NOT NULL, target_id TEXT NOT NULL,
  min_change_pct TEXT NOT NULL DEFAULT '10' CHECK (CAST(min_change_pct AS REAL)>=0),
  cooldown_minutes INTEGER NOT NULL DEFAULT 2 CHECK (cooldown_minutes>0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z')), revision TEXT NOT NULL,
  last_notified_at TEXT, last_status TEXT CHECK (last_status IN ('sent','rejected','unknown')),
  last_status_at TEXT, lease TEXT, lease_until TEXT, UNIQUE(chat_id,provider,target_id)
) STRICT;
CREATE INDEX notification_channels_target ON notification_channels(target_id);
CREATE TABLE notification_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT, channel_id INTEGER NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
  revision TEXT NOT NULL, event_key TEXT NOT NULL, event TEXT NOT NULL CHECK (json_valid(event)), occurred_at TEXT NOT NULL,
  due_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z')), finished INTEGER NOT NULL DEFAULT 0 CHECK (finished IN (0,1)),
  UNIQUE(channel_id,revision,event_key)
) STRICT;
CREATE INDEX notification_deliveries_pending ON notification_deliveries(channel_id,revision,occurred_at DESC) WHERE NOT finished;
CREATE TABLE notification_rotation (
  channel_id INTEGER NOT NULL PRIMARY KEY REFERENCES notification_channels(id) ON DELETE CASCADE,
  revision TEXT NOT NULL, credentials TEXT NOT NULL,
  credential_hash TEXT NOT NULL CHECK (length(credential_hash)=64 AND credential_hash NOT GLOB '*[^0-9a-f]*')
) STRICT;
CREATE TABLE notification_device_sequence (id INTEGER PRIMARY KEY CHECK (id=1), last_id INTEGER NOT NULL CHECK (last_id<=0)) STRICT;
INSERT INTO notification_device_sequence VALUES (1,0);

CREATE TABLE users (
  id TEXT PRIMARY KEY, tg_chat_id TEXT UNIQUE CHECK (CAST(tg_chat_id AS INTEGER)>0), tg_username TEXT,
  tg_first_name TEXT, last_login_at TEXT,
  is_tg_active INTEGER NOT NULL DEFAULT 1 CHECK (is_tg_active IN (0,1)),
  recovery_digest TEXT NOT NULL UNIQUE CHECK (length(recovery_digest)=64 AND recovery_digest NOT GLOB '*[^0-9a-f]*'),
  merged_into TEXT REFERENCES users(id) DEFERRABLE INITIALLY DEFERRED,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z')),
  recovery_digest_alt TEXT UNIQUE CHECK (length(recovery_digest_alt)=64 AND recovery_digest_alt NOT GLOB '*[^0-9a-f]*'
    AND recovery_digest_alt<>recovery_digest),
  CHECK (merged_into IS NULL OR (merged_into<>id AND tg_chat_id IS NULL))
) STRICT;
CREATE TABLE user_follows (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), trader_id TEXT NOT NULL, symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('long','short')), entry_price TEXT NOT NULL,
  virtual_margin TEXT NOT NULL DEFAULT '1000' CHECK (CAST(virtual_margin AS REAL)>0),
  notify_on_exit INTEGER NOT NULL DEFAULT 1 CHECK (notify_on_exit IN (0,1)),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED')), position_ref TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z')), closed_at TEXT, exit_price TEXT,
  entry_ticks TEXT CHECK (json_valid(entry_ticks)), exit_ticks TEXT CHECK (json_valid(exit_ticks)),
  CHECK ((status='OPEN' AND closed_at IS NULL AND exit_price IS NULL) OR (status='CLOSED' AND closed_at IS NOT NULL)),
  CHECK (CAST(entry_price AS REAL)>0 OR (entry_price='0' AND entry_ticks IS NOT NULL)),
  CHECK (CAST(exit_price AS REAL)>0 OR (exit_price='0' AND exit_ticks IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX user_follows_open_owner ON user_follows(user_id,trader_id,symbol,side) WHERE status='OPEN';
CREATE INDEX user_follows_owner_history ON user_follows(user_id,created_at DESC,id DESC);
CREATE INDEX user_follows_open_trader ON user_follows(trader_id,symbol,side) WHERE status='OPEN';
CREATE INDEX user_follows_exit_targets ON user_follows(trader_id,symbol,side) WHERE status='OPEN' AND notify_on_exit;
CREATE TABLE tg_bind_tokens (
  token TEXT PRIMARY KEY CHECK (length(token)=64 AND token NOT GLOB '*[^0-9a-f]*'),
  anonymous_user_id TEXT NOT NULL REFERENCES users(id),
  browser_digest TEXT NOT NULL CHECK (length(browser_digest)=64 AND browser_digest NOT GLOB '*[^0-9a-f]*'),
  expires_at TEXT NOT NULL, bound_user_id TEXT REFERENCES users(id), tg_chat_id TEXT CHECK (CAST(tg_chat_id AS INTEGER)>0),
  redeemed_at TEXT
) STRICT;
CREATE INDEX tg_bind_tokens_expiry ON tg_bind_tokens(expires_at);
CREATE TABLE follow_exit_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT, follow_id TEXT NOT NULL REFERENCES user_follows(id) ON DELETE CASCADE,
  event_key TEXT NOT NULL, event TEXT NOT NULL CHECK (json_valid(event)), occurred_at TEXT NOT NULL,
  due_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','rejected','unknown')),
  UNIQUE(follow_id,event_key)
) STRICT;
CREATE INDEX follow_exit_deliveries_due ON follow_exit_deliveries(due_at,id) WHERE status='pending';

CREATE TABLE position_follow_verifications (
  platform TEXT NOT NULL CHECK (platform IN ('binance','okx')),
  uid_digest TEXT NOT NULL CHECK (length(uid_digest)=64 AND uid_digest NOT GLOB '*[^0-9a-f]*'),
  trader_key TEXT NOT NULL, position_ref TEXT NOT NULL, instrument TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('long','short')), quantity TEXT NOT NULL, quantity_unit TEXT NOT NULL,
  entry_price TEXT NOT NULL, verified_at TEXT NOT NULL, quantity_ticks TEXT CHECK (json_valid(quantity_ticks)),
  entry_ticks TEXT CHECK (json_valid(entry_ticks)), PRIMARY KEY (platform,uid_digest,trader_key,position_ref),
  CHECK (CAST(quantity AS REAL)>0 OR (quantity='0' AND quantity_ticks IS NOT NULL)),
  CHECK (CAST(entry_price AS REAL)>0 OR (entry_price='0' AND entry_ticks IS NOT NULL))
) STRICT;
CREATE TABLE trader_tracking_requests (
  platform TEXT NOT NULL CHECK (platform IN ('binance','okx')), trader_id TEXT NOT NULL CHECK (length(trader_id)<=32),
  trader_name TEXT CHECK (length(trader_name)<=120), verified_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z')),
  submission_count INTEGER NOT NULL DEFAULT 1 CHECK (submission_count>0), last_submitted_at TEXT,
  PRIMARY KEY (platform,trader_id)
) STRICT;
CREATE TABLE trader_request_challenges (signature TEXT PRIMARY KEY, expires_at TEXT NOT NULL) STRICT;

CREATE TABLE product_visitors (
  visitor_key TEXT PRIMARY KEY, first_day TEXT NOT NULL, last_day TEXT NOT NULL, first_device TEXT NOT NULL
) STRICT;
CREATE TABLE product_events (
  event_id TEXT PRIMARY KEY, visitor_key TEXT NOT NULL REFERENCES product_visitors(visitor_key) ON DELETE CASCADE,
  session_id TEXT NOT NULL, device TEXT NOT NULL CHECK (device IN ('mobile','desktop','unknown')),
  name TEXT NOT NULL CHECK (name IN ('view','trader_switch','lifecycle','history','activity','follow_visible','follow_start',
    'subscribe_start','request_start','follow_success','subscribe_success','request_success','related_position','cta_click')),
  page TEXT NOT NULL, account_key TEXT, trader TEXT, channel TEXT, target TEXT, entry TEXT,
  occurred_at TEXT NOT NULL, received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f000Z')), conversion_key TEXT UNIQUE,
  location TEXT, exchange TEXT, symbol TEXT
) STRICT;
CREATE INDEX product_events_time ON product_events(occurred_at);
CREATE INDEX product_events_by_visitor ON product_events(visitor_key,received_at);

CREATE VIEW site_watch_feed AS SELECT feed_key,packet,refresh_after FROM watch_feed WHERE feed_key IN (
  'job/trader-position-archive/aoying-okx','job/trader-position-archive/aoying-binance','job/trader-position-archive/btc_xingchen',
  'job/trader-position-archive/liuyuan','job/trader-position-archive/chaodi_jiedao','job/trader-position-archive/shuangfantian',
  'job/trader-position-archive/sky','copy-trades/sky','job/trader-position-archive/smartstar1','copy-trades/smartstar1',
  'job/trader-position-archive/xingchen_yiqin','copy-trades/xingchen_yiqin',
  'copy-trades/aoying-binance','copy-trades/btc_xingchen','copy-trades/liuyuan','copy-trades/chaodi_jiedao','copy-trades/shuangfantian',
  'activity/x','activity/statements','activity/mute','activity/btc7875'
);
CREATE VIEW site_watch_daily AS SELECT day,feed_key,packet FROM watch_daily WHERE feed_key IN (
  'consensus/close/aoying-okx','consensus/close/aoying-binance','consensus/close/btc_xingchen','consensus/close/liuyuan',
  'consensus/close/chaodi_jiedao','consensus/close/shuangfantian','consensus/close/sky','consensus/close/smartstar1','consensus/close/xingchen_yiqin'
) AND day BETWEEN date('now','+8 hours','-2 days') AND date('now','+8 hours','-1 day');
CREATE VIEW site_position_events AS SELECT account_key,source,source_event_id,kind,event_at,recorded_at,event,archive_id FROM position_events
  WHERE source_event_id IS NOT NULL AND message_id IS NULL
    AND account_key IN ('aoying-okx','aoying-binance','btc_xingchen','liuyuan','chaodi_jiedao','shuangfantian','sky','smartstar1','xingchen_yiqin');
CREATE VIEW site_position_snapshots AS SELECT account_key,source,observed_at,snapshot FROM position_snapshots
  WHERE account_key IN ('aoying-okx','aoying-binance','btc_xingchen','liuyuan','chaodi_jiedao','shuangfantian','sky','smartstar1','xingchen_yiqin');
CREATE VIEW site_public_statements AS SELECT trader,channel,post_id,author,body,excerpt,linkable,url,posted_at,first_seen_at
  FROM public_statements WHERE (trader='aoying' AND channel IN ('x','statements')) OR (trader='btc_xingchen' AND channel='btc7875');
CREATE VIEW collector_watch_feed AS SELECT feed_key,packet,refresh_after FROM watch_feed WHERE
  feed_key GLOB 'positions/*' OR feed_key GLOB 'changes/*' OR feed_key GLOB 'copy-trades/*'
  OR feed_key IN ('activity/x','activity/statements','activity/mute','activity/btc7875')
  OR feed_key GLOB 'job/trader-position-archive/*' OR feed_key='job/trader-archive-schedule';

CREATE TABLE IF NOT EXISTS consensus_signals (
  id INTEGER PRIMARY KEY, asset TEXT NOT NULL, symbol TEXT NOT NULL, direction TEXT NOT NULL CHECK(direction IN ('long','short')),
  issued_at INTEGER NOT NULL, entry_at INTEGER NOT NULL CHECK(entry_at>issued_at AND entry_at%60000=0),
  decision TEXT NOT NULL CHECK(json_valid(decision)), ended_at INTEGER,
  next_at INTEGER NOT NULL CHECK(next_at>=entry_at AND next_at<=entry_at+86400000),
  progress TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(progress)),
  status TEXT NOT NULL DEFAULT 'tracking' CHECK(status IN ('tracking','complete','incomplete')),
  attempted_at INTEGER NOT NULL DEFAULT 0, UNIQUE(asset,issued_at)
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS consensus_active ON consensus_signals(asset) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS consensus_due ON consensus_signals(status,attempted_at);
CREATE INDEX IF NOT EXISTS consensus_time ON consensus_signals(issued_at);
CREATE INDEX IF NOT EXISTS consensus_ended ON consensus_signals(ended_at) WHERE status<>'tracking';
