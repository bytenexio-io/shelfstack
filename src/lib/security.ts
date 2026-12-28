// Milestone B security core: CSRF, CSP/security headers, rate limiting,
// Turnstile, TOTP 2FA + recovery codes, audit + error logging.
//
// CSRF tokens are derived (HMAC) from the raw session token, so they are
// bound to the session, never stored, and die with the session. Admin
// HTML responses get the token injected as a hidden field into every
// POST form and as a <meta> tag for fetch() calls (see index.ts).
// Login uses a double-submit cookie because there is no session yet.

import {
  Env,
  decryptSecret,
  encryptSecret,
  getSettings,
  hmacSha256Hex,
  parseCookies,
  randomToken,
  sha256Hex,
  timingSafeEqual,
  SESSION_COOKIE,
} from "./core";

export const SECURITY_SETTING_KEYS = [
  "turnstile_enabled",
  "turnstile_site_key",
  "turnstile_secret",
  "reconciliation_stale_hours",
];

// ---------- audit + error log ----------

export async function audit(
  env: Env,
  actor: string,
  action: string,
  detail = "",
): Promise<void> {
  try {
    await env.DB.prepare(
      "INSERT INTO audit_log (id, actor, action, detail) VALUES (?, ?, ?, ?)",
    )
      .bind(crypto.randomUUID(), actor || "system", action, detail.slice(0, 500))
      .run();
  } catch {
    // Auditing must never break the request it describes.
  }
}

export async function logError(
  env: Env,
  err: unknown,
  path: string,
  method: string,
  status = 500,
  requestId = "",
): Promise<void> {
  const message = err instanceof Error ? err.message : String(err);
  console.log(
    JSON.stringify({
      level: "error",
      event: "error",
      request_id: requestId || undefined,
      method,
      path,
      status,
      message: message.slice(0, 300),
    }),
  );
  try {
    const stack = err instanceof Error ? (err.stack ?? "") : "";
    await env.DB.prepare(
      "INSERT INTO error_log (id, message, stack, path, method, status, request_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(
        crypto.randomUUID(),
        message.slice(0, 1000),
        stack.slice(0, 4000),
        path.slice(0, 300),
        method,
        status,
        requestId,
      )
      .run();
  } catch {
    // Database may itself be the problem; nothing else to do.
  }
}

// ---------- client identity + rate limiting ----------

export function clientIp(headers: Headers): string {
  // cf-connecting-ip is set (and overwritten) by Cloudflare's edge, so a
  // client cannot spoof it in production. Locally it is absent.
  return headers.get("cf-connecting-ip") ?? "local";
}

export async function ipHash(headers: Headers): Promise<string> {
  return sha256Hex(clientIp(headers));
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  retryAfterSeconds: number;
}

// Fixed-window counter in D1, keyed by bucket + hashed IP + window.
// Deterministic and shared across isolates, unlike in-memory counters.
export async function rateLimit(
  env: Env,
  bucket: string,
  hashedIp: string,
  limit: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  const nowSec = Math.floor(Date.now() / 1000);
  const windowStart = Math.floor(nowSec / windowSeconds) * windowSeconds;
  const key = `${bucket}:${hashedIp}:${windowStart}`;
  try {
    const row = await env.DB.prepare(
      `INSERT INTO rate_limits (key, bucket, count, window_start)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET count = count + 1, updated_at = datetime('now')
       RETURNING count`,
    )
      .bind(key, bucket, windowStart)
      .first<{ count: number }>();
    const count = row?.count ?? 1;
    return {
      allowed: count <= limit,
      count,
      limit,
      retryAfterSeconds: Math.max(1, windowStart + windowSeconds - nowSec),
    };
  } catch {
    // Fail open on limiter storage errors: a broken counter table must
    // not take checkout down. Login still has its own attempt ledger.
    return { allowed: true, count: 0, limit, retryAfterSeconds: 0 };
  }
}

// Sensible per-IP limits. Generous enough for shared NATs, tight enough
// to blunt credential stuffing, card testing and beacon flooding.
export const RATE_LIMITS = {
  setup: { limit: 10, windowSeconds: 3600 },
  login: { limit: 30, windowSeconds: 900 },
  checkoutCreate: { limit: 20, windowSeconds: 600 },
  checkoutQuote: { limit: 120, windowSeconds: 600 },
  // Failed discount-code attempts only (counted on rejection), so
  // guessing codes throttles fast without punishing normal quotes.
  couponAttempt: { limit: 10, windowSeconds: 600 },
  events: { limit: 120, windowSeconds: 60 },
  download: { limit: 60, windowSeconds: 3600 },
  unsubscribe: { limit: 20, windowSeconds: 3600 },
  funnel: { limit: 60, windowSeconds: 600 },
  recover: { limit: 30, windowSeconds: 3600 },
  licenseApi: { limit: 60, windowSeconds: 600 },
  leadMagnet: { limit: 30, windowSeconds: 3600 },
} as const;

// ---------- CSRF ----------

export async function csrfTokenForSession(
  env: Env,
  cookieHeader: string | undefined,
): Promise<string | null> {
  const token = parseCookies(cookieHeader)[SESSION_COOKIE];
  if (!token) return null;
  return hmacSha256Hex(env.MASTER_ENCRYPTION_KEY, `csrf:${token}`);
}

export async function verifyCsrf(
  env: Env,
  cookieHeader: string | undefined,
  provided: string,
): Promise<boolean> {
  const expected = await csrfTokenForSession(env, cookieHeader);
  if (!expected || !provided) return false;
  return timingSafeEqual(expected, provided);
}

// Defence in depth alongside the token: when a browser sends Origin or
// Referer on a state-changing request, it must be same-origin. Absent
// headers (some privacy setups, non-browser clients) are not a failure
// on their own — the token is the primary control.
export function sameOrigin(headers: Headers, requestUrl: string): boolean {
  const origin = new URL(requestUrl).origin;
  const sentOrigin = headers.get("origin");
  if (sentOrigin && sentOrigin !== origin) return false;
  const referer = headers.get("referer");
  if (referer) {
    try {
      if (new URL(referer).origin !== origin) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export const LOGIN_CSRF_COOKIE = "shelfstack_login_csrf";

export function loginCsrfCookie(token: string, secure: boolean): string {
  return `${LOGIN_CSRF_COOKIE}=${token}; Path=/admin/login; HttpOnly; SameSite=Lax; Max-Age=3600${secure ? "; Secure" : ""}`;
}

// ---------- CSP + security headers ----------

export function cspNonce(): string {
  return randomToken(16);
}

// Strict CSP with per-request nonces for our own inline scripts — no
// 'unsafe-inline' for scripts. Gateway/Meta/Turnstile origins are
// allow-listed explicitly so Razorpay checkout.js, the PayPal redirect
// flow, the Meta Pixel and Turnstile keep working. Milestone E adds
// per-integration allowlists (only for configured GA4/GTM/TikTok/
// Pinterest/Snapchat/X/custom-pixel-image domains, computed in
// lib/integrations.ts) and the documented custom-code exception:
// owner-enabled custom code relaxes script/img/connect to https:
// (never *), only while enabled, warned + audit-logged in admin.
// Known exception (documented in SECURITY.md): style-src-attr keeps
// 'unsafe-inline' because templates use inline style="" attributes;
// style elements themselves are nonce-bound.
export interface CspExtrasInput {
  script?: string[];
  img?: string[];
  connect?: string[];
  frame?: string[];
  // Owner custom code exception path: only true while the owner has
  // explicitly enabled custom code / script custom pixels in
  // Admin -> Integrations (warning + audit log there). Relaxes
  // script/img/connect to https: — never *, never silently.
  customCode?: boolean;
}

export type CspSurface = "storefront" | "sensitive" | "admin";

export function cspSurfaceForPath(path: string): CspSurface {
  if (path.startsWith("/admin") || path === "/setup") return "admin";
  if (
    /^\/(checkout|thank-you|funnel|download|free\/download|free\/confirm|test-checkout|recover|reorder)(\/|$)/.test(
      path,
    )
  ) {
    return "sensitive";
  }
  return "storefront";
}

export function contentSecurityPolicy(
  nonce: string,
  https: boolean,
  extras: CspExtrasInput = {},
  surface: CspSurface = "storefront",
): string {
  const join = (base: string, more: string[] = []) =>
    [base, ...more].filter(Boolean).join(" ");
  // Integration extras (GTM/pixels/custom code) never apply on
  // sensitive or admin surfaces, whatever the caller computed.
  const effectiveExtras = surface === "storefront" ? extras : {};
  const custom = effectiveExtras.customCode ? "https:" : "";
  const gatewayScripts =
    surface === "admin"
      ? "https://challenges.cloudflare.com"
      : surface === "sensitive"
        ? "https://checkout.razorpay.com https://www.paypal.com https://www.sandbox.paypal.com https://sdk.cashfree.com https://challenges.cloudflare.com"
        : "https://checkout.razorpay.com https://www.paypal.com https://www.sandbox.paypal.com https://sdk.cashfree.com https://connect.facebook.net https://challenges.cloudflare.com";
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' ${gatewayScripts} ${join("", effectiveExtras.script)} ${custom}`.trim(),
    `style-src 'self' 'nonce-${nonce}'`,
    "style-src-attr 'unsafe-inline'",
    surface === "admin"
      ? "img-src 'self' data: blob:"
      : surface === "sensitive"
        ? "img-src 'self' data: blob: https://www.paypalobjects.com https://checkout.razorpay.com https://api.razorpay.com https://sdk.cashfree.com"
        : `img-src 'self' data: blob: https://www.facebook.com https://www.paypalobjects.com https://checkout.razorpay.com https://api.razorpay.com ${join("", effectiveExtras.img)} ${custom}`.trim(),
    "font-src 'self' data:",
    surface === "admin"
      ? "connect-src 'self' https://challenges.cloudflare.com"
      : surface === "sensitive"
        ? "connect-src 'self' https://api.razorpay.com https://checkout.razorpay.com https://lumberjack.razorpay.com https://www.paypal.com https://www.sandbox.paypal.com https://sdk.cashfree.com https://api.cashfree.com https://sandbox.cashfree.com https://payments.cashfree.com https://challenges.cloudflare.com"
        : `connect-src 'self' https://api.razorpay.com https://checkout.razorpay.com https://lumberjack.razorpay.com https://www.paypal.com https://www.sandbox.paypal.com https://www.facebook.com https://connect.facebook.net https://challenges.cloudflare.com ${join("", effectiveExtras.connect)} ${custom}`.trim(),
    surface === "admin"
      ? "frame-src 'self' https://challenges.cloudflare.com"
      : surface === "sensitive"
        ? "frame-src https://api.razorpay.com https://checkout.razorpay.com https://www.paypal.com https://www.sandbox.paypal.com https://sdk.cashfree.com https://payments.cashfree.com https://challenges.cloudflare.com"
        : `frame-src https://api.razorpay.com https://checkout.razorpay.com https://www.paypal.com https://www.sandbox.paypal.com https://challenges.cloudflare.com https://www.facebook.com ${join("", effectiveExtras.frame)}`.trim(),
    "form-action 'self' https://www.paypal.com https://www.sandbox.paypal.com https://api.razorpay.com https://checkout.razorpay.com https://checkout.stripe.com https://mercury.phonepe.com https://mercury-uat.phonepe.com https://payments.cashfree.com https://sdk.cashfree.com",
    // Storefront pages may be framed by the admin theme customizer preview
    // (same origin only); admin and sensitive pages stay unframeable.
    surface === "storefront" ? "frame-ancestors 'self'" : "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
    "media-src 'self'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
  ];
  if (https) directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}

export function securityHeaders(
  nonce: string,
  requestUrl: string,
  extras: CspExtrasInput = {},
): Record<string, string> {
  const https = requestUrl.startsWith("https://");
  const path = new URL(requestUrl).pathname;
  const headers: Record<string, string> = {
    "Content-Security-Policy": contentSecurityPolicy(
      nonce,
      https,
      extras,
      cspSurfaceForPath(path),
    ),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options":
      cspSurfaceForPath(path) === "storefront" ? "SAMEORIGIN" : "DENY",
    "Referrer-Policy": path.startsWith("/admin")
      ? "same-origin"
      : "strict-origin-when-cross-origin",
    "Permissions-Policy":
      "camera=(), microphone=(), geolocation=(), usb=(), payment=(self)",
    "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
    "Cross-Origin-Resource-Policy": "same-site",
  };
  if (https) {
    headers["Strict-Transport-Security"] =
      "max-age=31536000; includeSubDomains";
  }
  return headers;
}

// ---------- Cloudflare Turnstile (optional, off by default) ----------

export interface TurnstileConfig {
  enabled: boolean;
  siteKey: string;
  hasSecret: boolean;
}

export async function turnstileConfig(env: Env): Promise<TurnstileConfig> {
  const s = await getSettings(env, [
    "turnstile_enabled",
    "turnstile_site_key",
    "turnstile_secret",
  ]);
  return {
    enabled: s.turnstile_enabled === "1",
    siteKey: s.turnstile_site_key ?? "",
    hasSecret: Boolean(s.turnstile_secret),
  };
}

// Config validation: enabling Turnstile without both keys is rejected
// at settings-save time, so the store can never lock itself out with a
// half-configured captcha.
export function validateTurnstileConfig(
  enabled: boolean,
  siteKey: string,
  hasSecret: boolean,
): string | null {
  if (!enabled) return null;
  if (!siteKey.trim()) {
    return "Turnstile is enabled but the site key is empty. Add the site key and secret, or turn Turnstile off.";
  }
  if (!hasSecret) {
    return "Turnstile is enabled but the secret key is empty. Add the site key and secret, or turn Turnstile off.";
  }
  return null;
}

export interface TurnstileResult {
  ok: boolean;
  detail: string;
}

// Server-side siteverify. Disabled = always ok (the default). When
// enabled, verification fails closed with a retryable message —
// including on network errors — rather than silently letting bots
// through because Cloudflare was unreachable.
export async function verifyTurnstile(
  env: Env,
  token: string,
  headers: Headers,
): Promise<TurnstileResult> {
  const cfg = await turnstileConfig(env);
  if (!cfg.enabled) return { ok: true, detail: "disabled" };
  const configError = validateTurnstileConfig(true, cfg.siteKey, cfg.hasSecret);
  if (configError) return { ok: false, detail: configError };
  if (!token) {
    return { ok: false, detail: "Please complete the captcha check and try again." };
  }
  const s = await getSettings(env, ["turnstile_secret"]);
  try {
    const form = new URLSearchParams({
      secret: s.turnstile_secret,
      response: token,
    });
    const ip = clientIp(headers);
    if (ip !== "local") form.set("remoteip", ip);
    const res = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      { method: "POST", body: form },
    );
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
    };
    return data.success
      ? { ok: true, detail: "verified" }
      : { ok: false, detail: "Captcha verification failed. Please try again." };
  } catch {
    return {
      ok: false,
      detail: "Captcha verification is temporarily unavailable. Please try again in a moment.",
    };
  }
}

export function turnstileWidgetHtml(cfg: TurnstileConfig): string {
  if (!cfg.enabled || !cfg.siteKey) return "";
  return `<div class="cf-turnstile" data-sitekey="${cfg.siteKey.replaceAll('"', "")}" style="margin-top:18px"></div>
  <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`;
}

// ---------- TOTP 2FA (RFC 6238, SHA-1, 30s, 6 digits) ----------

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Uint8Array {
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.getRandomValues(new Uint8Array(20)));
}

export function otpauthUrl(secret: string, account: string, issuer: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

export async function totpCodeForCounter(
  secretBase32: string,
  counter: number,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    base32Decode(secretBase32) as BufferSource,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const msg = new ArrayBuffer(8);
  const view = new DataView(msg);
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const offset = sig[sig.length - 1] & 0x0f;
  const binary =
    ((sig[offset] & 0x7f) << 24) |
    (sig[offset + 1] << 16) |
    (sig[offset + 2] << 8) |
    sig[offset + 3];
  return String(binary % 1_000_000).padStart(6, "0");
}

// Verifies a code against the current 30s window ±1 step (clock drift).
// Returns the matched counter so callers can enforce anti-replay
// (a counter may only be used once), or -1 when invalid.
export async function verifyTotp(
  secretBase32: string,
  code: string,
  nowMs = Date.now(),
): Promise<number> {
  const clean = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(clean)) return -1;
  const counter = Math.floor(nowMs / 30_000);
  for (const candidate of [counter - 1, counter, counter + 1]) {
    if (candidate < 0) continue;
    const expected = await totpCodeForCounter(secretBase32, candidate);
    if (timingSafeEqual(expected, clean)) return candidate;
  }
  return -1;
}

export async function encryptTotpSecret(
  env: Env,
  secretBase32: string,
): Promise<string> {
  return encryptSecret(env.MASTER_ENCRYPTION_KEY, secretBase32);
}

export async function decryptTotpSecret(
  env: Env,
  stored: string,
): Promise<string> {
  return decryptSecret(env.MASTER_ENCRYPTION_KEY, stored);
}

// ---------- recovery codes (shown once, stored hashed, single-use) ----------

export function generateRecoveryCodes(count = 8): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const raw = randomToken(5).toUpperCase(); // 10 hex chars
    codes.push(`${raw.slice(0, 5)}-${raw.slice(5)}`);
  }
  return codes;
}

export function normaliseRecoveryCode(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export async function recoveryCodeHash(code: string): Promise<string> {
  return sha256Hex(`recovery:${normaliseRecoveryCode(code)}`);
}
