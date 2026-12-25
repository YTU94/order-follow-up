ALTER TABLE product_events
  ADD COLUMN IF NOT EXISTS location text,
  ADD COLUMN IF NOT EXISTS exchange text,
  ADD COLUMN IF NOT EXISTS symbol text,
  DROP CONSTRAINT IF EXISTS product_events_name_check,
  ADD CONSTRAINT product_events_name_check CHECK (name IN ('view','trader_switch','lifecycle','history','activity',
    'follow_visible','follow_start','subscribe_start','request_start','follow_success','subscribe_success',
    'request_success','related_position','cta_click'));
