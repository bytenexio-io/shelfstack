# Contributing

The project is in private development until public launch. After launch:

- Open an issue before large changes so direction can be agreed first.
- Keep the single-Worker architecture: no extra services, no
  multi-tenancy. Every feature must work for a stranger deploying on
  Cloudflare's free tier via the deploy button.
- All customisation belongs in admin settings, never in code forks.
- Money is integer minor units. Checkout totals are recomputed
  server-side. Webhook handlers are idempotent.
- Run `npm run typecheck` and the smoke test before opening a PR.
