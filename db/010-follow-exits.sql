DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(360921010);

  CREATE TABLE IF NOT EXISTS follow_exit_deliveries (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    follow_id uuid NOT NULL REFERENCES user_follows(id) ON DELETE CASCADE,
    event_key text NOT NULL,
    event jsonb NOT NULL,
    occurred_at timestamptz NOT NULL,
    due_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','rejected','unknown')),
    UNIQUE (follow_id,event_key)
  );
  CREATE INDEX IF NOT EXISTS follow_exit_deliveries_due
    ON follow_exit_deliveries(due_at,id) WHERE status='pending';
  CREATE INDEX IF NOT EXISTS user_follows_exit_targets
    ON user_follows(trader_id,symbol,side) WHERE status='OPEN' AND notify_on_exit;
  ALTER TABLE follow_exit_deliveries ENABLE ROW LEVEL SECURITY;

  CREATE OR REPLACE FUNCTION follow_exit_enqueue(events jsonb) RETURNS bigint LANGUAGE sql AS $enqueue$
    WITH inserted AS (
      INSERT INTO follow_exit_deliveries(follow_id,event_key,event,occurred_at)
      SELECT f.id,event->>'eventKey',event,(event->>'at')::timestamptz
      FROM jsonb_array_elements(events) event
      JOIN user_follows f ON f.trader_id=event->>'traderId' AND f.symbol=event->>'symbol' AND f.side=event->>'side'
      JOIN users u ON u.id=f.user_id AND u.tg_chat_id IS NOT NULL AND u.is_tg_active
      WHERE f.status='OPEN' AND f.notify_on_exit
        AND (event->>'action'='平仓' OR (event->>'action'='减仓' AND (event->>'changePct')::numeric<=-50))
        AND (event->>'at')::timestamptz >= f.created_at
        AND (event->>'at')::timestamptz >= now()-interval '30 minutes'
      ON CONFLICT DO NOTHING RETURNING id
    ) SELECT count(*) FROM inserted
  $enqueue$;
END
$migration$;
