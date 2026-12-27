-- Shelfstack Milestone C: funnel & gateways.
-- One-click upsell/downsell/second-upsell/cross-sell funnel, Stripe +
-- PhonePe gateways, gateway refunds, bundles, abandoned-checkout
-- recovery, per-product A/B testing.
-- Money stays integer minor units (hundredths). Funnel child orders link
-- to their parent order; a partial unique index makes funnel accept
-- idempotent per (parent, step).

-- Products: bundle type + included products, funnel offers, A/B variant.
ALTER TABLE products ADD COLUMN product_type TEXT NOT NULL DEFAULT 'standard';
ALTER TABLE products ADD COLUMN bundle_product_ids TEXT NOT NULL DEFAULT '[]';
ALTER TABLE products ADD COLUMN upsell_product_id TEXT REFERENCES products(id);
ALTER TABLE products ADD COLUMN upsell_price_minor INTEGER;
ALTER TABLE products ADD COLUMN upsell_headline TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN downsell_product_id TEXT REFERENCES products(id);
ALTER TABLE products ADD COLUMN downsell_price_minor INTEGER;
ALTER TABLE products ADD COLUMN downsell_headline TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN upsell2_product_id TEXT REFERENCES products(id);
ALTER TABLE products ADD COLUMN upsell2_price_minor INTEGER;
ALTER TABLE products ADD COLUMN upsell2_headline TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN cross_sell_product_id TEXT REFERENCES products(id);
ALTER TABLE products ADD COLUMN cross_sell_price_minor INTEGER;
ALTER TABLE products ADD COLUMN cross_sell_headline TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN ab_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN ab_headline TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN ab_price_minor INTEGER;
ALTER TABLE products ADD COLUMN ab_started_at TEXT;

-- Orders: funnel linkage, A/B variant, partial-refund tracking, saved
-- payment method references for one-click charges (gateway token IDs
-- only — never card numbers), abandoned-recovery attribution.
ALTER TABLE orders ADD COLUMN parent_order_id TEXT REFERENCES orders(id);
ALTER TABLE orders ADD COLUMN funnel_step TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN variant TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN refunded_minor INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN stripe_customer_id TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN stripe_payment_method_id TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN paypal_vault_id TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN recovered_from_session_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_funnel_step
  ON orders(parent_order_id, funnel_step)
  WHERE parent_order_id IS NOT NULL AND funnel_step != '';
CREATE INDEX IF NOT EXISTS idx_orders_parent ON orders(parent_order_id);

ALTER TABLE customers ADD COLUMN stripe_customer_id TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN stripe_payment_method_id TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN paypal_vault_id TEXT NOT NULL DEFAULT '';

-- Checkout sessions: A/B variant + abandoned-recovery bookkeeping.
ALTER TABLE checkout_sessions ADD COLUMN variant TEXT NOT NULL DEFAULT '';
ALTER TABLE checkout_sessions ADD COLUMN recovery_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE checkout_sessions ADD COLUMN recovery_last_sent_at TEXT;
ALTER TABLE checkout_sessions ADD COLUMN recovered_order_id TEXT;

-- Analytics events carry the A/B variant they belong to ('' = none).
ALTER TABLE events ADD COLUMN variant TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_events_variant ON events(product_id, variant, event_type);

-- Download grants can be revoked (full refund) without deleting history.
ALTER TABLE download_grants ADD COLUMN revoked_at TEXT;

-- One funnel run per paid parent order. Step statuses:
-- '' (not reached) | shown | accepted | declined.
CREATE TABLE IF NOT EXISTS funnel_sessions (
  id TEXT PRIMARY KEY,
  parent_order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  root_product_id TEXT REFERENCES products(id),
  email TEXT NOT NULL DEFAULT '',
  gateway TEXT NOT NULL DEFAULT '',
  upsell_status TEXT NOT NULL DEFAULT '',
  downsell_status TEXT NOT NULL DEFAULT '',
  upsell2_status TEXT NOT NULL DEFAULT '',
  cross_sell_status TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Gateway refund ledger (partial refunds keep the order 'paid' with
-- refunded_minor tracking the cumulative refunded amount).
CREATE TABLE IF NOT EXISTS refunds (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  gateway TEXT NOT NULL DEFAULT '',
  gateway_refund_id TEXT NOT NULL DEFAULT '',
  amount_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'completed',
  actor TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_refunds_order ON refunds(order_id);

-- Defaults for existing installs (never overwrite seller values).
-- Abandoned recovery defaults OFF: it sends marketing email, so the
-- seller opts in explicitly in Settings.
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('site_url', ''),
  ('stripe_enabled', '0'),
  ('stripe_save_card', '1'),
  ('phonepe_enabled', '0'),
  ('phonepe_env', 'sandbox'),
  ('phonepe_salt_index', '1'),
  ('phonepe_client_version', '1'),
  ('paypal_vault_enabled', '0'),
  ('funnel_link_hours', '72'),
  ('abandoned_enabled', '0'),
  ('abandoned_delay_hours', '1'),
  ('abandoned_max_reminders', '2'),
  ('abandoned_spacing_hours', '24');
