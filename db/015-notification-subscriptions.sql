DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(360921015);
  IF to_regclass('notification_device_ids') IS NOT NULL THEN RETURN; END IF;

  -- Positive account IDs belong to Telegram. Browser accounts use a disjoint sequence.
  CREATE SEQUENCE notification_device_ids INCREMENT BY -1 START WITH -1 MAXVALUE -1;
  ALTER TABLE notification_channels
    DROP CONSTRAINT notification_channels_chat_id_check,
    ADD CHECK (chat_id <> 0),
    DROP CONSTRAINT notification_channels_provider_check,
    ADD CHECK (provider IN ('discord', 'bark', 'feishu', 'dingtalk', 'pushplus')),
    DROP CONSTRAINT notification_channels_chat_id_provider_key,
    ADD UNIQUE (chat_id, provider, target_id);
END
$migration$;
