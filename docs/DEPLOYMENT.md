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

Your deployed repo is your fork. The admin panel checks for new releases
and notifies you; update by clicking **Sync fork** on GitHub. Workers
Builds redeploys automatically and migrations run as part of the deploy
script. All customisation lives in admin settings, not code, so syncs
stay conflict-free. Do not edit code in your fork unless you are ready
to resolve merge conflicts on update.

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
