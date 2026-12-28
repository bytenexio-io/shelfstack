// Light inventory v1 (blueprint section 7). Opt-in per product:
// no locations, variants, purchase orders or POS.
//
// available = stock_on_hand - stock_reserved (never stored).
// Checkout reserves before the gateway session exists (30-minute
// TTL, conditional atomic UPDATE per item, sorted by product id);
// any failure releases earlier reservations and the buyer gets a
// sold-out answer with no payment created. Payment commits via CAS
// active -> committed and decrements on_hand + reserved. Failure /
// cancel / expiry releases (cron + lazy sweep). A late payment
// after expiry re-reserves if stock allows, otherwise the order is
// flagged paid_needs_attention — never silently fulfilled.
// Every stock change appends a stock_movements ledger row.
// Bumps and funnel offers reserve independently (their own order
// items / child orders). Bundles reserve the bundle product itself
// in v1 (component reservation is a later step; see ROADMAP).

import { Env, esc, getSetting, kvMirrorSet, KV_MIRROR_KEYS } from "./core";
import { enqueueEmail } from "./email";

export const STOCK_RESERVATION_TTL_MINUTES = 30;

export interface StockFields {
  sku: string | null;
  gtin: string | null;
  track_stock: number;
  stock_on_hand: number;
  stock_reserved: number;
  low_stock_threshold: number | null;
  allow_backorder: number;
  show_available_stock: number;
  low_stock_alerted_at: string | null;
}

export function availableStock(p: {
  track_stock: number;
  stock_on_hand: number;
  stock_reserved: number;
  allow_backorder: number;
}): number | null {
  if (!p.track_stock) return null; // untracked = unlimited
  return p.stock_on_hand - p.stock_reserved;
}

export function isSoldOut(p: {
  track_stock: number;
  stock_on_hand: number;
  stock_reserved: number;
  allow_backorder: number;
}): boolean {
  const available = availableStock(p);
  return available !== null && available <= 0 && !p.allow_backorder;
}

// GTIN validation: 8/12/13/14 digits with a valid GS1 check digit.
// The check digit is computed over the payload with weights 3,1
// alternating from the rightmost payload digit.
export function validGtin(raw: string): boolean {
  const gtin = (raw ?? "").trim();
  if (!/^\d+$/.test(gtin)) return false;
  if (![8, 12, 13, 14].includes(gtin.length)) return false;
  const digits = gtin.split("").map(Number);
  const check = digits[digits.length - 1];
  let sum = 0;
  for (let i = digits.length - 2, weight = 3; i >= 0; i--, weight = weight === 3 ? 1 : 3) {
    sum += digits[i] * weight;
  }
  return (10 - (sum % 10)) % 10 === check;
}

export function normaliseSku(raw: string): string {
  return (raw ?? "").trim().slice(0, 64);
}

async function movement(
  env: Env,
  productId: string,
  orderId: string | null,
  deltaOnHand: number,
  deltaReserved: number,
  reason: string,
  actor = "system",
  note = "",
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO stock_movements
       (id, product_id, order_id, delta_on_hand, delta_reserved, reason, actor, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(), productId, orderId, deltaOnHand, deltaReserved,
      reason, actor, note.slice(0, 300),
    )
    .run()
    .catch(() => undefined);
}

// Stock changes can flip a PDP to sold out; bump the shared cache
// version so cached product pages re-render (same mechanism as
// theme/product edits).
export async function bumpStorefrontCache(env: Env): Promise<void> {
  try {
    const row = await env.DB.prepare(
      `INSERT INTO settings (key, value) VALUES ('cache_version', '2')
       ON CONFLICT(key) DO UPDATE SET
         value = CAST(CAST(settings.value AS INTEGER) + 1 AS TEXT),
         updated_at = datetime('now')
       RETURNING value`,
    ).first<{ value: string }>();
    if (row) await kvMirrorSet(env, KV_MIRROR_KEYS.cacheVersion, row.value);
  } catch {
    // Cache bump is best-effort; checkout always re-checks stock.
  }
}

// One dashboard alert + one email per downward crossing of the
// low-stock threshold. low_stock_alerted_at is the latch: set when
// the alert fires, cleared when stock rises back above threshold,
// so the next crossing alerts again exactly once.
export async function checkLowStock(
  env: Env,
  productId: string,
): Promise<void> {
  const p = await env.DB.prepare(
    `SELECT id, title, slug, track_stock, stock_on_hand, stock_reserved,
            low_stock_threshold, low_stock_alerted_at
     FROM products WHERE id = ?`,
  )
    .bind(productId)
    .first<{
      id: string; title: string; slug: string; track_stock: number;
      stock_on_hand: number; stock_reserved: number;
      low_stock_threshold: number | null; low_stock_alerted_at: string | null;
    }>()
    .catch(() => null);
  if (!p || !p.track_stock || p.low_stock_threshold === null) return;
  const available = p.stock_on_hand - p.stock_reserved;
  if (available > p.low_stock_threshold) {
    if (p.low_stock_alerted_at) {
      await env.DB.prepare(
        "UPDATE products SET low_stock_alerted_at = NULL WHERE id = ?",
      ).bind(p.id).run().catch(() => undefined);
    }
    return;
  }
  if (p.low_stock_alerted_at) return; // already alerted for this crossing
  const latch = await env.DB.prepare(
    `UPDATE products SET low_stock_alerted_at = datetime('now')
     WHERE id = ? AND low_stock_alerted_at IS NULL`,
  ).bind(p.id).run().catch(() => null);
  if (!latch || (latch.meta.changes ?? 0) === 0) return;
  const admin = await env.DB.prepare(
    "SELECT email FROM admin_users LIMIT 1",
  ).first<{ email: string }>().catch(() => null);
  const storeName = (await getSetting(env, "store_name")) ?? "Shelfstack";
  if (admin?.email) {
    await enqueueEmail(env, {
      idempotencyKey: `low-stock:${p.id}:${Date.now()}`,
      to: admin.email,
      subject: `Low stock: ${p.title} (${available} available)`,
      textBody:
        `${p.title} is at ${available} available ` +
        `(on hand ${p.stock_on_hand}, reserved ${p.stock_reserved}), ` +
        `at or below your low-stock threshold of ${p.low_stock_threshold}.\n\n` +
        `Manage stock in Admin -> Inventory. You will get one alert per ` +
        `downward crossing; restocking above the threshold re-arms it.`,
      htmlBody:
        `<p><strong>${esc(p.title)}</strong> is at <strong>${available} available</strong> ` +
        `(on hand ${p.stock_on_hand}, reserved ${p.stock_reserved}), at or below your ` +
        `low-stock threshold of ${p.low_stock_threshold}.</p>` +
        `<p>Manage stock in Admin &rarr; Inventory. One alert per downward crossing; ` +
        `restocking above the threshold re-arms it.</p><p>${esc(storeName)}</p>`,
      kind: "transactional",
    }).catch(() => undefined);
  }
}

export interface ReserveItem {
  orderItemId: string;
  productId: string;
  quantity: number;
}

// Reserve stock for every tracked item on an order. Atomic per
// item via conditional UPDATE (D1 batch alone does not abort on a
// zero-row update); items are processed sorted by product id so
// concurrent checkouts contend in the same order. Backorder
// products always reserve (available may go negative). On any
// failure, earlier reservations for this order are released and
// the caller returns sold-out without creating payment.
export async function reserveStock(
  env: Env,
  orderId: string,
  items: ReserveItem[],
): Promise<{ ok: true } | { ok: false; productId: string }> {
  const sorted = [...items].sort((a, b) =>
    a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0,
  );
  const expires = new Date(Date.now() + STOCK_RESERVATION_TTL_MINUTES * 60_000)
    .toISOString().slice(0, 19).replace("T", " ");
  // Only reservations created by THIS call roll back on failure, so
  // a late-payment re-reserve can never release a sibling item's
  // still-active reservation.
  const created: Array<{ id: string; productId: string; qty: number }> = [];
  for (const item of sorted) {
    const product = await env.DB.prepare(
      "SELECT track_stock, allow_backorder FROM products WHERE id = ?",
    )
      .bind(item.productId)
      .first<{ track_stock: number; allow_backorder: number }>()
      .catch(() => null);
    if (!product || !product.track_stock) continue;
    const existing = await env.DB.prepare(
      "SELECT status FROM stock_reservations WHERE order_item_id = ?",
    )
      .bind(item.orderItemId)
      .first<{ status: string }>()
      .catch(() => null);
    if (existing && (existing.status === "active" || existing.status === "committed")) {
      continue; // idempotent retry already holds the stock
    }
    const claim = product.allow_backorder
      ? await env.DB.prepare(
          `UPDATE products SET stock_reserved = stock_reserved + ?
           WHERE id = ? AND track_stock = 1`,
        ).bind(item.quantity, item.productId).run().catch(() => null)
      : await env.DB.prepare(
          `UPDATE products SET stock_reserved = stock_reserved + ?
           WHERE id = ? AND track_stock = 1
             AND stock_on_hand - stock_reserved >= ?`,
        ).bind(item.quantity, item.productId, item.quantity).run().catch(() => null);
    if (!claim || (claim.meta.changes ?? 0) === 0) {
      for (const made of created) {
        const cas = await env.DB.prepare(
          `UPDATE stock_reservations SET status = 'released',
             updated_at = datetime('now')
           WHERE order_item_id = ? AND status = 'active'`,
        ).bind(made.id).run().catch(() => null);
        if (cas && (cas.meta.changes ?? 0) > 0) {
          await env.DB.prepare(
            "UPDATE products SET stock_reserved = MAX(0, stock_reserved - ?) WHERE id = ?",
          ).bind(made.qty, made.productId).run().catch(() => undefined);
          await movement(env, made.productId, orderId, 0, -made.qty, "released");
        }
      }
      return { ok: false, productId: item.productId };
    }
    await env.DB.prepare(
      `INSERT INTO stock_reservations
         (id, order_id, order_item_id, product_id, qty, status, expires_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?)
       ON CONFLICT(order_item_id) DO UPDATE SET
         status = 'active', qty = excluded.qty,
         expires_at = excluded.expires_at, updated_at = datetime('now')`,
    )
      .bind(
        crypto.randomUUID(), orderId, item.orderItemId, item.productId,
        item.quantity, expires,
      )
      .run();
    created.push({ id: item.orderItemId, productId: item.productId, qty: item.quantity });
    await movement(env, item.productId, orderId, 0, item.quantity, "reserve");
    await checkLowStock(env, item.productId).catch(() => undefined);
  }
  // A reservation can flip the PDP to sold out; re-render cached
  // product pages. Only tracked products reach here.
  if (created.length) await bumpStorefrontCache(env);
  return { ok: true };
}

// Release active reservations for an order (failure / cancel /
// abandon / expiry). CAS per reservation; double-release is a no-op.
export async function releaseStock(
  env: Env,
  orderId: string,
  endStatus: "released" | "expired" = "released",
): Promise<void> {
  const rows = await env.DB.prepare(
    "SELECT id, product_id, qty FROM stock_reservations WHERE order_id = ? AND status = 'active'",
  )
    .bind(orderId)
    .all<{ id: string; product_id: string; qty: number }>()
    .catch(() => ({ results: [] as never[] }));
  for (const row of rows.results) {
    const cas = await env.DB.prepare(
      `UPDATE stock_reservations SET status = ?, updated_at = datetime('now')
       WHERE id = ? AND status = 'active'`,
    ).bind(endStatus, row.id).run().catch(() => null);
    if (!cas || (cas.meta.changes ?? 0) === 0) continue;
    await env.DB.prepare(
      `UPDATE products SET stock_reserved = MAX(0, stock_reserved - ?)
       WHERE id = ?`,
    ).bind(row.qty, row.product_id).run().catch(() => undefined);
    await movement(env, row.product_id, orderId, 0, -row.qty, endStatus);
    await checkLowStock(env, row.product_id).catch(() => undefined);
  }
  if (rows.results.length) await bumpStorefrontCache(env);
}

// Commit on payment: CAS active -> committed, decrement on_hand and
// reserved. Idempotent against webhook/return races. A reservation
// that already expired/released (late payment) re-reserves: if
// stock is gone, returns needsAttention instead of silently
// fulfilling — the caller flags the order paid_needs_attention.
export async function commitStock(
  env: Env,
  orderId: string,
): Promise<{ needsAttention: string }> {
  const rows = await env.DB.prepare(
    "SELECT id, order_item_id, product_id, qty, status FROM stock_reservations WHERE order_id = ?",
  )
    .bind(orderId)
    .all<{
      id: string; order_item_id: string; product_id: string;
      qty: number; status: string;
    }>()
    .catch(() => ({ results: [] as never[] }));
  let needsAttention = "";
  for (const row of rows.results) {
    if (row.status === "committed") continue;
    if (row.status !== "active") {
      // Late payment after expiry/release: try to take the stock now.
      const reReserve = await reserveStock(env, orderId, [
        { orderItemId: row.order_item_id, productId: row.product_id, quantity: row.qty },
      ]);
      if (!reReserve.ok) {
        needsAttention =
          "paid_needs_attention: payment arrived after the stock reservation " +
          "expired and the item is now sold out. Review before fulfilling.";
        continue;
      }
      // Fall through: the reservation is active again.
    }
    const cas = await env.DB.prepare(
      `UPDATE stock_reservations SET status = 'committed',
         updated_at = datetime('now')
       WHERE id = ? AND status = 'active'`,
    ).bind(row.id).run().catch(() => null);
    if (!cas || (cas.meta.changes ?? 0) === 0) continue;
    await env.DB.prepare(
      `UPDATE products SET stock_on_hand = stock_on_hand - ?,
         stock_reserved = MAX(0, stock_reserved - ?)
       WHERE id = ?`,
    ).bind(row.qty, row.qty, row.product_id).run().catch(() => undefined);
    await movement(env, row.product_id, orderId, -row.qty, -row.qty, "commit");
    await checkLowStock(env, row.product_id).catch(() => undefined);
  }
  if (rows.results.length) await bumpStorefrontCache(env);
  return { needsAttention };
}

// Cron + lazy sweep: expire active reservations past TTL on orders
// that never paid.
export async function expireStockReservations(env: Env): Promise<number> {
  const rows = await env.DB.prepare(
    `SELECT DISTINCT sr.order_id FROM stock_reservations sr
     LEFT JOIN orders o ON o.id = sr.order_id
     WHERE sr.status = 'active'
       AND sr.expires_at IS NOT NULL AND sr.expires_at < datetime('now')
       AND (o.id IS NULL OR o.status != 'paid')
     LIMIT 200`,
  )
    .all<{ order_id: string }>()
    .catch(() => ({ results: [] as never[] }));
  for (const row of rows.results) {
    await releaseStock(env, row.order_id, "expired");
  }
  return rows.results.length;
}

// Manual stock adjustment from admin: sets on-hand to an absolute
// value (or applies a delta), writes the ledger row with the
// owner's reason, re-arms / fires the low-stock latch.
export async function adjustStock(
  env: Env,
  productId: string,
  opts: { setOnHand?: number; delta?: number; reason: string; actor: string },
): Promise<{ onHand: number; reserved: number } | { error: string }> {
  const p = await env.DB.prepare(
    "SELECT stock_on_hand, stock_reserved, track_stock FROM products WHERE id = ?",
  )
    .bind(productId)
    .first<{ stock_on_hand: number; stock_reserved: number; track_stock: number }>()
    .catch(() => null);
  if (!p) return { error: "Product not found." };
  // v0.14 audit fix: reject negative on-hand and on-hand below the
  // reserved count (negative "available"), and apply the change with
  // a compare-and-swap on the value we read so a concurrent reserve
  // or adjust cannot be silently overwritten.
  const next =
    opts.setOnHand !== undefined
      ? Math.floor(opts.setOnHand)
      : p.stock_on_hand + Math.floor(opts.delta ?? 0);
  if (!Number.isFinite(next) || next < 0) {
    return { error: "Stock on hand cannot be negative." };
  }
  if (next < p.stock_reserved) {
    return {
      error: `Stock on hand (${next}) cannot be below the ${p.stock_reserved} unit(s) reserved by pending orders.`,
    };
  }
  const delta = next - p.stock_on_hand;
  const upd = await env.DB.prepare(
    `UPDATE products SET stock_on_hand = ?, track_stock = 1, updated_at = datetime('now')
     WHERE id = ? AND stock_on_hand = ? AND stock_reserved <= ?`,
  ).bind(next, productId, p.stock_on_hand, next).run();
  if (!upd.meta.changes) {
    return { error: "Stock changed while you were editing. Reload and try again." };
  }
  await movement(env, productId, null, delta, 0, "adjust", opts.actor, opts.reason);
  await checkLowStock(env, productId).catch(() => undefined);
  await bumpStorefrontCache(env);
  return { onHand: next, reserved: p.stock_reserved };
}

export async function lowStockProducts(env: Env): Promise<
  Array<{
    id: string; title: string; slug: string; sku: string | null;
    stock_on_hand: number; stock_reserved: number;
    low_stock_threshold: number; available: number;
  }>
> {
  const rows = await env.DB.prepare(
    `SELECT id, title, slug, sku, stock_on_hand, stock_reserved,
            low_stock_threshold,
            (stock_on_hand - stock_reserved) AS available
     FROM products
     WHERE track_stock = 1 AND low_stock_threshold IS NOT NULL
       AND (stock_on_hand - stock_reserved) <= low_stock_threshold
       AND status != 'archived'
     ORDER BY available, title`,
  )
    .all<{
      id: string; title: string; slug: string; sku: string | null;
      stock_on_hand: number; stock_reserved: number;
      low_stock_threshold: number; available: number;
    }>()
    .catch(() => ({ results: [] as never[] }));
  return rows.results;
}
