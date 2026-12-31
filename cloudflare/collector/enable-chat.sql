-- One shared messages request. Preserve an operator hold or an existing lease on reruns.
INSERT OR IGNORE INTO cf_jobs(job, owner) VALUES ('chat', 'cloudflare');
