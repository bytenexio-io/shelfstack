# Shelfstack (working name)

An open-source, self-hosted digital product store with funnel selling and
proper analytics — a Payhip/Gumroad alternative you own, deployed free on
your own Cloudflare account. 0% platform fee. Your products, your payment
gateways, your customer data.

> **Status: private development.** The full product is being built privately
> first and will launch publicly when it is ready. The deploy button below
> activates at public launch; until then it will not work for anyone without
> access to this repository.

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

Phase 1 MVP + Milestone A policies & compliance (v0.2.1, private testing):

- Digital products with signed, expiring download delivery (72h, 5 downloads)
- Premium section-based product page (benefits, FAQ, guarantee, sticky buy bar)
- Order bump at checkout, charged in the same payment
- Coupons (percent / fixed, expiry, redemption caps), totals recomputed server-side
- Your own gateways: PayPal (Orders API, sandbox/live) and Razorpay (UPI/cards),
  signature-verified webhooks, idempotent order completion
- Configurable email: ZeptoMail API, ZeptoMail SMTP, custom SMTP,
  Google Workspace SMTP; outbox with queue retries, suppression list,
  SPF/DKIM/DMARC checker, editable delivery template
- First-party analytics with per-source and per-video revenue attribution
  (`?ref=` + UTM), Meta Pixel + Conversions API with deduplication
- Admin: dashboard, products, orders (resend delivery, mark refunded),
  customers, coupons, analytics, settings with encrypted secrets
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

Roadmap: one-click upsells/downsells, Stripe + PhonePe, abandoned-checkout
recovery, Gmail API OAuth, A/B testing, more templates, affiliates.

## Architecture

One Cloudflare Worker per store: server-rendered storefront, Hono API,
React admin, D1 database, R2 file storage, KV cache, Queues + Cron for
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
