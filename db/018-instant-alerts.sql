-- PostgreSQL recovery only. Reserve by subscription and apply the quantity policy at delivery.
ALTER TABLE trader_subscriptions ALTER COLUMN min_change_pct SET DEFAULT 10, ALTER COLUMN cooldown_minutes SET DEFAULT 2;
ALTER TABLE notification_channels ALTER COLUMN min_change_pct SET DEFAULT 10, ALTER COLUMN cooldown_minutes SET DEFAULT 2;

CREATE OR REPLACE FUNCTION telegram_enqueue(events jsonb) RETURNS bigint LANGUAGE sql AS $$
  WITH inserted AS (
    INSERT INTO telegram_deliveries(subscription_id,event_key,event,occurred_at)
    SELECT s.id,event->>'eventKey',event,(event->>'at')::timestamptz
    FROM jsonb_array_elements(events) event
    JOIN trader_subscriptions s ON s.target_id=event->>'targetId'
    JOIN telegram_subscribers u ON u.chat_id=s.chat_id AND u.is_active
    WHERE u.notification_mode=CASE WHEN s.target_id='all_traders' THEN 'all' ELSE 'selected' END
      AND (event->>'at')::timestamptz>=greatest(s.created_at,u.notifications_since,now()-interval '30 minutes')
    ON CONFLICT DO NOTHING RETURNING id
  ) SELECT count(*) FROM inserted
$$;

CREATE OR REPLACE FUNCTION notification_enqueue(events jsonb) RETURNS bigint LANGUAGE sql AS $$
  WITH inserted AS (
    INSERT INTO notification_deliveries(channel_id,revision,event_key,event,occurred_at)
    SELECT c.id,c.revision,event->>'eventKey',event,(event->>'at')::timestamptz
    FROM jsonb_array_elements(events) event
    JOIN notification_channels c ON c.target_id=event->>'targetId'
    WHERE (event->>'at')::timestamptz>=greatest(c.created_at,now()-interval '30 minutes')
    ON CONFLICT DO NOTHING RETURNING id
  ) SELECT count(*) FROM inserted
$$;
