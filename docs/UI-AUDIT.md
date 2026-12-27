# Shelfstack UI/UX Audit — v0.9.0 → v0.10.0

Date: 27 Dec 2026. Trigger: first real deployment feedback from the owner —
setup password needs confirmation + Caps Lock warning; admin UI feels
boring and confusing; everything must look easy and organised.

> **Public-repo note (27 Dec 2026):** the owner made
> `shinchan1907/shelfstack` public before deploying. The working name
> "Shelfstack" and the AGPL-3.0 licence placeholder are therefore publicly
> visible and should be finalised soon (name/trademark availability was
> never checked). Secret scanning before every push is now critical.

Method: live screenshots of setup, dashboard and PDP on the deployed test
instance, plus a code read of `src/lib/html.ts`, `src/routes/admin.ts` and
`src/routes/store.ts`. Findings ranked by impact on a first-time seller.

## Critical

1. **Password entry is a lockout trap.** Setup has a single password field,
   no confirmation, no show/hide, no Caps Lock signal, no strength feedback.
   A typo here locks the owner out of a fresh store with no recovery path.
   Login and 2FA-disable have the same gaps. There is no change-password
   feature at all.
2. **Admin navigation is a flat wall.** 22 items in two wrapping pill rows,
   no grouping, no icons, no hierarchy. A new seller cannot tell daily
   tools (Products, Orders) from rare ones (Ops, Webhooks). This is the
   single biggest "confusing" driver.
3. **Dashboard is dead on arrival.** Four KPI cards showing zeros and an
   empty orders box. Nothing tells a new seller what to do next: add a
   product, connect payments, connect email, place a test order, share a
   link. First-run guidance is missing exactly where it matters most.
4. **Settings is one long scroll.** Store, payments, email, tax and
   advanced options stacked in a single form with no sub-navigation and no
   visible configured/test/live status per gateway. Finding one field
   means scanning everything.

## High

5. **PDP layout is unbalanced.** Oversized image column, cramped right
   rail, weak price hierarchy, sections (benefits, guarantee, FAQ,
   testimonials) without consistent spacing rhythm. Sticky buy bar can
   cover footer content on mobile.
6. **No design system.** One-off inline styles per page, inconsistent card
   padding, table styling without sticky headers or hover, buttons with
   only primary/secondary variants used ad hoc, no empty-state pattern, no
   toast/flash pattern, no loading state on submit (double-click risk),
   no unsaved-changes warning on long forms.
7. **Checkout lacks orientation.** No step indicator, order summary not
   visually separated, trust signals use emoji (renders inconsistently,
   looks unprofessional), errors not summarised for screen readers.
8. **Home page is a bare list.** No hero, no value proposition, product
   cards without consistent image/price/CTA structure.

## Medium

9. Page titles have no purpose line or primary action; breadcrumbs absent.
10. Header shows no store name, no "View store" link, no version.
11. Tables overflow on mobile instead of scrolling in a contained region.
12. Focus rings exist but form errors are not tied to fields with
    `aria-describedby`; error summary missing.
13. Dark mode: storefront theme tokens exist, admin has no dark tokens.
14. 404/error pages are plain, unbranded, no way back.

## Already good (keep)

- Skip link, focus-visible outlines, semantic landmarks on most pages.
- Consent-gated analytics/pixels, CSP nonce, no inline handlers.
- Edge caching, small JS budget, srcset images with dimensions.
- Masked secrets everywhere; settings never echo credentials.
- Sticky buy bar already respects safe-area inset.

## Redesign plan (v0.10.0)

1. Password UX component used everywhere: confirm field where a password
   is set, show/hide, Caps Lock warning (`getModifierState`), strength
   meter + requirements checklist, correct autocomplete, inline errors
   that keep typed fields, server-side mismatch validation. Add the
   missing change-password flow in Security.
2. Grouped sidebar (Sell / Grow / Content / Configure / System) with SVG
   icons, active state, collapsible mobile nav, store header with View
   store + version, breadcrumbs, purpose line + primary action per page.
3. Design tokens + components: cards, tables, forms, buttons, badges,
   empty states, toasts, confirm dialogs, loading states, unsaved-changes
   warning, AA contrast, reduced motion, admin dark tokens.
4. Dashboard: onboarding checklist with progress and deep links, KPI
   cards, revenue chart, funnel, recent orders, top products, health
   panel, quick actions.
5. Settings sub-navigation with gateway status badges.
6. Storefront: balanced PDP grid with sticky buy box, home hero + product
   cards, checkout steps + summary card, thank-you clarity, branded 404.
7. Verification: smoke extended for password mismatch, nav targets,
   admin pages 200, PDP size budget; screenshots where tooling allows.
