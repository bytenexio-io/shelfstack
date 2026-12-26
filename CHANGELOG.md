# Changelog

All notable changes to Shelfstack are documented here. The project is in
private development; versions are pre-1.0 and may change without notice.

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
