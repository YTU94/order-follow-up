-- Run via account-identity.mjs so existing columns are skipped.
ALTER TABLE users ADD COLUMN tg_first_name TEXT;
ALTER TABLE users ADD COLUMN last_login_at TEXT;
