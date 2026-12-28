-- Shelfstack v0.13.0 Phase Next core: discount engine v1 + light
-- inventory v1 (blueprint sections 5, 7, 19 "Next" items 3-4).
-- Expand-only. Existing coupons migrate in as exclusive manual-code
-- promotions; the coupons table stays as the legacy alias surface
-- (admin Coupons page, REST API, backup import, exit-intent, demo)
-- and every legacy write is mirrored into promotions by
-- lib/promotions.ts syncCouponPromotion(). Evaluation reads
-- promotions only, so precedence is unambiguous: a promotion row
-- wins; a legacy coupon with no promotion row is mirrored on first
-- evaluation (covers restores/direct inserts).

CREATE TABLE IF NOT EXISTS promotions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  trigger_type TEXT NOT NULL DEFAULT 'automatic'
    CHECK (trigger_type IN ('automatic', 'code')),
  -- Uppercase, unique when present. Automatic rules have no code.
  code TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'active', 'archived')),
  starts_at TEXT,            -- UTC 'YYYY-MM-DD HH:MM:SS', NULL = open
  ends_at TEXT,
  priority INTEGER NOT NULL DEFAULT 100,  -- lower runs first
  stacking_policy TEXT NOT NULL DEFAULT 'stackable'
    CHECK (stacking_policy IN ('exclusive', 'stackable', 'best_of')),
  -- '' = stage scope (automatic / code / gateway rules do not block
  -- each other); a named group makes exclusivity/best_of span stages.
  stack_group TEXT NOT NULL DEFAULT '',
  action_type TEXT NOT NULL DEFAULT 'percent_bp'
    CHECK (action_type IN ('percent_bp', 'fixed')),
  percent_bp INTEGER NOT NULL DEFAULT 0,  -- basis points, 1000 = 10%
  -- Fixed amounts are per resolved currency, never FX-converted:
  -- {"USD": 500, "INR": 40000} in minor units.
  fixed_json TEXT NOT NULL DEFAULT '{}',
  -- Optional spend tiers (highest qualifying tier wins):
  -- [{"min":{"USD":5000},"bp":1000},{"min":{"USD":10000},"bp":2000}]
  -- or {"min":{...},"fixed":{...}} per tier.
  tiers_json TEXT NOT NULL DEFAULT '[]',
  -- Validated versioned conditions (lib/promotions.ts
  -- validateConditions): {"v":1,"productIds":[],"excludeBump":false,
  -- "minEligible":{"USD":5000},"currencies":[],"countries":[],
  -- "countryGroups":[],"gateways":[],"paymentMethods":[],
  -- "firstPaidOrder":false,"customerType":"","emailDomains":[]}
  conditions_json TEXT NOT NULL DEFAULT '{"v":1}',
  total_limit INTEGER,       -- NULL = unlimited
  per_email_limit INTEGER,   -- NULL = unlimited
  -- Cap on this rule's discount, per currency minor units {"USD":2000}
  max_discount_json TEXT NOT NULL DEFAULT '{}',
  -- Cart total (pre-tax, after all discounts) may not drop below
  -- this, per currency {"USD":100}. Enforced per rule against the
  -- running remaining balance.
  min_remaining_json TEXT NOT NULL DEFAULT '{}',
  -- Atomic counters: a redemption slot is claimed with a conditional
  -- UPDATE on these columns, so concurrent checkouts cannot oversell
  -- a limited promotion. redeemed_count mirrors coupons.redemptions
  -- for migrated coupons.
  reserved_count INTEGER NOT NULL DEFAULT 0,
  redeemed_count INTEGER NOT NULL DEFAULT 0,
  source_coupon_id TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_promotions_status
  ON promotions(status, trigger_type, priority);
CREATE INDEX IF NOT EXISTS idx_promotions_code ON promotions(code);

-- One row per (promotion, order): reserved at order creation with a
-- 30-minute expiry, redeemed on payment, released on failure /
-- abandonment / expiry. Unique pair makes every transition
-- idempotent against webhook + return-URL races.
CREATE TABLE IF NOT EXISTS promotion_redemptions (
  id TEXT PRIMARY KEY,
  promotion_id TEXT NOT NULL REFERENCES promotions(id),
  order_id TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved', 'redeemed', 'released', 'expired')),
  amount_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT '',
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (promotion_id, order_id)
);
CREATE INDEX IF NOT EXISTS idx_promo_redemptions_order
  ON promotion_redemptions(order_id);
CREATE INDEX IF NOT EXISTS idx_promo_redemptions_expiry
  ON promotion_redemptions(status, expires_at);

-- Per-email counters, claimed with the same conditional-UPDATE
-- pattern so per-email limits are atomic under concurrency too.
CREATE TABLE IF NOT EXISTS promotion_email_counters (
  promotion_id TEXT NOT NULL REFERENCES promotions(id),
  email TEXT NOT NULL,
  reserved_count INTEGER NOT NULL DEFAULT 0,
  redeemed_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (promotion_id, email)
);

-- Applied-rule snapshot per order (what actually discounted, and
-- why). orders.discount_minor / coupon_code stay as summaries.
CREATE TABLE IF NOT EXISTS order_discounts (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  promotion_id TEXT,
  name_snapshot TEXT NOT NULL DEFAULT '',
  code_snapshot TEXT NOT NULL DEFAULT '',
  trigger_type TEXT NOT NULL DEFAULT '',
  stacking_policy TEXT NOT NULL DEFAULT '',
  stage TEXT NOT NULL DEFAULT '',
  amount_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_order_discounts_order
  ON order_discounts(order_id);

-- Migrate existing coupons as exclusive manual-code promotions.
-- Percent value is whole percent -> basis points; fixed value is
-- minor units in the coupon currency. Inactive coupons land as
-- archived (never applied), expiry becomes ends_at, the redemption
-- cap and count carry over.
INSERT OR IGNORE INTO promotions
  (id, name, trigger_type, code, status, ends_at, priority,
   stacking_policy, action_type, percent_bp, fixed_json,
   conditions_json, total_limit, redeemed_count, source_coupon_id,
   created_at)
SELECT
  'promo-' || id,
  'Coupon ' || code,
  'code',
  UPPER(code),
  CASE WHEN active = 1 THEN 'active' ELSE 'archived' END,
  expires_at,
  100,
  'exclusive',
  CASE WHEN kind = 'percent' THEN 'percent_bp' ELSE 'fixed' END,
  CASE WHEN kind = 'percent' THEN MIN(value, 100) * 100 ELSE 0 END,
  CASE WHEN kind = 'fixed'
       THEN printf('{"%s":%d}', UPPER(currency), value)
       ELSE '{}' END,
  '{"v":1}',
  max_redemptions,
  redemptions,
  id,
  created_at
FROM coupons;

-- ---------- light inventory v1 (opt-in per product) ----------

ALTER TABLE products ADD COLUMN sku TEXT;
ALTER TABLE products ADD COLUMN gtin TEXT;
ALTER TABLE products ADD COLUMN track_stock INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN stock_on_hand INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN stock_reserved INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN low_stock_threshold INTEGER;
ALTER TABLE products ADD COLUMN allow_backorder INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN show_available_stock INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN low_stock_alerted_at TEXT;
-- SKU unique case-insensitively, GTIN unique, both nullable/blank-ok.
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_sku_unique
  ON products(LOWER(sku)) WHERE sku IS NOT NULL AND sku != '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_gtin_unique
  ON products(gtin) WHERE gtin IS NOT NULL AND gtin != '';

ALTER TABLE order_items ADD COLUMN sku_snapshot TEXT NOT NULL DEFAULT '';
ALTER TABLE order_items ADD COLUMN gtin_snapshot TEXT NOT NULL DEFAULT '';
ALTER TABLE order_items ADD COLUMN discount_minor INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS stock_reservations (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  order_item_id TEXT NOT NULL UNIQUE,
  product_id TEXT NOT NULL REFERENCES products(id),
  qty INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'committed', 'released', 'expired')),
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_stock_reservations_order
  ON stock_reservations(order_id);
CREATE INDEX IF NOT EXISTS idx_stock_reservations_expiry
  ON stock_reservations(status, expires_at);

-- Append-only ledger: every on-hand / reserved change writes one
-- row with a reason. Rows are never updated or deleted by the app.
CREATE TABLE IF NOT EXISTS stock_movements (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  order_id TEXT,
  delta_on_hand INTEGER NOT NULL DEFAULT 0,
  delta_reserved INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL DEFAULT 'system',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_stock_movements_product
  ON stock_movements(product_id, created_at);
