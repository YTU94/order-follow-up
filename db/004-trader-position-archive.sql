DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(360921004);
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'position_events'::regclass AND attname = 'source_event_id' AND NOT attisdropped
  ) THEN
    ALTER TABLE position_events
      DROP CONSTRAINT position_events_pkey,
      DROP CONSTRAINT position_events_kind_check,
      ALTER COLUMN message_id DROP NOT NULL,
      ADD COLUMN archive_id bigint GENERATED ALWAYS AS IDENTITY,
      ADD COLUMN source_event_id text,
      ADD PRIMARY KEY (archive_id),
      ADD UNIQUE (account_key, source, message_id),
      ADD UNIQUE (account_key, source, source_event_id),
      ADD CHECK (kind IN ('open', 'add', 'reduce', 'close', 'leverage')),
      ADD CHECK (num_nonnulls(message_id, source_event_id) = 1);
  END IF;
  CREATE INDEX IF NOT EXISTS position_events_archive_page
    ON position_events (account_key, event_at DESC, archive_id DESC) WHERE source_event_id IS NOT NULL;

  CREATE TABLE IF NOT EXISTS position_snapshots (
    account_key text NOT NULL,
    source text NOT NULL,
    observed_at timestamptz NOT NULL,
    captured_at timestamptz NOT NULL DEFAULT now(),
    snapshot jsonb NOT NULL,
    PRIMARY KEY (account_key, source, observed_at)
  );
  ALTER TABLE position_snapshots ENABLE ROW LEVEL SECURITY;
END
$migration$;
