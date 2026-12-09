CREATE TABLE IF NOT EXISTS watch_feed (
  feed_key text PRIMARY KEY,
  packet jsonb,
  refresh_after timestamptz NOT NULL DEFAULT '-infinity',
  lease_id uuid,
  lease_until timestamptz NOT NULL DEFAULT '-infinity',
  collected_at timestamptz
);
CREATE TABLE IF NOT EXISTS watch_daily (
  day date NOT NULL,
  feed_key text NOT NULL,
  collected_at timestamptz NOT NULL DEFAULT now(),
  packet jsonb NOT NULL,
  PRIMARY KEY (day, feed_key)
);
ALTER TABLE watch_feed ENABLE ROW LEVEL SECURITY;
ALTER TABLE watch_daily ENABLE ROW LEVEL SECURITY;
