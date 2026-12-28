# UI Audit V3 — v0.14.0 overhaul

Scope: admin information architecture, admin palette, storefront
themes, and a technical correctness audit. Reference points:
Shopify (index/detail/configure separation, dense tables, one
primary action), ClickFunnels/Kartra (funnel objects get their own
views, sequence editor is not buried in a list page), Wix (theme
gallery → palette → customizer with live preview).

## Principles applied

1. **One page, one job.** Index (list), detail, edit, configure and
   report are separate views. Mega-pages became tab bars
   (`adminTabs` in `src/lib/html.ts`): plain `?tab=` links, deep-
   linkable, scrollable on mobile, work without JS where the split
   is server-rendered.
2. **Primary action obvious, advanced disclosed.** Create/save sits
   in the page head or a sticky save bar; secondary machinery lives
   behind tabs or `<details class="adv">`.
3. **Explanatory walls cut to one line.** Long compliance/how-it-
   works paragraphs became one-line purpose text under the title
   plus short hints at the field. Full detail stays in docs.
4. **Editors keep one POST.** Product/integrations/settings forms
   use in-form tab panels (`data-tab-panel`) so tabbing never drops
   fields on save; the form is `novalidate` so a required field on
   another tab cannot block submit invisibly — server validation
   is authoritative.

## Tab map

| Page | Tabs |
|---|---|
| Leads | **Leads** (list only: search/filter/export) · Magnets · Sequences (editor) · Analytics · Forms & embed |
| Theme | Gallery · Customize (live preview) · Custom code |
| Product editor | Details · Media & files · Pricing & stock · Funnel · Advanced (+ publish rail always visible) |
| Order detail | Overview · Refunds · Delivery & emails |
| Analytics | Overview · Funnel · Sources · Products (range preserved across tabs) |
| Discounts | Discount codes (`/admin/coupons`) · Automatic discounts (`/admin/promotions`) · Simulator — one tab bar across all three, nav renamed to match |
| Inventory | Stock · Movements |
| Testimonials | All · Add/Edit · Import CSV |
| Countdowns | Global timer · Per-product · Configured |
| Geo pricing | Pricing rules · Exchange rates · Settings |
| Licenses | Keys · Pools · Generate/import |
| Integrations | Overview (health) · Analytics & search · Marketing pixels · Custom code |
| Developer | API keys · Webhooks (Subscriptions · Deliveries) · Demo store |
| Security | Password · Two-factor · Sessions · Audit log |
| Backup & data | Export · Import/restore |
| Ops | Needs attention · Reconciliation · Webhook log · Error log |
| Policies | One tab per policy (server-rendered, one editor at a time) |
| Settings | Existing subnav kept, restyled to the new palette |
| Dashboard, Products, Orders, Customers, Pages | Single-job lists/detail — no tabs needed; filter bars + dense tables |

Old POST endpoints are unchanged. `?edit_step=` deep-links into
Leads → Sequences; junk `?tab=` values fall back safely.

## Admin palette (v0.14)

The warm paper/ochre admin read as decorative rather than
operational. Admin now uses refined neutrals + one accent:

- Light: bg `#F6F7F9`, surface `#FFFFFF`, ink `#0F172A`,
  muted `#475569`, border `#E2E8F0`, accent indigo `#4338CA`.
- Dark: bg `#0B1220`, surface `#111827`, text `#E2E8F0`,
  muted `#94A3B8`, border `#1E293B`, accent `#A5B4FC`.
- System font, 14px admin, tabular numerals, 38px inputs,
  8–10px radius, subtle shadows, indigo focus rings, accent well
  under 10% of screen area. Sidebar is white/slate with an indigo
  active state; mobile keeps the bottom nav + scrollable tabs;
  tables collapse to cards on small screens.
- Storefront colours are untouched by the admin palette: owner
  theme variables still win on home/PDP/checkout, and the admin
  never loads theme/custom code (no lock-out risk).

## Storefront themes

Four themes (layout + typography via `body.theme-*`), each with
five curated palettes applied in one click from Theme → Gallery:

- **Classic** — serif headlines, soft cards. Palettes: Ochre
  paper, Forest, Navy, Plum, Clay.
- **Minimal** — narrow column, flat cards, left-aligned hero.
  Mono, Slate, Sage, Sand, Night (dark).
- **Bold** — uppercase heavy headlines, hard shadows, big
  buttons. Volt, Cobalt, Crimson, Lime punch, Violet.
- **Editorial** — magazine serif, ruled lines, outline buttons.
  Ink & cream, Burgundy, Deep teal, Ochre, Charcoal.

Customize tab: colour pickers + hex inputs (invalid hex is
rejected with an error, never silently replaced), heading/body
font pairing (system stacks only), corner radius, button style
(solid/outline/pill), header style (standard/centered/minimal),
card style (shadow/bordered/flat), density, announcement bar,
logo/tagline/footer — with a live-preview iframe that applies
unsaved colours/styles before saving. Switching theme/palette
never touches products, content or custom CSS; hand-edited
colours mark the palette as custom. Home, PDP and checkout all
respect the theme; custom CSS still applies (and is still
stripped on sensitive surfaces as before).

No schema migration: theme choices are settings keys
(`theme_id`, `theme_palette`, `theme_heading_font`,
`theme_radius`, `theme_button_style`, `theme_header_style`,
`theme_card_style`, `theme_density`) with safe fallbacks, so
older databases upgrade by deploying.

## Technical audit — ranked findings

Fixed in v0.14 (each with smoke regression):

1. **Money parser invented prices** (`parseMoneyToMinor`): it
   stripped non-digits, so `abc`/empty became 0 (free product),
   `-5` became +5.00, `1e3` became 13.00, and float rounding
   turned 2.675 into 267 minor. Now a strict decimal parser:
   invalid → `null` (callers already reject), decimal half-up
   past 2dp on the string. Currency symbol/commas still tolerated.
2. **Stock adjust could go negative / below reserved, and raced**
   (`adjustStock`): negative on-hand was stored, on-hand below
   the reserved count produced negative "available", and the
   read-modify-write could overwrite a concurrent reserve. Now
   validated + compare-and-swap update; the admin surfaces the
   error instead of swallowing it.
3. **Backup restore lost configuration**: export included
   settings but import ignored them, and product import dropped
   SKU/GTIN/stock fields. Import now restores an allowlist of
   non-secret storefront settings (theme/store/geo/consent;
   never secrets, test/demo mode, cache version or custom JS —
   re-enable that deliberately) and round-trips inventory fields.
4. **Coupon validation gaps**: percent >100, NaN max-redemptions
   (500 at the DB bind) and unparseable expiry dates were stored.
   Now validated with a visible error.
5. **LIKE wildcard search**: `%`/`_` in admin search (products,
   orders, customers, leads, licenses) matched everything. Now
   escaped with `ESCAPE '\'`.
6. **Theme colour validation**: invalid hex silently fell back.
   Now rejected with an error and nothing saved.
7. **Dark-mode theme-color** server replace still targeted the
   old warm hex values, so it never applied. Updated to the new
   palette.
8. **Partial theme saves**: tab forms would have wiped fields
   from other tabs under the old write-everything POST. Partial
   saves write only submitted fields (checkbox markers); legacy
   full-form posts keep original behaviour.
9. **Screenshot pass caught two UI bugs**: the customizer live
   preview iframe was blocked by `frame-ancestors 'none'` /
   `X-Frame-Options: DENY` (storefront is now frameable
   same-origin only; admin/sensitive stay unframeable), and the
   tab-panel script hid every panel on pages with two tab bars
   (Webhooks) because it took the first bar's key as initial.
   It now only manages links whose key has a panel. Wide admin
   tables also scroll inside their card instead of overflowing
   on mobile.

Verified already-correct (no change): atomic stock reservation/
commit/release, atomic promotion redemption limits, download
grant caps (conditional increment), webhook dedupe keys +
idempotent order completion, email outbox claiming with stale-
claim recovery + suppression checks, purchase analytics events
are server-only (client beacon allowlist excludes purchase),
CSRF + origin checks, CSP nonce handling, cache-version
invalidation on admin writes, CSV formula-injection guards.

Deferred (honest list):

- `APP_VERSION` var in `wrangler.jsonc` still says 0.11.0; the
  app reports its version from code (`FALLBACK_APP_VERSION`),
  so this is cosmetic, but the var should be bumped or removed
  in a config-touching change.
- Analytics/product-editor tab panels render all sections and
  hide inactive ones client-side (keeps one POST + range state);
  server-splitting them is possible but would complicate form
  state for no user-visible gain.
- No live FX, no external fonts — deliberate, documented.
- Perf: stylesheet is one versioned immutable asset; admin pages
  are server-rendered with bounded queries. No budget regression
  measured; a formal Lighthouse budget in CI is future work.

## Verification

- Typecheck clean; fresh migrations 0001–0013 apply cleanly.
- Smoke suite extended with v0.14 checks: leads default list-only,
  every tab route, gallery/customizer/code, theme switch +
  palette + customizer reflected on home/PDP, invalid colour
  rejected, invalid price/coupon/stock rejected, LIKE literal,
  backup settings round-trip, admin unframeable while the
  preview frame is allowed. **635/635 checks pass** (fresh DB,
  migrations 0001–0013).
- Screenshots: 80 captures (32 admin views + 4 themes ×
  home/PDP, desktop + mobile) in
  `~/workspace/shelfstack-screenshots-v014/`, inspected;
  defects found were fixed and recaptured.
- `check-docs` clean (14 pages, 280 internal refs);
  `secret-scan` clean.
