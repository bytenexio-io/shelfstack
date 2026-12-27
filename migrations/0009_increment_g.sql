-- Shelfstack Increment G: lead magnet funnel.
--
-- A lead magnet is a product with product_type = 'lead_magnet' (the
-- lead_magnet_enabled flag mirrors it for cheap filtering). Its
-- deliverable files are the free download, granted only after double
-- opt-in confirmation. Leads are unique per (magnet, email) so a
-- duplicate signup is idempotent. Confirm tokens are stored SHA-256
-- hashed with an expiry, never in plain text. Sequence steps are
-- per magnet; sends are unique per (lead, step) so cron retries and
-- overlapping runs can never double-send a step. Click tracking lives
-- on the send row. Nothing is seeded.

ALTER TABLE products ADD COLUMN lead_magnet_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN lead_headline TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN lead_button_text TEXT NOT NULL DEFAULT '';
-- Sequence stop rule on purchase: any paid order, only the related
-- product (lead_related_product_id; NULL falls back to any), or never.
ALTER TABLE products ADD COLUMN lead_stop_mode TEXT NOT NULL DEFAULT 'any'
  CHECK (lead_stop_mode IN ('any', 'related', 'never'));
ALTER TABLE products ADD COLUMN lead_related_product_id TEXT REFERENCES products(id);

CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  email TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'confirmed', 'unsubscribed', 'converted')),
  source TEXT NOT NULL DEFAULT '',
  ref TEXT NOT NULL DEFAULT '',
  utm_source TEXT NOT NULL DEFAULT '',
  utm_medium TEXT NOT NULL DEFAULT '',
  utm_campaign TEXT NOT NULL DEFAULT '',
  -- Analytics consent at signup (cookie banner). Marketing consent is
  -- the double opt-in itself; this flag only gates analytics events.
  consent_given INTEGER,
  confirm_token_hash TEXT,
  confirm_expires_at TEXT,
  confirm_sent_at TEXT,
  confirmed_at TEXT,
  unsubscribed_at TEXT,
  converted_at TEXT,
  converted_order_id TEXT REFERENCES orders(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_magnet_email
  ON leads(product_id, email);
CREATE INDEX IF NOT EXISTS idx_leads_email ON leads(email, status);
CREATE INDEX IF NOT EXISTS idx_leads_status
  ON leads(product_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_leads_confirm_token
  ON leads(confirm_token_hash) WHERE confirm_token_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS lead_sequence_steps (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  delay_days INTEGER NOT NULL DEFAULT 0 CHECK (delay_days >= 0),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_lead_steps_product
  ON lead_sequence_steps(product_id, active, delay_days, sort_order);

CREATE TABLE IF NOT EXISTS lead_sequence_sends (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES leads(id),
  step_id TEXT NOT NULL REFERENCES lead_sequence_steps(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'sent', 'suppressed', 'skipped')),
  outbox_id TEXT,
  scheduled_for TEXT,
  sent_at TEXT,
  click_count INTEGER NOT NULL DEFAULT 0,
  first_clicked_at TEXT,
  last_clicked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lead_sends_once
  ON lead_sequence_sends(lead_id, step_id);
CREATE INDEX IF NOT EXISTS idx_lead_sends_product
  ON lead_sequence_sends(product_id, status, sent_at);

-- Free-file grants mirror download_grants, but order_id there is
-- NOT NULL (paid orders only), so lead grants get their own table
-- with the same hashed-token / expiry / download-cap semantics.
CREATE TABLE IF NOT EXISTS lead_download_grants (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES leads(id),
  product_file_id TEXT NOT NULL REFERENCES product_files(id),
  token_hash TEXT NOT NULL UNIQUE,
  max_downloads INTEGER NOT NULL DEFAULT 5,
  download_count INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_lead_grants_lead
  ON lead_download_grants(lead_id, created_at);
