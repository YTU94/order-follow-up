-- Public fields rendered on /request-trader. Never expose challenge tokens.
DO $requests$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_class WHERE oid='public.trader_tracking_requests'::regclass AND relrowsecurity)
    THEN RAISE EXCEPTION 'RLS required'; END IF;
  GRANT SELECT (platform, trader_id, trader_name, submission_count, last_submitted_at, verified_at)
    ON public.trader_tracking_requests TO aoying_cf_public_reader;
  CREATE POLICY aoying_cf_read ON public.trader_tracking_requests FOR SELECT TO aoying_cf_public_reader USING (true);
END
$requests$;
