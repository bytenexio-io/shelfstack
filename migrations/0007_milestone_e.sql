-- Shelfstack Milestone E: WYSIWYG editor, image optimization,
-- integrations (GA4/GTM/Meta/preset pixels/custom code), custom
-- pages, analytics upgrade.
--
-- Rich text is stored as sanitised HTML in the existing description /
-- policy body columns; plain-text rows keep rendering as before (the
-- renderer detects HTML vs plain text), so no data migration is
-- needed. Product images move to a gallery table; the legacy
-- products.image_key/image_alt columns stay as the fallback cover for
-- products that predate the gallery.

-- Product image gallery: multiple images per product, reorderable,
-- per-image alt text, responsive variants generated in the admin
-- browser (canvas) and uploaded together. variants_json maps width
-- ("400" | "800" | "1200") to the R2 key of that variant. width/height
-- are the stored (largest) image dimensions for CLS-safe markup;
-- 0 = unknown (legacy/no-JS upload).
CREATE TABLE IF NOT EXISTS product_images (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  r2_key TEXT NOT NULL,
  alt TEXT NOT NULL DEFAULT '',
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  variants_json TEXT NOT NULL DEFAULT '{}',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_product_images_product
  ON product_images(product_id, sort_order, created_at);

-- Custom pages (About, FAQ, landing copy...): rich-text body, draft /
-- published, optional footer link. Published pages join the sitemap.
CREATE TABLE IF NOT EXISTS pages (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  meta_title TEXT NOT NULL DEFAULT '',
  meta_description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  show_in_footer INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pages_status ON pages(status, sort_order);

-- Owner-defined custom pixels: a script snippet or an image URL that
-- fires on chosen storefront events, gated by consent category
-- (necessary = always, analytics/marketing = after consent accept).
CREATE TABLE IF NOT EXISTS custom_pixels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'image' CHECK (kind IN ('script', 'image')),
  snippet TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL DEFAULT '',
  events TEXT NOT NULL DEFAULT 'page_view',
  consent_category TEXT NOT NULL DEFAULT 'marketing'
    CHECK (consent_category IN ('necessary', 'analytics', 'marketing')),
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Server-side integration event log: one row per destination per
-- purchase dispatch (sent / failed / skipped_consent / test_mode).
-- Powers the Admin -> Integrations health panel. No secrets, no
-- buyer email — destination, event, order id and a short detail only.
CREATE TABLE IF NOT EXISTS integration_event_log (
  id TEXT PRIMARY KEY,
  destination TEXT NOT NULL,
  event_name TEXT NOT NULL,
  order_id TEXT,
  status TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_integration_log_dest
  ON integration_event_log(destination, created_at);

-- Analytics upgrade: device class parsed from the user agent at
-- ingestion, and the page path for top-pages reporting. Both are
-- only recorded for consented visitors (existing consent gate).
ALTER TABLE events ADD COLUMN device TEXT NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN path TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_events_path ON events(path, created_at);

-- GA4 client id captured at checkout (from the _ga cookie, only when
-- the buyer consented) so the server-side Measurement Protocol
-- purchase event joins the same GA4 user as the browser events.
ALTER TABLE orders ADD COLUMN ga_client_id TEXT NOT NULL DEFAULT '';

-- Daily analytics rollup, maintained by cron (yesterday + today,
-- idempotent recompute). Keeps long-range reporting cheap on D1 row
-- reads; the admin analytics page still queries bounded date ranges.
CREATE TABLE IF NOT EXISTS analytics_daily (
  day TEXT NOT NULL,
  event_type TEXT NOT NULL,
  device TEXT NOT NULL DEFAULT '',
  utm_source TEXT NOT NULL DEFAULT '',
  ref TEXT NOT NULL DEFAULT '',
  event_count INTEGER NOT NULL DEFAULT 0,
  value_minor_sum INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, event_type, device, utm_source, ref)
);

-- Integration defaults for existing installs: everything empty/off.
-- Nothing tracks until the owner pastes an ID in Admin -> Integrations.
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('ga4_measurement_id', ''),
  ('google_site_verification', ''),
  ('bing_site_verification', ''),
  ('meta_test_event_code', ''),
  ('meta_advanced_matching', '0'),
  ('gtm_container_id', ''),
  ('tiktok_pixel_id', ''),
  ('pinterest_tag_id', ''),
  ('snapchat_pixel_id', ''),
  ('x_pixel_id', ''),
  ('custom_code_head', ''),
  ('custom_code_body_start', ''),
  ('custom_code_footer', ''),
  ('custom_code_enabled', '0'),
  ('custom_code_consent_category', 'analytics'),
  ('cf_image_resizing_enabled', '0');
