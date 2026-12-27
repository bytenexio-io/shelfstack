# Roadmap

Status against the architecture blueprint (sections 9–11, 19).
Shelfstack is pre-1.0; this file records what is done, what is next,
and what is deliberately not built yet. The name Shelfstack stays.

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
- Plugin system and broader store features (inventory remains light:
  stock tracking for orders, basic SKU/UPC/EAN; no POS).

## Not planned

- Hosted/multi-tenant SaaS mode: one Worker per store is the model.
- Auto-updates: the admin only notifies; the owner syncs the fork.
