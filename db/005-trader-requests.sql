DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(360921005);

  CREATE TABLE IF NOT EXISTS trader_tracking_requests (
    platform text NOT NULL CHECK (platform IN ('binance', 'okx')),
    trader_id varchar(32) NOT NULL,
    trader_name varchar(120),
    verified_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (platform, trader_id)
  );
  -- Older versions kept only the first verified request for each account.
  ALTER TABLE trader_tracking_requests
    ADD COLUMN IF NOT EXISTS submission_count integer NOT NULL DEFAULT 1 CHECK (submission_count > 0),
    ADD COLUMN IF NOT EXISTS last_submitted_at timestamptz;
  ALTER TABLE trader_tracking_requests ENABLE ROW LEVEL SECURITY;

  CREATE TABLE IF NOT EXISTS trader_request_challenges (
    signature text PRIMARY KEY,
    expires_at timestamptz NOT NULL
  );
  ALTER TABLE trader_request_challenges ENABLE ROW LEVEL SECURITY;
END
$migration$;
