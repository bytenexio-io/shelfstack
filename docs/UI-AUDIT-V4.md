# UI Audit V4 — v0.15.0 Shopify-grade admin + Cashfree

Owner feedback (28 Dec 2026): the v0.14 indigo/purple admin did not
look right, the default grey sidebar scrollbar looked unfinished,
and the admin should feel like Shopify's — custom, immersive,
polished. Cashfree was also requested as a payment gateway.

No Shopify assets, logo, icons or branding are used. Only layout
and interaction patterns were adopted, implemented in Shelfstack's
own design system (`src/lib/html.ts`, `body.admin` scope so
storefront themes/customizer are unaffected).

## Pattern checklist

| Pattern (reference) | Shelfstack v0.15 |
| --- | --- |
| Dark near-black sidebar, light text | `#1A1A1A` rail, `#E3E3E3` text, `#9E9E9E` group labels |
| Subtle active pill in nav | `#2E2E2E` pill, white text, no coloured left bar |
| White content canvas | `#F1F1F1` page, white cards, `#E3E3E3` borders |
| Neutral grays, black primary | Primary buttons `#1A1A1A`; links/focus `#005BD3` |
| Green only as small accent | Success/status pills `#CDFEE1`/`#0C5132`, setup dot, Live pill |
| 13–14px type | Admin base 13.5px, tabular numerals, 20px page titles |
| Dense tables, thumbnail + status pills | 13px rows, gray header row, pale status pills, thumb radius/border |
| Search-and-filter bar | Filter bars + top Ctrl/Cmd+K search trigger, centred |
| KPI row with delta + sparkline | Dashboard KPIs, green/red delta text, blue sparkline/bars |
| Bar breakdowns | Funnel/analytics bars in chart blue `#2C6ECB` |
| Settings left-nav + grouped cards | 208px subnav, `#E3E3E3` active pill, grouped setting cards, chevron-row style available |
| Store-switcher-style header | Avatar initial + store name + Live/Test pill in topbar; brand block in sidebar |
| Custom scrollbars | Thin rounded thumbs everywhere (webkit + Firefox `scrollbar-width`/`scrollbar-color`); sidebar invisible until hover |
| Immersive polish | Hover/focus transitions, focus rings, toasts (black), skeleton shimmer class, empty states, mobile bottom nav + drawer |

Dark mode keeps the same structure: `#111111` canvas, `#1A1A1A`
cards, `#0A0A0A` sidebar, white primary buttons.

Removed: v0.14 indigo tokens (`#4338CA`, `#6366F1`, `#A5B4FC`)
from admin CSS and the logo/favicon (now black tile, green book).
Storefront theme palettes are owner choices and unchanged.

## Cashfree gateway

- Settings → Cashfree: enable, Sandbox/Production, App ID,
  Secret key (encrypted, masked, step-up on change), webhook URL.
- Checkout (INR only): phone field appears when Cashfree is
  chosen (Cashfree requires a 10-digit Indian mobile number);
  Cashfree.js v3 drop-in, `redirectTarget: "_self"`.
- Return: server re-fetches order + payments; completion only via
  central amount-binding (exact amount/currency/reference).
- Webhook `/webhooks/cashfree`: `x-webhook-signature` =
  base64(HMAC-SHA256(secret, timestamp + raw body)); success
  completes, refund status syncs dashboard refunds, duplicates
  deduped by `cf_payment_id`/`cf_refund_id`.
- Refunds from order page via Cashfree refund API (STANDARD).
- Geo pricing: Cashfree is INR-only like Razorpay/PhonePe.
  Discount gateway rules can target `cashfree`; instrument
  (UPI-vs-card) rules still cannot restrict the instrument inside
  the gateway checkout. Funnel add-ons: prefilled second Cashfree
  checkout reusing the parent order's phone; no one-click.
- Migration `0014_cashfree.sql`: `orders.customer_phone`.
- Limitation: implemented from Cashfree's documented PG API
  (pinned `x-api-version: 2025-01-01`) with signed-payload smoke
  tests. Sandbox end-to-end on a real Cashfree account is still
  required before live money. See `docs/SETTINGS.md`.
