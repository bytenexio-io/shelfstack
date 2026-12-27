-- Shelfstack Increment I: demo store seed, REST API keys and outbound
-- webhooks. (The docs site in site/ is static and needs no schema.)
--
-- Demo data is tracked in a registry table instead of flags scattered
-- across products/coupons/testimonials/...: every row and R2 object the
-- one-click seed creates is recorded here, and one-click removal deletes
-- exactly those rows/objects and nothing else. Real data created by the
-- owner is never in the registry, so it can never be removed by it.
--
-- API keys are stored SHA-256 hashed (the plaintext is shown once at
-- creation); only a display prefix is kept in the clear. Webhook
-- subscription secrets are AES-GCM encrypted with the master key (the
-- same treatment as gateway secrets in settings) because deliveries
-- must sign with them; they are shown once at creation/rotation.
--
-- Outbound webhook events are deduplicated by dedupe_key (one row per
-- event + entity, e.g. 'order.paid:<order-id>'), so idempotent callers
-- (completeOrder retries, webhook replays, cron overlaps) can emit
-- freely without double-delivering. Deliveries are per subscription
-- with their own attempt counter, so one failing endpoint never blocks
-- another. Nothing is seeded: no demo data, no keys, no subscriptions.

CREATE TABLE IF NOT EXISTS demo_items (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  r2_key TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_demo_items_entity
  ON demo_items(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_demo_items_type ON demo_items(entity_type);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  -- Display prefix, e.g. 'ss_live_1a2b3c4d'. Not a credential by itself.
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  -- Comma list drawn from read,write.
  scopes TEXT NOT NULL DEFAULT 'read',
  expires_at TEXT,
  last_used_at TEXT,
  revoked_at TEXT,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_api_keys_prefix ON api_keys(key_prefix);

CREATE TABLE IF NOT EXISTS webhook_subscriptions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  -- JSON array of event types, e.g. ["order.paid","lead.confirmed"].
  events_json TEXT NOT NULL DEFAULT '[]',
  secret_enc TEXT NOT NULL,
  secret_prefix TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  entity_id TEXT NOT NULL DEFAULT '',
  dedupe_key TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_webhook_events_type
  ON webhook_events(event_type, created_at);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES webhook_subscriptions(id),
  event_id TEXT NOT NULL REFERENCES webhook_events(id),
  event_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'delivering', 'delivered', 'retrying', 'failed', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  response_code INTEGER,
  response_snippet TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  next_attempt_at TEXT,
  last_attempt_at TEXT,
  delivered_at TEXT,
  replay_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_sub
  ON webhook_deliveries(subscription_id, created_at);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_status
  ON webhook_deliveries(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_event
  ON webhook_deliveries(event_id);

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('demo_active', '0'),
  ('demo_seeded_at', ''),
  ('demo_previous_test_mode', '');
