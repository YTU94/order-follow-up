DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(360921009);

  CREATE TABLE IF NOT EXISTS users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tg_chat_id bigint UNIQUE CHECK (tg_chat_id > 0),
    tg_username text,
    is_tg_active boolean NOT NULL DEFAULT true,
    recovery_digest text NOT NULL UNIQUE CHECK (recovery_digest ~ '^[0-9a-f]{64}$'),
    merged_into uuid REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (merged_into IS NULL OR (merged_into <> id AND tg_chat_id IS NULL))
  );

  CREATE TABLE IF NOT EXISTS user_follows (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id),
    trader_id text NOT NULL,
    symbol text NOT NULL,
    side text NOT NULL CHECK (side IN ('long', 'short')),
    entry_price numeric NOT NULL CHECK (entry_price > 0),
    virtual_margin numeric NOT NULL DEFAULT 1000 CHECK (virtual_margin > 0),
    notify_on_exit boolean NOT NULL DEFAULT true,
    status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
    position_ref text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    closed_at timestamptz,
    exit_price numeric CHECK (exit_price > 0),
    CHECK ((status = 'OPEN' AND closed_at IS NULL AND exit_price IS NULL) OR (status = 'CLOSED' AND closed_at IS NOT NULL))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS user_follows_open_owner ON user_follows(user_id,trader_id,symbol,side) WHERE status='OPEN';
  CREATE INDEX IF NOT EXISTS user_follows_owner_history ON user_follows(user_id,created_at DESC,id DESC);
  CREATE INDEX IF NOT EXISTS user_follows_open_trader ON user_follows(trader_id,symbol,side) WHERE status='OPEN';

  CREATE TABLE IF NOT EXISTS tg_bind_tokens (
    token text PRIMARY KEY CHECK (token ~ '^[0-9a-f]{64}$'),
    anonymous_user_id uuid NOT NULL REFERENCES users(id),
    browser_digest text NOT NULL CHECK (browser_digest ~ '^[0-9a-f]{64}$'),
    expires_at timestamptz NOT NULL,
    bound_user_id uuid REFERENCES users(id),
    tg_chat_id bigint CHECK (tg_chat_id > 0),
    redeemed_at timestamptz
  );
  CREATE INDEX IF NOT EXISTS tg_bind_tokens_expiry ON tg_bind_tokens(expires_at);

  ALTER TABLE users ENABLE ROW LEVEL SECURITY;
  ALTER TABLE user_follows ENABLE ROW LEVEL SECURITY;
  ALTER TABLE tg_bind_tokens ENABLE ROW LEVEL SECURITY;

  CREATE OR REPLACE FUNCTION bind_follow_telegram(token_digest text, chat bigint, username text) RETURNS boolean
  LANGUAGE plpgsql AS $bind$
  DECLARE
    binding tg_bind_tokens%ROWTYPE;
    account users%ROWTYPE;
    destination uuid;
  BEGIN
    -- Keep Telegram account lookup and merge atomic across simultaneous browser pairings.
    PERFORM pg_advisory_xact_lock(360921009, 1);
    SELECT * INTO binding FROM tg_bind_tokens WHERE token=token_digest AND expires_at>now() FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF binding.bound_user_id IS NOT NULL THEN
      IF binding.tg_chat_id<>chat THEN RETURN NULL; END IF;
      RETURN EXISTS (SELECT 1 FROM user_follows f JOIN users u ON u.id=f.user_id
        WHERE f.user_id=binding.bound_user_id AND f.status='OPEN' AND f.notify_on_exit AND u.is_tg_active);
    END IF;

    SELECT * INTO account FROM users WHERE id=binding.anonymous_user_id AND merged_into IS NULL FOR UPDATE;
    IF NOT FOUND OR (account.tg_chat_id IS NOT NULL AND account.tg_chat_id<>chat) THEN RETURN NULL; END IF;
    SELECT id INTO destination FROM users WHERE tg_chat_id=chat FOR UPDATE;
    destination := COALESCE(destination, account.id);

    IF destination <> account.id THEN
      -- Keep the existing open position and retain the duplicate as closed, with no invented exit price.
      UPDATE user_follows active SET notify_on_exit=active.notify_on_exit OR incoming.notify_on_exit
      FROM user_follows incoming
      WHERE active.user_id=destination AND incoming.user_id=account.id
        AND active.status='OPEN' AND incoming.status='OPEN'
        AND (active.trader_id,active.symbol,active.side)=(incoming.trader_id,incoming.symbol,incoming.side);
      UPDATE user_follows incoming SET status='CLOSED',closed_at=now()
      FROM user_follows active
      WHERE active.user_id=destination AND incoming.user_id=account.id
        AND active.status='OPEN' AND incoming.status='OPEN'
        AND (active.trader_id,active.symbol,active.side)=(incoming.trader_id,incoming.symbol,incoming.side);
      UPDATE user_follows SET user_id=destination WHERE user_id=account.id;
      UPDATE users SET merged_into=destination WHERE id=account.id;
    END IF;

    UPDATE users SET tg_chat_id=chat,tg_username=username,is_tg_active=true WHERE id=destination;
    UPDATE tg_bind_tokens SET bound_user_id=destination,tg_chat_id=chat WHERE token=token_digest;
    RETURN EXISTS (SELECT 1 FROM user_follows WHERE user_id=destination AND status='OPEN' AND notify_on_exit);
  END
  $bind$;
END
$migration$;
