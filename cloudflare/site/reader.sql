-- One-time installation in a transaction. Bind a fresh password to the
-- transaction-local setting aoying.reader_password before running this block.
DO $reader$
BEGIN
  IF length(coalesce(current_setting('aoying.reader_password', true), '')) < 32 THEN
    RAISE EXCEPTION 'Missing reader password';
  END IF;
  IF (SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace
      AND relname IN ('watch_feed','watch_daily','position_events','position_snapshots','public_statements')
      AND relrowsecurity) <> 5 THEN
    RAISE EXCEPTION 'Expected five existing RLS-protected tables';
  END IF;

  CREATE ROLE aoying_cf_public_reader NOLOGIN NOINHERIT;
  ALTER ROLE aoying_cf_public_reader SET default_transaction_read_only = on;
  ALTER ROLE aoying_cf_public_reader SET statement_timeout = '5s';
  ALTER ROLE aoying_cf_public_reader SET search_path = pg_catalog, public;

  GRANT USAGE ON SCHEMA public TO aoying_cf_public_reader;
  GRANT SELECT (feed_key, packet, refresh_after) ON public.watch_feed TO aoying_cf_public_reader;
  GRANT SELECT (day, feed_key, packet) ON public.watch_daily TO aoying_cf_public_reader;
  GRANT SELECT (account_key, source, source_event_id, kind, event_at, recorded_at, event, archive_id)
    ON public.position_events TO aoying_cf_public_reader;
  GRANT SELECT (account_key, source, observed_at, snapshot)
    ON public.position_snapshots TO aoying_cf_public_reader;
  GRANT SELECT (trader, channel, post_id, author, body, excerpt, linkable, url, posted_at, first_seen_at)
    ON public.public_statements TO aoying_cf_public_reader;

  CREATE POLICY aoying_cf_read ON public.watch_feed FOR SELECT TO aoying_cf_public_reader
    USING (feed_key IN (
      'job/trader-position-archive/aoying-okx', 'job/trader-position-archive/aoying-binance',
      'job/trader-position-archive/btc_xingchen', 'job/trader-position-archive/liuyuan',
      'job/trader-position-archive/chaodi_jiedao', 'job/trader-position-archive/shuangfantian',
      'job/trader-position-archive/sky', 'copy-trades/sky', 'job/trader-position-archive/smartstar1', 'copy-trades/smartstar1',
      'job/trader-position-archive/xingchen_yiqin', 'copy-trades/xingchen_yiqin',
      'copy-trades/aoying-binance', 'copy-trades/btc_xingchen', 'copy-trades/liuyuan',
      'copy-trades/chaodi_jiedao', 'copy-trades/shuangfantian',
      'activity/x', 'activity/statements', 'activity/mute', 'activity/btc7875'
    ));
  CREATE POLICY aoying_cf_read ON public.watch_daily FOR SELECT TO aoying_cf_public_reader
    USING (feed_key IN (
      'consensus/close/aoying-okx', 'consensus/close/aoying-binance', 'consensus/close/btc_xingchen',
      'consensus/close/liuyuan', 'consensus/close/chaodi_jiedao', 'consensus/close/shuangfantian', 'consensus/close/sky', 'consensus/close/smartstar1', 'consensus/close/xingchen_yiqin'
    ) AND day BETWEEN (now() AT TIME ZONE 'Asia/Shanghai')::date - 2
                  AND (now() AT TIME ZONE 'Asia/Shanghai')::date - 1);
  CREATE POLICY aoying_cf_read ON public.position_events FOR SELECT TO aoying_cf_public_reader
    USING (source_event_id IS NOT NULL AND message_id IS NULL AND account_key IN
      ('aoying-okx', 'aoying-binance', 'btc_xingchen', 'liuyuan', 'chaodi_jiedao', 'shuangfantian', 'sky', 'smartstar1', 'xingchen_yiqin'));
  CREATE POLICY aoying_cf_read ON public.position_snapshots FOR SELECT TO aoying_cf_public_reader
    USING (account_key IN
      ('aoying-okx', 'aoying-binance', 'btc_xingchen', 'liuyuan', 'chaodi_jiedao', 'shuangfantian', 'sky', 'smartstar1', 'xingchen_yiqin'));
  CREATE POLICY aoying_cf_read ON public.public_statements FOR SELECT TO aoying_cf_public_reader
    USING ((trader = 'aoying' AND channel IN ('x', 'statements'))
        OR (trader = 'btc_xingchen' AND channel = 'btc7875'));

  -- Check effective grants, including grants inherited from PUBLIC, before enabling login.
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'aoying_cf_public_reader'
             AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
    OR EXISTS (SELECT FROM pg_auth_members WHERE member = 'aoying_cf_public_reader'::regrole)
    OR has_schema_privilege('aoying_cf_public_reader', 'public', 'CREATE')
    OR EXISTS (
      SELECT FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p','v','m','f')
        AND (has_table_privilege('aoying_cf_public_reader', oid, 'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
          OR has_any_column_privilege('aoying_cf_public_reader', oid, 'INSERT,UPDATE,REFERENCES')
          OR (relname NOT IN ('watch_feed','watch_daily','position_events','position_snapshots','public_statements')
              AND has_any_column_privilege('aoying_cf_public_reader', oid, 'SELECT')))
    ) THEN
    RAISE EXCEPTION 'Unexpected privileges on archive reader';
  END IF;

  EXECUTE format('ALTER ROLE aoying_cf_public_reader LOGIN PASSWORD %L',
                 current_setting('aoying.reader_password'));
END
$reader$;
