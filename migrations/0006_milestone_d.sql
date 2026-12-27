-- Shelfstack Milestone D: customization, speed, conversion,
-- testimonials, countdown timers, PDP templates and SEO.
--
-- Owner-controlled testimonials/countdowns ship EMPTY and OFF: no fake
-- reviews and no countdown are seeded. The admin UI and docs carry a
-- compliance note (genuine reviews with permission; countdowns should
-- reflect a real offer end; the owner is responsible).

-- Products: template choice, per-section toggles, SEO meta, honest
-- availability line (only shown when the owner writes one).
ALTER TABLE products ADD COLUMN template TEXT NOT NULL DEFAULT 'classic';
ALTER TABLE products ADD COLUMN show_benefits INTEGER NOT NULL DEFAULT 1;
ALTER TABLE products ADD COLUMN show_faq INTEGER NOT NULL DEFAULT 1;
ALTER TABLE products ADD COLUMN show_guarantee INTEGER NOT NULL DEFAULT 1;
ALTER TABLE products ADD COLUMN show_testimonials INTEGER NOT NULL DEFAULT 1;
ALTER TABLE products ADD COLUMN meta_title TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN meta_description TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN availability_text TEXT NOT NULL DEFAULT '';

-- Testimonials / reviews, owner-managed. product_id NULL = store-wide.
-- import_key is set only for CSV imports (hash of name+text+product+date)
-- so re-importing the same file skips duplicates instead of doubling.
CREATE TABLE IF NOT EXISTS testimonials (
  id TEXT PRIMARY KEY,
  product_id TEXT REFERENCES products(id),
  name TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT '',
  stars INTEGER NOT NULL DEFAULT 5 CHECK (stars BETWEEN 1 AND 5),
  body TEXT NOT NULL,
  review_date TEXT,
  photo_key TEXT,
  verified_buyer INTEGER NOT NULL DEFAULT 0,
  visible INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  import_key TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_testimonials_import_key
  ON testimonials(import_key) WHERE import_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_testimonials_product
  ON testimonials(product_id, visible, sort_order);

-- Countdown timers: one global config (product_id NULL) and/or one per
-- product. mode 'fixed' counts to ends_at; 'evergreen' counts a duration
-- per visitor (start kept in the visitor's browser, reset_policy decides
-- when it restarts). placements is a comma list drawn from
-- announcement,pdp,sticky,checkout. sale_price_minor is product-scope
-- only: while a fixed countdown is live the sale price is the charged
-- price, and after ends_at the normal price applies again server-side.
CREATE TABLE IF NOT EXISTS countdown_configs (
  id TEXT PRIMARY KEY,
  product_id TEXT REFERENCES products(id),
  enabled INTEGER NOT NULL DEFAULT 0,
  mode TEXT NOT NULL DEFAULT 'fixed' CHECK (mode IN ('fixed', 'evergreen')),
  ends_at TEXT,
  duration_minutes INTEGER NOT NULL DEFAULT 60,
  reset_policy TEXT NOT NULL DEFAULT 'never'
    CHECK (reset_policy IN ('never', 'daily', 'every_visit')),
  placements TEXT NOT NULL DEFAULT 'pdp',
  headline TEXT NOT NULL DEFAULT '',
  subtext TEXT NOT NULL DEFAULT '',
  bg_color TEXT NOT NULL DEFAULT '#1c1917',
  fg_color TEXT NOT NULL DEFAULT '#ffffff',
  expiry_behavior TEXT NOT NULL DEFAULT 'hide'
    CHECK (expiry_behavior IN ('hide', 'message', 'restart')),
  expired_message TEXT NOT NULL DEFAULT '',
  sale_price_minor INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_countdown_global
  ON countdown_configs((product_id IS NULL)) WHERE product_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_countdown_product
  ON countdown_configs(product_id) WHERE product_id IS NOT NULL;

-- Theme / conversion / SEO defaults for existing installs. Everything
-- persuasive defaults OFF or empty; colours match the previous design.
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('theme_logo_key', ''),
  ('theme_primary_color', '#1c1917'),
  ('theme_accent_color', '#92400e'),
  ('theme_background_color', '#faf9f7'),
  ('theme_text_color', '#1c1917'),
  ('theme_font', 'system'),
  ('announcement_enabled', '0'),
  ('announcement_text', ''),
  ('announcement_link', ''),
  ('footer_text', ''),
  ('store_tagline', ''),
  ('custom_css', ''),
  ('custom_js', ''),
  ('custom_js_enabled', '0'),
  ('aggregate_rating_enabled', '0'),
  ('exit_intent_enabled', '0'),
  ('exit_intent_coupon', ''),
  ('exit_intent_headline', ''),
  ('exit_intent_text', ''),
  ('social_proof_enabled', '0'),
  ('social_proof_threshold', '25'),
  ('robots_txt', ''),
  ('cache_version', '1');
