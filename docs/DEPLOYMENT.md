# Deployment guide

## One-click (public launch onwards)

1. Enable R2 on your Cloudflare account first (dashboard → R2 → Enable
   R2). Free tier is enough; skipping this is the most common deploy
   failure.
2. Click **Deploy to Cloudflare** in the README.
3. Name the project and set `MASTER_ENCRYPTION_KEY`
   (`openssl rand -base64 32`). Never change this key after setup — it
   encrypts the gateway and email credentials you save in admin settings.
   Also set `SETUP_TOKEN` (another random secret) if the deploy flow
   lets you add secrets up front — see "First-run setup security".
4. Cloudflare clones the repo to your GitHub, provisions D1, R2, KV and
   the email queue from `wrangler.jsonc`, runs database migrations via
   the `deploy` script, and deploys the Worker.
5. Visit the `*.workers.dev` URL and finish the setup wizard
   **immediately** — see the setup window below.

## First-run setup security

The first visitor to a fresh deployment could otherwise claim the
admin account, so setup is gated:

- **Recommended:** set a `SETUP_TOKEN` secret on the Worker before
  (or immediately after) deploying, before sharing the URL:
  `wrangler secret put SETUP_TOKEN` (any long random value). The
  setup page then requires that token, with no time limit.
- **Without a token**, setup is only open for **30 minutes after
  first boot** (recorded in KV + D1), rate-limited, with a warning on
  the page. Finish setup as soon as the deploy completes.
- If the window closes first, setup locks. Recovery: set
  `SETUP_TOKEN` as above, redeploy (or wait for the secret to
  propagate), reload `/setup`, and enter the token.
- Exactly one admin account can ever be created; a second setup
  attempt is rejected even with the token. You can remove
  `SETUP_TOKEN` after setup, or leave it — it does nothing once an
  admin exists.

## Health checks

`GET /api/health` is public and shallow — `{"ok":true,"version":"…"}`
only, no database reads — so external uptime monitors can poll it
freely. Detailed health (migration level, which integrations are
configured, never secret values) lives at `GET /api/health?detail=1`
and requires an admin session or a `HEALTH_TOKEN` secret sent as
`x-health-token: …` (or `Authorization: Bearer …`).

## TEST MODE warning

TEST MODE enables a simulated gateway that completes checkouts for
free and issues real download links. TEST orders are segregated and
never count as revenue, but anyone who finds the store while it is on
can take your products. Enabling it while a live gateway is
configured therefore needs an explicit confirmation in Settings.
Turn it off before selling, and check Admin → Orders
(`?gateway=test`) if you suspect it was left on.

## CI minutes and storage caution

`.github/workflows/ci.yml` runs on pushes to `main` and pull
requests: secret scan, typecheck, docs check, migrations from
scratch, and the full smoke suite against a local Worker. It is one
lean job with no artifact uploads and npm caching only, but it still
consumes GitHub Actions minutes (the smoke run takes a few minutes)
and a little cache storage. On free plans that quota is finite, and
**every fork inherits the workflow** — if you fork Shelfstack and do
not need CI, disable Actions in your fork (Settings → Actions) or
delete the workflow, so syncs do not burn your minutes. Do not add
artifact uploads or a build matrix without checking the quota impact
for fork owners.

## Queue / DLQ visibility

Email and background jobs run on Cloudflare Queues. Queue and
dead-letter-queue depths are not readable from inside the Worker;
check Workers → Queues in the Cloudflare dashboard. Admin → Ops
shows the needs-attention panel (flagged orders, failed webhooks,
stuck email, cron heartbeat), and poison queue messages are written
to the Ops error log on their final attempt instead of vanishing.

## Custom domain

Workers & Pages → your Worker → Settings → Domains & Routes → Add.
If the domain's DNS is on the same Cloudflare account, records and TLS
are automatic.

## Updates

Your deployed repo is your fork. The admin panel checks the repo
configured in **Settings → Updates** (default `shinchan1907/shelfstack`,
a placeholder — point it at the upstream repo you deployed from) for a
newer GitHub release at most once a day, and shows a dismissible banner
with the changelog link when one exists. It never updates itself.
To update: download a backup first (Admin → Backup), click **Sync fork**
on GitHub (or `git fetch upstream && git merge upstream/main`), then
redeploy. Workers Builds redeploys automatically and migrations run as
part of the deploy script. All customisation lives in admin settings,
not code, so syncs stay conflict-free. Do not edit code in your fork
unless you are ready to resolve merge conflicts on update. The current
version is shown in the admin footer, Settings → Updates and
`/api/health`.

## CPU limits and PDF watermarking

Most of Shelfstack fits the Workers free plan. PDF watermarking is the
exception: stamping parses the whole PDF in the Worker, and the free
plan's ~10ms CPU budget per invocation only suits small PDFs. If you
enable watermarking for files beyond a few MB or a few dozen pages,
use **Workers Paid** ($5/month, 30s+ CPU). The size/page guards in
Settings → PDF watermark bound each job either way, and buyers always
fall back to the original file if a stamp cannot be produced.

## Manual deploy (developers)

```bash
npm install
cp .dev.vars.example .dev.vars   # set MASTER_ENCRYPTION_KEY
npm run db:migrate:local
npm run dev                      # http://localhost:8787
npm run smoke                    # in a second terminal
```

For a manual production deploy, create the D1 database, R2 bucket, KV
namespace and queues yourself, put the real IDs in `wrangler.jsonc`,
set the secret with `wrangler secret put MASTER_ENCRYPTION_KEY`, then
`npm run deploy`.

## Docs site (site/)

The documentation in `site/` is plain static HTML/CSS/JS with no build
step. Publish it either way:

- **GitHub Pages:** repository Settings → Pages → Build and deployment →
  Deploy from a branch → branch `main`, folder `/site` (if your Pages
  setup only offers `/` or `/docs`, copy `site/` contents to the Pages
  root in a docs branch).
- **Cloudflare Pages:** create a Pages project from the repository with
  build command empty/none and build output directory `site`.

Run `npm run check-docs` before publishing: it verifies every internal
link, anchor and asset reference in `site/` resolves (external links
are listed, not fetched). The repository name in the docs is the
placeholder `OWNER/REPO` until public launch — replace it, including
in the Deploy to Cloudflare button URL on the install page.
