-- Run once with the two-account collector. Preserve existing task ownership and leases.
INSERT OR IGNORE INTO cf_jobs (job, owner)
  SELECT 'btc7875','cloudflare' FROM cf_jobs WHERE job='x' AND owner='cloudflare'
    AND EXISTS (SELECT 1 FROM d1_cutover WHERE id=1 AND accepting_writes=1);
UPDATE watch_feed SET refresh_after='-infinity'
  WHERE feed_key='activity/btc7875' AND refresh_after>strftime('%Y-%m-%dT%H:%M:%f000Z','now','+2 minutes')
    AND lease_id IS NULL AND json_type(packet,'$.poll') IS NULL
    AND EXISTS (SELECT 1 FROM cf_jobs WHERE job='btc7875' AND owner='cloudflare')
    AND EXISTS (SELECT 1 FROM d1_cutover WHERE id=1 AND accepting_writes=1);
