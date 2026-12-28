# Shelfstack (working name)

Test It's an open-source, self-hosted digital product store with funnel selling and
proper analytics — a Payhip/Gumroad alternative you own, deployed free on
your own Cloudflare account. 0% platform fee. Your products, your payment
gateways, your customer data.

> **Status: early public development.** The repository is public and the
> deploy button works, but the name is a working title and features are
> still being hardened. Test with gateway sandbox/test keys before taking
> real payments.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/shinchan1907/shelfstack)

## Before you deploy

1. Create a free [Cloudflare](https://dash.cloudflare.com/sign-up) account
   and a [GitHub](https://github.com/signup) account.
2. **Enable R2** in your Cloudflare dashboard (R2 → Enable R2). The free
   tier includes 10 GB storage, but the subscription must be enabled first
   or deployment fails.
3. Click the deploy button, name your project, and set
   `MASTER_ENCRYPTION_KEY` to a random 32+ character secret
   (`openssl rand -base64 32`). Cloudflare clones this repo into your
   GitHub account, provisions the D1 database, R2 bucket, KV namespace and
   queue, runs migrations, and deploys.
4. Open your new `*.workers.dev` URL and complete the setup wizard:
   admin account, store name, currency. Then configure email and payment
   gateways inside the admin panel — no env vars, no redeploys.
5. Optional: attach your own domain in Cloudflare dashboard →
   Workers & Pages → your Worker → Settings → Domains & Routes.

Full guide: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)

## What it does

Phase 1 MVP + Milestone A policies & compliance + Milestone B security &
reliability + Milestone C funnel & gateways + Milestone D customization,
speed & conversion + Milestone E editor, images, integrations &
analytics + Increment F geo/PPP pricing & license keys +
Increment G lead magnet funnel + Increment H PDF watermark &
update notice + Increment I docs site, demo store, REST API &
outbound webhooks (v0.11.0):

- Shopify-calibre admin (Cmd+K palette, dark mode, KPI dashboard
  with period deltas, mobile bottom nav) and a creator-store
  storefront — see `docs/UI-AUDIT-V2.md` for the design language
- Digital products with signed, expiring download delivery (72h, 5 downloads)
- Premium section-based product page (benefits, FAQ, guarantee, sticky buy bar)
- Order bump at checkout, charged in the same payment
- Discount engine (Admin → Promotions): automatic offers and codes,
  spend tiers, payment-gateway offers, country/first-order conditions,
  exclusive/stackable/best-of stacking, atomic total + per-email
  limits, simulator with applied/rejected explanations, signed quotes.
  Legacy coupons keep working as exclusive code rules
- Light inventory (opt-in per product): SKU/GTIN, stock reservations
  at checkout, low-stock alerts, sold-out product pages; no POS
- Your own gateways: PayPal (Orders API, sandbox/live), Razorpay (UPI/cards),
  Stripe (hosted Checkout, saved card for one-click), PhonePe (INR, current
  OAuth checkout + legacy salt flow), Cashfree (INR, hosted checkout);
  signature-verified webhooks,
  idempotent order completion, gateway refunds (full/partial) from admin
- Post-purchase funnel per product: upsell → downsell on decline → second
  upsell → thank-you cross-sell, signed expiring links, one-click where the
  gateway supports it (Stripe saved card, PayPal Vault opt-in, TEST),
  prefilled second checkout otherwise, take-rate analytics
- Bundles: own price, delivery grants for included products' files plus
  bundle files, no bundle-in-bundle
- Abandoned-checkout recovery: opt-in cron reminders with unsubscribe,
  suppression/completed/anonymised exclusions, signed recovery links,
  recovered-order attribution
- A/B testing per product: sticky 50/50 variant B headline/price (the real
  charged price), per-variant views/checkouts/purchases/revenue, promote
  or stop from admin
- Configurable email: ZeptoMail API, ZeptoMail SMTP, custom SMTP,
  Google Workspace SMTP; outbox with queue retries, suppression list,
  SPF/DKIM/DMARC checker, editable delivery template
- First-party analytics with per-source and per-video revenue attribution
  (`?ref=` + UTM), Meta Pixel + Conversions API with deduplication
- Admin: dashboard, products, orders (resend delivery, gateway refunds),
  customers, coupons, analytics, settings with encrypted secrets
- Geo/PPP pricing (Admin → Geo pricing): per-product or store-wide
  regional rules by country group (IN / US / EU-27 / rest of world)
  with an explicit price or percent discount, charm rounding
  (.99/.95/whole/nearest 10/100), owner-maintained exchange rates and
  a manual currency switcher that changes charge currency without
  granting another region's discount. Prices resolve server-side from
  Cloudflare geo at PDP, quote and checkout; unknown country pays the
  base price; Razorpay/PhonePe/Cashfree stay INR-only; bump and funnel offers
  follow the same resolution in the order currency. Orders record
  buyer country/group/rule; analytics adds revenue by country
- License keys (Admin → Licenses): per-product delivery with device
  seat limits, expiry and key prefix; auto-generated pools (formatted,
  checksummed keys) or imported key lists; one key per unit assigned
  idempotently on paid orders (bundles license included products),
  delivered in the email and on the thank-you page; public
  validate/activate/deactivate API with hashed device fingerprints;
  admin search/revoke/reissue/reveal (audit-logged), pending-slot
  filling, full-refund revocation. Keys are stored encrypted with a
  hash for lookup — lists show last 4 only
- Lead magnets (Admin → Leads): free-download product type with a
  hosted landing page (`/free/<slug>`, theme-aware) and a copy-paste
  embeddable form for other sites; honeypot + rate limit + optional
  Turnstile, double opt-in (hashed, expiring confirm token, resend),
  instant signed download delivery after confirmation, automated
  sequence emails per magnet (configurable delay days, editable
  templates, click tracking, unsubscribe/suppression respected, stop
  on unsubscribe and on purchase — any/related/never), lead list with
  filters + CSV export, conversion tracking when a lead buys, and
  per-magnet analytics (views, opt-in/confirm rates, sequence
  sent/clicks, conversions) under cookie consent — organised as
  Leads / Magnets / Sequences / Analytics / Forms & embed tabs
- TEST gateway for local funnel testing (off by default, clearly labelled)
- Editable policy pages (privacy, terms, refunds, digital delivery, cookies)
  with starter templates you must review; footer + checkout links; terms
  acceptance recorded on each order with policy version and content hash
- Cookie-consent banner (on by default): analytics and the Meta Pixel —
  browser and server-side purchase — only run after the visitor accepts
- GDPR/CCPA basics: per-customer JSON data export, customer anonymisation
  (orders retained scrubbed for accounting), signed marketing unsubscribe
  with suppression, analytics retention setting with automatic purge
- Tax settings: prices include/exclude tax, single rate + label (GST/VAT/
  sales tax) applied in checkout math; business/invoice details on the
  order confirmation and delivery email. You remain merchant of record —
  see the tax note below
- Accessibility: semantic landmarks, skip link, labelled forms, visible
  focus states, contrast-safe colours, product image alt text
- Security: CSRF tokens on all admin actions, nonce CSP + security
  headers (gateway-friendly), rate limiting, optional Cloudflare
  Turnstile on checkout/login, TOTP two-factor authentication with
  recovery codes, session list/revoke, full audit log
- Backup & ops: one-click JSON export without secrets, orders/customers
  CSV, idempotent products/coupons import, webhook log with replay,
  order reconciliation, error log, extended health checks, checkout
  idempotency keys
- Themes (Admin → Theme): four storefront themes (Classic / Minimal /
  Bold / Editorial), each with five one-click palettes, plus a
  customizer with live preview — colours (hex-validated), heading/body
  font pairing (system stacks, no external font requests), radius,
  button/header/card style, density, logo, announcement bar,
  tagline/footer. Custom CSS/JS live in their own tab (sanitised /
  warning-gated, audit-logged; admin is never themed, so you cannot
  lock yourself out). Switching themes never touches products,
  content or custom CSS
- Admin IA: one page, one job — tabbed sections everywhere (Leads
  list/magnets/sequences/analytics/forms, product editor, order
  detail, analytics, discounts, integrations, security, ops…),
  neutral indigo-accent palette with dark mode, dense tables,
  mobile bottom nav + scrollable tabs
- Three PDP templates (classic / minimal / bold long-form) selectable
  per product with admin preview links, plus per-product section
  toggles (benefits / FAQ / guarantee / testimonials)
- Testimonials manager: CRUD + reorder, star ratings, verified-buyer
  badge, photo upload, product or store-wide, CSV import with
  validation and dedupe, average-rating summary, and aggregateRating
  structured data only from real reviews when you enable it. Nothing
  is seeded — see the compliance note in Admin → Testimonials
- Countdown timers: global and/or per product, fixed end time or
  evergreen per-visitor duration (never/daily/every-visit reset),
  announcement/PDP/sticky/checkout placements, expiry behaviour, and
  an optional sale price that reverts server-side when a fixed timer
  ends. No timer exists until you create one
- Speed: edge caching (Cache API + stale-while-revalidate; versioned immutable CSS asset)
  for home/PDP/policy/sitemap/robots with version-bump invalidation,
  KV catalog cache, immutable media caching, preconnect only for
  configured pixel/gateway domains, deferred gateway scripts, inline
  critical CSS, lazy images with dimensions. Checkout, admin, account
  and download pages are never shared-cached; A/B-variant and preview
  pages bypass the cache
- Conversion: sticky buy bar, trust badges for gateways you actually
  configured, honest availability line, exit-intent coupon modal
  (once per session, coupon must exist), recently-viewed cross-sell,
  signed one-click reorder link in the delivery email, and real
  paid-order social proof behind a threshold you set
- SEO: per-product meta title/description, Open Graph/Twitter tags,
  canonical URLs, sitemap.xml, editable robots.txt, Product JSON-LD
  with the real charged price
- WYSIWYG rich-text editor (no heavy framework) for product
  descriptions, policy pages, custom pages and the delivery-email
  template: toolbar, HTML-source toggle, paste cleanup, strict
  server-side HTML sanitisation, plain-text back-compat, textarea
  fallback without JavaScript
- Custom pages (Admin → Pages): draft/published, footer links,
  sitemap inclusion, per-page SEO meta
- Image optimisation: in-browser compression/resize (canvas, WebP
  where supported) with 400/800/1200w responsive variants in R2,
  product image gallery (multiple images, reorder, per-image alt,
  keyboard-accessible PDP gallery), srcset/sizes, CLS-safe
  dimensions, lazy loading, OG variant, optional Cloudflare Image
  Resizing with automatic fallback
- Integrations (Admin → Integrations): GA4 with Consent Mode v2 +
  ecommerce events + optional Measurement Protocol server purchases,
  Search Console/Bing verification, Meta Pixel + CAPI (test event
  code, advanced matching), GTM with dataLayer ecommerce, preset
  TikTok/Pinterest/Snapchat/X pixels, custom code blocks
  (head/body/footer, consent categories, warning + audit log) and
  custom pixels (image/script, per-event, consent category), plus a
  health panel with the last server purchase event per destination.
  CSP allow-lists only configured domains; owner custom code is the
  documented https: exception while enabled
- Analytics upgrade: date-range picker, conversion funnel with
  drop-off %, revenue-by-day SVG chart, traffic source/UTM table,
  device split, top pages, CSV export, daily rollup via cron —
  consented visitors only, as before

- PDF watermarking (per-product opt-in): buyers get a personalised
  copy of PDF deliverables stamped with their email + order number
  (diagonal and/or footer; template, opacity, position, size in
  Settings), generated in the background on the queue and cached in
  R2 per order. The original file is never modified, and downloads
  fall back to it while a stamp is preparing or when a PDF cannot be
  stamped (encrypted, corrupt, over the size/page guard) — buyers
  are never blocked. Per-order status and regenerate in admin.
  Honest limits: the built-in stamper handles unencrypted PDFs with
  classic xref tables or xref streams, including dictionaries
  compressed in FlateDecode object streams (modern pdfTeX/qpdf/Adobe
  output); encrypted PDFs cannot be stamped. It is a deterrent, not
  DRM. Stamping parses the whole PDF in the Worker, so the free
  plan's ~10ms CPU budget only suits small PDFs — Workers Paid is
  recommended beyond a few MB or a few dozen pages
- Update notice: admin checks the configured GitHub repo (Settings →
  Updates; default `shinchan1907/shelfstack`) for a
  newer release at most once a day (KV-cached, force-check button),
  shows a dismissible banner with the changelog link and Sync fork
  instructions, and displays the current version in the admin footer,
  Settings and `/api/health`. No auto-update, ever; a private repo or
  one with no releases shows "could not check" in Settings only
- Docs site (`site/`): plain HTML/CSS/JS, no build step — install,
  setup, products/funnels, gateways, email, integrations, policies,
  license keys, PDF watermark, API/webhooks, updates, FAQ and
  troubleshooting, with CSS mockups instead of screenshots and the
  repository links pointing at `shinchan1907/shelfstack`. Publish with GitHub Pages (folder `/site`) or
  Cloudflare Pages (no build command, output directory `site`);
  `npm run check-docs` verifies every internal link and anchor
- Demo store (Admin → Demo store): one-click sample data — main
  product with order bump + post-purchase upsell, lead magnet with
  sequence step, license product, geo rule, testimonials clearly
  labelled as sample text, countdown, `DEMO10` coupon, generated SVG
  covers and sample files — with test mode turned on and a DEMO
  banner on storefront + admin. Seeding is idempotent; removal
  deletes exactly the registry-tracked seeded rows/files (typed
  confirmation), restores the previous test-mode setting, and
  archives instead of deleting any demo product with order history.
  Your own data is never touched
- REST API v1 (Admin → API keys): Bearer keys (`ss_live_…`, shown
  once, SHA-256 hashed at rest, prefix + scopes read/write, optional
  expiry, last-used, revoke) for products/orders/customers/coupons
  reads and product/coupon creation, with limit/offset pagination +
  total, a JSON error shape and 120 requests/minute per key. No
  secrets in responses; keys are excluded from backups
- Outbound webhooks (Admin → Webhooks): subscriptions with
  https-only URLs (localhost http allowed in test mode), per-event
  selection, signing secret shown once and encrypted at rest,
  enable/disable and rotation. Events `order.created`, `order.paid`,
  `order.refunded`, `lead.created`, `lead.confirmed`,
  `license.activated`, `checkout.abandoned` are emitted from the real
  event points, deduplicated per event + entity, delivered via the
  queue with HMAC-SHA256 signature headers (timestamp + signature),
  exponential-backoff retries (max 5 attempts), a delivery log with
  status/HTTP code/attempts, replay and test ping. Payloads never
  contain secrets, gateway payment IDs or license keys

Roadmap: see `docs/ROADMAP.md` (blueprint status, next/later).

## Releasing (maintainers)

The admin update notice compares the running version against the
latest GitHub **release** of the configured repo, so releases must be
tagged — a push to `main` alone never triggers the banner. For the
first release (and every release after):

1. Bump the version in `package.json` **and** `FALLBACK_APP_VERSION`
   in `src/lib/updates.ts` (keep them identical; `wrangler.jsonc` is
   deliberately not versioned so fork syncs stay conflict-free).
2. Add the `CHANGELOG.md` entry.
3. Verify: `npm run typecheck`, fresh migrations, `npm run smoke`,
   `npm run secret-scan`, `npm run check-docs`.
4. Push to `main`, then create the release, e.g.
   `gh release create v0.13.0 --title "Shelfstack v0.13.0" --notes-file <changelog excerpt>`
   (tag format `vX.Y.Z`, matching `package.json`).
5. Deployed stores see the banner within a day (or via Settings →
   Updates → Check now) and update by syncing their fork.

First-run safety: set a `SETUP_TOKEN` secret before sharing a fresh
deployment URL, or finish setup within 30 minutes of first boot —
see `docs/DEPLOYMENT.md`. Public `/api/health` is shallow
(ok/version) for uptime checks; detailed health needs admin auth or
`HEALTH_TOKEN`.

## Architecture

One Cloudflare Worker per store: server-rendered storefront and admin,
Hono API, D1 database, R2 file storage, KV cache, Queues + Cron for
email and rollups. Designed to run inside Cloudflare's free tier;
Workers Paid ($5/month) is the escape hatch if you outgrow it.

## Tax note

Self-hosting means you are the merchant of record: GST/VAT/sales-tax
compliance for your buyers' countries is yours, unlike marketplace
platforms that collect it for you. Shelfstack applies the single tax rate
you configure in Settings → Tax; it does not determine rates by buyer
location, collect tax IDs, or file returns. Price, register and remit
accordingly, and get professional advice for your situation.

## Licence

AGPL-3.0. Self-host and sell freely; if you offer a modified hosted
version, publish your changes. See [LICENSE](LICENSE).
