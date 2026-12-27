// Shared core: env types, crypto, settings (encrypted secrets), auth.

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  CACHE: KVNamespace;
  EMAIL_QUEUE: Queue;
  MASTER_ENCRYPTION_KEY: string;
  APP_VERSION: string;
}

export interface AdminUser {
  id: string;
  email: string;
  sessionId?: string; // hashed session id of the current session
}

export type AppEnv = {
  Bindings: Env;
  Variables: { admin?: AdminUser; nonce?: string; csrfToken?: string };
};

// Build marker for cached HTML: part of every edge-cache key so a
// deploy orphans HTML rendered by the previous build (old markup /
// stylesheet links) instead of serving it for the cache TTL.
// Bump with every release, alongside package.json APP_VERSION.
export const HTML_CACHE_BUILD = "0.11.0";

export function esc(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// Shelfstack stores money as integer hundredths of the currency unit
// for every currency. Zero-decimal currencies (JPY, KRW, ...) have no
// minor unit at the gateway: Stripe expects whole units there, so the
// conversion happens at the gateway boundary (see lib/stripe.ts) and
// display formatting drops the fraction here.
export const ZERO_DECIMAL_CURRENCIES = new Set([
  "BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF",
  "UGX", "VND", "VUV", "XAF", "XOF", "XPF",
]);

export function fmtMoney(minor: number, currency: string): string {
  const value = minor / 100;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
    }).format(value);
  } catch {
    return `${currency} ${value.toFixed(ZERO_DECIMAL_CURRENCIES.has(currency) ? 0 : 2)}`;
  }
}

export function parseMoneyToMinor(input: string): number | null {
  const n = Number(String(input).replace(/[^0-9.]/g, ""));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

// ---------- crypto helpers ----------

export function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function fromHex(hex: string): Uint8Array {
  return Uint8Array.from(
    (hex.match(/.{2}/g) ?? []).map((h) => parseInt(h, 16)),
  );
}

export function randomToken(bytes = 32): string {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return toHex(digest);
}

export async function hmacSha256Hex(
  secret: string,
  message: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(message),
  );
  return toHex(sig);
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// PBKDF2-SHA256 via WebCrypto. Iteration count is tuned for the Workers
// free-plan CPU budget; raise it if the instance runs on Workers Paid.
export const PBKDF2_ITERATIONS = 100_000;

export async function hashPassword(
  password: string,
  saltHex: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: fromHex(saltHex) as BufferSource,
      iterations: PBKDF2_ITERATIONS,
    },
    key,
    256,
  );
  return toHex(bits);
}

// ---------- settings with encrypted secrets ----------

// Keys whose values are secrets: stored AES-GCM encrypted, only ever
// returned masked. Everything else is plain text in the settings table.
export const SECRET_SETTING_KEYS = new Set([
  "zeptomail_api_key",
  "smtp_password",
  "paypal_client_secret",
  "razorpay_key_secret",
  "razorpay_webhook_secret",
  "meta_capi_token",
  "ga4_api_secret",
  "zeptomail_webhook_secret",
  "turnstile_secret",
  "stripe_secret_key",
  "stripe_webhook_secret",
  "phonepe_salt_key",
  "phonepe_client_secret",
  "phonepe_webhook_password",
]);

async function encryptionKey(master: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(master),
  );
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function encryptSecret(
  master: string,
  plaintext: string,
): Promise<string> {
  const key = await encryptionKey(master);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    new TextEncoder().encode(plaintext),
  );
  return `enc:v1:${toHex(iv)}:${toHex(cipher)}`;
}

export async function decryptSecret(
  master: string,
  stored: string,
): Promise<string> {
  if (!stored.startsWith("enc:v1:")) return stored;
  const [, , ivHex, cipherHex] = stored.split(":");
  const key = await encryptionKey(master);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromHex(ivHex) as BufferSource },
    key,
    fromHex(cipherHex) as BufferSource,
  );
  return new TextDecoder().decode(plain);
}

export function maskSecret(value: string): string {
  if (!value) return "";
  if (value.length <= 4) return "••••";
  return `••••••••${value.slice(-4)}`;
}

export async function getSetting(
  env: Env,
  key: string,
): Promise<string | null> {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
    .bind(key)
    .first<{ value: string }>();
  if (!row) return null;
  if (SECRET_SETTING_KEYS.has(key)) {
    try {
      return await decryptSecret(env.MASTER_ENCRYPTION_KEY, row.value);
    } catch {
      return null;
    }
  }
  return row.value;
}

export async function getSettings(
  env: Env,
  keys: string[],
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const key of keys) out[key] = "";
  if (!keys.length) return out;
  // D1 caps bound variables at 100 per statement; chunk large key sets.
  const allRows: Array<{ key: string; value: string }> = [];
  for (let i = 0; i < keys.length; i += 50) {
    const chunk = keys.slice(i, i + 50);
    const placeholders = chunk.map(() => "?").join(",");
    const rows = await env.DB.prepare(
      `SELECT key, value FROM settings WHERE key IN (${placeholders})`,
    )
      .bind(...chunk)
      .all<{ key: string; value: string }>();
    allRows.push(...rows.results);
  }
  for (const row of allRows) {
    if (SECRET_SETTING_KEYS.has(row.key)) {
      try {
        out[row.key] = await decryptSecret(env.MASTER_ENCRYPTION_KEY, row.value);
      } catch {
        out[row.key] = "";
      }
    } else {
      out[row.key] = row.value;
    }
  }
  return out;
}

export async function setSetting(
  env: Env,
  key: string,
  value: string,
): Promise<void> {
  const stored = SECRET_SETTING_KEYS.has(key) && value
    ? await encryptSecret(env.MASTER_ENCRYPTION_KEY, value)
    : value;
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
  )
    .bind(key, stored)
    .run();
}

export async function adminCount(db: D1Database): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM admin_users")
    .first<{ n: number }>();
  return row?.n ?? 0;
}

// ---------- admin sessions ----------

export const SESSION_COOKIE = "shelfstack_admin";
const SESSION_DAYS = 14;

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return out;
}

export async function createSession(
  env: Env,
  adminUserId: string,
  meta: { ipHash?: string; userAgent?: string } = {},
): Promise<string> {
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000)
    .toISOString()
    .replace("T", " ")
    .slice(0, 19);
  await env.DB.prepare(
    `INSERT INTO sessions (id, admin_user_id, expires_at, ip_hash, user_agent, last_seen_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))`,
  )
    .bind(
      tokenHash,
      adminUserId,
      expires,
      meta.ipHash ?? "",
      (meta.userAgent ?? "").slice(0, 300),
    )
    .run();
  return token;
}

export async function sessionAdmin(
  env: Env,
  cookieHeader: string | undefined,
): Promise<AdminUser | null> {
  const token = parseCookies(cookieHeader)[SESSION_COOKIE];
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT a.id AS id, a.email AS email, s.id AS sessionId FROM sessions s
     JOIN admin_users a ON a.id = s.admin_user_id
     WHERE s.id = ? AND s.expires_at > datetime('now')`,
  )
    .bind(tokenHash)
    .first<AdminUser>();
  if (row) {
    // Throttled last-seen touch for the session list (max one write
    // per session per 5 minutes).
    await env.DB.prepare(
      `UPDATE sessions SET last_seen_at = datetime('now')
       WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < datetime('now', '-5 minutes'))`,
    )
      .bind(tokenHash)
      .run()
      .catch(() => undefined);
  }
  return row ?? null;
}

export async function destroySession(
  env: Env,
  cookieHeader: string | undefined,
): Promise<void> {
  const token = parseCookies(cookieHeader)[SESSION_COOKIE];
  if (!token) return;
  await env.DB.prepare("DELETE FROM sessions WHERE id = ?")
    .bind(await sha256Hex(token))
    .run();
}

export function sessionCookie(token: string, secure: boolean): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? "; Secure" : ""}`;
}

export function clearSessionCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}

// ---------- analytics ----------

export interface Attribution {
  ref: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
}

export async function recordEvent(
  env: Env,
  event: {
    event_type: string;
    session_id?: string;
    product_id?: string | null;
    order_id?: string | null;
    value_minor?: number | null;
    currency?: string;
    attribution?: Partial<Attribution>;
    meta?: Record<string, unknown>;
    variant?: string;
    device?: string;
    path?: string;
  },
): Promise<void> {
  const a = event.attribution ?? {};
  await env.DB.prepare(
    `INSERT INTO events (id, event_type, session_id, product_id, order_id, ref,
       utm_source, utm_medium, utm_campaign, value_minor, currency, meta_json, variant,
       device, path)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      event.event_type,
      event.session_id ?? "",
      event.product_id ?? null,
      event.order_id ?? null,
      a.ref ?? "",
      a.utm_source ?? "",
      a.utm_medium ?? "",
      a.utm_campaign ?? "",
      event.value_minor ?? null,
      event.currency ?? "",
      JSON.stringify(event.meta ?? {}),
      event.variant === "A" || event.variant === "B" ? event.variant : "",
      (event.device ?? "").slice(0, 20),
      (event.path ?? "").slice(0, 300),
    )
    .run();
}
