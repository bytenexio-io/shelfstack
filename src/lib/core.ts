// Shared core: env types, crypto, settings (encrypted secrets), auth.

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  CACHE: KVNamespace;
  EMAIL_QUEUE: Queue;
  MASTER_ENCRYPTION_KEY: string;
  APP_VERSION: string;
  // Optional one-time setup token (secret). When set, /api/setup
  // requires it; when unset, setup is only open for 30 minutes after
  // first boot (see index.ts + docs/DEPLOYMENT.md).
  SETUP_TOKEN?: string;
  // Optional bearer token for detailed /api/health?detail=1 checks
  // by external monitors. Admin session also unlocks detail.
  HEALTH_TOKEN?: string;
}

export interface AdminUser {
  id: string;
  email: string;
  sessionId?: string; // hashed session id of the current session
  // When this session last proved the password (login / step-up).
  authenticatedAt?: string | null;
}

export type AppEnv = {
  Bindings: Env;
  Variables: { admin?: AdminUser; nonce?: string; csrfToken?: string };
};

// Build marker for cached HTML: part of every edge-cache key so a
// deploy orphans HTML rendered by the previous build (old markup /
// stylesheet links) instead of serving it for the cache TTL.
// Bump with every release, alongside package.json APP_VERSION.
export const HTML_CACHE_BUILD = "0.15.0";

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

// Strict decimal parser (v0.14 audit fix). The old version stripped
// every non-digit, so "abc" and "" became 0 (a free product), "-5"
// became +5.00, and "1e3" became 13.00; float rounding also turned
// 2.675 into 267 minor. Now: optional currency symbol/commas are
// tolerated, anything else invalid returns null, and rounding past
// 2dp is decimal half-up on the string, never binary float.
export function parseMoneyToMinor(input: string): number | null {
  const raw = String(input ?? "").trim().replace(/^[\$€£₹]\s*/, "").replace(/,/g, "");
  if (!/^\d+(\.\d+)?$/.test(raw)) return null;
  const [whole, frac = ""] = raw.split(".");
  if (whole.length > 12) return null;
  let minor = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  if (frac.length > 2 && frac[2] >= "5") minor += 1;
  return Number.isSafeInteger(minor) ? minor : null;
}

// Escape LIKE wildcards in admin search input so "%" / "_" typed by
// the owner match literally instead of matching every row. Pair with
// `ESCAPE '\\'` in the query.
export function escapeLike(input: string): string {
  return String(input ?? "").replace(/[\\%_]/g, (ch) => `\\${ch}`);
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

// PBKDF2-SHA256 via WebCrypto, versioned hash format:
//   current: "pbkdf2-sha256$v2$100000$<hex>"
//   legacy:  bare hex at 100_000 iterations (pre-v0.12.0)
// PLATFORM CAP: Cloudflare Workers WebCrypto PBKDF2 deriveBits
// rejects iterations > 100_000 (throws), even though OWASP
// recommends 600k for PBKDF2-SHA256. v0.12.0 shipped 600k and
// login 500'd on Workers at rehash-on-login (local Node masked
// it). 100k is the platform maximum; compensating controls are
// login rate limiting, step-up auth and optional TOTP 2FA.
// verifyPassword accepts both formats; login rehashes legacy
// hashes to the current format only when below current count.
export const PBKDF2_ITERATIONS = 100_000;
export const PBKDF2_WORKERS_MAX_ITERATIONS = 100_000;
export const PBKDF2_LEGACY_ITERATIONS = 100_000;
const PBKDF2_FORMAT_PREFIX = "pbkdf2-sha256$v2$";

async function derivePbkdf2Hex(
  password: string,
  saltHex: string,
  iterations: number,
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
      iterations,
    },
    key,
    256,
  );
  return toHex(bits);
}

export async function hashPassword(
  password: string,
  saltHex: string,
): Promise<string> {
  const hex = await derivePbkdf2Hex(password, saltHex, PBKDF2_ITERATIONS);
  return `${PBKDF2_FORMAT_PREFIX}${PBKDF2_ITERATIONS}$${hex}`;
}

export function passwordHashNeedsRehash(stored: string): boolean {
  if (!stored.startsWith(PBKDF2_FORMAT_PREFIX)) return true;
  const iterations = Number(stored.split("$")[2]);
  return !Number.isFinite(iterations) || iterations < PBKDF2_ITERATIONS;
}

export async function verifyPassword(
  password: string,
  saltHex: string,
  stored: string,
): Promise<boolean> {
  if (stored.startsWith(PBKDF2_FORMAT_PREFIX)) {
    const parts = stored.split("$");
    const iterations = Number(parts[2]);
    const expectedHex = parts[3] ?? "";
    if (!Number.isFinite(iterations) || iterations < 1 || !expectedHex) {
      return false;
    }
    // A stored count above the Workers cap cannot be derived on
    // this platform; fail closed (never 500). Such a hash cannot
    // have been created on Workers, only imported from elsewhere.
    if (iterations > PBKDF2_WORKERS_MAX_ITERATIONS) return false;
    try {
      const actual = await derivePbkdf2Hex(password, saltHex, iterations);
      return timingSafeEqual(actual, expectedHex);
    } catch {
      return false;
    }
  }
  // Legacy bare-hex hash at the old iteration count.
  const actual = await derivePbkdf2Hex(
    password,
    saltHex,
    PBKDF2_LEGACY_ITERATIONS,
  );
  return timingSafeEqual(actual, stored);
}

// ---------- KV mirrors (zero-D1 cache HIT path) ----------
// Small non-secret flags mirrored to KV so the edge-cache HIT path
// and the setup gate never need a D1 read. D1 remains the source of
// truth; every writer updates the mirror, and readers fall back to
// D1 (and re-mirror) when a key is absent (e.g. first deploy after
// upgrading, before any settings save).
export const KV_MIRROR_KEYS = {
  cacheVersion: "ss:cache_version",
  setupDone: "ss:setup_done",
  demoActive: "ss:demo_active",
  cspExtras: "ss:csp_extras",
  geo: "ss:geo",
  setupFirstBootAt: "ss:setup_first_boot_at",
} as const;

export async function kvMirrorGet(
  env: Env,
  key: string,
): Promise<string | null> {
  try {
    return await env.CACHE.get(key);
  } catch {
    return null;
  }
}

export async function kvMirrorSet(
  env: Env,
  key: string,
  value: string,
): Promise<void> {
  try {
    await env.CACHE.put(key, value);
  } catch {
    // Mirror is an optimisation; D1 fallback covers a failed write.
  }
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
  "cashfree_secret_key",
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
    `INSERT INTO sessions (id, admin_user_id, expires_at, ip_hash, user_agent, last_seen_at, authenticated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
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
    `SELECT a.id AS id, a.email AS email, s.id AS sessionId,
            s.authenticated_at AS authenticatedAt FROM sessions s
     JOIN admin_users a ON a.id = s.admin_user_id
     WHERE s.id = ? AND s.expires_at > datetime('now')`,
  )
    .bind(tokenHash)
    .first<AdminUser>()
    .catch(async () =>
      // Pre-0012 database (migrations not applied yet): no step-up
      // timestamp, treated as stale so sensitive actions re-auth.
      env.DB.prepare(
        `SELECT a.id AS id, a.email AS email, s.id AS sessionId FROM sessions s
         JOIN admin_users a ON a.id = s.admin_user_id
         WHERE s.id = ? AND s.expires_at > datetime('now')`,
      )
        .bind(tokenHash)
        .first<AdminUser>()
        .catch(() => null),
    );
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

// Step-up authentication: sensitive admin actions (gateway/email
// secrets, backup export, API keys, password change, custom code,
// refunds) require the password to have been proved within the last
// 10 minutes, by login or by step-up re-entry.
export const STEP_UP_WINDOW_MS = 10 * 60_000;

export function sessionAuthFresh(
  admin: AdminUser | undefined | null,
  nowMs = Date.now(),
): boolean {
  if (!admin?.authenticatedAt) return false;
  const at = Date.parse(`${admin.authenticatedAt.replace(" ", "T")}Z`);
  return Number.isFinite(at) && nowMs - at <= STEP_UP_WINDOW_MS;
}

export async function markSessionAuthenticated(
  env: Env,
  sessionId: string | undefined,
): Promise<void> {
  if (!sessionId) return;
  await env.DB.prepare(
    "UPDATE sessions SET authenticated_at = datetime('now') WHERE id = ?",
  )
    .bind(sessionId)
    .run()
    .catch(() => undefined);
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
