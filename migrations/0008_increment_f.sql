-- Shelfstack Increment F: Geo/PPP pricing + license keys.
--
-- Geo pricing: rules are per product or store-wide (product_id NULL),
-- keyed by country group (IN | US | EU | REST), with an explicit price
-- or a percent discount, in a chosen currency, plus optional charm
-- rounding. Exchange rates convert a base-currency price into another
-- currency when no explicit regional price exists. Orders record the
-- detected buyer country/group and the rule that priced them, so
-- revenue-by-country analytics never has to guess. Nothing is seeded:
-- with no rules and no rates every price stays exactly as before.
--
-- License keys: the full key is stored AES-GCM encrypted (same master
-- key as gateway secrets) so it can be delivered after assignment;
-- lookup/validation uses the SHA-256 hash, admin lists show last4
-- only. Assignments are their own table so a reissue can revoke the
-- old key and assign a new one to the same order slot without losing
-- history. Activations store a hash of the device fingerprint, never
-- the raw fingerprint.

CREATE TABLE IF NOT EXISTS geo_pricing_rules (
  id TEXT PRIMARY KEY,
  product_id TEXT REFERENCES products(id),
  country_group TEXT NOT NULL CHECK (country_group IN ('IN', 'US', 'EU', 'REST')),
  currency TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('explicit', 'percent')),
  price_minor INTEGER,
  percent_off REAL,
  charm_rounding TEXT NOT NULL DEFAULT 'none'
    CHECK (charm_rounding IN ('none', 'charm_99', 'charm_95', 'whole', 'nearest_10', 'nearest_100')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_geo_rules_product
  ON geo_pricing_rules(product_id, country_group, currency)
  WHERE product_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_geo_rules_store
  ON geo_pricing_rules(country_group, currency)
  WHERE product_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_geo_rules_active
  ON geo_pricing_rules(active, country_group);

-- rate = units of to_currency per 1 unit of from_currency
-- (e.g. USD -> INR 83.5). Owner-maintained; no live FX feed.
CREATE TABLE IF NOT EXISTS exchange_rates (
  from_currency TEXT NOT NULL,
  to_currency TEXT NOT NULL,
  rate REAL NOT NULL CHECK (rate > 0),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (from_currency, to_currency)
);

ALTER TABLE orders ADD COLUMN buyer_country TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN country_group TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN pricing_rule_id TEXT;
ALTER TABLE orders ADD COLUMN pricing_source TEXT NOT NULL DEFAULT 'base';
CREATE INDEX IF NOT EXISTS idx_orders_country
  ON orders(buyer_country, status, paid_at);

ALTER TABLE checkout_sessions ADD COLUMN buyer_country TEXT NOT NULL DEFAULT '';
ALTER TABLE checkout_sessions ADD COLUMN country_group TEXT NOT NULL DEFAULT '';
ALTER TABLE checkout_sessions ADD COLUMN currency TEXT NOT NULL DEFAULT '';
ALTER TABLE checkout_sessions ADD COLUMN pricing_rule_id TEXT;

-- Products: license delivery flag + per-product seat/expiry policy.
-- license_seats 0 = unlimited devices. license_expiry_days NULL =
-- keys do not expire from assignment (a pool key's own expiry can
-- still apply). license_auto_generate: mint a fresh key at assignment
-- when the pool is empty instead of leaving the buyer waiting.
ALTER TABLE products ADD COLUMN license_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN license_seats INTEGER NOT NULL DEFAULT 1;
ALTER TABLE products ADD COLUMN license_expiry_days INTEGER;
ALTER TABLE products ADD COLUMN license_prefix TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN license_auto_generate INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS license_keys (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  key_hash TEXT NOT NULL UNIQUE,
  key_enc TEXT NOT NULL,
  key_last4 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'available'
    CHECK (status IN ('available', 'assigned', 'revoked')),
  source TEXT NOT NULL DEFAULT 'generated'
    CHECK (source IN ('generated', 'imported', 'reissued')),
  expires_at TEXT,
  revoked_at TEXT,
  revoke_reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_license_keys_pool
  ON license_keys(product_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_license_keys_last4 ON license_keys(key_last4);

-- One row per (order item, licensed product, unit). license_key_id is
-- NULL while pending (pool empty and auto-generation off). The partial
-- unique index makes assignment idempotent per slot while still
-- allowing a revoked slot to be reissued.
CREATE TABLE IF NOT EXISTS license_assignments (
  id TEXT PRIMARY KEY,
  license_key_id TEXT REFERENCES license_keys(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  order_item_id TEXT NOT NULL REFERENCES order_items(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  unit_index INTEGER NOT NULL DEFAULT 0,
  email TEXT NOT NULL DEFAULT '',
  assigned_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_license_assignments_slot
  ON license_assignments(order_item_id, product_id, unit_index)
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_license_assignments_order
  ON license_assignments(order_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_license_assignments_key
  ON license_assignments(license_key_id);

CREATE TABLE IF NOT EXISTS license_activations (
  id TEXT PRIMARY KEY,
  license_key_id TEXT NOT NULL REFERENCES license_keys(id),
  device_fingerprint_hash TEXT NOT NULL,
  device_label TEXT NOT NULL DEFAULT '',
  activated_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  deactivated_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_license_activations_device
  ON license_activations(license_key_id, device_fingerprint_hash)
  WHERE deactivated_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_license_activations_key
  ON license_activations(license_key_id, deactivated_at);

-- Geo defaults: pricing on (inert until rules/rates exist), manual
-- currency switcher on, no default charm rounding for conversions.
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('geo_pricing_enabled', '1'),
  ('currency_switcher_enabled', '1'),
  ('geo_default_charm', 'none');
