# Deployment guide

## One-click (public launch onwards)

1. Enable R2 on your Cloudflare account first (dashboard → R2 → Enable
   R2). Free tier is enough; skipping this is the most common deploy
   failure.
2. Click **Deploy to Cloudflare** in the README.
3. Name the project and set `MASTER_ENCRYPTION_KEY`
   (`openssl rand -base64 32`). Never change this key after setup — it
   encrypts the gateway and email credentials you save in admin settings.
4. Cloudflare clones the repo to your GitHub, provisions D1, R2, KV and
   the email queue from `wrangler.jsonc`, runs database migrations via
   the `deploy` script, and deploys the Worker.
5. Visit the `*.workers.dev` URL and finish the setup wizard.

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
