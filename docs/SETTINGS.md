# Settings guide

Everything is configured in **Admin → Settings**. Secrets are encrypted
at rest (AES-GCM with your `MASTER_ENCRYPTION_KEY`) and only shown masked.
Leave a secret field blank to keep the saved value.

## Test mode

Enables a simulated TEST gateway at checkout so you can verify the full
funnel (bump, coupon, delivery email, download limits, analytics) without
real money. It is **off by default** and the checkout shows a red warning
while it is on. Turn it off before selling for real.

## PayPal (sandbox first)

1. Go to [developer.paypal.com](https://developer.paypal.com) → Apps &
   Credentials → create a **Sandbox** app. Copy the Client ID and Secret.
2. In Settings: enable PayPal, mode **Sandbox**, paste Client ID + Secret.
3. Webhooks: in the same PayPal app, add a webhook pointing to
   `https://YOUR-DOMAIN/webhooks/paypal`, subscribe to
   **PAYMENT.CAPTURE.COMPLETED**, and paste the Webhook ID into Settings.
   Without the Webhook ID, return-URL capture still completes orders, but
   webhooks cannot be verified.
4. Test with a PayPal sandbox buyer account. When everything works,
   create a **Live** app, switch mode to Live, and paste the live
   credentials + live webhook ID.

Guest card checkout depends on your PayPal account settings
("PayPal account optional" in your PayPal payment preferences).

## Razorpay (test keys first)

1. Razorpay Dashboard → Settings → API Keys → generate **Test** keys.
2. In Settings: enable Razorpay, paste Key ID (`rzp_test_…`) + Key Secret.
   Razorpay only appears at checkout for INR products.
3. Webhooks: Dashboard → Settings → Webhooks → add
   `https://YOUR-DOMAIN/webhooks/razorpay`, subscribe to
   **payment.captured**, set a webhook secret, and paste the same secret
   into Settings.
4. Test with Razorpay's test UPI/card flows. Switch to live keys when ready.

## ZeptoMail (transactional email)

1. In ZeptoMail (Zoho CPaaS), create a **Mail Agent** for your store
   domain — use a dedicated agent so reputation and suppression lists stay
   separate from your other projects.
2. Verify the domain: add the SPF, DKIM and bounce (CNAME/MX) records
   ZeptoMail shows you. Use **Check SPF / DKIM / DMARC** in Settings to
   confirm.
3. Copy the agent's **Send Mail Token**. In Settings choose
   **ZeptoMail API**, pick your region (India = `.in`), set From name and
   From address (must be on the verified domain), paste the token.
4. Click **Test connection**, then **Send test email to me**.
5. Optional webhooks: point ZeptoMail bounce/complaint/open/click
   webhooks to `https://YOUR-DOMAIN/webhooks/zeptomail`. If you set a
   webhook secret in Settings, send it as the `x-zeptomail-secret` header;
   bounces and complaints then auto-suppress the address.

SMTP alternatives (ZeptoMail SMTP preset, custom SMTP, Google Workspace
with an app password) are in the same dropdown. Ports: 587 STARTTLS or
465 SSL — port 25 is blocked on Cloudflare Workers. Gmail API OAuth
connect arrives in Phase 2.

## Meta Pixel + Conversions API

Paste your Pixel ID to inject the browser pixel (PageView, ViewContent,
Purchase). Add a Conversions API access token to also send server-side
Purchase events; both use the order ID as `event_id`, so Meta
deduplicates them.

## Attribution links

Add `?ref=anything` (and/or `utm_source`, `utm_medium`, `utm_campaign`)
to product links — one ref per Facebook page or video, for example
`/p/my-book?ref=maria-reel-12`. Revenue by ref shows in
Admin → Analytics.

## Policies (Admin → Policies)

Five editable pages are served at `/policies/privacy`, `/policies/terms`,
`/policies/refund`, `/policies/delivery` and `/policies/cookies`, linked
in the storefront footer and at checkout. They ship with starter
**templates that are not legal advice** — review and adapt each one for
your business and jurisdiction, then remove the template notice. Every
save bumps the policy version. Checkout requires the buyer to tick
agreement to the Terms (with Refund and Delivery policies linked); the
acceptance timestamp, Terms version and a hash of the Terms text are
recorded on the order, and checkout rejects orders without acceptance.

## Cookie consent & privacy (Settings → Privacy & consent)

The consent banner is **on by default**. While it is on:

- First-party analytics events and the Meta Pixel only run after the
  visitor clicks **Accept**. Declining (or not choosing) keeps them off,
  and attribution (`ref`/UTM) is not persisted in the browser.
- The choice is stored in the visitor's browser (`shelfstack_consent`);
  clearing site data asks again.
- The buyer's consent choice is recorded on the order. Server-side
  purchase measurement (Meta Conversions API) and the server-side
  purchase analytics event are **skipped unless the buyer accepted**.
  Events sent to `/api/events` without consent are dropped server-side
  too, not just in the browser.

Turning the banner off restores immediate analytics/Pixel firing. Only
do that if you are sure it is lawful for your audience.

**Analytics retention**: events older than the configured number of days
(default 365; 0 = keep forever) are purged automatically by cron.
Admin → Analytics also has a manual purge.

**Customer data rights** (Admin → Customers): *Export JSON* downloads
everything held about a customer — profile, orders, items, order-linked
analytics events, checkout sessions, emails sent, suppression status.
*Anonymise* scrubs email/name from the customer, their orders, checkout
sessions and email records while retaining order totals for accounting.
Use these for GDPR/CCPA access and deletion requests.

**Unsubscribe**: marketing email carries a signed unsubscribe link
(`/unsubscribe?email=…&token=…`). The link shows a confirmation page;
confirming (or one-click POST) adds the address to the suppression list,
and suppressed addresses are never emailed. Transactional order email to
a suppressed address is recorded as `suppressed` in the outbox so you
can see and fix it.

## Tax & business details (Settings → Tax & business details)

- **Prices include tax** on: the listed price already contains tax; the
  tax portion is carved out (`tax = total × rate ÷ (100 + rate)`) and the
  total does not change. Off: tax is added on top
  (`tax = discounted subtotal × rate ÷ 100`). Discounts apply before tax.
  All math is integer minor units, rounded half-up, recomputed
  server-side; the breakdown is stored on each order.
- **Tax rate %** and **label** (GST, VAT, Sales tax…) are a single flat
  rate for the whole store. There is no per-country/per-state rate
  lookup, no tax-ID validation and no filing.
- **Business name, tax ID (GSTIN/VAT ID) and address** appear as invoice
  details on the order-confirmation page and in the delivery email
  (variables `{{business_name}}`, `{{business_tax_id}}`,
  `{{business_address}}`, `{{tax_label}}`, `{{tax_amount}}`,
  `{{order_total}}` are also available in the email template).

**You own tax compliance.** Self-hosting makes you the merchant of
record: registering for, collecting and remitting GST/VAT/sales tax in
your buyers' jurisdictions is your responsibility, unlike marketplace
platforms that handle it for you.
