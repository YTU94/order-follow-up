CREATE INDEX IF NOT EXISTS position_events_close_id
  ON position_events(account_key,source,kind,message_id,event->>'$.close.id',event_at DESC,archive_id DESC)
  WHERE source_event_id IS NOT NULL AND kind='close';
CREATE INDEX IF NOT EXISTS position_events_expiry ON position_events(event_at);
CREATE INDEX IF NOT EXISTS position_snapshots_expiry ON position_snapshots(observed_at);
CREATE INDEX IF NOT EXISTS consensus_ended ON consensus_signals(ended_at) WHERE status<>'tracking';
