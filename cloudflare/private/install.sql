-- Execute once in a transaction after all private credentials have been verified.
DO $install$
DECLARE
  secret text := current_setting('aoying.private_password', true);
  t text;
BEGIN
  IF length(coalesce(secret,'')) < 32 THEN RAISE EXCEPTION 'Missing private password'; END IF;
  CREATE ROLE aoying_cf_private NOLOGIN NOINHERIT;
  ALTER ROLE aoying_cf_private SET search_path = pg_catalog, public;
  ALTER ROLE aoying_cf_private SET statement_timeout = '5s';
  GRANT USAGE ON SCHEMA public TO aoying_cf_private;
  GRANT SELECT (feed_key,packet) ON public.watch_feed TO aoying_cf_private;
  CREATE POLICY private_snapshots ON public.watch_feed FOR SELECT TO aoying_cf_private
    USING (feed_key LIKE 'job/trader-position-archive/%');
  GRANT SELECT (day,feed_key,packet) ON public.watch_daily TO aoying_cf_private;
  CREATE POLICY private_health ON public.watch_daily FOR SELECT TO aoying_cf_private
    USING (feed_key='job/daily-archive' OR feed_key LIKE 'consensus/close/%');
  GRANT SELECT ON public.cf_jobs TO aoying_cf_private;
  CREATE POLICY private_jobs ON public.cf_jobs FOR SELECT TO aoying_cf_private USING (job IN ('x','telegram','daily'));
  FOREACH t IN ARRAY ARRAY['users','tg_bind_tokens','user_follows','product_events','product_visitors',
    'notification_accounts','notification_channels','notification_deliveries','notification_logins',
    'telegram_observations','telegram_updates','telegram_deliveries','telegram_subscribers','trader_subscriptions',
    'follow_exit_deliveries','position_follow_verifications','trader_request_challenges','trader_tracking_requests']
  LOOP
    IF NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace AND relname=t AND relrowsecurity)
      THEN RAISE EXCEPTION 'Missing table or RLS on %',t; END IF;
    EXECUTE format('GRANT SELECT, INSERT ON public.%I TO aoying_cf_private',t);
    EXECUTE format('CREATE POLICY private_read ON public.%I FOR SELECT TO aoying_cf_private USING (true)',t);
    EXECUTE format('CREATE POLICY private_add ON public.%I FOR INSERT TO aoying_cf_private WITH CHECK (true)',t);
    IF t NOT IN ('product_events','telegram_updates','trader_request_challenges') THEN
      EXECUTE format('GRANT UPDATE ON public.%I TO aoying_cf_private',t);
      EXECUTE format('CREATE POLICY private_edit ON public.%I FOR UPDATE TO aoying_cf_private USING (true)',t);
    END IF;
  END LOOP;
  GRANT DELETE ON public.product_visitors,public.notification_channels,public.trader_subscriptions,
    public.telegram_updates,public.notification_deliveries,public.telegram_deliveries,public.follow_exit_deliveries,
    public.trader_request_challenges,public.notification_logins,public.tg_bind_tokens,public.product_events TO aoying_cf_private;
  CREATE POLICY private_remove ON public.product_visitors FOR DELETE TO aoying_cf_private USING (true);
  CREATE POLICY private_remove ON public.notification_channels FOR DELETE TO aoying_cf_private USING (true);
  CREATE POLICY private_remove ON public.trader_subscriptions FOR DELETE TO aoying_cf_private USING (true);
  CREATE POLICY private_expire ON public.telegram_updates FOR DELETE TO aoying_cf_private USING (created_at<now()-interval '7 days');
  CREATE POLICY private_expire ON public.product_events FOR DELETE TO aoying_cf_private USING (occurred_at<now()-interval '90 days');
  FOREACH t IN ARRAY ARRAY['notification_deliveries','telegram_deliveries','follow_exit_deliveries'] LOOP
    EXECUTE format('CREATE POLICY private_expire ON public.%I FOR DELETE TO aoying_cf_private USING
      (occurred_at<now()-interval ''2 days'')',t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['trader_request_challenges','notification_logins','tg_bind_tokens'] LOOP
    EXECUTE format('CREATE POLICY private_expire ON public.%I FOR DELETE TO aoying_cf_private USING (expires_at<=now())',t);
  END LOOP;
  GRANT USAGE ON SEQUENCE public.notification_device_ids TO aoying_cf_private;
  GRANT EXECUTE ON FUNCTION public.bind_follow_telegram(text,bigint,text), public.telegram_enqueue(jsonb),
    public.follow_exit_enqueue(jsonb), public.notification_enqueue(jsonb) TO aoying_cf_private;
  IF has_schema_privilege('aoying_cf_private','public','CREATE')
     OR EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace
       AND relname IN ('watch_feed','watch_daily','position_events','position_snapshots','cf_jobs','public_statements')
       AND (has_any_column_privilege('aoying_cf_private',oid,'INSERT,UPDATE,REFERENCES')
         OR has_table_privilege('aoying_cf_private',oid,'DELETE,TRUNCATE,TRIGGER')))
     THEN RAISE EXCEPTION 'Unexpected application privileges'; END IF;
  EXECUTE format('ALTER ROLE aoying_cf_private LOGIN PASSWORD %L',secret);
END
$install$;
