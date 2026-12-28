# Roadmap

Status against the architecture blueprint (sections 9–11, 19).
Shelfstack is pre-1.0; this file records what is done, what is next,
and what is deliberately not built yet. The name Shelfstack stays.

## Done — v0.13.0 Phase Next core (discount engine + light inventory)

- Discount engine v1 (blueprint section 5): promotions model
  (automatic/code, schedule, priority, exclusive/stackable/best_of
  + stack groups), validated conditions (products, tiers, currency,
  country/group, gateway/instrument, first order, new/returning,
  email domain), percent-bp / fixed-per-currency / spend-tier
  actions, caps + minimum remaining payable, total + per-email
  limits reserved atomically at checkout, signed quote fingerprint
  with review-on-change, generic code errors + throttling, admin
  builder/templates/simulator with explanations, order_discounts
  snapshots. Coupons migrated in as exclusive code rules and keep
  working through every legacy surface. Instrument-level discounts
  stay non-applying until gateway sessions can be restricted.
- Light inventory v1 (blueprint section 7): opt-in SKU/GTIN
  (validated, unique), stock on hand/reserved, reservations with
  30-minute TTL (reserve before gateway, commit on payment,
  release on fail/expire, late-payment re-reserve or
  paid_needs_attention), append-only movement ledger, low-stock
  dashboard + one email per crossing, sold-out PDP + OutOfStock
  schema. Bundles reserve the bundle product itself in v1;
  component reservation is a later step. No POS.

## Done — v0.12.0 P0 hardening ("Now")

- Payment amount-binding on every gateway path (PayPal, Razorpay,
  Stripe, PhonePe: capture/return/webhook/funnel charge). Paid
  amount + currency + order reference must exactly match the pending
  order; mismatches never complete/deliver and flag the order
  needs-attention.
- Setup takeover defence: `SETUP_TOKEN` secret if set; otherwise a
  30-minute first-boot window (KV + D1), rate limit and warning.
  Atomic single admin.
- TEST gateway: explicit confirmation required to enable over a live
  gateway; TEST orders segregated from revenue/analytics/customer
  totals and badged/filterable in orders.
- Atomic completion (CAS pending → paid) + unique payment
  transaction/idempotency constraints (migration 0012) + webhook
  delivery dedupe.
- Custom code/GTM/pixels off checkout, thank-you, download, admin
  and funnel pages; per-surface CSP tightening.
- Step-up auth (10-minute password freshness) for gateway/email
  secret changes, backup export/import, API keys, password change,
  custom code and refunds.
- Download hardening: atomic redemption, per-order grant mint cap,
  signed thank-you expiry (including far-future rejection).
- Shallow public `/api/health` (ok/version); detailed health behind
  admin auth or `HEALTH_TOKEN`.
- Ops needs-attention basics: flagged orders, failed webhooks,
  stuck outbox, payment mismatches, cron heartbeat, structured
  errors with request IDs. DLQ depth is dashboard-only (not readable
  from the Worker).
- Zero-D1 steady-state cache HITs for home/PDP with
  `X-Shelfstack-D1: 0` evidence header.
- CI: GitHub Actions typecheck + smoke + migrations-from-scratch +
  secret scan, with minutes/storage caution documented.
- PBKDF2 raised to 600k iterations, versioned hash, rehash-on-login.

## Next

- Gateway sandbox verification runs (PayPal especially: signed fake
  webhooks cannot be smoked locally because verification calls
  PayPal's API) and a documented sandbox checklist per gateway.
- Dispute/chargeback webhook handling: flag, revoke grants, surface
  in Ops with evidence links.
- Settlement reconciliation: compare gateway settlement reports
  against payment rows; needs-attention on drift.
- First tagged GitHub release (see README) so the in-admin update
  notice has a real release to compare against.
- Alerting beyond the Ops panel (email/webhook on needs-attention,
  cron heartbeat stale, DLQ growth via Cloudflare notifications).

## Later

- Gmail API OAuth email provider.
- Affiliates.
- Multi-admin roles (today: exactly one admin, by design).
- Plugin system and broader store features (inventory remains light;
  no POS). Bundle component stock reservation; multi-line cart +
  quantities (unlocks BOGO/true bundles in the discount engine);
  instrument-restricted gateway sessions for UPI-vs-card offers.

## Not planned

- Hosted/multi-tenant SaaS mode: one Worker per store is the model.
- Auto-updates: the admin only notifies; the owner syncs the fork.
