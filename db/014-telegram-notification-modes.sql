DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(360921014);

  ALTER TABLE telegram_subscribers
    ADD COLUMN IF NOT EXISTS notification_mode text NOT NULL DEFAULT 'selected'
      CHECK (notification_mode IN ('selected', 'all', 'off')),
    ADD COLUMN IF NOT EXISTS notifications_since timestamptz NOT NULL DEFAULT '-infinity';

  CREATE OR REPLACE FUNCTION telegram_enqueue(events jsonb) RETURNS bigint LANGUAGE sql AS $enqueue$
    WITH inserted AS (
      INSERT INTO telegram_deliveries(subscription_id,event_key,event,occurred_at)
      SELECT s.id, event->>'eventKey', event, (event->>'at')::timestamptz
      FROM jsonb_array_elements(events) event
      JOIN trader_subscriptions s ON s.target_id=event->>'targetId'
      JOIN telegram_subscribers u ON u.chat_id=s.chat_id AND u.is_active
      WHERE u.notification_mode=CASE WHEN s.target_id='all_traders' THEN 'all' ELSE 'selected' END
        AND (event->>'at')::timestamptz >= greatest(s.created_at,u.notifications_since)
        AND abs((event->>'changePct')::numeric) >= s.min_change_pct
        AND (s.cooldown_minutes=0 OR s.last_notified_at IS NULL OR
          (event->>'at')::timestamptz >= s.last_notified_at+make_interval(mins=>s.cooldown_minutes))
      ON CONFLICT DO NOTHING RETURNING id
    ) SELECT count(*) FROM inserted
  $enqueue$;

  CREATE OR REPLACE FUNCTION follow_exit_enqueue(events jsonb) RETURNS bigint LANGUAGE sql AS $enqueue$
    WITH inserted AS (
      INSERT INTO follow_exit_deliveries(follow_id,event_key,event,occurred_at)
      SELECT f.id,event->>'eventKey',event,(event->>'at')::timestamptz
      FROM jsonb_array_elements(events) event
      JOIN user_follows f ON f.trader_id=event->>'traderId' AND f.symbol=event->>'symbol' AND f.side=event->>'side'
      JOIN users u ON u.id=f.user_id AND u.tg_chat_id IS NOT NULL AND u.is_tg_active
      LEFT JOIN telegram_subscribers s ON s.chat_id=u.tg_chat_id
      WHERE f.status='OPEN' AND f.notify_on_exit AND s.notification_mode IS DISTINCT FROM 'off'
        AND (event->>'action'='平仓' OR (event->>'action'='减仓' AND (event->>'changePct')::numeric<=-50))
        AND (event->>'at')::timestamptz >= greatest(f.created_at,s.notifications_since,now()-interval '30 minutes')
      ON CONFLICT DO NOTHING RETURNING id
    ) SELECT count(*) FROM inserted
  $enqueue$;
END
$migration$;
