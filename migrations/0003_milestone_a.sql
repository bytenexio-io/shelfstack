-- Shelfstack Milestone A: policies & compliance.
-- Editable policy pages, terms acceptance + consent recorded on orders,
-- tax breakdown on orders, product image alt text, privacy defaults.
-- Starter policy content is seeded idempotently by the application
-- (src/lib/compliance.ts ensurePolicies), so existing installs get the
-- templates on first use without overwriting seller edits.

CREATE TABLE IF NOT EXISTS policies (
  slug TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

ALTER TABLE products ADD COLUMN image_alt TEXT NOT NULL DEFAULT '';

ALTER TABLE orders ADD COLUMN tax_minor INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN tax_rate_percent REAL NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN tax_label TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN prices_include_tax INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN terms_accepted_at TEXT;
ALTER TABLE orders ADD COLUMN terms_policy_version INTEGER;
ALTER TABLE orders ADD COLUMN terms_policy_hash TEXT NOT NULL DEFAULT '';
-- 1 = accepted analytics/ads consent, 0 = declined, NULL = legacy/unknown.
ALTER TABLE orders ADD COLUMN consent_given INTEGER;

ALTER TABLE checkout_sessions ADD COLUMN consent_given INTEGER;
ALTER TABLE checkout_sessions ADD COLUMN terms_accepted INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_events_created ON events(created_at);
CREATE INDEX IF NOT EXISTS idx_customers_email ON customers(email);

-- Privacy/tax defaults for existing installs (never overwrite seller values).
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('consent_banner_enabled', '1'),
  ('analytics_retention_days', '365'),
  ('tax_prices_include_tax', '0'),
  ('tax_rate_percent', '0'),
  ('tax_label', 'Tax');
