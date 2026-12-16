DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(360921012);
  CREATE TABLE IF NOT EXISTS public_statements (
    channel text NOT NULL,
    post_id text NOT NULL,
    trader text NOT NULL,
    author text NOT NULL,
    body text NOT NULL,
    excerpt boolean NOT NULL,
    linkable boolean NOT NULL,
    url text NOT NULL,
    posted_at timestamptz NOT NULL,
    first_seen_at timestamptz,
    PRIMARY KEY(channel,post_id)
  );
  CREATE INDEX IF NOT EXISTS statements_by_trader ON public_statements(trader,posted_at DESC,channel,post_id);
  ALTER TABLE public_statements ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public_statements FROM PUBLIC;
END
$migration$;
