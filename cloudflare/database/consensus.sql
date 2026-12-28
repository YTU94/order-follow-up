CREATE TABLE IF NOT EXISTS consensus_signals (
  id INTEGER PRIMARY KEY, asset TEXT NOT NULL, symbol TEXT NOT NULL, direction TEXT NOT NULL CHECK(direction IN ('long','short')),
  issued_at INTEGER NOT NULL, entry_at INTEGER NOT NULL CHECK(entry_at>issued_at AND entry_at%60000=0),
  decision TEXT NOT NULL CHECK(json_valid(decision)), ended_at INTEGER,
  next_at INTEGER NOT NULL CHECK(next_at>=entry_at AND next_at<=entry_at+86400000),
  progress TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(progress)),
  status TEXT NOT NULL DEFAULT 'tracking' CHECK(status IN ('tracking','complete','incomplete')),
  attempted_at INTEGER NOT NULL DEFAULT 0, UNIQUE(asset,issued_at)
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS consensus_active ON consensus_signals(asset) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS consensus_due ON consensus_signals(status,attempted_at);
CREATE INDEX IF NOT EXISTS consensus_time ON consensus_signals(issued_at);
INSERT OR IGNORE INTO cf_jobs(job,owner) VALUES ('consensus','cloudflare');
