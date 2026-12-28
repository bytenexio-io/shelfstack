-- v0.15.0: Cashfree Payment Gateway.
-- Cashfree requires customer_details.customer_phone (10-digit
-- Indian number) to create an order. The buyer's phone is captured
-- at checkout only when Cashfree is the chosen gateway, stored on
-- the order so funnel child orders (upsell/downsell/cross-sell on
-- the same gateway) can create their Cashfree order without asking
-- again, and never shown on storefront pages.
ALTER TABLE orders ADD COLUMN customer_phone TEXT NOT NULL DEFAULT '';
