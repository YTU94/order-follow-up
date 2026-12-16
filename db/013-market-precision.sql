-- Apply after 008–010. Keep the rounded numeric columns in their original units.
-- Exact inputs for P&L are integer digits + decimal scale, never a float.
DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(360921013);
  PERFORM set_config('lock_timeout','3s',true);

  CREATE OR REPLACE FUNCTION market_ticks(n numeric) RETURNS jsonb
  LANGUAGE sql IMMUTABLE STRICT AS $f$
    SELECT CASE WHEN n <> round(n,2) THEN
      jsonb_build_array(replace(trim_scale(n)::text,'.','')::numeric::text, scale(trim_scale(n))) END
  $f$;

  CREATE OR REPLACE FUNCTION normalize_follow_amounts() RETURNS trigger LANGUAGE plpgsql AS $f$
  BEGIN
    IF TG_OP = 'INSERT' OR NEW.entry_price IS DISTINCT FROM OLD.entry_price THEN
      IF NEW.entry_price <= 0 THEN RAISE EXCEPTION 'Invalid entry price'; END IF;
      NEW.entry_ticks := market_ticks(NEW.entry_price);
      NEW.entry_price := trim_scale(round(NEW.entry_price,2));
    END IF;
    IF TG_OP = 'INSERT' OR NEW.exit_price IS DISTINCT FROM OLD.exit_price THEN
      IF NEW.exit_price <= 0 THEN RAISE EXCEPTION 'Invalid exit price'; END IF;
      NEW.exit_ticks := market_ticks(NEW.exit_price);
      NEW.exit_price := trim_scale(round(NEW.exit_price,2));
    END IF;
    NEW.virtual_margin := trim_scale(round(NEW.virtual_margin,2));
    RETURN NEW;
  END
  $f$;

  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='user_follows'::regclass AND attname='entry_ticks' AND NOT attisdropped) THEN
    ALTER TABLE user_follows
      ADD COLUMN entry_ticks jsonb, ADD COLUMN exit_ticks jsonb,
      DROP CONSTRAINT user_follows_entry_price_check,
      DROP CONSTRAINT user_follows_exit_price_check,
      ADD CHECK (entry_price > 0 OR (entry_price = 0 AND entry_ticks IS NOT NULL)),
      ADD CHECK (exit_price > 0 OR (exit_price = 0 AND exit_ticks IS NOT NULL));
    UPDATE user_follows SET entry_ticks=market_ticks(entry_price), exit_ticks=market_ticks(exit_price),
      entry_price=trim_scale(round(entry_price,2)), exit_price=trim_scale(round(exit_price,2)),
      virtual_margin=trim_scale(round(virtual_margin,2));
  END IF;
  CREATE OR REPLACE TRIGGER normalize_follow_amounts BEFORE INSERT OR UPDATE OF entry_price,exit_price,virtual_margin
    ON user_follows FOR EACH ROW EXECUTE FUNCTION normalize_follow_amounts();

  -- Read-only exchange verification is a receipt. Zero here means positive but below display precision.
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='position_follow_verifications'::regclass AND attname='quantity_ticks' AND NOT attisdropped) THEN
    ALTER TABLE position_follow_verifications
      ADD COLUMN quantity_ticks jsonb, ADD COLUMN entry_ticks jsonb,
      DROP CONSTRAINT position_follow_verifications_quantity_check,
      DROP CONSTRAINT position_follow_verifications_entry_price_check,
      ADD CHECK (quantity > 0 OR (quantity = 0 AND quantity_ticks IS NOT NULL)),
      ADD CHECK (entry_price > 0 OR (entry_price = 0 AND entry_ticks IS NOT NULL));
    UPDATE position_follow_verifications SET quantity_ticks=market_ticks(quantity), entry_ticks=market_ticks(entry_price),
      quantity=trim_scale(round(quantity,2)), entry_price=trim_scale(round(entry_price,2));
  END IF;

  CREATE OR REPLACE FUNCTION normalize_verified_amounts() RETURNS trigger LANGUAGE plpgsql AS $f$
  BEGIN
    IF NEW.quantity <= 0 OR NEW.entry_price <= 0 THEN RAISE EXCEPTION 'Invalid position'; END IF;
    NEW.quantity_ticks := market_ticks(NEW.quantity);
    NEW.entry_ticks := market_ticks(NEW.entry_price);
    NEW.quantity := trim_scale(round(NEW.quantity,2));
    NEW.entry_price := trim_scale(round(NEW.entry_price,2));
    RETURN NEW;
  END
  $f$;
  CREATE OR REPLACE TRIGGER normalize_verified_amounts BEFORE INSERT ON position_follow_verifications
    FOR EACH ROW EXECUTE FUNCTION normalize_verified_amounts();

  -- Compare against user thresholds at source precision. Round only after the enqueue filter.
  CREATE OR REPLACE FUNCTION normalize_alert_percent() RETURNS trigger LANGUAGE plpgsql AS $f$
  BEGIN
    IF jsonb_typeof(NEW.event->'changePct') = 'number' THEN
      NEW.event := jsonb_set(NEW.event,'{changePct}',to_jsonb(trim_scale(round((NEW.event->>'changePct')::numeric,2))));
    END IF;
    RETURN NEW;
  END
  $f$;
  CREATE OR REPLACE TRIGGER normalize_alert_percent BEFORE INSERT OR UPDATE OF event ON telegram_deliveries
    FOR EACH ROW EXECUTE FUNCTION normalize_alert_percent();
  CREATE OR REPLACE TRIGGER normalize_alert_percent BEFORE INSERT OR UPDATE OF event ON notification_deliveries
    FOR EACH ROW EXECUTE FUNCTION normalize_alert_percent();
  CREATE OR REPLACE TRIGGER normalize_alert_percent BEFORE INSERT OR UPDATE OF event ON follow_exit_deliveries
    FOR EACH ROW EXECUTE FUNCTION normalize_alert_percent();
END
$migration$;
