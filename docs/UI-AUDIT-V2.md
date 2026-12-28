# Shelfstack UI/UX Audit v2 — v0.10.0 → v0.11.0

Date: 27 Dec 2026. Trigger: owner feedback on the deployed v0.10.0 —
"UI still boring" — asking for a unified, world-class SaaS-grade
interface (Shopify-calibre admin, creator-store storefront) instead of
another polish pass.

Method: 24 expert lenses reviewed the v0.10.0 admin, storefront,
checkout and docs surfaces (code + rendered pages). This document is
the synthesis of those lenses and the binding design language for
v0.11.0. It supersedes the visual direction in `docs/UI-AUDIT.md`
(v0.10.0); the v0.10.0 functional wins (password UX, grouped nav,
onboarding, settings badges) are kept and built on.

## The 24 lenses and their headline findings

1. **Brand identity** — No logo, no mark, generic stone palette. The
   product looks like a template, not a product. Needs a mark, a
   wordmark voice, and one memorable colour story.
2. **Typography** — One weight of system sans everywhere; headlines
   have no character. Admin wants density, storefront wants editorial
   warmth. Two type voices, one scale.
3. **Colour system** — Ad-hoc hexes, near-black sidebar slab, amber
   used as a primary. Needs semantic tokens, a warm paper ground, and
   amber demoted to highlight-only.
4. **Spacing & layout rhythm** — Inline `margin-top:18px` everywhere;
   no spacing scale, cards float at random depths. Needs 4pt tokens
   and a shadow/border policy (static admin cards: border only).
5. **Iconography** — Mixed stroke weights, emoji/glyph leftovers
   (stars, download arrow, book placeholder, ✅/❌). One 24-grid,
   stroke-1.8 icon system; zero emoji in UI.
6. **Motion** — Transitions are one-off; hover states fire on touch;
   no press feedback. Needs motion tokens, `(hover:hover)` gating,
   active scale, reduced-motion respect (already present, keep).
7. **Admin information architecture** — 22 flat items across 5 groups
   all shout equally. Daily tools (Dashboard/Products/Orders) must
   dominate; Configure/System should collapse; counts/badges where
   cheap (pending orders, setup incomplete).
8. **Command & search** — No way to jump anywhere; 22 pages means
   hunting. A Cmd+K palette over every page + key actions is table
   stakes for modern SaaS admin.
9. **Dashboard & KPIs** — All-time zeros, no period, no deltas, no
   sparklines; a new store sees four dead cards. Needs a fixed
   4-KPI hero band (net revenue, orders, AOV, conversion) with
   period switch (7/30/90), previous-period deltas, sparklines, and
   a zero-state that teaches instead of reporting zeros.
10. **Data visualisation** — Revenue bars with no gridlines, y ticks,
    previous-period comparison or tooltip. Chart must read like an
    analytics product, with an accessible text summary.
11. **Tables & lists** — No search/filter, no pagination counts,
    numbers left-aligned, status as raw lowercase text, mobile
    overflow. Needs table-wrap, sticky thead, tabular numerics,
    dot-pill statuses, server-side search/filter, mobile card rows.
12. **Forms & inputs** — Global `input` selector forces width hacks
    on checkboxes/radios (`style="width:auto"` everywhere); hints not
    wired with `aria-describedby`; secret saved-state lives only in
    placeholder. Needs scoped selectors, 44px check rows, field
    grids, visible saved-status.
13. **Product editor** — One 10-card scroll; status/type/slug buried;
    funnel/licence/lead/watermark cards compete with title/price.
    Needs two-column main + 320px rail, segmented status, slug with
    `/p/` prefix + copy, SEO preview, collapsed advanced sections
    with status chips, sticky dirty save bar.
14. **Settings** — Top tab strip wraps and scrolls away; sections
    lack anatomy (header/body/footer); no danger zone; save bar
    always visible even when clean. Needs left subnav (desktop) /
    scroll-snap chips (mobile) covering every section, dirty-only
    save bar.
15. **Mobile admin** — Hamburger-only navigation; topbar wastes the
    thumb zone. Needs a 5-slot bottom nav (Dashboard, Products,
    Orders, Analytics, More) and a proper drawer sheet (scrim,
    inert, focus trap, scroll-lock) for the rest.
16. **Dark mode** — Follows OS only, hardcoded colours leak (white
    checklines, grey code blocks), toast contrast untested. Needs a
    tri-state toggle (system/light/dark) persisted in a cookie and
    server-rendered (`data-theme`, theme-color meta, no FOUC), with
    complete semantic tokens.
17. **Accessibility** — Focus ring single; input borders too light
    for AA non-text contrast; prose links colour-only; palette/drawer
    need full keyboard + aria. Double-ring focus, `#78716c` input
    borders, underlined prose/footer links.
18. **Storefront home** — Bare hero + uniform grid; no creator
    identity, no featured product, price hierarchy weak, whole card
    not clickable. Needs creator header (avatar/logo, serif name,
    bio), featured first product wide card, price pill, one discount
    signal, real-only rating line.
19. **Product page (PDP)** — Mobile order is image-first; buy box
    repeats countdown in three places; sticky bar always on.
    Mobile-first order: eyebrow, title, subhead, rating, price,
    3 benefits, guarantee line, CTA, trust, then image. Desktop:
    1fr + 380px sticky buy panel with spec rows. Sticky bar only
    after the main CTA scrolls out, mobile only. One countdown
    placement. Closing CTA repeat.
20. **Checkout** — Totals start as "Calculating…" (client-fetched);
    summary below the form on mobile; gateway radios are bare text;
    coupon always open; email errors only on submit. Needs
    server-rendered totals + "Pay {total}", collapsible mobile
    summary above the form + sticky bottom total/pay, payment
    method cards with consequence sublabels and dynamic CTA,
    collapsed coupon, blur validation + typo suggestion + inline
    aria errors, trust stack under pay, one compact terms line
    (consent checkbox kept — legal behaviour unchanged).
21. **Thank-you / delivery** — Download, licence key and resend are
    scattered; emoji download arrow. Needs the download / copy-key /
    resend trio as first-class actions with SVG icons.
22. **Empty states & feedback** — Empty states are bare text in a
    table cell; toasts sit under mobile chrome. Needs an
    `emptyState` component (icon disc, title, why, CTA tiers) and
    toast/save-bar placement above the bottom nav.
23. **Performance budgets** — Inline CSS/JS grows unchecked per
    release. Budgets must be asserted in smoke (CSS and per-page JS
    ceilings) so the redesign cannot bloat the Worker payload.
24. **Trust, honesty & compliance** — Ratings/social proof must stay
    real-only; "kept 100% vs platform fee" counter only from real
    orders and labelled as an estimate; owner theme colours must
    still win on the storefront; CSP nonce, consent gating and
    server-rendering are non-negotiable. No fake seeds, ever.

## Design language: "the independent shop counter"

Warm, ledger-and-paper, quietly premium — a well-kept independent
shop, not a fintech dashboard.

- **Colour:** warm paper `#FAF7F0`, ink `#1C1917`, deep ochre
  `#92400E` (primary accent), shelf amber `#F59E0B` for highlights
  only (logo book, sparkline dot, active markers), ledger sage for
  success. Semantic tokens for surface/border/muted/success/warn/
  danger in light and dark; no hardcoded leaks.
- **Logo:** three shelf planks + one amber book in an ink rounded
  tile (inline SVG; favicon as data-URI; used in admin, setup,
  login). Lowercase `shelfstack` wordmark.
- **Type:** system sans for UI; Georgia serif display headlines on
  storefront + docs hero only. Scale 12/14/16/18/20/24/32, weights
  400/600/700. Admin density: 13–14px UI, 36–40px controls desktop,
  44–48px mobile, inputs 16px (stops iOS zoom).
- **Space & shape:** 4pt spacing tokens; radius 6/8/12/16; pill only
  for badges. Warm layered shadows xs/sm/md/lg; static admin cards
  are border-only, no shadow.
- **Motion:** 120/180/240ms, `cubic-bezier(.22,1,.36,1)`; hover
  gated behind `(hover:hover)`; active `scale(.985)`;
  `prefers-reduced-motion` honoured.
- **Icons:** one system — 24 grid, stroke 1.8, sizes 16/18/20/24/32.
  No emoji anywhere in UI (stars, checks, download, placeholders all
  become SVG).
- **Empty states:** `emptyState` component — icon disc + title +
  why + CTA (primary/secondary tiers).

## Surface plans

### Admin shell
Light neutral 240px sidebar (not a near-black slab) with ink logo,
collapsible Configure/System groups, prominent primary items,
count/status badges, neutral filled active pill. 56px topbar: store
identity + Live/Test dot pill, Cmd+K search trigger, View store,
dark-mode tri-state toggle (cookie `shelfstack_admin_theme`,
server-rendered `data-theme` + theme-color, no FOUC), account/logout.
Command palette dialog: all 22 pages + actions (new product, new
coupon, view store, backup, log out), filter, arrows/enter/esc,
full aria. Mobile: 5-slot bottom nav + drawer sheet with
scrim/inert/focus-trap/scroll-lock; save bar and toast sit above
the bottom bar.

### Dashboard
Hero KPI band, fixed 4: net revenue, orders, AOV, conversion — each
with delta vs previous period and a sparkline; period segmented
control 7/30/90 via server query param. Revenue chart with
gridlines, y ticks, previous-period dashed line and tooltips.
Funnel bars, recent orders/activity, top products. Onboarding:
next step primary, required vs optional split, collapses when
complete; zero-state suppresses zero cards behind a ghost preview.
Exception banners only (email/payment not configured). "Kept 100%"
counter vs a 5% platform fee, computed from real paid orders and
labelled an estimate.

### Product editor
Two-column: main + 320px rail. Rail: status segmented control,
type, slug with `/p/` prefix + copy button, SEO preview. Main
cards: title/description, unified media, pricing with currency
prefix + discount hint, deliverables promoted. Funnel/advanced in
collapsed `<details>` with status chips. Sticky save bar appears on
dirty; header Preview/Save.

### Tables & settings
`table-wrap`, sticky thead, right-aligned tabular numerics, status
dot-pills in sentence case, server-GET search/filter for
products/orders/customers, pagination with counts, row primary
action, mobile card rows for primary lists. Settings: left subnav
desktop / scroll-snap mobile covering **all** sections, card
anatomy header/body/footer, danger zone, secret saved-status
outside the placeholder with show-typed toggle, dirty-only save
bar. Forms: scoped input selectors, 44px `.check` rows, field
grids, `aria-describedby` hints.

### Storefront
Creator/store header with avatar initial or logo, serif display
name, bio/tagline. Featured first product as a wide card; grid
cards whole-card links with price pill, real-only rating line, one
discount signal. PDP per lens 19; checkout per lens 20; thank-you
per lens 21. Premium spacing/type throughout; owner theme variables
still win over every default.

## Non-negotiables (preserve)

All features and behaviour; CSP nonce on every script/style;
theme-editor owner colours; WCAG AA; server-rendered pages; no fake
seeds or invented social proof; consent gating; terms-consent
checkbox at checkout; CSS/JS budgets asserted in smoke.

## Verification

Typecheck, fresh migrations, full smoke (extended with palette,
dark toggle/cookie, bottom nav, KPI/delta/sparkline, editor rail,
table filters, checkout server totals, PDP order, size budgets,
no-emoji checks). Headless-Chromium screenshots of dashboard,
products, product editor, orders, settings, home, PDP, checkout,
login/setup — desktop + mobile — inspected and iterated before
push.
