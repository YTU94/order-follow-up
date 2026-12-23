CREATE INDEX IF NOT EXISTS position_events_history_page ON position_events(account_key,event_at DESC,archive_id DESC,source)
  WHERE source_event_id IS NOT NULL AND kind='close' AND json_type(event,'$.close') IS NOT NULL;
CREATE INDEX IF NOT EXISTS position_events_changes_page ON position_events(account_key,event_at DESC,archive_id DESC)
  WHERE source_event_id IS NOT NULL AND (kind IN ('open','add','reduce','leverage') OR (kind='close' AND json_type(event,'$.change') IS NOT NULL));
