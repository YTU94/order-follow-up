DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(360921007);
  CREATE TABLE IF NOT EXISTS notification_accounts (
    chat_id bigint PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT now(),
    next_test_at timestamptz NOT NULL DEFAULT '-infinity'
  );
  CREATE TABLE IF NOT EXISTS notification_logins (
    code text PRIMARY KEY,
    chat_id bigint NOT NULL,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz
  );
  CREATE INDEX IF NOT EXISTS notification_logins_expiry ON notification_logins(expires_at);
  ALTER TABLE notification_accounts ENABLE ROW LEVEL SECURITY;
  ALTER TABLE notification_logins ENABLE ROW LEVEL SECURITY;
END
$migration$;
