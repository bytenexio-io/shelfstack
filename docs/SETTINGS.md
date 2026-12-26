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
