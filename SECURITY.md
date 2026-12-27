# Security policy

Please report vulnerabilities privately to the repository owner instead
of opening a public issue. Include reproduction steps and the affected
version (`APP_VERSION` in the admin footer / `/api/health`).

## Security invariants

- Admin is never publicly accessible; authentication is required from
  first setup. Passwords are PBKDF2-SHA256 hashed; sessions are random
  tokens stored hashed, in HttpOnly SameSite=Lax cookies.
- Payment, email and Turnstile credentials are encrypted at rest
  (AES-GCM with `MASTER_ENCRYPTION_KEY`) and only ever shown masked.
  They are never included in backups/exports or the audit log.
- Download links are signed, expiring and download-count limited.
- Webhooks are signature-verified and idempotent. Only verified
  webhook payloads can be replayed from Admin → Ops.

## Controls (v0.5.0)

- **CSRF**: every state-changing admin request requires a token bound
  to the session (HMAC-derived, injected into forms and fetch calls),
  plus an Origin/Referer same-origin check as defence in depth. Login
  uses a double-submit cookie. Public checkout keeps its own flow;
  webhooks rely on gateway signatures, not cookies.
- **CSP & headers**: per-request nonce CSP with no `unsafe-inline`
  for scripts; Razorpay, PayPal, Meta Pixel and Turnstile origins are
  allow-listed explicitly so checkout keeps working. Milestone E
  integrations add allowlist entries **only for domains of
  integrations the owner configured** (GA4/GTM, TikTok, Pinterest,
  Snapchat, X, custom-pixel image origins). Owner custom code and
  script-type custom pixels are the documented exception path:
  enabling them (explicit warning acknowledgement + audit log)
  relaxes `script-src`/`img-src`/`connect-src` to `https:` — never
  `*`, never silently, and only while enabled. Disabling restores
  the strict policy.
- **Rich text**: owner HTML (product descriptions, policies, custom
  pages, email template) is sanitised server-side against a strict
  tag/attribute allowlist on save and again on render; scripts,
  event handlers and `javascript:`/`data:` URLs cannot reach the
  storefront even if written straight into the database. Email
  variables are substituted with escaped values after sanitisation.
- **Integrations & consent**: GA4/GTM load with Consent Mode v2
  defaults denied and update on banner accept; every other
  analytics/marketing destination loads only after accept (or when
  the owner disabled the banner). Server-side purchase events
  (Meta CAPI, GA4 Measurement Protocol) are skipped for buyers who
  declined, logged per destination, and never sent in TEST MODE.
  GA4 API secret and Meta CAPI token are encrypted at rest, masked
  in admin, and excluded from backups.
  `frame-ancestors 'none'`, `object-src 'none'`, HSTS on HTTPS,
  `X-Content-Type-Options: nosniff`, Referrer-Policy,
  Permissions-Policy, COOP/CORP. One documented exception:
  `style-src-attr 'unsafe-inline'` remains because templates use
  inline `style=""` attributes; style *elements* are nonce-bound and
  scripts have no inline exception (inline event handlers were
  removed in favour of `data-confirm`).
- **Rate limiting**: D1 fixed-window counters keyed by hashed IP on
  setup, admin login (plus the per-email failure ledger), checkout
  creation/quote, `/api/events`, downloads and unsubscribe. Limits
  return `429` with `Retry-After`.
- **Turnstile (optional, off by default)**: Cloudflare Turnstile on
  checkout + admin login, verified server-side via siteverify.
  Enabling it without both keys is rejected at settings-save time.
  When enabled, verification fails closed with a retryable message,
  including on network errors. If you enable it and lose access,
  disable it by setting `turnstile_enabled` to `0` in the D1
  `settings` table.
- **Two-factor authentication**: TOTP (RFC 6238, SHA-1, 30s, 6
  digits) with verify-before-enable, anti-replay via last-used
  counter, and 8 single-use recovery codes shown once and stored
  hashed. The TOTP secret is stored encrypted. Disabling 2FA requires
  the password plus a valid code.
- **Sessions & audit**: Admin → Security lists active sessions
  (hashed IP, device, created/last-seen/expiry) with per-session and
  revoke-others actions. Setup, logins (incl. 2FA failures), settings
  changes (key names only), refunds, anonymisation, exports, imports,
  2FA events, session revokes and webhook replays are audit-logged.
- **Backup**: one-click JSON export (products, orders, customers,
  coupons, policies, non-secret settings) and CSV exports. Import
  restores products (by slug) and coupons (by code) idempotently;
  orders/customers are export-only. CSV cells are formula-injection
  guarded.
- **Reliability**: webhook log with replay, order reconciliation
  (stale pending orders, payment-amount mismatches), structured
  `error_log` with an Ops viewer, extended `/api/health` (DB/KV/R2/
  queue, migration level, email/payment/Turnstile configured flags —
  never secret values), checkout idempotency keys (duplicate returns
  the original order; key reuse for a different checkout is a 409),
  and timeouts on all outbound gateway/email/captcha calls.
- **Custom CSS/JS (owner code)**: custom CSS is sanitised on save and
  on render (`@import`, scriptable `url()`, `expression()`, `behavior`
  stripped) and never loads in the admin. Custom JS requires an
  explicit warning acknowledgement to enable or change, runs only
  after cookie-consent acceptance (or immediately if the owner
  disabled the banner), never runs in the admin, and every change is
  audit-logged. It is the store owner's own code in their buyers'
  browsers — treat pasted snippets like production code.
- **Edge caching**: only home/PDP/policy/sitemap/robots GETs are
  shared-cached, and only when the HTML is identical for every
  visitor (consent choice, evergreen countdown start and recently
  viewed live in browser storage). A/B-variant and admin-preview
  pages bypass the cache; checkout/admin/download/thank-you/funnel
  are `private, no-store`. Any product/settings/theme/policy/
  testimonial/countdown/coupon change bumps the cache version,
  orphaning previously cached pages.
- **Dependencies**: the only runtime dependency is Hono. Run
  `npm audit` before deploying and keep the lockfile current;
  secret-scan any fork before pushing (`.dev.vars` is git-ignored and
  must never be committed).
