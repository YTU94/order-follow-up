DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(360921003);
  CREATE TABLE IF NOT EXISTS position_events (
    account_key text NOT NULL,
    source text NOT NULL,
    message_id bigint NOT NULL CHECK (message_id > 0),
    kind text NOT NULL CHECK (kind IN ('open', 'add', 'reduce', 'close')),
    event_at timestamptz NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    event jsonb NOT NULL,
    PRIMARY KEY (account_key, source, message_id)
  );
  ALTER TABLE position_events ENABLE ROW LEVEL SECURITY;
END
$migration$;
