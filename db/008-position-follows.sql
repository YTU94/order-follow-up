DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(360921008);

  CREATE TABLE IF NOT EXISTS position_follow_verifications (
    platform text NOT NULL CHECK (platform IN ('binance', 'okx')),
    uid_digest text NOT NULL CHECK (uid_digest ~ '^[0-9a-f]{64}$'),
    trader_key text NOT NULL,
    position_ref text NOT NULL,
    instrument text NOT NULL,
    side text NOT NULL CHECK (side IN ('long', 'short')),
    quantity numeric NOT NULL CHECK (quantity > 0),
    quantity_unit text NOT NULL,
    entry_price numeric NOT NULL CHECK (entry_price > 0),
    verified_at timestamptz NOT NULL,
    PRIMARY KEY (platform, uid_digest, trader_key, position_ref)
  );
  ALTER TABLE position_follow_verifications ENABLE ROW LEVEL SECURITY;
END
$migration$;
