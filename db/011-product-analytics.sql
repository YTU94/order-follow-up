DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(360921011);
  CREATE TABLE IF NOT EXISTS product_visitors (
    visitor_key text PRIMARY KEY,
    first_day date NOT NULL,
    last_day date NOT NULL,
    first_device text NOT NULL
  );
  CREATE TABLE IF NOT EXISTS product_events (
    event_id uuid PRIMARY KEY,
    visitor_key text NOT NULL REFERENCES product_visitors ON DELETE CASCADE,
    session_id uuid NOT NULL,
    device text NOT NULL CHECK (device IN ('mobile','desktop','unknown')),
    name text NOT NULL CHECK (name IN ('view','trader_switch','lifecycle','history','activity','follow_visible',
      'follow_start','subscribe_start','request_start','follow_success','subscribe_success','request_success','related_position')),
    page text NOT NULL,
    account_key text,
    trader text,
    channel text,
    target text,
    entry text,
    occurred_at timestamptz NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(),
    conversion_key text UNIQUE
  );
  CREATE INDEX IF NOT EXISTS product_events_time ON product_events(occurred_at);
  CREATE INDEX IF NOT EXISTS product_events_by_visitor ON product_events(visitor_key,received_at);
  ALTER TABLE product_visitors ENABLE ROW LEVEL SECURITY;
  ALTER TABLE product_events ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON product_events, product_visitors FROM PUBLIC;
END
$migration$;
