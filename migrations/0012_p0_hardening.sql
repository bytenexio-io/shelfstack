-- Shelfstack v0.12.0 P0 hardening (blueprint sections 9/10/11/19).
-- Expand-only: new columns/indexes, plus removal of exact duplicate
-- paid payment rows so the unique index below can be created on
-- stores that double-completed an order before this release. The
-- earliest row per (gateway, gateway_payment_id) is kept; order
-- totals/status are untouched. Coupon-free orders legitimately share
-- gateway_payment_id 'free' and are excluded everywhere.

-- Single admin, enforced atomically by the database (setup race /
-- takeover defence). If a store somehow has more than one admin row,
-- this index creation fails loudly instead of silently picking one.
CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_users_singleton
  ON admin_users((1));

-- Step-up authentication: when the session last proved the password
-- (login or step-up re-entry). Existing sessions inherit created_at,
-- so they will be asked to re-enter once for sensitive actions.
ALTER TABLE sessions ADD COLUMN authenticated_at TEXT;
UPDATE sessions SET authenticated_at = created_at
  WHERE authenticated_at IS NULL;

-- Payment mismatch / ops attention flag + download grant mint cap.
ALTER TABLE orders ADD COLUMN needs_attention INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN needs_attention_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN grant_mint_count INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_orders_attention
  ON orders(needs_attention, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_gateway_status
  ON orders(gateway, status);

-- Payment idempotency + uniqueness. A gateway payment id may settle
-- exactly one order, exactly once.
ALTER TABLE payments ADD COLUMN idempotency_key TEXT NOT NULL DEFAULT '';
DELETE FROM payments
 WHERE status = 'paid'
   AND gateway NOT IN ('coupon', 'test')
   AND gateway_payment_id IS NOT NULL
   AND gateway_payment_id != ''
   AND rowid NOT IN (
     SELECT MIN(rowid) FROM payments
      WHERE status = 'paid'
        AND gateway NOT IN ('coupon', 'test')
        AND gateway_payment_id IS NOT NULL
        AND gateway_payment_id != ''
      GROUP BY gateway, gateway_payment_id
   );
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_gateway_txn_unique
  ON payments(gateway, gateway_payment_id)
  WHERE status = 'paid'
    AND gateway NOT IN ('coupon', 'test')
    AND gateway_payment_id IS NOT NULL
    AND gateway_payment_id != '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_idempotency_unique
  ON payments(idempotency_key)
  WHERE idempotency_key != '';

-- Webhook inbox dedupe: one verified delivery per gateway event id.
-- Unverified rows keep dedupe_key '' and are never deduped/replayed.
ALTER TABLE webhook_log ADD COLUMN dedupe_key TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_webhook_log_dedupe_unique
  ON webhook_log(dedupe_key)
  WHERE dedupe_key != '';

-- Structured errors: correlate error_log rows with the response
-- X-Request-Id header and the structured console log line.
ALTER TABLE error_log ADD COLUMN request_id TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_error_log_request
  ON error_log(request_id);

-- Atomic email outbox claim timestamp (stuck-claim recovery in cron).
ALTER TABLE email_outbox ADD COLUMN claimed_at TEXT;

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('cron_last_run_at', ''),
  ('cron_last_status', ''),
  ('setup_first_boot_at', '');
