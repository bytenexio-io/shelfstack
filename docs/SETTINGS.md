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

## Stripe (test keys first)

1. Stripe Dashboard → Developers → API keys: copy the **Publishable
   key** (`pk_test_…` for testing) and **Secret key** (`sk_test_…`).
2. In Settings: enable Stripe, paste both keys. The secret is encrypted
   and only shown masked.
3. Webhooks: Dashboard → Developers → Webhooks → add endpoint
   `https://YOUR-DOMAIN/webhooks/stripe`, subscribe to
   **checkout.session.completed**, **payment_intent.succeeded** and
   **charge.refunded**, then paste the endpoint's signing secret
   (`whsec_…`) into Settings. Shelfstack verifies the `Stripe-Signature`
   HMAC itself, including the 5-minute timestamp tolerance, so forged or
   replayed deliveries are rejected.
4. **Save card for one-click upsells** (on by default when Stripe is
   enabled): checkout creates/reuses a Stripe Customer and saves the
   payment method for off-session use, so funnel offers can be charged
   in one click. Turn it off if you do not want saved cards. Buyers in
   SCA regions may still be asked to authenticate an upsell charge; in
   that case Shelfstack falls back to a hosted Stripe Checkout page for
   that offer instead of failing.
5. Refunds: Admin → Orders → open the order → **Refund via gateway**
   (full or partial). Refunds made in the Stripe Dashboard are picked up
   from the `charge.refunded` webhook and reflected on the order.
6. Currencies: amounts are stored in hundredths. Zero-decimal
   currencies (JPY, KRW, VND, …) are converted at the Stripe boundary —
   a ¥1,500 product is stored as 150000 and sent to Stripe as 1500.

Test with Stripe's test cards (e.g. `4242 4242 4242 4242`) before
switching to live keys. Note: this adapter is implemented from Stripe's
documented API and signature scheme; verify end-to-end in Stripe test
mode on your own account before selling live.

## PhonePe Payment Gateway (INR only)

PhonePe only appears at checkout for INR products. Amounts are sent in
paise.

**Current integration (Standard Checkout v2, OAuth)** — use this for new
merchants:

1. In the PhonePe Business dashboard, get your **Client ID**, **Client
   Secret** and **Client Version** for sandbox (UAT) and production.
2. In Settings: enable PhonePe, choose **Sandbox** while testing, paste
   Client ID + Client Secret + Client Version.
3. Webhooks: in the PhonePe dashboard set the webhook URL to
   `https://YOUR-DOMAIN/webhooks/phonepe`, choose a webhook username and
   password there, and paste the same pair into Settings. PhonePe sends
   `SHA256(username:password)` in the `Authorization` header; because
   that header does not sign the body, Shelfstack always confirms the
   payment through PhonePe's Status API before completing an order.
   Subscribe to `checkout.order.completed` and `checkout.order.failed`.
4. The buyer is redirected to PhonePe to pay, then back to your store;
   the return page also checks the Status API — a redirect alone never
   marks an order paid.
5. Refunds from Admin → Orders use PhonePe's refund API; the refund may
   stay `PENDING` at PhonePe for a while (shown on the order).

**Legacy integration (PG v1, salt key)** — only for older merchants who
already have a Merchant ID + Salt Key: paste Merchant ID, Salt Key
(encrypted) and Salt Index, and leave the Client ID/Secret empty.
Payments use the base64 payload + `X-VERIFY` checksum flow. PhonePe has
deprecated v1 for new merchants; if both credential sets are filled in,
the v2 OAuth flow wins.

TODO before going live with PhonePe: confirm in your dashboard which
credential type your account actually has (v2 client credentials vs
legacy salt), whitelist your store domain if PhonePe asks for it, and
run a full sandbox payment + refund. This adapter is implemented from
PhonePe's published documentation and checksum scheme and has not been
live-tested against a real merchant account yet.

## Cashfree Payment Gateway (INR only)

Cashfree only appears at checkout for INR orders. Amounts are sent to
Cashfree in decimal rupees (499.00), converted from Shelfstack's
paise at the gateway boundary. Cashfree requires the buyer's
10-digit Indian mobile number to create an order, so checkout shows
a phone field when Cashfree is the chosen payment method; the number
is stored on the order (for funnel add-on checkouts on the same
gateway) and is not shown on storefront pages.

1. In the Cashfree Merchant Dashboard go to **Developers → API
   Keys**. In **Test mode** generate sandbox keys; copy the
   **App ID** and **Secret key**.
2. In Shelfstack Settings → Cashfree: enable Cashfree, choose
   **Sandbox**, paste App ID + Secret key (encrypted at rest, shown
   masked; changing gateway credentials needs step-up password
   confirmation), and save.
3. Webhooks: in the Cashfree dashboard (**Developers → Webhooks**)
   add `https://YOUR-DOMAIN/webhooks/cashfree` and subscribe to
   `PAYMENT_SUCCESS_WEBHOOK`, `PAYMENT_FAILED_WEBHOOK` and
   `REFUND_STATUS_WEBHOOK`. There is no separate webhook secret:
   Shelfstack verifies `x-webhook-signature` =
   base64(HMAC-SHA256(secret key, `x-webhook-timestamp` + raw body)).
   The same URL is also sent as `notify_url` on every order.
4. Test: buy an INR product choosing Cashfree, enter a mobile
   number, and pay with Cashfree's sandbox test UPI/card. The buyer
   pays in Cashfree's hosted checkout (Cashfree.js drop-in) and is
   redirected back; Shelfstack re-fetches the order from Cashfree
   before completing it — a redirect alone never marks an order
   paid. The signed webhook completes the order too, whichever
   arrives first; a paid amount that does not match the order total
   never delivers and flags the order for review instead.
5. Refunds: Admin → Orders → **Refund via gateway** uses Cashfree's
   refund API (`STANDARD` speed; status may stay `PENDING` for a
   while). Refunds issued in the Cashfree dashboard are picked up
   from `REFUND_STATUS_WEBHOOK` and reflected on the order without
   double-counting refunds Shelfstack issued itself.
6. Go live: switch Environment to **Production** and paste live
   App ID + Secret key, then place one small real order and refund
   it before announcing.

Notes: discount rules can target the Cashfree gateway; UPI-vs-card
instrument rules still do not restrict the instrument inside
Cashfree's checkout (same limitation as the other gateways).
One-click funnel charging is not available on Cashfree — add-on
offers use a prefilled second Cashfree checkout. This adapter is
implemented from Cashfree's documented PG API (pinned
`x-api-version: 2025-01-01`) and signed-payload tests; verify
end-to-end in Cashfree sandbox on your own account before selling
live.

## PayPal one-click upsells (Vault, opt-in)

Settings → PayPal → **Save payment method for one-click upsells** is off
by default. It uses PayPal Vault, which requires the Vault feature /
reference-transaction eligibility on your PayPal account — enable it
only after PayPal has approved your account for vaulting, and test in
sandbox first. Without it, PayPal funnel offers use a normal PayPal
approval redirect (still prefilled, no re-typing).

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

## Security (Settings → Security, Admin → Security / Backup / Ops)

- **Two-factor authentication (Admin → Security)**: set up TOTP with
  any authenticator app. You must enter a valid code before it turns
  on, and you get 8 single-use recovery codes (shown once, stored
  hashed) — keep them offline. Login then requires the authenticator
  code or an unused recovery code. Disabling 2FA needs your password
  plus a valid code.
- **Sessions (Admin → Security)**: every active admin session with
  hashed IP, device and last-seen time. Revoke single sessions or all
  other sessions if you lose a device. The audit log viewer next to it
  records logins, settings changes, refunds, exports and more.
- **Cloudflare Turnstile (Settings → Security)**: optional captcha on
  checkout and admin login, off by default. Create a Turnstile widget
  for your domain in the Cloudflare dashboard, paste the site key and
  secret, then enable. Enabling without both keys is rejected.
  Verification is server-side and fails closed with a retry message.
  Emergency off-switch: set `turnstile_enabled` to `0` in the D1
  `settings` table.
- **Backup (Admin → Backup)**: download a JSON backup (products,
  orders, customers, coupons, policies, non-secret settings — secrets
  are never exported) or orders/customers CSV. Import restores
  products by slug and coupons by code, idempotently, and reports
  created/updated/skipped counts. Orders and customers are
  export-only.
- **Ops (Admin → Ops)**: webhook log with replay for verified
  payloads (safe to re-run; orders complete once), order
  reconciliation (pending orders older than the hours set in
  Settings → Security, plus payment-amount mismatches), and the
  structured error log. `/api/health` reports migration level and
  which of email/payments/Turnstile are configured, without secrets.

## Post-purchase funnel (upsells, downsell, cross-sell)

Configure per product in Admin → Products → edit → **Post-purchase
funnel**: an upsell product (with optional price override and headline),
a downsell shown only when the upsell is declined, a second upsell, and
a thank-you cross-sell. Offers must be active products in the **same
currency** as the main product; mismatched or inactive offers are
skipped automatically.

After payment the buyer walks a signed, expiring flow: upsell →
accept/decline → downsell (if declined) → second upsell → thank-you
page with the cross-sell. Link lifetime is Settings → Funnel &
abandoned recovery → **Funnel link lifetime** (default 72h); the
delivery email also carries the funnel link in case the buyer closed
the tab.

How accepting an offer charges the buyer depends on the original
gateway:

- **Stripe** with a saved card, **PayPal** with a vaulted payment
  method, and the **TEST** gateway: true one-click, no re-entry.
- **Razorpay, PhonePe**, or Stripe/PayPal without a saved instrument:
  a prefilled second checkout for just that offer.

Every accepted offer becomes its own order linked to the parent
(`parent_order_id` + funnel step), with its own delivery grants and
email. Accepting twice (double-click, refresh, back button) never
charges twice. Admin → Analytics shows shown/accepted/declined and
take rate per step.

## Bundles

Admin → Products → **Product type: Bundle**, tick the included
products, set the bundle's own price, and optionally upload bundle-only
files. The product page lists what's included. Delivery grants cover
the bundle's own files **plus** every included product's files.
Bundles behave like normal products at checkout, as order bumps and as
funnel offers. A bundle cannot contain another bundle (enforced in the
admin and on import), which keeps delivery expansion loop-free.

## Refunds

Admin → Orders → open a paid order → **Refund via gateway** issues a
full or partial refund through the original gateway (PayPal capture
refund, Razorpay, Stripe, PhonePe; simulated in TEST mode). Leave the
amount blank for the full remaining balance. Partial refunds keep
downloads active; a full refund revokes download grants immediately.
Every refund is written to the order's refund ledger and the audit
log. **Mark refunded only** records a refund you already made in the
gateway dashboard without calling the gateway. Gateway-side refund
statuses can be asynchronous (especially Razorpay/PhonePe) — the
ledger shows the status the gateway returned.

## Abandoned checkout recovery

Off by default (it sends marketing email — turn it on deliberately).
Settings → Funnel & abandoned recovery:

- **Site URL** must be set so cron-sent emails can build links
  (e.g. `https://store.example.com`).
- **Delay** (default 1h), **max reminders** (default 2) and **spacing**
  between reminders (default 24h).
- Subject/body templates with `{{store_name}}`, `{{product_title}}`,
  `{{customer_name}}` and `{{recovery_url}}` variables.

The hourly cron (or **Run recovery now**) emails buyers who left an
email at checkout but never paid, via the marketing route with an
unsubscribe link. It never emails completed, anonymised or suppressed
addresses, or buyers who have since bought the same product. The
signed recovery link (valid 7 days) resumes checkout with the email
prefilled, and a resulting order is attributed as recovered in Admin →
Analytics.

## A/B testing (headline / price)

Per product in Admin → Products → edit → **A/B test**: enable, set a
variant B headline and/or price. Visitors get a sticky 50/50 cookie
assignment for 30 days; the product page, quote and checkout all use
their variant, and the variant B price is the real price charged —
there is no fake urgency or strikethrough theatre. Orders and
analytics events carry the variant. The product edit page and Admin →
Analytics show views, checkouts, purchases, revenue and conversion per
variant. **Promote variant B** makes B's headline/price the product's
own; **Stop experiment** keeps variant A. Note the assignment is a
cookie, so a determined visitor can flip their own variant — fine for
headline/price tests, not for anything security-sensitive.

## Theme & conversion (Admin → Theme)

- **Brand**: logo upload (R2; replaces the store-name text in the
  header), primary/accent/background/text colours, and a font choice
  from system stacks — no external font is ever loaded, so typography
  makes zero third-party requests. Colours apply via CSS variables to
  the storefront, checkout and policy pages. The **admin is never
  themed**, so a bad colour or stylesheet cannot lock you out.
- **Contrast guard**: the theme page warns when text/background is
  below WCAG AA 4.5:1 or primary/accent below 3:1. You may keep the
  colours, but readable text is an accessibility requirement in many
  places. Button text colour is chosen automatically for contrast.
- **Announcement bar** (text + optional link; only `/path` or
  http(s) links are accepted), **store tagline** (home page + search
  description) and **footer text**.
- **Custom CSS** is sanitised on save and on render: `@import`,
  `@charset`, scriptable `url(javascript:…)`, `expression()`,
  `behavior`/`behaviour`, `-moz-binding` and style/script breakouts
  are stripped. Saves are audit-logged.
- **Custom JavaScript** sits behind an explicit warning toggle: you
  must tick the acknowledgement to enable it or change the code. It
  runs only after the visitor accepts cookie consent (or immediately
  if you disabled the consent banner), never in the admin, and every
  change is audit-logged. Only paste code you wrote or fully trust —
  it runs in your buyers' browsers with full page access. A fuller
  custom-code system is planned for a later milestone.

## Product page templates & sections (Admin → Products → edit)

Three templates share the same data and sections: **classic**
(two-column), **minimal** (single column) and **bold** (long-form
sales page with hero, benefit cards and a second buy block). Preview
links on the edit page render each template for you only (admin
session required; drafts can be previewed too, marked noindex).
Per product you can toggle the benefits, FAQ, guarantee and
testimonials sections, set an honest **availability line** (shown
only when you write one), and set **SEO meta title/description**.

## Testimonials (Admin → Testimonials)

Add, edit, hide, reorder (sort order + ↑/↓) and delete reviews:
name, optional location, 1–5 stars, text, optional date, product or
store-wide, optional photo/avatar upload, verified-buyer badge,
show/hide. Product pages show that product's reviews first, then
store-wide ones, with an average-rating summary; the home page shows
store-wide first. **CSV import** expects a header row
`name,location,stars,body,date,product_slug,verified,visible,sort_order`
(only name/stars/body required per row); invalid rows are reported
with reasons and re-importing the same file skips duplicates.
**Aggregate rating structured data** (Admin → Theme) is off by
default and, when enabled, is computed only from visible reviews
that actually exist.

> **Compliance note:** only publish genuine reviews from real
> customers, with their permission, and only mark a review
> “verified buyer” when they actually bought from you. Shelfstack
> seeds no reviews; what you publish is your responsibility as the
> seller, and fake reviews breach advertising/consumer law in many
> jurisdictions.

## Countdown timers (Admin → Countdowns)

One **global** countdown and/or one **per product** (the product's
own wins). Modes: **fixed** end date/time (UTC, same for everyone)
or **evergreen** duration per visitor, with reset policy **never**
(once expired for that visitor it stays expired), **daily**, or
**every visit**; the start time lives in the visitor's browser.
Placements: announcement area, product page above the buy button,
sticky buy bar, checkout. Headline/subtext and colours are yours;
on expiry the timer can hide, show an expired message, or restart
(evergreen only). The timer reserves its space (no layout shift),
uses tabular numbers, and does not announce every second to screen
readers (a summary updates at most once a minute).

**Sale-price tie-in** (per product): while the countdown is live the
sale price is the price charged, recomputed server-side at quote and
checkout. In **fixed** mode the normal price applies again
automatically after the end time. In **evergreen** mode the server
cannot know when one visitor's timer ends, so the sale price applies
to everyone while the countdown is enabled — use fixed mode for a
hard price revert. An A/B variant B price, when set, wins over the
sale price so experiments charge exactly what the variant says.

> **Compliance note:** countdowns should reflect a real offer end.
> A timer that resets forever, or a “sale” price that never actually
> ends, can breach advertising/consumer law in many places. No
> countdown exists until you create one, and how you use it is your
> responsibility as the seller.

## Conversion tools (Admin → Theme)

- **Sticky buy bar** on product pages (with the countdown inside it
  when that placement is chosen), **trust/payment badges** only for
  gateways actually configured for the product's currency (the TEST
  gateway is never a trust signal).
- **Exit-intent coupon modal**: off by default; shown once per
  session on product pages (desktop mouse-leave to the top; mobile
  back-button and fast scroll-up heuristics). The coupon must exist
  and be active — saving with a nonexistent code is rejected, and
  the modal is suppressed if the coupon is later deactivated. The
  modal links to checkout with the coupon prefilled.
- **Recently viewed**: products viewed on this device
  (localStorage only, never sent to the server) are cross-sold at
  the foot of product pages.
- **One-click reorder**: the delivery email carries a signed reorder
  link (valid 90 days; `{{reorder_url}}` template variable) back to
  a checkout with the buyer's email prefilled. It never charges by
  itself — payment still happens at checkout.
- **Social proof**: off by default; when enabled it shows the real
  paid-order count from your database (per product, and store-wide
  on the home page) only at or above the threshold you set, so small
  numbers never display.

## SEO

Per-product meta title/description (falling back to title and
description), Open Graph/Twitter tags, canonical URLs (built from
Settings → Site URL when set, otherwise the request origin),
`/sitemap.xml` (home, active products, policies, with lastmod),
editable `/robots.txt` (Admin → Theme; the sitemap line is appended
automatically), and Product JSON-LD with the real charged price and
availability. Checkout, thank-you, funnel and preview pages are
`noindex`.

## Speed & caching

Home, product, policy, sitemap and robots pages are edge-cached
(Cloudflare Cache API) with `Cache-Control: public, max-age=60,
stale-while-revalidate=300` with ETags (HTML revalidation always
returns the full body, never `304` — a 304 would pair a fresh CSP
nonce header with the cached body and block its inline styles), and
a KV catalog cache for the home product list. Any product, settings,
theme, policy, testimonial, countdown or coupon change bumps the
cache version, which orphans every previously cached page at once —
no purge step needed. A fixed countdown also caps cache freshness at
its end time so a sale price is not served from cache after expiry
(checkout always recomputes the charged price server-side anyway).

Cache-safety rules: a page is shared-cached only when its HTML is
identical for every visitor. The consent choice, evergreen
countdown start, recently-viewed list and exit-modal session flag
live in browser storage, so they do not personalise HTML. Currency
is per product, not per visitor. **A/B-variant pages and admin
template previews bypass the shared cache** (variant price/headline
differ per visitor), and checkout, admin, account, download,
thank-you, funnel, reorder and API responses are always
`private, no-store`. Product/logo/avatar images are served from R2
with immutable year-long caching (keys are unique per upload) plus
ETag/304. Preconnect/dns-prefetch hints are emitted only for the
Meta Pixel and gateway domains you have actually configured;
gateway scripts are deferred, base CSS is a versioned immutable
asset (`/assets/shelfstack.css?v=<hash>`), and images
carry width/height with lazy loading (hero image excepted).

## Rich-text editor, custom pages & image gallery (Milestone E)

Product descriptions, policy pages, custom pages (Admin → Pages)
and the delivery-email template (Settings → Email) use a lightweight
WYSIWYG editor: bold/italic/underline, H2/H3, lists, links, images
from your uploaded media, blockquote, undo/redo, an HTML-source
toggle, and paste cleanup (styles/classes/Word junk are stripped).
Without JavaScript the field stays a plain textarea. On save the
server sanitises HTML against a strict allowlist — scripts, event
handlers, `javascript:` URLs, style/class attributes and iframes
never reach the storefront. Existing plain-text descriptions and
policies keep rendering exactly as before and convert to rich text
when you edit them. Rich email templates are sent as HTML with a
plain-text version alongside; variables are substituted with escaped
values after sanitisation, and `{{download_links}}` becomes real
links.

Custom pages live at `/pages/<slug>`, can be draft or published,
optionally linked in the footer, and published pages join the
sitemap.

Product images are a gallery: upload several at once on the product
form or in the Image gallery card, reorder them, set per-image alt
text, delete. Uploads are compressed/resized **in your browser**
(canvas, max 1600px, WebP where supported, original kept on any
failure) and 400/800/1200w responsive variants are generated and
stored in R2; product and home pages serve `srcset`/`sizes` with
width/height (no layout shift), lazy loading below the fold and
`fetchpriority` on the hero/cover. The 1200w variant is the social
(OG) image. Products with a single pre-E cover image keep working
until you add gallery images. Optional Cloudflare Image Resizing
(Admin → Integrations → Image delivery) swaps variant URLs for
`/cdn-cgi/image/…` — it needs Image Resizing enabled on your zone,
and the storefront falls back to the plain R2 URL if resizing is
not actually available.

## Integrations (Admin → Integrations)

Nothing tracks anyone until you paste an ID. Consent behaviour with
the banner on: **necessary** items always run; **analytics** and
**marketing** items run only after the visitor accepts (declining
keeps them off, and server-side purchase events are skipped for
buyers who declined). Turning the banner off in Settings makes
everything run immediately — that is your compliance call. In TEST
MODE server-side events are logged, not sent, so you can verify the
wiring safely. The health panel shows what is configured and the
last server purchase event per destination.

- **Google Analytics 4**: paste the Measurement ID (`G-…`). Browser
  events `page_view`, `view_item`, `begin_checkout`,
  `add_payment_info`, `purchase` carry items/value/currency. Consent
  Mode v2 defaults are set to **denied** and updated to granted on
  banner accept (Google's documented pattern; while denied, GA4
  receives cookieless pings only). Add a Measurement Protocol API
  secret (GA4 → Admin → Data streams → Measurement Protocol API
  secrets; stored encrypted, shown masked) to also send purchases
  server-side, joined to the browser user via the GA client ID
  captured at checkout when the buyer consented.
- **Search Console / Bing**: paste the verification token (the
  `content` value of the HTML-tag method). After verifying, submit
  `https://your-store/sitemap.xml` (Search Console → Sitemaps; Bing
  → Sitemaps → Submit). robots.txt stays editable in Admin → Theme
  and points at the sitemap automatically.
- **Meta Pixel + CAPI**: Pixel ID + Conversions API token (same
  fields as Settings → Meta tracking). Browser PageView,
  ViewContent, InitiateCheckout, AddPaymentInfo, Purchase; server
  Purchase deduplicated by order ID. Optional test event code
  (Events Manager → Test Events) is sent with server events while
  testing. Optional advanced matching sends the buyer's
  SHA-256-hashed email with browser events, only after consent.
- **Google Tag Manager**: container ID (`GTM-…`). Loads with Consent
  Mode defaults denied; standard events are pushed to the dataLayer
  as `event` + `ecommerce` (items/value/currency/transaction_id).
  Tags inside your container must respect the consent signals; if
  you only need GA4, use the native GA4 field instead of duplicating
  it in GTM. The noscript iframe is emitted only when the consent
  banner is disabled.
- **Preset pixels** — TikTok, Pinterest, Snapchat, X: paste the ID;
  standard events are mapped automatically with value/currency/items
  and load only after consent. For X, define a Purchase conversion
  event in Ads Manager so the tracked event is attributed.
- **Custom code** (head / body-start / footer): behind an explicit
  warning acknowledgement, audit-logged, never in the admin, with a
  consent category (analytics/marketing = after accept, held inert
  in a `<template>` until then; necessary = always). Enabling custom
  code relaxes the Content-Security-Policy for
  scripts/images/connections to `https:` (never `*`) while enabled,
  because arbitrary third-party code cannot be allow-listed in
  advance. Known integrations are allow-listed precisely; this
  exception exists only for code you chose to add.
- **Custom pixels**: an image URL (may contain `{{event}}`;
  `ss_event`/`ss_value`/`ss_currency` are appended) or a JavaScript
  snippet (runs with `window.__shelfstackCustomEvent = {name, data}`;
  same warning/CSP exception as custom code), fired on chosen
  standard events under a consent category.

## Analytics upgrade (Admin → Analytics)

Date-range presets (7/30/90/365 days) or a custom from/to range
(max 366 days) scope every report: conversion funnel
(page views → product views → checkout starts → purchases) with
step conversion and drop-off %, revenue-by-day inline SVG chart
plus table, traffic source/UTM table (views/checkouts/purchases/
revenue), device split (parsed from the user agent at ingestion),
top pages, and a long-format CSV export
(`date,metric,value,currency`). Bump/funnel/abandoned/A-B/top-product
cards remain, scoped to the range where they are event/order based.
Analytics still contains **consented visitors only**. A daily
rollup table is maintained by cron (yesterday + today) to keep
long-range reporting cheap on D1.

## Geo/PPP pricing (Admin → Geo pricing)

Regional pricing resolved **server-side** from the buyer's country:
Cloudflare's `request.cf.country` first, then the `CF-IPCountry`
header, else unknown. A `?country=XX` override is honoured **only
while test mode is on** (smoke tests / preview); live buyers cannot
talk their way into another region's price.

- **Rules** are per product or store-wide, keyed by country group —
  IN, US, EU (EU-27), or REST (a known country outside IN/US/EU; a
  REST rule never applies to IN/US/EU buyers) — and charge currency,
  with an **explicit price** or a **percent discount**. Product rules
  beat store-wide rules. Unknown country always pays the base price,
  never a PPP discount.
- **Interaction with sales**: resolution starts from the effective
  price (A/B variant / countdown sale applied). Percent rules
  discount that price; explicit rules are stated for the list price
  and scale proportionally when a sale/variant moves the price.
  Charm rounding (nearest .99 / .95 / whole / nearest 10 / nearest
  100) applies last.
- **Exchange rates** (owner-maintained, no live FX feed; reverse
  pairs derive automatically) convert the base price when a buyer
  switches currency or a percent rule is priced in another currency
  and no explicit regional price exists. The converted price is the
  charged price — display always equals charge.
- **Currency switcher** (product + checkout pages, cookie): changes
  the charge currency only. Discount eligibility stays with the
  detected country, so a US buyer switching to INR pays the converted
  price, never the India PPP price. Only currencies the buyer can
  actually be priced in are offered.
- **Gateways**: Razorpay and PhonePe settle INR only and are hidden /
  rejected for other currencies with a clear message; Stripe, PayPal
  and the TEST gateway are treated as multi-currency (the gateway
  itself rejects currencies it does not support).
- **Bump + funnel offers** follow the same resolution as their own
  product, forced into the order currency (configured offer price is
  the input, so offer discounts scale into the regional price). An
  offer that cannot be priced in the order currency — no rule and no
  exchange rate — is hidden rather than charged in a mismatched
  currency.
- Orders record buyer country, group, currency, pricing source and
  rule; Admin → Analytics adds **revenue by country**. Geo-personalised
  home/PDP pages bypass the shared edge cache. Nothing is seeded:
  with no rules and no rates every price is exactly as before.

## License keys (Admin → Licenses)

Enable per product on its edit page: device **seats** per key
(0 = unlimited), optional **expiry days** from purchase, optional key
**prefix**, and **auto-generate** (mint a fresh key at purchase when
the pool is empty; off = the order slot stays pending, shown in
Admin → Licenses, and fills automatically when you add keys).

- **Assignment**: one key per unit on every paid order, idempotent
  across webhook/return-URL retries and thank-you reloads. Bundles
  license their included license-enabled products too. Keys are
  delivered in the delivery email (`{{license_keys}}` template
  variable, appended automatically when the template does not place
  it) and on the thank-you page. Expired pool keys are never handed
  out.
- **Pools**: generate formatted keys (`[PREFIX-]XXXXX-XXXXX-XXXXX-XXXXC`,
  unambiguous alphabet + checksum character, shown once when
  generated) or import your own list (one per line, duplicates
  skipped; foreign formats validate by hash lookup).
- **Storage**: lookup/validation uses SHA-256(key); the full key is
  stored AES-GCM encrypted with the master key so pool keys remain
  deliverable when assigned later. Admin lists show last 4 only;
  revealing a full key is an explicit, audit-logged action. A database
  leak alone exposes no keys; database + master key does (same trust
  boundary as gateway credentials). License keys are never included
  in backups or customer exports (last-4 only there).
- **Public API** (no account, CORS-open, rate-limited per IP):
  `POST /api/licenses/validate` `{key, deviceFingerprint?}`,
  `POST /api/licenses/activate` `{key, deviceFingerprint, deviceLabel?}`,
  `POST /api/licenses/deactivate` `{key, deviceFingerprint}`.
  Responses carry product slug/title, expiry and seat usage — never
  buyer email or order details. Device fingerprints are stored
  hashed. Re-activating the same device is idempotent; exceeding the
  seat limit returns `409 seat_limit`.
- **Admin**: search by last-4 / buyer email / order number / product,
  revoke, reissue (old key revoked, new key assigned and emailed),
  free all seats, set/clear expiry. A **full refund revokes** the
  order's keys and activations; a partial refund leaves them live,
  exactly like download grants.

## Lead magnets (Admin → Leads)

Create a product, set its type to **Lead magnet (free)**, price 0,
attach the free file as the deliverable, and set it active. The
landing page is `/free/<slug>` (store theme + the product's template);
Admin → Leads shows a copy-paste embeddable form for other websites
(it posts to the CORS-open `/api/free/<slug>/subscribe` endpoint and
captures ref/UTM from the host page URL).

- **Capture**: honeypot field, per-IP rate limit, and Turnstile when
  enabled in Settings → Security (the embed snippet includes the
  widget automatically then). Signup is **double opt-in**: a hashed,
  48-hour confirm token is emailed; the link opens a confirm page
  (mail-scanner safe) and confirming delivers signed download links
  (72 hours, 5 downloads) on screen and by email. Resending rotates
  the token. Duplicate signups never create a second lead.
- **Sequence**: per magnet, steps with a delay in days after
  confirmation (e.g. 0 / 1 / 3), editable subject/body with variables
  `{{first_name}}`, `{{name}}`, `{{email}}`, `{{store_name}}`,
  `{{magnet_title}}`, `{{magnet_url}}`, `{{product_title}}`,
  `{{product_url}}`, `{{store_url}}`. Cron sends due steps every 15
  minutes (or use "Run sequence check now"); each step sends at most
  once per lead, through the marketing route, so the unsubscribe
  link and suppression list always apply. Body links are
  click-tracked. Set **Site URL** in Settings so cron-built links
  point at your store.
- **Stopping**: unsubscribing stops all sequence mail immediately.
  Purchase stopping is per magnet (product form): any product, only
  the related product, or never. Conversion is recorded on the lead
  at their first paid order regardless of the stop rule.
- **Analytics**: Admin → Leads shows views (consented visitors
  only), opt-in rate, confirm rate, sequence sent/clicks and
  conversions per magnet, plus the lead list with status/magnet/
  search filters, CSV export and delete. An explicit cookie-consent
  decline strips ref/UTM from the lead record and suppresses
  analytics events for that lead.

## PDF watermark (Settings → PDF watermark, per product)

Turn it on per product in **Admin → Products → edit → PDF watermark**.
Every paid order then queues a buyer-stamped copy of that product's PDF
deliverables (bundles: stamped when the bundle or the file's own product
has it on; non-PDF files are never touched). The stamped copy is cached
in R2 per order item; the original file is never modified. Downloads
serve the stamped copy when one exists and the original otherwise —
while a stamp is still preparing, and if stamping turns out to be
impossible, the buyer simply gets the original, so nobody is blocked.
The thank-you page and delivery email say when a personalised copy is
ready or still preparing. Per-order status (pending / processing /
ready / unsupported / failed, with the reason) and a **Regenerate**
button live on the order page; regenerating after changing the settings
below re-stamps with the new look, and the old stamped copy keeps being
served until the new one is ready.

Settings: stamp text template (`{{email}}`, `{{order_number}}`,
`{{order_id}}`, `{{store_name}}`, `{{product_title}}`, `{{date}}`),
position (diagonal + footer, diagonal only, footer only), diagonal
opacity % (the footer stays at least 40% so it remains legible),
diagonal font size (footer size derived; both shrink to fit the page),
and size/page guards — PDFs over either guard are served unstamped with
the reason shown on the order.

**Supported PDFs, honestly:** unencrypted PDFs with a classic xref
table or an xref stream, including page/resource dictionaries
compressed in FlateDecode object streams — most ebook/report
generators, Word, modern pdfTeX/LaTeX, qpdf/Adobe optimized output,
browser print-to-PDF and similar exports, including linearized files.
**Not supported** (detected, original served, reason in admin):
encrypted/password-protected PDFs (upload an unencrypted copy),
object streams with non-Flate filters, corrupt files, and PDFs over
your guards. Rotated pages are stamped in
unrotated page space, so a footer can land on a side edge. Stamp text
is WinAnsi (Helvetica): characters outside WinAnsi become `?`. This is
a sharing deterrent, not DRM — a determined buyer can remove it.

**CPU limits:** stamping parses the whole PDF in the Worker. The free
plan allows about 10ms CPU per invocation, which is not enough for big
PDFs; **Workers Paid is recommended** for watermarking beyond a few MB
or a few dozen pages. Guidance: under ~10MB / ~200 pages on Paid,
smaller on free. Jobs run on the existing queue with a cron sweep as
the safety net, so a CPU-killed job retries instead of failing the
order.

## Updates (Settings → Updates)

Shelfstack shows its current version in the admin footer, in
Settings → Updates and at `/api/health`. When update checks are on, it
asks GitHub for the latest release of the configured repo
(`owner/repo`; the default `shinchan1907/shelfstack` is the upstream repo —
set it to the upstream repo you deployed from), falling back to the
highest version tag when there are no releases. The result is cached in
KV, so automatic checks (cron + admin visits) hit GitHub at most once a
day; **Check for updates now** forces one. A newer version shows a
banner in admin with the release/changelog link and Sync fork
instructions; dismissing hides it for that version only. There is no
auto-update: back up (Admin → Backup), sync your fork on GitHub, and
redeploy (migrations run as part of the deploy). A private repo, a repo
with no releases/tags, or GitHub being unreachable shows "could not
check" in Settings only — no banner. Turn checks off entirely with the
toggle if you prefer to watch releases yourself.

## Demo store (Admin → Demo store)

One-click sample data for exploring a fresh store: a main product with
order bump + post-purchase upsell, a lead magnet with a sequence step,
a license product, a geo pricing rule, testimonials clearly labelled
as sample text, a countdown, the `DEMO10` coupon, generated SVG covers
and sample download files. Seeding turns test mode on (remembering the
previous value) and shows a DEMO banner on the storefront and in admin
while demo data is active. Seeding is idempotent. Removal requires
typing `REMOVE DEMO` and deletes exactly the registry-tracked seeded
rows/files — owner data is never touched; a demo product with order
history is archived instead of deleted so order records stay intact,
and test mode is restored. If you edited a demo product into a real
one, copy it to a new product before removing demo data.

## REST API keys (Admin → API keys)

Create Bearer keys (`ss_live_…`) for `/api/v1/*`: products, orders and
customers reads, coupons read, and product/coupon creation. Scopes are
`read` (GET) and `read + write` (also POST); keys can expire, show
last use, and be revoked with immediate effect. The plaintext key is
shown once and stored only as a SHA-256 hash plus a display prefix.
Lists use `?limit` (1–100, default 50) + `?offset` and return
`{data, pagination:{limit, offset, total}}`; errors are
`{error:{code, message}}` (400/401/403/404/409/429). Rate limit is 120
requests/minute per key. Responses never contain secrets, and API keys
are excluded from backups — recreate them after a restore. Full
reference with curl examples: `site/api-webhooks.html`.

## Outbound webhooks (Admin → Webhooks)

Subscriptions POST signed JSON to your endpoints on `order.created`,
`order.paid`, `order.refunded`, `lead.created`, `lead.confirmed`,
`license.activated` and `checkout.abandoned`. URLs must be https
(`http://localhost` is allowed only while test mode is on, and stops
receiving when test mode goes off); URLs with credentials and cloud
metadata hosts are rejected. The signing secret (`whsec_…`) is shown
once, stored encrypted, and can be rotated (old secret stops working
immediately). Deliveries carry `X-Shelfstack-Event`,
`X-Shelfstack-Delivery`, `X-Shelfstack-Timestamp` and
`X-Shelfstack-Signature: sha256=<hex>` (HMAC-SHA256 of
`<timestamp>.<raw body>`); verify against the raw body and reject
timestamps older than 5 minutes. Events are deduplicated per event +
entity (per refund / per activation where repeats are legitimate) and
only delivered to subscriptions that exist and are enabled at emit
time. Delivery runs on the existing queue with exponential backoff,
max 5 attempts; the delivery log shows status, HTTP code, attempts and
error, with replay (same event id, fresh attempt budget) and a test
ping that works while a subscription is disabled. Payloads never
contain secrets, gateway payment IDs, download tokens or license keys.

## Promotions (Admin → Promotions)

One discount engine for automatic offers and codes. Templates:
percent code, spend tiers, payment offer. The builder is
When (conditions) / Then (discount) / Limits / Stacking.

- Evaluation order is fixed and server-side: geo/PPP price, then
  automatic rules, then the buyer's code, then gateway/payment
  offers last. Inside a stage: priority (lower first), then more
  specific rules, then id. Tax is computed on the discounted amount.
- Stacking: **stackable** compounds on the remaining balance;
  **exclusive** applies and blocks lower rules in its scope;
  **best of** compares rules in its scope against the same starting
  balance and applies only the largest. Scope is the stack group,
  or the stage (automatic/code/gateway) when no group is named — so
  a coupon does not block a payment offer unless you group them.
- Conditions: products, exclude bump, minimum eligible subtotal
  (pre-discount, per currency), currency, country / country group,
  gateway, payment instrument, first paid order, new/returning
  customer, email domain. Schedule start/end are UTC.
- Actions: percent off, fixed amount per currency (never
  FX-converted — configure each currency you sell in), spend tiers
  (`USD 50 10%`, `USD 100 fixed 15` per line; highest qualifying
  tier wins), maximum discount cap, minimum remaining payable.
- Limits: total and per-email redemptions are reserved atomically
  at checkout for 30 minutes, so concurrent buyers cannot oversell
  a limited offer. Reservations release on failure/abandonment/
  expiry and redeem on payment. TEST orders never consume limits.
- Payment offers: gateway-level rules (for example 5% via
  Razorpay) work because the order is bound to that gateway.
  Instrument rules (UPI vs card inside one gateway) cannot be
  enforced yet — the gateway session is not restricted to one
  instrument — so they save with a warning and do not apply. Do not
  advertise an instrument discount until enforcement exists.
- Quotes carry a signed fingerprint; if prices or rules change
  between quote and checkout, the buyer is asked to review the new
  total instead of being silently charged a different amount.
  Invalid codes always show one generic error, and repeated failed
  code attempts are throttled.
- Legacy coupons (Admin → Coupons, REST API, backup import,
  exit-intent, demo `DEMO10`) are exclusive code promotions in this
  engine and keep working unchanged. Applied discounts snapshot
  onto the order (Admin → Orders → order detail).
- The simulator (Admin → Promotions → Simulator) runs the exact
  checkout pipeline for a product/code/gateway/country/email and
  explains every applied and rejected rule. Use it before
  activating a rule; 100%-off and exclusive-conflict warnings also
  show on the promotions list.

## Light inventory (Admin → Inventory, per product)

Opt-in per product (Products → edit → Inventory). No locations,
variants, purchase orders or POS.

- Fields: SKU (unique, case-insensitive), GTIN/UPC/EAN (8/12/13/14
  digits with a valid check digit, unique), track stock, stock on
  hand, low-stock threshold, allow backorders, show available count
  on the product page (off by default; the count is only shown when
  you enable it).
- Available = on hand − reserved. Checkout reserves tracked stock
  for 30 minutes before the gateway session; if any item cannot be
  reserved the buyer gets a sold-out answer and no payment is
  created. Payment commits the reservation (on hand and reserved
  both drop); failure, cancellation or expiry releases it (cron +
  lazy sweep on quote). A late payment after expiry re-reserves if
  stock allows, otherwise the order is flagged
  `paid_needs_attention` in Admin → Ops instead of silently
  fulfilling. Bumps and funnel offers reserve independently.
  Bundles reserve the bundle product itself in v1.
- Every stock change appends to the movement ledger (Admin →
  Inventory → Recent stock movements) with a reason; manual
  adjustments there (or in the product editor) write a movement too.
- Low stock: when available crosses down to the threshold you get
  one dashboard alert and one email; restocking above the threshold
  re-arms the alert for the next crossing.
- Sold out (tracked, zero available, no backorders): the product
  page disables purchase, shows "Sold out", and structured data
  reports `OutOfStock` with SKU/GTIN. Backorder products keep
  selling at zero available.
- Refunds do not release a promotion redemption (a refunded buyer
  cannot reuse a limited code) and do not auto-restock inventory;
  restock manually in Admin → Inventory with a reason when the item
  is back and resellable, which writes the movement ledger entry.
