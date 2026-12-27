-- Shelfstack Milestone B: security & data reliability.
-- TOTP 2FA + recovery codes, session metadata, rate-limit counters,
-- structured error log, webhook replay bookkeeping, checkout
-- idempotency keys, Turnstile/reconciliation settings defaults.

ALTER TABLE admin_users ADD COLUMN totp_secret_enc TEXT;
ALTER TABLE admin_users ADD COLUMN totp_pending_secret_enc TEXT;
ALTER TABLE admin_users ADD COLUMN totp_pending_at TEXT;
ALTER TABLE admin_users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE admin_users ADD COLUMN totp_last_counter INTEGER NOT NULL DEFAULT -1;

CREATE TABLE IF NOT EXISTS recovery_codes (
  id TEXT PRIMARY KEY,
  admin_user_id TEXT NOT NULL REFERENCES admin_users(id),
  code_hash TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_recovery_codes_user ON recovery_codes(admin_user_id, used_at);

ALTER TABLE sessions ADD COLUMN ip_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN last_seen_at TEXT;

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  bucket TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits(window_start);

CREATE TABLE IF NOT EXISTS error_log (
  id TEXT PRIMARY KEY,
  message TEXT NOT NULL,
  stack TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT '',
  status INTEGER NOT NULL DEFAULT 500,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_error_log_created ON error_log(created_at);

ALTER TABLE webhook_log ADD COLUMN error TEXT NOT NULL DEFAULT '';
ALTER TABLE webhook_log ADD COLUMN replay_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE webhook_log ADD COLUMN last_replayed_at TEXT;

CREATE TABLE IF NOT EXISTS checkout_idempotency (
  key_hash TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  order_id TEXT NOT NULL,
  response_json TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_webhook_log_created ON webhook_log(created_at);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(admin_user_id, expires_at);

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('turnstile_enabled', '0'),
  ('turnstile_site_key', ''),
  ('reconciliation_stale_hours', '24');
