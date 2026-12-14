DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(360921006);

  CREATE TABLE IF NOT EXISTS notification_channels (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    chat_id bigint NOT NULL CHECK (chat_id > 0),
    provider text NOT NULL CHECK (provider IN ('discord', 'bark', 'feishu')),
    credentials text NOT NULL,
    credential_hash text NOT NULL,
    target_id text NOT NULL,
    min_change_pct numeric NOT NULL DEFAULT 5 CHECK (min_change_pct >= 0),
    cooldown_minutes int NOT NULL DEFAULT 15 CHECK (cooldown_minutes > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    revision uuid NOT NULL DEFAULT gen_random_uuid(),
    last_notified_at timestamptz,
    last_status text CHECK (last_status IN ('sent', 'rejected', 'unknown')),
    last_status_at timestamptz,
    lease uuid,
    lease_until timestamptz,
    UNIQUE (chat_id, provider)
  );
  CREATE INDEX IF NOT EXISTS notification_channels_target ON notification_channels(target_id);

  CREATE TABLE IF NOT EXISTS notification_deliveries (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id bigint NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
    revision uuid NOT NULL,
    event_key text NOT NULL,
    event jsonb NOT NULL,
    occurred_at timestamptz NOT NULL,
    due_at timestamptz NOT NULL DEFAULT now(),
    finished boolean NOT NULL DEFAULT false,
    UNIQUE (channel_id, revision, event_key)
  );
  CREATE INDEX IF NOT EXISTS notification_deliveries_pending
    ON notification_deliveries(channel_id, revision, occurred_at DESC) WHERE NOT finished;
  ALTER TABLE notification_channels ENABLE ROW LEVEL SECURITY;
  ALTER TABLE notification_deliveries ENABLE ROW LEVEL SECURITY;

  CREATE OR REPLACE FUNCTION notification_enqueue(events jsonb) RETURNS bigint LANGUAGE sql AS $enqueue$
    WITH inserted AS (
      INSERT INTO notification_deliveries(channel_id, revision, event_key, event, occurred_at)
      SELECT c.id, c.revision, e->>'eventKey', e, (e->>'at')::timestamptz
      FROM jsonb_array_elements(events) e
      JOIN notification_channels c ON c.target_id = e->>'targetId'
      WHERE abs((e->>'changePct')::numeric) >= c.min_change_pct
        AND (e->>'at')::timestamptz >= c.created_at
        AND (e->>'at')::timestamptz >= now() - interval '30 minutes'
        AND (c.last_notified_at IS NULL OR (e->>'at')::timestamptz >= c.last_notified_at + make_interval(mins => c.cooldown_minutes))
      ON CONFLICT DO NOTHING RETURNING id
    ) SELECT count(*) FROM inserted
  $enqueue$;
END
$migration$;
