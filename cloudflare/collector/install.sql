-- Install in a transaction with a transaction-local generated password. No ownership changes.
DO $install$
DECLARE
  secret text := current_setting('aoying.collector_password', true);
BEGIN
  IF length(coalesce(secret,'')) < 32 OR
    (SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace AND relrowsecurity
      AND relname IN ('watch_feed','watch_daily','position_events','position_snapshots','public_statements')) <> 5
    THEN RAISE EXCEPTION 'Missing password or RLS'; END IF;
  CREATE ROLE aoying_cf_collector NOLOGIN NOINHERIT;
  ALTER ROLE aoying_cf_collector SET search_path = pg_catalog, public;
  ALTER ROLE aoying_cf_collector SET statement_timeout = '5s';
  CREATE TABLE public.cf_jobs (
    job text PRIMARY KEY, owner text NOT NULL DEFAULT 'vercel' CHECK (owner IN ('vercel','hold','cloudflare')),
    slot bigint NOT NULL DEFAULT -1, leased_until timestamptz NOT NULL DEFAULT '-infinity',
    finished_at timestamptz, state text, prior_at timestamptz, prior_state text
  );
  ALTER TABLE public.cf_jobs ENABLE ROW LEVEL SECURITY;
  INSERT INTO public.cf_jobs(job) VALUES ('aoying-okx'),('aoying-binance'),('btc_xingchen'),('liuyuan'),
    ('chaodi_jiedao'),('shuangfantian'),('sky'),('smartstar1'),('xingchen_yiqin'),('x'),('btc7875'),('telegram'),('daily');
  GRANT USAGE ON SCHEMA public TO aoying_cf_collector;
  GRANT SELECT, UPDATE(slot,leased_until,finished_at,state,prior_at,prior_state) ON public.cf_jobs TO aoying_cf_collector;
  CREATE POLICY collector ON public.cf_jobs TO aoying_cf_collector USING (true);
  GRANT SELECT, INSERT, UPDATE ON public.watch_feed,public.watch_daily TO aoying_cf_collector;
  GRANT SELECT, INSERT, UPDATE(kind,event_at,event) ON public.position_events TO aoying_cf_collector;
  GRANT SELECT, INSERT ON public.position_snapshots TO aoying_cf_collector;
  GRANT USAGE ON SEQUENCE public.position_events_archive_id_seq TO aoying_cf_collector;
  GRANT SELECT, INSERT, UPDATE(body,excerpt,linkable) ON public.public_statements TO aoying_cf_collector;
  CREATE POLICY collector ON public.watch_feed TO aoying_cf_collector USING
    (feed_key ~ '^(positions/|changes/|activity/|copy-trades/|job/trader-position-archive/)');
  CREATE POLICY collector ON public.watch_daily FOR SELECT TO aoying_cf_collector USING
    (feed_key ~ '^(positions/|changes/|activity/|copy-trades/|consensus/close/|job/daily-archive$)');
  CREATE POLICY collector_insert ON public.watch_daily FOR INSERT TO aoying_cf_collector WITH CHECK
    (feed_key ~ '^(positions/|changes/|activity/|copy-trades/|consensus/close/|job/daily-archive$)');
  CREATE POLICY collector_update ON public.watch_daily FOR UPDATE TO aoying_cf_collector USING
    (feed_key ~ '^(positions/|changes/|activity/|copy-trades/|consensus/close/|job/daily-archive$)');
  CREATE POLICY collector ON public.position_events TO aoying_cf_collector USING
    (source_event_id IS NOT NULL AND message_id IS NULL);
  CREATE POLICY collector ON public.position_snapshots TO aoying_cf_collector USING (true);
  CREATE POLICY collector_select ON public.public_statements FOR SELECT TO aoying_cf_collector USING (true);
  CREATE POLICY collector_insert ON public.public_statements FOR INSERT TO aoying_cf_collector WITH CHECK
    (channel IN ('x','statements','btc7875'));
  CREATE POLICY collector_update ON public.public_statements FOR UPDATE TO aoying_cf_collector USING
    (channel IN ('x','statements','btc7875'));
  GRANT DELETE ON public.watch_daily, public.public_statements TO aoying_cf_collector;
  CREATE POLICY collector_trim ON public.watch_daily FOR DELETE TO aoying_cf_collector
    USING (day < (now() AT TIME ZONE 'UTC')::date - 89);
  CREATE POLICY collector_trim ON public.public_statements FOR DELETE TO aoying_cf_collector
    USING (posted_at < now()-interval '90 days');
  IF has_schema_privilege('aoying_cf_collector','public','CREATE')
    OR has_column_privilege('aoying_cf_collector','public.cf_jobs','owner','UPDATE')
    OR EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p','v','m','f')
       AND relname NOT IN ('watch_feed','watch_daily','position_events','position_snapshots','public_statements','cf_jobs')
       AND (has_any_column_privilege('aoying_cf_collector',oid,'SELECT,INSERT,UPDATE,REFERENCES')
          OR has_table_privilege('aoying_cf_collector',oid,'DELETE,TRUNCATE,TRIGGER')))
    THEN RAISE EXCEPTION 'Unexpected collector privileges'; END IF;
  EXECUTE format('ALTER ROLE aoying_cf_collector LOGIN PASSWORD %L',secret);
END
$install$;
