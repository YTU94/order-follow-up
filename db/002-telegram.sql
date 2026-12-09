CREATE TABLE IF NOT EXISTS telegram_subscribers (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chat_id bigint NOT NULL UNIQUE,
  username text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS trader_subscriptions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chat_id bigint NOT NULL REFERENCES telegram_subscribers(chat_id) ON DELETE CASCADE,
  target_id text NOT NULL,
  min_change_pct numeric NOT NULL DEFAULT 5 CHECK (min_change_pct >= 0),
  cooldown_minutes integer NOT NULL DEFAULT 15 CHECK (cooldown_minutes >= 0),
  last_notified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  lease uuid, lease_until timestamptz,
  UNIQUE(chat_id, target_id)
);
CREATE INDEX IF NOT EXISTS trader_subscriptions_target ON trader_subscriptions(target_id);
CREATE TABLE IF NOT EXISTS telegram_updates (
  update_id bigint PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS telegram_observations (
  account text PRIMARY KEY,
  observed_at timestamptz NOT NULL,
  source text NOT NULL,
  holdings jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS telegram_deliveries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  subscription_id bigint NOT NULL REFERENCES trader_subscriptions(id) ON DELETE CASCADE,
  event_key text NOT NULL,
  event jsonb NOT NULL,
  occurred_at timestamptz NOT NULL,
  due_at timestamptz NOT NULL DEFAULT now(),
  finished boolean NOT NULL DEFAULT false,
  UNIQUE(subscription_id, event_key)
);
CREATE INDEX IF NOT EXISTS telegram_deliveries_pending ON telegram_deliveries(subscription_id, occurred_at DESC) WHERE NOT finished;
ALTER TABLE telegram_subscribers ENABLE ROW LEVEL SECURITY;
ALTER TABLE trader_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE telegram_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE telegram_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE telegram_deliveries ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION telegram_enqueue(events jsonb) RETURNS bigint LANGUAGE sql AS $$
  WITH inserted AS (
    INSERT INTO telegram_deliveries(subscription_id,event_key,event,occurred_at)
    SELECT s.id, event->>'eventKey', event, (event->>'at')::timestamptz
    FROM jsonb_array_elements(events) event
    JOIN trader_subscriptions s ON s.target_id = event->>'targetId'
    JOIN telegram_subscribers u ON u.chat_id = s.chat_id AND u.is_active
    WHERE abs((event->>'changePct')::numeric) >= s.min_change_pct
      AND (event->>'at')::timestamptz >= s.created_at
      AND (s.last_notified_at IS NULL OR (event->>'at')::timestamptz >= s.last_notified_at + make_interval(mins => s.cooldown_minutes))
    ON CONFLICT DO NOTHING RETURNING id
  ) SELECT count(*) FROM inserted
$$;
