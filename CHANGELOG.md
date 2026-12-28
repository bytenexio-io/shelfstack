# Changelog

All notable changes to Shelfstack are documented here. The project is in
early public development; versions are pre-1.0 and may change without notice.

## 0.15.0 — Shopify-grade admin UI + Cashfree gateway

Migration `0014_cashfree.sql` adds `orders.customer_phone`
(Cashfree requires a 10-digit Indian mobile number per order).
Full pattern checklist: `docs/UI-AUDIT-V4.md`.

- **Admin UI**: dark near-black sidebar with light text and a
  subtle active pill, white content canvas on neutral gray,
  black primary buttons, green only as a small success/status
  accent (the v0.14 indigo/purple is gone), 13.5px type, dense
  tables with status pills, search-and-filter bars, KPI row
  with delta + sparkline, settings left-nav with grouped cards,
  top search (Ctrl/Cmd+K), store-switcher-style header with
  avatar initial. Patterns only — no Shopify assets or branding.
- **Custom scrollbars everywhere**: thin rounded thumbs
  (webkit + `scrollbar-width`/`scrollbar-color`); the sidebar
  scrolls invisibly with a hairline thumb on hover. No default
  chunky grey scrollbar remains.
- **Cashfree Payment Gateway (INR)**: Settings section (App ID +
  encrypted/masked Secret key, sandbox/production toggle,
  step-up on credential changes), Cashfree.js v3 hosted checkout
  with phone capture, server-side return verification, signed
  webhooks (`x-webhook-signature` base64 HMAC over
  timestamp + raw body) through central amount-binding
  (mismatch = needs-attention, never delivers), refund API +
  dashboard-refund webhook sync, INR-only in geo pricing,
  discount gateway rules can target Cashfree, funnel add-ons
  use a prefilled second Cashfree checkout. Setup:
  `docs/SETTINGS.md`. Sandbox verification on a real Cashfree
  account is still required before live money.

## 0.14.0 — Admin IA + palette overhaul, storefront themes, technical audit fixes

No schema migration (theme choices are settings keys with safe
fallbacks; older databases upgrade by deploying). Full audit:
`docs/UI-AUDIT-V3.md`.

- **One page, one job**: shared tab bar across admin. Leads splits
  into Leads (list only) / Magnets / Sequences / Analytics /
  Forms & embed; Theme into Gallery / Customize / Custom code;
  product editor Details/Media/Pricing/Funnel/Advanced; order
  detail, analytics, inventory, testimonials, countdowns, geo,
  licenses, integrations, developer, security, backup and ops
  likewise. Coupons/Promotions renamed Discount codes / Automatic
  discounts with one cross-linked tab bar + simulator. Old POST
  endpoints unchanged; junk `?tab=` falls back safely.
- **Admin palette**: warm paper/ochre replaced with refined
  neutrals + indigo accent (`#4338CA`), white surfaces, slate
  borders/ink, dark `#0B1220`/`#111827`, system font, tabular
  numerals, 38px inputs, dense tables, mobile bottom nav +
  scrollable tabs. Storefront keeps owner colours.
- **Four storefront themes** (Classic/Minimal/Bold/Editorial,
  distinct layout + typography), five curated palettes each,
  one-click apply, and a customizer with live-preview iframe:
  hex-validated colours, font pairing, radius, button/header/
  card style, density, announcement. Home/PDP/checkout respect
  it; custom CSS survives theme switches.
- **Technical fixes**: strict money parser (invalid/negative/
  exponent input no longer becomes a price; decimal half-up);
  stock adjust rejects negative/below-reserved and is
  compare-and-swap; backup import restores allowlisted
  non-secret settings + product inventory fields; coupon
  percent/limit/expiry validation; LIKE wildcards escaped in
  admin search; invalid theme colours rejected; dark-mode
  theme-color fixed; partial theme saves cannot wipe other tabs;
  customizer preview framing (storefront same-origin only, admin
  stays unframeable) and two-tab-bar panel bug fixed after the
  screenshot pass. Smoke: 635/635.

## 0.13.1 — Hotfix: admin login 500 on Cloudflare Workers

- PBKDF2 iterations back to 100,000: Workers WebCrypto caps
  PBKDF2 deriveBits at 100k and throws above it; v0.12.0's
  600k broke login at rehash-on-login in production (local
  Node masked it). Compensating controls: login rate limit,
  step-up auth, optional TOTP. Stored hashes above the cap
  fail closed instead of 500. Smoke regression added.

## 0.13.0 — Discount engine v1 + light inventory v1 (Phase Next core)

Migration `0013_discount_inventory.sql`. Smoke suite extended
to 589 checks (589/589).

- **Promotions (Admin → Promotions)**: one model for automatic
  offers and discount codes. When/Then/Limits/Stacking builder with
  templates (percent code, spend tiers, payment offer), duplicate /
  archive, conflict and 100%-off warnings, and a simulator that runs
  the exact checkout pipeline and explains every applied and
  rejected rule. Conditions: products, bump exclusion, minimum
  eligible subtotal, currency, country/group, gateway, payment
  instrument, first paid order, new/returning, email domain.
  Actions: percent (basis points), fixed amount per currency, spend
  tiers, max-discount cap, minimum remaining payable. Schedule
  (UTC), priority, total + per-email limits.
- **Deterministic evaluation, server-side only**: geo/PPP price →
  automatic rules → manual code → gateway/payment rules last;
  priority/specificity/id ordering; `stackable` compounds on the
  remaining balance, `exclusive` blocks lower rules in its scope,
  `best_of` compares against the same starting balance. Integer
  minor units, round half-up once per rule, largest-remainder line
  allocation, never negative, zero-decimal currencies quantised.
  Applied rules snapshot into `order_discounts` (+ per-line
  allocation on `order_items`); `orders.discount_minor` /
  `coupon_code` remain summaries.
- **Coupons keep working**: existing coupons migrated in as
  exclusive manual-code promotions; the Coupons page, REST API,
  backup import, exit-intent and demo coupon mirror into the engine
  on every write. Evaluation reads promotions only, so precedence
  is unambiguous.
- **Atomic redemption reservation**: limited promotions are
  reserved at order creation (conditional counter updates, total +
  per-email, 30-minute expiry), released on failure/abandonment/
  expiry (cron + lazy sweep), redeemed on payment. Concurrent
  checkouts cannot oversell a limited offer. TEST orders release
  instead of consuming limits. Late payment after expiry re-claims
  or flags the order needs-attention.
- **Signed quote fingerprint**: quotes bind lines, gateway, code,
  currency, country and totals (HMAC, 15-minute expiry). Checkout
  verifies the submitted fingerprint and returns a review response
  with the new quote when prices moved — never a silent requote.
  Invalid codes get one generic error; failed code attempts are
  throttled separately.
- **Payment-method truth**: gateway-level offers (e.g. 5% via
  Razorpay) apply because the order is bound to that gateway.
  Instrument-level rules (UPI vs card inside one gateway) are saved
  with an admin warning but do not apply until gateway sessions can
  be restricted to the instrument — no discount a buyer could take
  and then pay another way.
- **Light inventory (Admin → Inventory, opt-in per product)**:
  SKU (unique, case-insensitive), GTIN/UPC/EAN (8/12/13/14 digits +
  check digit, unique), track stock, on hand / reserved, low-stock
  threshold, backorders, optional available-count display.
  `stock_reservations` + append-only `stock_movements` ledger;
  order items snapshot SKU/GTIN. Checkout reserves before the
  gateway session (30-minute TTL, atomic per item); failure
  releases and returns sold-out with no payment created. Payment
  commits (CAS), failure/cancel/expiry releases, late payment
  re-reserves or flags `paid_needs_attention`. Bumps and funnel
  offers reserve independently. Low stock: dashboard alert + one
  email per downward threshold crossing. Sold out disables PDP
  purchase with schema.org `OutOfStock`; SKU/GTIN in structured
  data. No locations, variants, purchase orders or POS.

## 0.12.0 — P0 hardening (payment binding, setup defence, step-up auth)

Security/correctness release. Migration `0012_p0_hardening.sql`.
Smoke suite extended to 558 checks.

- **Payment amount-binding**: every completion path (PayPal capture +
  webhook, Razorpay verify + webhook, Stripe return + webhook,
  PhonePe return + callback, funnel one-click charges) now verifies
  the gateway-proved paid amount, currency and order reference
  exactly match the pending order before completing. A mismatch
  (e.g. a cheap payment substituted for an expensive order) never
  completes or delivers; the order is flagged needs-attention with
  the reason in Admin → Ops. Razorpay verify now also fetches the
  payment server-side. The TEST gateway can only complete
  TEST-gateway orders, and real gateways cannot complete TEST orders.
- **Atomic completion**: pending → paid is a compare-and-swap; unique
  indexes on payment transaction + idempotency key mean one gateway
  transaction settles at most one order. Webhook deliveries are
  deduplicated by gateway event id. Double-complete is smoke-tested
  concurrently.
- **Setup takeover defence**: set a `SETUP_TOKEN` secret before first
  visit and setup requires it. Without a token, setup is only open
  for 30 minutes after first boot (recorded in KV + D1), rate-limited,
  with an on-page warning; after that it locks until `SETUP_TOKEN` is
  set. Exactly one admin can ever be created (unique index).
- **TEST gateway guard**: enabling TEST MODE while a live gateway is
  configured requires an explicit confirmation checkbox, with a
  warning that anyone could then check out free. TEST orders are
  segregated everywhere: dashboard/analytics/CSV revenue excludes
  them, customer lifetime totals ignore them, and the orders list
  filters/badges them (`?gateway=test`).
- **Sensitive pages**: custom code, GTM, preset/custom pixels and
  theme custom JS/CSS are stripped from checkout, thank-you, funnel,
  download-confirmation and admin pages, and CSP is tightened per
  surface (tracker origins and integration extras only on the
  storefront; checkout keeps only the gateway/Turnstile origins it
  needs).
- **Step-up auth**: sensitive admin actions (gateway/email secret or
  config changes, custom code, backup/data exports + import, API key
  create/revoke, webhook secrets, refunds, password/2FA changes)
  require the password to have been proved within 10 minutes;
  otherwise a re-entry page (or `x-stepup-password` header for API
  calls) gates the action.
- **Download hardening**: grant redemption is an atomic conditional
  update (concurrent downloads cannot exceed the cap), download
  grants are mint-capped per order (thank-you reload farming stops
  and flags the order), and signed thank-you links reject
  far-future expiries as well as expired ones.
- **Health endpoint**: public `GET /api/health` is now shallow
  (`{ok, version}` only, no D1 reads — safe for external uptime
  checks). Detailed health (migration level, configured summary)
  requires an admin session or a `HEALTH_TOKEN` secret via
  `x-health-token` / Bearer, at `/api/health?detail=1`.
- **Ops needs-attention**: Admin → Ops opens with a needs-attention
  panel — flagged orders with reasons, verified-but-unprocessed
  webhooks, failed/stuck email outbox, cron heartbeat with staleness
  warning. Queue/DLQ depth is not readable from inside the Worker;
  the panel says so and points at the Cloudflare dashboard, and
  poison queue messages are logged to the error log on their final
  attempt. Every response carries `X-Request-Id`; structured JSON
  request/error logs include it, and the error log shows it.
- **Cache**: steady-state home/PDP cache HITs do zero D1 reads (KV
  mirrors for cache version, setup state, demo flag, CSP extras and
  geo rules; PDP early-HIT fast path) and say so via
  `X-Shelfstack-D1: 0`. Personalised (geo/currency/preview) requests
  still bypass.
- **Password hashing**: PBKDF2-SHA256 raised to 600,000 iterations
  with a versioned hash format; legacy 100k hashes still log in and
  are rehashed transparently. Login/step-up only — expect a
  noticeable but one-off CPU cost there (Workers Paid recommended
  if login latency matters).
- **CI**: GitHub Actions workflow (secret scan, typecheck, docs
  check, migrations-from-scratch, full smoke against a local
  Worker). One lean job, no artifacts — see the minutes/storage
  caution in `docs/DEPLOYMENT.md`.
- Version is single-sourced from code + `package.json`; the
  `APP_VERSION` var in `wrangler.jsonc` is ignored so fork syncs
  never conflict on it.

Known limits: PayPal webhook verification calls PayPal's API, so a
signed fake PayPal webhook cannot be smoked locally (binding is
covered via the shared completion path + capture extraction; test
against PayPal sandbox before relying on it). DLQ depth needs the
Cloudflare dashboard. Dispute/chargeback handling and settlement
reconciliation are not in this release — see `docs/ROADMAP.md`.

## 0.11.0 — World-class UI/UX overhaul v2 ("independent shop counter")

- Design language in `docs/UI-AUDIT-V2.md` (24 expert lenses): warm
  paper/ink/deep-ochre tokens, shelf-amber highlights only, logo mark
  (three shelf planks + amber book) with favicon, lowercase wordmark,
  Georgia serif display on storefront/docs, 4pt spacing, one SVG icon
  system (no emoji anywhere in UI), motion tokens with hover gating
  and reduced-motion support, `emptyState` component.
- Admin: light 240px sidebar with collapsible Configure/System,
  pending-orders badge + setup-incomplete dot, 56px topbar with
  store identity, Live/Test pill, Cmd+K command palette (all 22 pages
  + actions, keyboard + aria), tri-state dark mode
  (system/light/dark cookie, server-rendered, no FOUC), mobile
  5-slot bottom nav + drawer sheet (scrim/inert/focus trap).
- Dashboard: fixed 4-KPI hero band (net revenue/orders/AOV/
  conversion) with 7/30/90-day period, previous-period deltas and
  sparklines; revenue chart with gridlines, y ticks, previous-period
  dashed line and tooltips; onboarding next-step with required/
  optional split; zero-state ghost preview; exception banners only;
  "kept 100%" platform-fee-avoided estimate from real paid orders.
- Product editor: two-column main + 320px rail (segmented status,
  type, `/p/` slug + copy, SEO preview, at-a-glance), pricing with
  currency prefix + discount hint, deliverables promoted,
  funnel/advanced in collapsed sections with status chips, sticky
  dirty save bar, header Preview/Save.
- Lists: server-GET search/filter + pagination counts for
  products/orders/customers, sticky thead, tabular numerics, status
  dot-pills, mobile card rows. Settings: left subnav covering every
  section (scroll-snap + scroll-spy on mobile), danger zone, secret
  saved-status outside the placeholder with show-typed toggle,
  dirty-only save bar, 44px check rows.
- Storefront: creator header (avatar/logo, serif name, bio),
  featured first product wide card, whole-card links with price
  pill and one discount signal; PDP mobile-first order, 380px
  sticky buy panel with spec rows, guarantee line above CTA,
  single countdown placement, sticky bar only after CTA scrolls
  out (mobile), closing CTA; checkout with minimal chrome,
  server-rendered totals + "Pay {total}", collapsible mobile
  summary + sticky pay bar, payment-method cards with consequence
  sublabels and dynamic CTA, collapsed coupon, email blur
  validation with typo suggestion, trust stack; thank-you
  download/copy-key/resend trio (signed-link buyer resend).
- All features/behaviour preserved: CSP nonce, owner theme colours,
  consent gating, terms-consent checkbox, AA contrast, server
  rendering. Smoke extended with palette/dark/bottom-nav/KPI/
  editor/table/checkout/PDP/budget/no-emoji assertions.

## 0.10.0 — UI/UX redesign: grouped admin, password UX, storefront polish

- Deep UI/UX audit in `docs/UI-AUDIT.md` (findings ranked by impact).
- Password UX everywhere: confirm-password on setup and change
  password (client + server mismatch validation), show/hide toggle,
  Caps Lock warning, strength meter + requirements checklist, correct
  autocomplete. New change-password flow in Admin → Security (revokes
  other sessions, audit-logged).
- Admin: grouped sidebar (Sell / Grow / Content / Configure / System)
  with SVG icons and collapsible mobile nav, breadcrumbs, purpose
  lines, design tokens, dark-mode-ready admin, toasts, unsaved-changes
  warning, submit loading states.
- Dashboard: onboarding checklist with progress, revenue chart, funnel,
  top products, store-health panel, quick actions.
- Settings: sub-navigation tabs and per-gateway status badges.
- Storefront: balanced PDP grid with sticky buy box (all templates),
  home hero + product cards, checkout steps + summary card, clearer
  thank-you/downloads, branded 404s, SVG trust icons (no emoji).
- Update-notice default repo is now `shinchan1907/shelfstack` (the
  repository is public; name/licence are still placeholders to finalise).

## 0.9.0 — Increment I: docs site + demo store + REST API + outbound webhooks

- Docs site (`site/`): 14 static pages (overview, install/deploy
  button, setup, products/funnels incl. bump/upsell/geo/lead magnet,
  gateways PayPal/Stripe/Razorpay/PhonePe, email providers,
  integrations/pixels, policies/compliance, license keys, PDF
  watermark, API/webhooks with curl + payload examples, updates, FAQ,
  troubleshooting) in plain HTML/CSS/JS with shared CSS/nav, CSS
  mockups instead of screenshots, and the repository name clearly
  marked as the `OWNER/REPO` placeholder until public launch.
  `scripts/check-docs.mjs` (`npm run check-docs`, also run inside the
  smoke suite) verifies every internal link/anchor/asset resolves;
  README + `docs/DEPLOYMENT.md` document GitHub Pages and Cloudflare
  Pages publishing for `site/`.
- Demo store (Admin → Demo store): one-click seed of a sample store —
  main product with order bump + post-purchase upsell, lead magnet
  with sequence step, license product, geo rule (IN group),
  testimonials clearly labelled as sample text, fixed countdown with
  sale price, `DEMO10` coupon, generated SVG covers and sample files
  in R2 — turning test mode on (previous value remembered) and
  showing a DEMO banner on storefront + admin while active.
  Idempotent seed; one-click removal behind a typed `REMOVE DEMO`
  confirmation deletes exactly the registry-tracked (`demo_items`)
  seeded rows/files, restores test mode, and archives instead of
  deleting any demo product with order/license history so records
  stay intact. Owner data is never in the registry and never touched;
  slug/coupon collisions with owner data are reported and skipped.
- REST API v1 (`/api/v1/*`, Admin → API keys): Bearer keys
  (`ss_live_…`) shown once, SHA-256 hashed at rest with display
  prefix, read/write scopes, optional expiry, last-used tracking and
  immediate revocation. Endpoints: list/get/create products,
  list/get orders, list customers, list/create coupons, plus an
  endpoint index. Limit/offset pagination with total, JSON error
  shape (`{error:{code,message}}`, 400/401/403/404/409/429), 120
  requests/minute per key, secret-free response subsets (no gateway
  payment IDs, saved-instrument IDs or file keys). API keys are
  excluded from backups.
- Outbound webhooks (Admin → Webhooks): subscriptions CRUD with
  https-only URLs (http://localhost allowed only in test mode, and
  re-validated at delivery time), event multi-select, signing secret
  shown once and AES-GCM encrypted at rest, enable/disable, rotation
  and delete. Events `order.created`, `order.paid`, `order.refunded`,
  `lead.created`, `lead.confirmed`, `license.activated` and
  `checkout.abandoned` emit from the real event points (checkout +
  funnel child orders, order completion, refund bookkeeping incl.
  mark-only, lead signup/confirm, license activation, cron
  abandonment marking + recovery), deduplicated per event + entity
  (per refund / per activation where repeats are legitimate).
  Delivery via the existing queue with `X-Shelfstack-Event/Delivery/
  Timestamp/Signature` headers (HMAC-SHA256 of
  `<timestamp>.<raw body>`), exponential-backoff retries up to 5
  attempts, cron sweep for lost/stuck deliveries, delivery log
  (status, HTTP code, attempts, error) with replay (same event id)
  and test ping. Payloads never contain secrets, gateway payment
  IDs, download tokens or license keys.
- Migration `0011_increment_i.sql` (`demo_items`, `api_keys`,
  `webhook_subscriptions`, `webhook_events`, `webhook_deliveries`,
  demo settings). Nothing is seeded by the migration. Backup note
  updated: API keys and webhook signing secrets are excluded.
- Smoke suite extended from 420 to 479 checks (docs link check; API
  401/403/pagination/create product+coupon/conflicts/revoke;
  webhook subscription URL rules, test ping to a local capture
  server with signature recomputed and verified, order.created/paid
  delivery, dedupe on repeat completion, replay reusing the event
  id, retrying row on a failing endpoint; demo seed idempotent,
  banner + products + magnet + cover + coupon quote, typed-confirm
  removal leaving a pre-existing real product untouched, test-mode
  restore; backup excludes keys/secrets).

## 0.8.0 — Increment H: PDF watermark + update notice

- PDF watermarking, per-product opt-in (product form toggle; bundles
  stamp when the bundle or the file's own product has it on; non-PDF
  files unaffected). On a paid order, one job per order item + PDF
  file is queued on the existing queue (new `watermark` message type;
  cron sweep re-queues lost/stuck jobs) and the buyer-stamped copy is
  cached in R2 under `watermarked/...`. Downloads serve the stamped
  copy when one exists and the untouched original otherwise —
  pending, unsupported and failed jobs never block the buyer, and the
  thank-you page + delivery email say when a personalised copy is
  ready or still preparing. Original/stamped SHA-256, page count,
  stamp text and failure reason are recorded per job; the order page
  shows status with a regenerate button (old stamped copy keeps
  serving until the new one is ready).
- Built-in minimal PDF stamper (no new dependency): appends an
  incremental update — Helvetica font, transparency states, one stamp
  content stream per page, rewritten page dictionaries with merged
  resources — so the original file is a byte-for-byte prefix of the
  stamped copy. Supports unencrypted PDFs with classic xref tables
  or xref streams, including FlateDecode object streams (modern
  pdfTeX/qpdf/Adobe output; verified against a real pdfTeX file).
  Encrypted PDFs, non-Flate object streams, corrupt files and PDFs
  over the size/page guards are detected and fall back to the
  original with an admin-visible reason. Settings: stamp text
  template (`{{email}}`, `{{order_number}}`, `{{order_id}}`,
  `{{store_name}}`, `{{product_title}}`, `{{date}}`), position
  (diagonal/footer/both), opacity, font size, size + page guards.
  CPU honesty in admin/docs: free-plan ~10ms CPU only suits small
  PDFs; Workers Paid recommended beyond a few MB / a few dozen
  pages. Rotated pages stamp in unrotated page space; stamp text is
  WinAnsi. A deterrent, not DRM.
- Update notice: Settings → Updates configures the GitHub repo
  (default `shelfstack/shelfstack` placeholder), checks releases API
  then tags fallback, KV-cached to at most one automatic check per
  day (cron + admin visits; force-check button), semver compare
  against the running version, dismissible admin banner with
  release/changelog link and Sync fork instructions, current version
  in the admin footer, Settings and `/api/health`. No auto-update.
  Private repo / no releases / network failure shows "could not
  check" in Settings only, never a banner.
- Migration `0010_increment_h.sql` (`products.pdf_watermark_enabled`,
  `watermark_jobs`). Backup export/import round-trips the toggle.
  Nothing is seeded.
- Smoke suite extended from 390 to 420 checks (hand-crafted
  multi-page PDF fixture bought via TEST gateway, queue processing,
  stamped download with original prefix + hashes + page count,
  non-PDF unaffected, xref-stream-without-pages/corrupt/encrypted
  fallback to the exact original, xref-stream + object-stream PDF
  stamping ready, size guard, template/position regenerate, backup
  round-trip; injected release/tag payloads and semver compare in
  test mode, banner + dismiss, error state, invalid repo, injection
  rejected outside test mode, version surfaces).

## 0.7.0 — Increment G: Lead magnet funnel

- Lead magnet product type (product form: headline, button text,
  stop-on-purchase rule any/related/never, related product; free
  file = deliverable files). Magnets are hidden from the storefront
  grid, `/p/<slug>` and checkout redirect to the landing page, and
  quote/checkout creation reject them.
- Hosted landing page `/free/<slug>` (store theme, classic/minimal/
  bold templates, benefits, consent-gated view tracking) plus a
  copy-paste embeddable form snippet in Admin → Leads posting to the
  CORS-open subscribe endpoint (UTM/ref captured from the host page).
- Capture: honeypot (fake success, nothing stored), per-IP rate
  limit, optional Turnstile. Double opt-in with SHA-256-hashed
  48-hour confirm tokens (scanner-safe confirm page, resend rotates
  the token); duplicate signups are idempotent per magnet + email;
  unsubscribed leads must confirm again before marketing resumes.
- Instant delivery after confirmation: signed download grants
  (72 hours, 5 downloads, hashed tokens) shown on the confirm page
  and emailed. Leads table records email, magnet, source/ref/UTM,
  status (pending/confirmed/unsubscribed/converted) and timestamps;
  Admin → Leads lists/filters/searches them, exports CSV
  (formula-injection guarded, auth-required) and deletes leads.
- Automated sequence per magnet: configurable steps (delay days,
  editable subject/body, template variables), sent by cron or the
  admin runner through the marketing provider route — signed
  unsubscribe link and suppression list always applied, links
  click-tracked via signed redirects. Each step sends at most once
  per lead. Unsubscribe stops everything; purchase stops per the
  magnet rule. Lead-to-customer conversion is stamped on the first
  paid order from the lead email.
- Analytics per magnet: landing views (consented only), opt-in rate,
  confirm rate, sequence sent/clicks, conversions. Server events
  respect the lead's cookie consent; an explicit decline strips
  campaign attribution from the lead record.
- Backup export/import round-trips magnet settings and sequence
  steps (leads are personal data: CSV export only). Customer data
  export includes lead signups; anonymisation scrubs them.
- Migration `0009_increment_g.sql`. Nothing is seeded.
- Smoke suite extended from 356 to 390 checks (landing/honeypot/CORS,
  double opt-in expiry/resend/single-use, duplicate signup, signed
  free download, sequence scheduling/no-double-send, click tracking,
  unsubscribe + any/related purchase stop rules, conversion, CSV
  auth/filter/delete, analytics, backup round-trip).

## 0.6.0 — Increment F: Geo/PPP pricing + license keys

- Geo/PPP pricing (Admin → Geo pricing): per-product or store-wide
  rules by country group (IN / US / EU-27 / REST = known country
  outside IN/US/EU) with explicit price or percent discount, charm
  rounding (nearest .99/.95/whole/10/100), owner-maintained exchange
  rates (reverse pairs derived), and a manual currency switcher
  (cookie) on PDP/checkout that changes charge currency without
  granting another region's discount. Country from
  request.cf.country, then CF-IPCountry, else unknown (base price,
  never a PPP discount); ?country= override only in test mode.
  Resolution is server-side at PDP/quote/checkout on top of the
  A/B-variant/countdown effective price (explicit prices scale with
  sales); client-sent prices/currencies are never trusted. Razorpay/
  PhonePe INR-only enforced on the resolved currency with a clear
  checkout error; Stripe/PayPal/TEST multi-currency. Bump and funnel
  offer prices follow the same resolution in the order currency and
  are hidden when they cannot be priced in it. Orders/checkout
  sessions record buyer country/group/currency/source/rule; analytics
  adds revenue by country; geo-personalised home/PDP bypass the
  shared edge cache. Backup export/import round-trips rules + rates.
- License keys (Admin → Licenses): per-product flag with device seat
  limit (0 = unlimited), expiry days, key prefix and auto-generate
  toggle. Formatted checksummed keys ([PREFIX-]XXXXX-…-XXXXC),
  generated pools (shown once) or imported lists (deduped, foreign
  formats validate by hash). One key per unit assigned idempotently
  on paid orders (bundles license included products; expired pool
  keys never assigned; pending slots fill when keys are added),
  delivered in email ({{license_keys}}) + thank-you. Storage: SHA-256
  hash for lookup + AES-GCM-encrypted full key for delivery, last-4
  in lists, audit-logged reveal; keys excluded from backups/exports.
  Public validate/activate/deactivate API (CORS-open, rate-limited,
  hashed device fingerprints, seat-limit 409). Admin search/revoke/
  reissue (new key emailed)/free-seats/set-expiry; full refund
  revokes keys + activations, partial refund leaves them live.
- Migration `0008_increment_f.sql`. Defaults: geo pricing and the
  switcher on but inert (no rules/rates seeded), licenses off per
  product, no keys seeded.
- Smoke suite extended from 307 to 356 checks (geo explicit/percent/
  charm math, groups, unknown fallback, switcher without PPP
  leakage, gateway INR constraint, bump + funnel geo prices, revenue
  by country, license pool/import/assignment uniqueness, seats,
  checksum, revoke/reissue/expiry, pending fill, refund revocation,
  backup round-trip).

## 0.5.0 — Milestone E: WYSIWYG editor, image optimization, integrations, analytics

- Rich-text editor (lightweight, no framework): product descriptions,
  policy pages, custom pages and the delivery-email template get a
  contenteditable toolbar (bold/italic/underline, H2/H3, lists,
  links, image insert from uploaded media, blockquote, undo/redo),
  HTML-source toggle, paste cleanup (styles/classes/Word junk) and
  a textarea fallback without JavaScript. Server-side sanitisation
  is a strict allowlist on save and render (no scripts, event
  handlers, `javascript:` URLs or style/class attributes except
  `text-align`); existing plain-text descriptions/policies keep
  rendering as before. Rich email templates send HTML + plain text,
  variables escaped after sanitisation.
- Custom pages (Admin → Pages): draft/published, footer links,
  sitemap inclusion, per-page SEO meta, rich-text body.
- Image optimization: admin uploads compress/resize in-browser
  (canvas, max 1600px, WebP where supported, original fallback) and
  generate 400/800/1200w variants stored in R2 with the gallery row.
  Product gallery: multiple images, reorder, per-image alt text,
  delete; keyboard-accessible PDP gallery with thumbnails;
  srcset/sizes on PDP and home, width/height CLS-safe markup, lazy
  below the fold, `fetchpriority` hero, 1200w OG variant. Optional
  Cloudflare Image Resizing (`/cdn-cgi/image/`) with automatic
  fallback to R2 URLs. Legacy single-image products keep working.
- Integrations (Admin → Integrations): GA4 Measurement ID with
  Consent Mode v2 (denied defaults, update on accept) and
  view_item/begin_checkout/add_payment_info/purchase events
  (items/value/currency), optional encrypted Measurement Protocol
  API secret for server purchases; Search Console + Bing
  verification metas with sitemap-submission guidance; Meta Pixel
  expanded (ViewContent/InitiateCheckout/AddPaymentInfo/Purchase,
  CAPI dedup, test event code, consent-gated advanced matching);
  GTM container with dataLayer ecommerce; preset TikTok/Pinterest/
  Snapchat/X pixels with mapped standard events; custom code
  head/body-start/footer (warning acknowledgement, audit log,
  consent categories, inert until accept) and custom pixels
  (image/script, per-event, consent category). Health panel shows
  configured state and the last server purchase event per
  destination. CSP allow-lists only configured integration domains;
  owner custom code is the documented `https:` exception while
  enabled — never `*`, never silent. Server events are
  consent-gated and logged (not sent) in TEST MODE.
- Analytics upgrade: date-range picker (presets + custom),
  conversion funnel with drop-off %, revenue-by-day inline SVG
  chart, traffic source/UTM table, device split (UA parsed at
  ingestion), top pages, CSV export, daily rollup table via cron,
  bounded queries. Consented visitors only, as before.
- Backup export/import round-trips custom pages and custom pixels
  (deduped), includes product image metadata; GA4/Meta secrets stay
  excluded. Storefront event calls from body scripts are now queued
  via head stubs and drained by the consent/integrations runtimes
  (previously `__shelfstackTrack`/`__shelfstackPixel` calls in page
  bodies ran before those functions were defined).
- Migration `0007_milestone_e.sql`. Defaults: every integration
  empty/off, custom code off, no custom pages or pixels.
- Smoke suite extended from 250 to 307 checks (editor
  markup, sanitisation injection tests, plain-text back-compat,
  custom pages, gallery variants/srcset/reorder/alt/delete, CF
  resizing fallback, GA4/GTM/preset/verification markup + CSP,
  custom code ack/inert/exception, custom pixels, health log,
  analytics range/funnel/chart/UTM/device/pages/CSV, backup).

## 0.4.0 — Milestone D: customization, speed, conversion, testimonials, countdown

- Theme editor (Admin → Theme): logo upload to R2, primary/accent/
  background/text colours applied via CSS variables to storefront,
  checkout and policies, contrast-ratio warnings (WCAG AA), system
  font stacks (no external font dependency), announcement bar
  text/link/toggle, store tagline, footer text. Admin stays unthemed
  so a bad stylesheet cannot lock the owner out. Custom CSS is
  sanitised on save and render (@import, scriptable url(),
  expression(), behavior stripped) and audit-logged; custom JS sits
  behind an explicit warning acknowledgement, is consent-gated,
  never runs in admin, and is audit-logged.
- PDP templates: classic (existing), minimal and bold long-form,
  selectable per product with admin-only preview links (drafts
  previewable, noindex). All templates share data, sections,
  testimonials, countdown and theme. Per-product section toggles for
  benefits/FAQ/guarantee/testimonials.
- Testimonials manager (Admin → Testimonials): CRUD + reorder
  (sort order, move up/down), name/location/stars/text/date,
  product or store-wide association, photo/avatar upload,
  verified-buyer badge, show/hide, CSV import with validation,
  per-row error reporting and duplicate skipping. PDP + home display
  with average-rating summary; aggregateRating JSON-LD only when
  visible reviews exist AND the owner enables it. Compliance note in
  admin + docs; no reviews are seeded.
- Countdown timers (Admin → Countdowns): global and/or per product,
  fixed end datetime or evergreen per-visitor duration with
  never/daily/every-visit reset, announcement/PDP/sticky/checkout
  placements, headline/subtext/colours, hide/message/restart expiry
  (restart evergreen-only), optional sale-price tie-in that reverts
  server-side after a fixed timer ends (evergreen behaviour
  documented). Lightweight accessible timer JS, reserved space, no
  per-second screen-reader announcements. Compliance note in admin
  + docs; no countdown is seeded.
- Speed/cache: Cache API edge caching with stale-while-revalidate
  and ETag/304 for home/PDP/policy/sitemap/robots, version-bump
  invalidation on product/settings/theme/policy/testimonial/
  countdown/coupon change, KV catalog cache, immutable media
  caching, preconnect/dns-prefetch only for configured pixel/gateway
  domains, deferred gateway scripts, inline critical CSS, lazy
  images with width/height and hero fetchpriority. Checkout/admin/
  account/download/thank-you/funnel are never shared-cached;
  A/B-variant and preview pages bypass (cache-safety rules for
  consent, evergreen countdown, currency documented). PDP size and
  inline-JS budgets asserted in smoke.
- Conversion: sticky buy bar, trust/payment badges only for
  configured gateways, honest availability line only when written,
  exit-intent coupon modal (desktop mouseleave + mobile back/scroll
  heuristics, once per session, coupon must exist), recently-viewed
  cross-sell from localStorage, signed one-click reorder link in the
  delivery email ({{reorder_url}}), real paid-order social proof
  behind an owner threshold.
- SEO: per-product meta title/description, Open Graph/Twitter tags,
  canonical URLs, sitemap.xml with lastmod, editable robots.txt
  (Worker-served via assets run_worker_first), Product JSON-LD with
  the real effective price/availability.
- Backup export/import round-trips testimonials, countdowns, theme
  settings and product design fields (secrets still excluded).
- Migration `0006_milestone_d.sql`. Defaults: classic template, all
  sections on, announcement/exit-intent/social-proof/aggregate-
  rating/custom-JS off, no testimonials, no countdowns.
- Smoke suite extended from 180 to 250 checks (theme applies,
  templates x3 + preview gating, testimonial create→PDP+rating+
  JSON-LD gating, CSV import/dedupe, countdown fixed+evergreen+
  expiry+sale-price revert, cache headers/HIT/ETag 304 + bypass,
  exit-intent gating, sitemap/robots/OG/JSON-LD, budget assertions,
  custom CSS sanitisation, reorder link).

## 0.3.0 — Milestone C: funnel & gateways

- Post-purchase funnel engine: per-product upsell (price override +
  headline), downsell on decline, second upsell and thank-you
  cross-sell behind signed expiring links (default 72h, also emailed).
  One-click charge via Stripe saved card, PayPal Vault (opt-in) or the
  TEST gateway; Razorpay/PhonePe (and missing saved instruments) fall
  back to a prefilled second checkout. Funnel orders link to the
  parent order with their step, get their own delivery grants/email,
  and double-accept is idempotent. Analytics events
  `upsell/downsell/upsell2/cross_sell` shown/accepted/declined with
  take-rate stats in admin analytics.
- Stripe adapter: hosted Checkout Session with customer creation and
  `setup_future_usage=off_session` card saving (toggleable), saved
  customer/payment-method references for one-click, manual
  `Stripe-Signature` HMAC verification with timestamp tolerance,
  refund API, zero-decimal currency conversion at the boundary.
- PhonePe adapter (INR only): current Standard Checkout v2 OAuth flow
  (token, create payment, status confirmation, refund, webhook
  Authorization check + mandatory status verification) as primary,
  legacy PG v1 base64 + `X-VERIFY` salt flow as fallback for older
  merchants. Implemented from published docs; not yet live-tested
  against a real merchant account.
- Gateway refunds from the admin order page for PayPal, Razorpay,
  Stripe, PhonePe and TEST: full or partial, refund ledger, audit log,
  download grants revoked on full refund, mark-refunded-only retained
  for dashboard refunds. Stripe dashboard refunds sync via webhook.
- Bundles: product type with included products (multi-select), own
  price/files, PDP included-items list, delivery grants expand to
  included files; bundle-in-bundle prevented in admin and import.
- Abandoned-checkout recovery (off by default): cron finder for unpaid
  emailed sessions past a delay (default 1h), marketing-route emails
  with unsubscribe, max reminders + spacing settings, never for
  completed/anonymised/suppressed buyers, signed 7-day recovery links
  resuming checkout, recovered-order attribution + analytics.
- A/B testing per product: variant B headline and/or price, sticky
  50/50 cookie, variant carried on events and orders, per-variant
  views/checkouts/purchases/revenue in admin, promote-B / stop winner
  selection. The variant price is the real charged price.
- Backup/import round-trips funnel, bundle and A/B configuration by
  product slug; saved-card/vault tokens are scrubbed from exports and
  customer anonymisation. Health endpoint reports Stripe/PhonePe.
- Migration `0005_milestone_c.sql`. New defaults: Stripe, PhonePe,
  PayPal Vault and abandoned recovery off; Stripe save-card on when
  Stripe is enabled; funnel links 72h.
- Smoke suite extended to 180 checks (funnel flows, bundle delivery,
  partial/full refunds, abandoned finder/spacing/cap/attribution, A/B
  assignment/stats/promote, Stripe webhook valid/forged/stale, PhonePe
  checksum + callback, secret masking).

## 0.2.2 — Milestone B: security & data reliability

- CSRF protection on every state-changing admin form/API: token bound
  to the session (injected into forms + fetch calls), Origin/Referer
  same-origin check as defence in depth, double-submit cookie on
  login. Public checkout and signature-verified webhooks unchanged.
- Strict CSP with per-request nonces (no `unsafe-inline` for scripts;
  Razorpay/PayPal/Meta Pixel/Turnstile origins allow-listed) plus
  HSTS, nosniff, Referrer-Policy, Permissions-Policy,
  frame-ancestors and COOP/CORP. Documented exception:
  `style-src-attr 'unsafe-inline'` for inline style attributes.
- Rate limiting (D1 counters, hashed IPs) on setup, login, checkout
  creation/quote, `/api/events`, downloads and unsubscribe, with
  `429` + `Retry-After`.
- Optional Cloudflare Turnstile on checkout + admin login (off by
  default, secret encrypted, server-side siteverify, fail-closed;
  enabling without both keys is rejected).
- TOTP two-factor authentication for admin: setup with otpauth URL,
  verify-before-enable, anti-replay, 8 single-use hashed recovery
  codes, password+code to disable.
- Admin → Security: session list (hashed IP/device/created/last-seen)
  with revoke + revoke-others, and an audit-log viewer (setup,
  logins, settings changes, refunds, anonymisation, 2FA, exports,
  imports, replays).
- Admin → Backup: one-click JSON export (products, orders, customers,
  coupons, policies, settings — never secrets), orders/customers CSV,
  and idempotent products/coupons import by slug/code with counts.
- Admin → Ops: webhook log with replay of verified payloads
  (idempotent), order reconciliation (stale pending orders,
  payment-amount mismatches), structured error log viewer.
- Extended `/api/health` (migration level, email/payment/Turnstile
  configured flags), checkout idempotency keys (duplicate returns the
  same order; conflicting reuse is a 409), timeouts on outbound
  gateway/email/captcha calls, cron cleanup of rate-limit,
  idempotency and error-log rows.
- Migration `0004_milestone_b.sql`; existing installs upgrade in
  place, 2FA/Turnstile default off.

## 0.2.1 — Milestone A: policies & compliance

- Editable policy pages (Privacy, Terms, Refund, Digital Delivery,
  Cookie) in Admin → Policies, served at `/policies/:slug`, linked in the
  storefront footer and at checkout. Starter templates are clearly marked
  as templates to review — not legal advice. Saving bumps the version.
- Terms acceptance checkbox at checkout; checkout rejects orders without
  it. Acceptance timestamp, Terms version and content hash are recorded
  on the order.
- Cookie-consent banner (on by default, toggle in Settings): analytics
  events and the Meta Pixel only fire after Accept; attribution is not
  persisted before consent; server-side purchase CAPI and purchase
  analytics are skipped unless the buyer accepted; `/api/events` drops
  non-consented beacons server-side.
- GDPR/CCPA basics: per-customer JSON data export, customer
  anonymisation (orders retained scrubbed for accounting), signed
  marketing unsubscribe endpoint integrated with the suppression list,
  analytics-retention setting with cron purge and manual purge.
- Tax settings: prices include/exclude tax, flat rate % + label applied
  in checkout quote/order math (exact minor-unit rounding), business /
  invoice details (name, GSTIN/tax ID, address) on the order
  confirmation and in the delivery email. Docs state plainly that the
  seller owns tax compliance.
- Accessibility: semantic landmarks, skip link, labelled forms,
  fieldset/legend for payment methods, visible focus states,
  contrast-safe colours, product image alt-text field used in templates.
- Migration `0003_milestone_a.sql`; defaults seed idempotently so
  existing installs upgrade in place.

## 0.2.0 — Phase 1 MVP

- Products with R2 files/images, section-based PDP, order bump, coupons,
  server-recomputed checkout totals.
- PayPal (Orders API) + Razorpay adapters, signature-verified webhooks,
  idempotent order completion, guarded TEST gateway.
- Signed expiring download grants (72h, 5 downloads), thank-you page and
  delivery email.
- Configurable email: ZeptoMail API/SMTP, custom SMTP, Google Workspace
  SMTP; outbox with queue retries, suppression list, SPF/DKIM/DMARC
  checker, editable delivery template.
- First-party analytics with `?ref=`/UTM revenue attribution; Meta Pixel
  + Conversions API deduplicated by order ID.
- Admin: dashboard, products, orders, customers, coupons, analytics,
  settings with AES-GCM encrypted secrets.

## 0.1.0 — Phase 0 skeleton

- Single Hono Worker, D1/R2/KV/Queue bindings, migrations, setup wizard,
  health endpoint, Deploy-to-Cloudflare button scaffolding.
