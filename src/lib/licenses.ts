// License keys (Increment F).
//
// Key format: [PREFIX-]XXXXX-XXXXX-XXXXX-XXXXC — 19 random characters
// from a 32-symbol unambiguous alphabet (no I/O) plus one checksum
// character, grouped in fives. The checksum catches typos before any
// database lookup. ~95 bits of entropy: keys are unguessable, so the
// public activation API needs no account, only rate limiting.
//
// Storage design: validation/lookup uses SHA-256(key) (key_hash,
// unique). The full key is ALSO stored AES-GCM encrypted with the
// master key (key_enc, same scheme as gateway secrets) because a pool
// key generated today must still be deliverable when it is assigned
// next month — a hash-only pool could never be delivered. Admin lists
// show last4 only; revealing a full key is an explicit, audit-logged
// action. A database leak alone exposes no keys; database + master
// key does (same trust boundary as the gateway credentials).
//
// Assignment: one key per unit per licensed product on a paid order
// (bundle items license their included products too, mirroring file
// delivery). Slots are (order item, product, unit) rows in
// license_assignments with a partial unique index, so completion
// retries, webhook + return-URL races and thank-you reloads can never
// double-assign. Pool keys are claimed atomically; when the pool is
// empty the product either auto-generates a fresh key (default, buyer
// never waits) or leaves a pending assignment the admin fills by
// adding keys (Admin -> Licenses shows pending count).
//
// Seats: activations are per device fingerprint (stored hashed). The
// product's license_seats caps simultaneously active devices (0 =
// unlimited). Deactivate frees a seat. A full refund revokes the
// order's keys and their activations; a partial refund leaves keys
// live, exactly like download grants.

import {
  Env,
  decryptSecret,
  encryptSecret,
  sha256Hex,
} from "./core";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32, no I/O
const BODY_LENGTH = 19;

export function normaliseLicenseKey(input: string): string {
  return (input ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function checksumChar(prefix: string, body: string): string {
  const text = prefix + body;
  let sum = 0;
  for (let i = 0; i < text.length; i++) {
    const idx = ALPHABET.indexOf(text[i]);
    sum += (idx < 0 ? text.charCodeAt(i) : idx) * (i + 1);
  }
  return ALPHABET[sum % ALPHABET.length];
}

export function formatLicenseKey(prefix: string, bodyWithChecksum: string): string {
  const groups = bodyWithChecksum.match(/.{1,5}/g) ?? [];
  return (prefix ? `${prefix}-` : "") + groups.join("-");
}

export function generateLicenseKey(prefixRaw: string): string {
  const prefix = normaliseLicenseKey(prefixRaw).slice(0, 8);
  const bytes = crypto.getRandomValues(new Uint8Array(BODY_LENGTH));
  let body = "";
  for (const byte of bytes) body += ALPHABET[byte & 31];
  return formatLicenseKey(prefix, body + checksumChar(prefix, body));
}

// Split a presented key into prefix + body and verify the checksum.
// Imported keys from other systems may not follow our format; those
// are stored with source='imported' and validate by hash lookup, so a
// checksum failure here only short-circuits keys that claim our shape
// (20 alphabet chars after an optional prefix). Anything else still
// gets a hash lookup before being rejected.
export function licenseKeyChecksumOk(input: string): boolean {
  const normalised = normaliseLicenseKey(input);
  if (normalised.length < BODY_LENGTH + 1) return false;
  const bodyWithChecksum = normalised.slice(-(BODY_LENGTH + 1));
  const prefix = normalised.slice(0, -(BODY_LENGTH + 1));
  if (![...bodyWithChecksum].every((ch) => ALPHABET.includes(ch))) return false;
  const body = bodyWithChecksum.slice(0, BODY_LENGTH);
  return checksumChar(prefix, body) === bodyWithChecksum[BODY_LENGTH];
}

export async function licenseKeyHash(input: string): Promise<string> {
  return sha256Hex(`license:${normaliseLicenseKey(input)}`);
}

export interface LicenseProduct {
  id: string;
  title: string;
  slug: string;
  product_type: string;
  bundle_product_ids: string;
  license_enabled: number;
  license_seats: number;
  license_expiry_days: number | null;
  license_prefix: string;
  license_auto_generate: number;
}

async function loadLicenseProduct(
  env: Env,
  productId: string,
): Promise<LicenseProduct | null> {
  return env.DB.prepare("SELECT * FROM products WHERE id = ?")
    .bind(productId)
    .first<LicenseProduct>()
    .catch(() => null);
}

// Licensed products delivered by one order item: the product itself,
// plus (for bundles) every included product, one level only — the
// same expansion rule as deliverable files.
export async function licensedProductsForItem(
  env: Env,
  productId: string,
): Promise<LicenseProduct[]> {
  const product = await loadLicenseProduct(env, productId);
  if (!product) return [];
  const ids = [productId];
  if (product.product_type === "bundle") {
    try {
      const included = JSON.parse(product.bundle_product_ids || "[]") as unknown;
      if (Array.isArray(included)) {
        for (const id of included) {
          if (typeof id === "string" && id !== productId) ids.push(id);
        }
      }
    } catch {
      // Malformed bundle list: license the bundle product only.
    }
  }
  const out: LicenseProduct[] = [];
  for (const id of ids) {
    const row = id === productId ? product : await loadLicenseProduct(env, id);
    if (row && row.license_enabled === 1) out.push(row);
  }
  return out;
}

function expiryFromDays(days: number | null): string | null {
  if (!days || days <= 0) return null;
  return new Date(Date.now() + days * 86400_000)
    .toISOString()
    .replace("T", " ")
    .slice(0, 19);
}

function earlierExpiry(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return a < b ? a : b;
}

// Insert one key into a product's pool. Returns the full key, or null
// when the key already exists (import duplicate).
export async function insertLicenseKey(
  env: Env,
  productId: string,
  fullKey: string,
  source: "generated" | "imported" | "reissued",
  expiresAt: string | null,
): Promise<string | null> {
  const normalised = normaliseLicenseKey(fullKey);
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare(
      `INSERT INTO license_keys (id, product_id, key_hash, key_enc, key_last4, status, source, expires_at)
       VALUES (?, ?, ?, ?, ?, 'available', ?, ?)`,
    )
      .bind(
        id,
        productId,
        await licenseKeyHash(fullKey),
        await encryptSecret(env.MASTER_ENCRYPTION_KEY, fullKey),
        normalised.slice(-4),
        source,
        expiresAt,
      )
      .run();
  } catch {
    return null; // unique key_hash: duplicate
  }
  return id;
}

export async function generatePoolKeys(
  env: Env,
  product: LicenseProduct,
  count: number,
  expiresAt: string | null,
): Promise<string[]> {
  const keys: string[] = [];
  let guard = 0;
  while (keys.length < count && guard < count * 3 + 10) {
    guard++;
    const key = generateLicenseKey(product.license_prefix);
    const id = await insertLicenseKey(env, product.id, key, "generated", expiresAt);
    if (id) keys.push(key);
  }
  return keys;
}

export interface OrderLicenseKey {
  assignmentId: string;
  productId: string;
  productTitle: string;
  key: string | null; // full key, decrypted; null while pending
  last4: string;
  status: string; // assigned | pending | revoked | expired
  expiresAt: string | null;
}

// Claim one available pool key for a product, atomically. Expired pool
// keys are never handed out.
async function claimPoolKey(
  env: Env,
  productId: string,
): Promise<{ id: string; expires_at: string | null } | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = await env.DB.prepare(
      `SELECT id, expires_at FROM license_keys
       WHERE product_id = ? AND status = 'available'
         AND (expires_at IS NULL OR expires_at > datetime('now'))
       ORDER BY created_at, rowid LIMIT 1`,
    )
      .bind(productId)
      .first<{ id: string; expires_at: string | null }>();
    if (!candidate) return null;
    const claimed = await env.DB.prepare(
      `UPDATE license_keys SET status = 'assigned', updated_at = datetime('now')
       WHERE id = ? AND status = 'available'`,
    )
      .bind(candidate.id)
      .run();
    if ((claimed.meta.changes ?? 0) > 0) return candidate;
    // Lost the race to a concurrent checkout: try the next key.
  }
  return null;
}

// Ensure every licensed slot on a paid order has an assignment row,
// filling keys from the pool / auto-generation where possible.
// Idempotent; safe on every completion path and thank-you reload.
export async function ensureLicenseAssignments(
  env: Env,
  order: { id: string; email: string },
): Promise<void> {
  const items = await env.DB.prepare(
    "SELECT id, product_id, quantity FROM order_items WHERE order_id = ?",
  )
    .bind(order.id)
    .all<{ id: string; product_id: string | null; quantity: number }>()
    .catch(() => ({ results: [] as Array<{ id: string; product_id: string | null; quantity: number }> }));
  for (const item of items.results) {
    if (!item.product_id) continue;
    const products = await licensedProductsForItem(env, item.product_id);
    for (const product of products) {
      const units = Math.max(1, item.quantity || 1);
      for (let unit = 0; unit < units; unit++) {
        await ensureSlot(env, order, item.id, product, unit);
      }
    }
  }
}

async function ensureSlot(
  env: Env,
  order: { id: string; email: string },
  orderItemId: string,
  product: LicenseProduct,
  unit: number,
): Promise<void> {
  const existing = await env.DB.prepare(
    `SELECT id, license_key_id FROM license_assignments
     WHERE order_item_id = ? AND product_id = ? AND unit_index = ?
       AND revoked_at IS NULL`,
  )
    .bind(orderItemId, product.id, unit)
    .first<{ id: string; license_key_id: string | null }>();
  if (existing?.license_key_id) return;

  let keyId: string | null = null;
  const claimed = await claimPoolKey(env, product.id);
  if (claimed) {
    keyId = claimed.id;
    const expires = earlierExpiry(
      claimed.expires_at,
      expiryFromDays(product.license_expiry_days),
    );
    if (expires !== claimed.expires_at) {
      await env.DB.prepare(
        "UPDATE license_keys SET expires_at = ?, updated_at = datetime('now') WHERE id = ?",
      )
        .bind(expires, keyId)
        .run();
    }
  } else if (product.license_auto_generate === 1) {
    const key = generateLicenseKey(product.license_prefix);
    keyId = await insertLicenseKey(
      env,
      product.id,
      key,
      "generated",
      expiryFromDays(product.license_expiry_days),
    );
    if (keyId) {
      await env.DB.prepare(
        "UPDATE license_keys SET status = 'assigned', updated_at = datetime('now') WHERE id = ?",
      )
        .bind(keyId)
        .run();
    }
  }

  const now = new Date().toISOString().replace("T", " ").slice(0, 19);
  if (existing) {
    // Pending slot: fill it if we now have a key.
    if (keyId) {
      await env.DB.prepare(
        `UPDATE license_assignments SET license_key_id = ?, assigned_at = ?
         WHERE id = ? AND license_key_id IS NULL`,
      )
        .bind(keyId, now, existing.id)
        .run();
    }
    return;
  }
  try {
    await env.DB.prepare(
      `INSERT INTO license_assignments
         (id, license_key_id, order_id, order_item_id, product_id, unit_index, email, assigned_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        crypto.randomUUID(),
        keyId,
        order.id,
        orderItemId,
        product.id,
        unit,
        order.email,
        keyId ? now : null,
      )
      .run();
  } catch {
    // Concurrent completion created the slot first. If we claimed a
    // pool key for a slot that is already filled, return it to the
    // pool so it is not burned.
    if (keyId) {
      const slot = await env.DB.prepare(
        `SELECT license_key_id FROM license_assignments
         WHERE order_item_id = ? AND product_id = ? AND unit_index = ?
           AND revoked_at IS NULL`,
      )
        .bind(orderItemId, product.id, unit)
        .first<{ license_key_id: string | null }>();
      if (slot?.license_key_id && slot.license_key_id !== keyId) {
        await env.DB.prepare(
          `UPDATE license_keys SET status = 'available', updated_at = datetime('now')
           WHERE id = ? AND status = 'assigned'`,
        )
          .bind(keyId)
          .run();
      }
    }
  }
}

// Fill pending assignments for a product after the admin adds keys.
// Returns how many slots were filled.
export async function fillPendingAssignments(
  env: Env,
  productId: string,
): Promise<number> {
  const pending = await env.DB.prepare(
    `SELECT a.id, a.order_id, a.order_item_id, a.unit_index, a.email
     FROM license_assignments a
     JOIN orders o ON o.id = a.order_id
     WHERE a.product_id = ? AND a.license_key_id IS NULL
       AND a.revoked_at IS NULL AND o.status = 'paid'
     ORDER BY a.created_at LIMIT 200`,
  )
    .bind(productId)
    .all<{
      id: string; order_id: string; order_item_id: string;
      unit_index: number; email: string;
    }>();
  const product = await loadLicenseProduct(env, productId);
  if (!product) return 0;
  let filled = 0;
  for (const slot of pending.results) {
    const before = await env.DB.prepare(
      "SELECT license_key_id FROM license_assignments WHERE id = ?",
    )
      .bind(slot.id)
      .first<{ license_key_id: string | null }>();
    await ensureSlot(
      env,
      { id: slot.order_id, email: slot.email },
      slot.order_item_id,
      product,
      slot.unit_index,
    );
    const after = await env.DB.prepare(
      "SELECT license_key_id FROM license_assignments WHERE id = ?",
    )
      .bind(slot.id)
      .first<{ license_key_id: string | null }>();
    if (!before?.license_key_id && after?.license_key_id) filled++;
  }
  return filled;
}

export async function listOrderLicenseKeys(
  env: Env,
  orderId: string,
): Promise<OrderLicenseKey[]> {
  const rows = await env.DB.prepare(
    `SELECT a.id AS assignment_id, a.product_id, p.title AS product_title,
            k.key_enc, k.key_last4, k.status AS key_status, k.expires_at,
            a.license_key_id, a.revoked_at
     FROM license_assignments a
     JOIN products p ON p.id = a.product_id
     LEFT JOIN license_keys k ON k.id = a.license_key_id
     WHERE a.order_id = ?
     ORDER BY a.created_at, a.unit_index`,
  )
    .bind(orderId)
    .all<{
      assignment_id: string;
      product_id: string;
      product_title: string;
      key_enc: string | null;
      key_last4: string | null;
      key_status: string | null;
      expires_at: string | null;
      license_key_id: string | null;
      revoked_at: string | null;
    }>()
    .catch(() => ({ results: [] as never[] }));
  const now = new Date().toISOString().replace("T", " ").slice(0, 19);
  const out: OrderLicenseKey[] = [];
  for (const row of rows.results) {
    let key: string | null = null;
    if (row.key_enc && !row.revoked_at) {
      key = await decryptSecret(env.MASTER_ENCRYPTION_KEY, row.key_enc).catch(
        () => null,
      );
    }
    const status = row.revoked_at || row.key_status === "revoked"
      ? "revoked"
      : !row.license_key_id
        ? "pending"
        : row.expires_at && row.expires_at <= now
          ? "expired"
          : "assigned";
    out.push({
      assignmentId: row.assignment_id,
      productId: row.product_id,
      productTitle: row.product_title,
      key: status === "assigned" || status === "expired" ? key : null,
      last4: row.key_last4 ?? "",
      status,
      expiresAt: row.expires_at,
    });
  }
  return out;
}

// Full-refund hook: revoke every key assigned to the order and kill
// its device activations. Partial refunds never call this.
export async function revokeOrderLicenses(
  env: Env,
  orderId: string,
  reason: string,
): Promise<number> {
  const rows = await env.DB.prepare(
    `SELECT license_key_id FROM license_assignments
     WHERE order_id = ? AND license_key_id IS NOT NULL AND revoked_at IS NULL`,
  )
    .bind(orderId)
    .all<{ license_key_id: string }>()
    .catch(() => ({ results: [] as Array<{ license_key_id: string }> }));
  const now = new Date().toISOString().replace("T", " ").slice(0, 19);
  const statements = [
    env.DB.prepare(
      "UPDATE license_assignments SET revoked_at = ? WHERE order_id = ? AND revoked_at IS NULL",
    ).bind(now, orderId),
  ];
  for (const row of rows.results) {
    statements.push(
      env.DB.prepare(
        `UPDATE license_keys SET status = 'revoked', revoked_at = ?,
           revoke_reason = ?, updated_at = datetime('now') WHERE id = ?`,
      ).bind(now, reason.slice(0, 200), row.license_key_id),
      env.DB.prepare(
        `UPDATE license_activations SET deactivated_at = ?
         WHERE license_key_id = ? AND deactivated_at IS NULL`,
      ).bind(now, row.license_key_id),
    );
  }
  await env.DB.batch(statements).catch(() => undefined);
  return rows.results.length;
}

// ---------- public activation API core ----------

export interface LicenseLookup {
  id: string;
  product_id: string;
  product_title: string;
  product_slug: string;
  license_seats: number;
  status: string;
  expires_at: string | null;
  key_last4: string;
}

export async function lookupLicenseKey(
  env: Env,
  presentedKey: string,
): Promise<LicenseLookup | null> {
  const normalised = normaliseLicenseKey(presentedKey);
  if (normalised.length < 8) return null;
  // Our-format keys with a bad checksum are typos: reject without a
  // lookup. Imported foreign-format keys fall through to the hash.
  const looksOurs =
    normalised.length >= BODY_LENGTH + 1 &&
    [...normalised.slice(-(BODY_LENGTH + 1))].every((ch) => ALPHABET.includes(ch));
  if (looksOurs && !licenseKeyChecksumOk(presentedKey)) return null;
  return env.DB.prepare(
    `SELECT k.id, k.product_id, p.title AS product_title, p.slug AS product_slug,
            p.license_seats, k.status, k.expires_at, k.key_last4
     FROM license_keys k JOIN products p ON p.id = k.product_id
     WHERE k.key_hash = ?`,
  )
    .bind(await licenseKeyHash(presentedKey))
    .first<LicenseLookup>();
}

export type LicenseState =
  | "active"
  | "invalid"
  | "not_assigned"
  | "revoked"
  | "expired";

export function licenseState(key: LicenseLookup | null): LicenseState {
  if (!key) return "invalid";
  if (key.status === "revoked") return "revoked";
  if (key.status === "available") return "not_assigned";
  const now = new Date().toISOString().replace("T", " ").slice(0, 19);
  if (key.expires_at && key.expires_at <= now) return "expired";
  return "active";
}

export async function activeActivationCount(
  env: Env,
  licenseKeyId: string,
): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM license_activations
     WHERE license_key_id = ? AND deactivated_at IS NULL`,
  )
    .bind(licenseKeyId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function deviceFingerprintHash(fingerprint: string): Promise<string> {
  return sha256Hex(`license-device:${fingerprint.trim()}`);
}
