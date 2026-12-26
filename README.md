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

## What it does (roadmap)

- Digital products with signed, expiring download delivery
- Shopify-style section-based product page templates
- Funnel selling: order bumps, one-click upsells where the gateway allows,
  downsells, cross-sell
- Your own gateways: PayPal, Razorpay, Stripe, PhonePe
- Configurable email: ZeptoMail, manual SMTP, Google Workspace, and more
- First-party analytics with per-source and per-video revenue attribution,
  Meta Pixel + Conversions API
- Coupons, bundles, abandoned-checkout recovery, affiliates

## Architecture

One Cloudflare Worker per store: server-rendered storefront, Hono API,
React admin, D1 database, R2 file storage, KV cache, Queues + Cron for
email and rollups. Designed to run inside Cloudflare's free tier;
Workers Paid ($5/month) is the escape hatch if you outgrow it.

## Tax note

Self-hosting means you are the merchant of record: VAT/sales-tax
compliance for your buyers' countries is yours, unlike marketplace
platforms that collect it for you. Price and register accordingly.

## Licence

AGPL-3.0. Self-host and sell freely; if you offer a modified hosted
version, publish your changes. See [LICENSE](LICENSE).
