DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(360921016);
  ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_digest_alt text UNIQUE
    CHECK (recovery_digest_alt ~ '^[0-9a-f]{64}$' AND recovery_digest_alt <> recovery_digest);
  CREATE TABLE IF NOT EXISTS notification_rotation (
    channel_id bigint PRIMARY KEY REFERENCES notification_channels(id) ON DELETE CASCADE,
    revision uuid NOT NULL,
    credentials text NOT NULL,
    credential_hash text NOT NULL CHECK (credential_hash ~ '^[0-9a-f]{64}$')
  );
  ALTER TABLE notification_rotation ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON notification_rotation FROM PUBLIC;
END
$migration$;
