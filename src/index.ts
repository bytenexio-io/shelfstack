import { Hono } from "hono";
import {
  AppEnv,
  Env,
  KV_MIRROR_KEYS,
  adminCount,
  getSettings,
  hashPassword,
  kvMirrorGet,
  kvMirrorSet,
  sessionAdmin,
  timingSafeEqual,
  toHex,
} from "./lib/core";
import {
  RATE_LIMITS,
  csrfTokenForSession,
  cspNonce,
  cspSurfaceForPath,
  ipHash,
  logError,
  rateLimit,
  sameOrigin,
  securityHeaders,
  turnstileConfig,
} from "./lib/security";
import { BASE_CSS, CSS_VERSION, passwordField, simplePage } from "./lib/html";
import { processOutboxMessage } from "./lib/email";
import { processWatermarkJob, runWatermarkSweep } from "./lib/watermark";
import {
  adminFooterHtml,
  appVersion,
  checkForUpdate,
  getCachedUpdate,
  updateBannerHtml,
  updateCacheStale,
} from "./lib/updates";
import { getComplianceSettings, purgeOldEvents } from "./lib/compliance";
import { runAbandonedRecovery } from "./lib/abandoned";
import { runLeadSequences } from "./lib/leads";
import { getIntegrations, integrationCspExtras } from "./lib/integrations";
import { runAnalyticsRollup } from "./lib/analytics";
import { expirePromotionReservations } from "./lib/promotions";
import { expireStockReservations } from "./lib/inventory";
import { store } from "./routes/store";
import { admin } from "./routes/admin";
import { apiV1 } from "./routes/api_v1";
import {
  emitWebhookEvent,
  processWebhookDelivery,
  runWebhookSweep,
} from "./lib/outbound";

const app = new Hono<AppEnv>();

// Outermost middleware: per-request CSP nonce, security headers,
// CSRF token injection into admin HTML, and structured error capture.
// HTML post-processing adds the nonce to every <script>/<style> tag
// (templates never write nonces themselves) and, on admin pages, a
// hidden _csrf field into every POST form plus a csrf-token <meta>
// for fetch() calls. The token is HMAC-derived from the session
// cookie, so injection only happens for authenticated admin pages.
function redactedPath(path: string): string {
  // Route-template-ish path for logs: never log tokens/ids from URLs.
  return path
    .split("/")
    .map((seg) =>
      /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(seg) || /^[0-9a-f]{32,}$/i.test(seg)
        ? ":id"
        : seg,
    )
    .join("/");
}

app.use("*", async (c, next) => {
  const nonce = cspNonce();
  c.set("nonce", nonce);
  const requestId = crypto.randomUUID();
  const startedAt = Date.now();
  try {
    await next();
  } catch (err) {
    await logError(c.env, err, redactedPath(c.req.path), c.req.method, 500, requestId);
    c.res = c.req.path.startsWith("/api/") || c.req.path.startsWith("/admin/api/")
      ? c.json({ error: "Something went wrong. The error has been logged." }, 500)
      : c.html(
          simplePage(
            "Something went wrong",
            "<h1>Something went wrong</h1><p>The error has been logged. Please try again, or contact the store owner.</p>",
          ),
          500,
        );
  }
  // CSP allowlist follows the configured integrations (HTML only;
  // API responses keep the base policy). Custom code enabled by the
  // owner takes the documented https: exception path.
  let cspExtras = {};
  const earlyContentType = c.res.headers.get("content-type") ?? "";
  if (
    earlyContentType.includes("text/html") &&
    cspSurfaceForPath(c.req.path) === "storefront"
  ) {
    // KV mirror first: zero D1 on the edge-cache HIT path.
    const mirrored = await kvMirrorGet(c.env, KV_MIRROR_KEYS.cspExtras);
    if (mirrored) {
      try {
        cspExtras = JSON.parse(mirrored);
      } catch {
        cspExtras = {};
      }
    } else {
      try {
        cspExtras = integrationCspExtras(await getIntegrations(c.env));
        await kvMirrorSet(
          c.env,
          KV_MIRROR_KEYS.cspExtras,
          JSON.stringify(cspExtras),
        );
      } catch {
        cspExtras = {};
      }
    }
  }
  c.header("X-Request-Id", requestId);
  for (const [key, value] of Object.entries(securityHeaders(nonce, c.req.url, cspExtras))) {
    c.header(key, value);
  }
  // Personalized / transactional surfaces are never shared-cached,
  // whatever a handler set. Public pages (home/PDP/policy/sitemap/
  // robots/media) set their own cache headers in the store routes.
  if (
    /^\/(admin|checkout|thank-you|funnel|download|free|test-checkout|recover|reorder|unsubscribe|setup)(\/|$)/.test(
      c.req.path,
    ) ||
    c.req.path.startsWith("/api/")
  ) {
    c.header("Cache-Control", "private, no-store");
  }
  const contentType = c.res.headers.get("content-type") ?? "";
  if (contentType.includes("text/html")) {
    let html = await c.res.clone().text();
    // Cached storefront HTML carries the nonce from when it was
    // rendered; rewrite every nonce to this request's so the CSP
    // header always matches the body, then add nonces where missing.
    html = html
      .replace(/nonce="[^"]*"/g, `nonce="${nonce}"`)
      .replace(/<script(?![^>]*\bnonce=)/g, `<script nonce="${nonce}"`)
      .replace(/<style(?![^>]*\bnonce=)/g, `<style nonce="${nonce}"`);
    // Demo banner (Increment I): while demo data is active, every
    // storefront and admin page says so. Injected per request (not
    // baked into cached HTML), so seeding/removing toggles it cleanly;
    // seed/remove also bump the cache version.
    if (c.req.path !== "/setup") {
      try {
        let demoActive = await kvMirrorGet(c.env, KV_MIRROR_KEYS.demoActive);
        if (demoActive === null) {
          const demoSettings = await getSettings(c.env, ["demo_active"]);
          demoActive = demoSettings.demo_active === "1" ? "1" : "0";
          await kvMirrorSet(c.env, KV_MIRROR_KEYS.demoActive, demoActive);
        }
        if (demoActive === "1") {
          const isAdmin = c.req.path.startsWith("/admin");
          const banner = `<div role="note" style="background:#b45309;color:#fff;text-align:center;padding:10px 16px;font-weight:700;font-size:14px">DEMO STORE — sample data is active and test mode is on. No real money moves.${isAdmin ? ' <a href="/admin/demo" style="color:#fff;text-decoration:underline">Manage / remove demo data</a>' : ""}</div>`;
          html = html.replace(/(<body\b[^>]*>)/, `$1${banner}`);
        }
      } catch {
        // Banner is best-effort; never break pages for it.
      }
    }
    if (c.req.path.startsWith("/admin")) {
      // v0.11 admin theme: tri-state cookie, server-rendered so there
      // is no flash of the wrong theme. theme-color follows suit.
      const themeCookie = (c.req.header("cookie") ?? "").match(
        /(?:^|; )shelfstack_admin_theme=(system|light|dark)/,
      )?.[1] ?? "system";
      html = html.replace('data-theme="system"', `data-theme="${themeCookie}"`);
      if (themeCookie === "dark") {
        html = html.replace(
          '<meta name="theme-color" content="#FFFFFF">',
          '<meta name="theme-color" content="#0B1220">',
        );
      }
    }
    if (c.req.path.startsWith("/admin") && c.req.path !== "/admin/login") {
      // Live/Test mode pill + cheap nav badges (pending orders,
      // setup-incomplete dot), injected per request like the demo
      // banner so every admin page carries them.
      try {
        const shellSettings = await getSettings(c.env, [
          "test_mode", "email_from_address",
          "paypal_enabled", "razorpay_enabled", "stripe_enabled", "phonepe_enabled", "cashfree_enabled",
        ]);
        const testMode = shellSettings.test_mode === "1";
        html = html.replace(
          "<!--ss-mode-pill-->",
          `<span class="mode-pill${testMode ? " test" : ""}" title="${testMode ? "Test mode: no real money moves" : "Live store"}"><span class="dot" aria-hidden="true"></span>${testMode ? "Test" : "Live"}</span>`,
        );
        const pending = await c.env.DB.prepare(
          "SELECT COUNT(*) AS n FROM orders WHERE status = 'pending'",
        ).first<{ n: number }>().catch(() => null);
        if (pending && pending.n > 0) {
          html = html.replace(
            '<span data-nav-badge="orders"></span>',
            `<span class="nav-badge" aria-label="${pending.n} pending orders">${pending.n > 99 ? "99+" : pending.n}</span>`,
          );
        }
        const setupIncomplete =
          !shellSettings.email_from_address ||
          !["paypal_enabled", "razorpay_enabled", "stripe_enabled", "phonepe_enabled", "cashfree_enabled"].some(
            (k) => shellSettings[k] === "1",
          );
        if (setupIncomplete) {
          html = html.replace(
            '<span data-nav-badge="settings"></span>',
            '<span class="nav-dot" aria-label="Setup incomplete"></span>',
          );
        }
      } catch {
        // Shell chrome is best-effort; never break admin pages for it.
      }
      // Update banner (from the KV cache only — no network on page
      // loads) + version footer. A stale cache refreshes in the
      // background, at most once a day.
      try {
        const updateInfo = await getCachedUpdate(c.env);
        const banner = updateBannerHtml(updateInfo);
        if (banner) {
          html = html.replace(/(<main\b[^>]*>)/, `$1${banner}`);
        }
        if (updateCacheStale(updateInfo)) {
          c.executionCtx.waitUntil(
            checkForUpdate(c.env).catch(() => undefined),
          );
        }
      } catch {
        // Banner is best-effort; never break admin pages for it.
      }
      if (html.includes("</main>")) {
        html = html.replace(
          "</main>",
          `${adminFooterHtml(appVersion(c.env))}</main>`,
        );
      }
      const csrf = await csrfTokenForSession(c.env, c.req.header("cookie"));
      if (csrf) {
        c.set("csrfToken", csrf);
        html = html.replace(
          "</head>",
          `<meta name="csrf-token" content="${csrf}"></head>`,
        );
        html = html.replace(
          /(<form\b[^>]*\bmethod="post"[^>]*>)/gi,
          `$1<input type="hidden" name="_csrf" value="${csrf}">`,
        );
      }
    }
    const headers = new Headers(c.res.headers);
    headers.delete("content-length");
    c.res = new Response(html, { status: c.res.status, headers });
    for (const [key, value] of Object.entries(securityHeaders(nonce, c.req.url, cspExtras))) {
      c.header(key, value);
    }
    c.header("X-Request-Id", requestId);
  }
  console.log(
    JSON.stringify({
      level: c.res.status >= 500 ? "error" : "info",
      event: "request",
      request_id: requestId,
      method: c.req.method,
      path: redactedPath(c.req.path),
      status: c.res.status,
      duration_ms: Date.now() - startedAt,
      cache: c.res.headers.get("x-shelfstack-cache") ?? undefined,
    }),
  );
});

// Before setup completes, everything funnels to the setup wizard
// (except health + the wizard itself).
app.use("*", async (c, next) => {
  const path = c.req.path;
  if (path === "/api/health" || path === "/setup" || path === "/api/setup" || path === "/assets/shelfstack.css") {
    return next();
  }
  try {
    if ((await kvMirrorGet(c.env, KV_MIRROR_KEYS.setupDone)) === "1") {
      return next();
    }
    if ((await adminCount(c.env.DB)) === 0) {
      await recordFirstBoot(c.env).catch(() => undefined);
      return c.redirect("/setup");
    }
    await kvMirrorSet(c.env, KV_MIRROR_KEYS.setupDone, "1");
  } catch {
    // Database not migrated yet; health endpoint reports the problem.
    if (path.startsWith("/api/") || path.startsWith("/admin")) {
      return c.json({ error: "Database not ready. Run migrations." }, 503);
    }
    return c.redirect("/setup");
  }
  return next();
});


// Versioned base stylesheet (see lib/html.ts CSS_VERSION). Immutable
// when the version matches the deployed CSS; a stale version gets a
// short cache so an old tab recovers after a deploy.
app.get("/assets/shelfstack.css", (c) => {
  const version = c.req.query("v") ?? "";
  c.header("Content-Type", "text/css; charset=utf-8");
  c.header(
    "Cache-Control",
    version === CSS_VERSION
      ? "public, max-age=31536000, immutable"
      : "public, max-age=300",
  );
  return c.body(BASE_CSS);
});


// ---------- setup takeover defence ----------
// Strongest UX-compatible gate: when the SETUP_TOKEN secret is set,
// setup always requires it (deploy now, set up later, safely). When
// it is not set, setup is only open for 30 minutes after first boot
// (recorded in D1 + KV on first sight of a fresh instance); after
// that the wizard locks and tells the owner to set SETUP_TOKEN.
// Either way a single admin is enforced atomically by the
// idx_admin_users_singleton unique index (migration 0012).
const SETUP_WINDOW_MS = 30 * 60_000;

async function recordFirstBoot(env: Env): Promise<number> {
  const mirrored = await kvMirrorGet(env, KV_MIRROR_KEYS.setupFirstBootAt);
  if (mirrored && Number.isFinite(Number(mirrored))) return Number(mirrored);
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO settings (key, value) VALUES ('setup_first_boot_at', ?)
     ON CONFLICT(key) DO UPDATE SET value = CASE
       WHEN settings.value = '' THEN excluded.value ELSE settings.value END`,
  )
    .bind(String(now))
    .run()
    .catch(() => undefined);
  const row = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = 'setup_first_boot_at'",
  )
    .first<{ value: string }>()
    .catch(() => null);
  const firstBoot = Number(row?.value) || now;
  await kvMirrorSet(env, KV_MIRROR_KEYS.setupFirstBootAt, String(firstBoot));
  return firstBoot;
}

async function setupGate(
  env: Env,
  providedToken: string,
): Promise<{ open: boolean; tokenRequired: boolean; reason: string }> {
  const required = (env.SETUP_TOKEN ?? "").trim();
  if (required) {
    const ok =
      providedToken.length === required.length &&
      timingSafeEqual(providedToken, required);
    return {
      open: ok,
      tokenRequired: true,
      reason: ok ? "" : "A valid setup token is required.",
    };
  }
  const firstBoot = await recordFirstBoot(env);
  const open = Date.now() - firstBoot <= SETUP_WINDOW_MS;
  return {
    open,
    tokenRequired: false,
    reason: open
      ? ""
      : "The 30-minute first-run setup window has closed. Set the SETUP_TOKEN secret on the Worker (see docs/DEPLOYMENT.md), redeploy, and reload this page.",
  };
}

app.get("/api/health", async (c) => {
  // Shallow public liveness: ok + version only, no D1/KV/R2 reads,
  // no configuration disclosure. External uptime checks keep working
  // exactly as before (HTTP 200 + ok:true). Detail requires an admin
  // session or the HEALTH_TOKEN secret.
  if (c.req.query("detail") !== "1") {
    return c.json({ ok: true, version: appVersion(c.env) });
  }
  const healthToken = (c.env.HEALTH_TOKEN ?? "").trim();
  const provided =
    c.req.header("x-health-token") ??
    (c.req.header("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const tokenOk =
    healthToken.length > 0 &&
    provided.length === healthToken.length &&
    timingSafeEqual(provided, healthToken);
  if (!tokenOk && !(await sessionAdmin(c.env, c.req.header("cookie")))) {
    return c.json({ error: "Detailed health requires admin auth." }, 401);
  }
  const checks: Record<string, string> = {};
  try {
    await c.env.DB.prepare("SELECT 1").first();
    checks.db = "ok";
  } catch {
    checks.db = "error";
  }
  try {
    await c.env.CACHE.get("__health__");
    checks.kv = "ok";
  } catch {
    checks.kv = "error";
  }
  try {
    await c.env.FILES.head("__health__");
    checks.r2 = "ok";
  } catch {
    checks.r2 = "error";
  }
  checks.queue = c.env.EMAIL_QUEUE ? "ok" : "missing";
  checks.encryptionKey = c.env.MASTER_ENCRYPTION_KEY ? "set" : "missing";
  const setupDone = checks.db === "ok" && (await adminCount(c.env.DB).catch(() => 0)) > 0;
  const ok = Object.values(checks).every((v) => v === "ok" || v === "set");

  // Extended, secret-free configuration summary for ops checks.
  let migrationLevel: string | null = null;
  let configured = {
    email: false,
    payments: {
      paypal: false,
      razorpay: false,
      stripe: false,
      phonepe: false,
      cashfree: false,
      testMode: false,
    },
    turnstile: false,
  };
  if (checks.db === "ok") {
    try {
      const row = await c.env.DB.prepare(
        "SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1",
      ).first<{ name: string }>();
      migrationLevel = row?.name ?? null;
    } catch {
      migrationLevel = null;
    }
    try {
      const s = await getSettings(c.env, [
        "email_from_address",
        "zeptomail_api_key",
        "smtp_host",
        "paypal_enabled",
        "paypal_client_id",
        "paypal_client_secret",
        "razorpay_enabled",
        "razorpay_key_id",
        "razorpay_key_secret",
        "stripe_enabled",
        "stripe_publishable_key",
        "stripe_secret_key",
        "phonepe_enabled",
        "phonepe_client_id",
        "phonepe_client_secret",
        "phonepe_merchant_id",
        "phonepe_salt_key",
        "cashfree_enabled",
        "cashfree_app_id",
        "cashfree_secret_key",
        "test_mode",
      ]);
      configured = {
        email: Boolean(
          s.email_from_address && (s.zeptomail_api_key || s.smtp_host),
        ),
        payments: {
          paypal: Boolean(
            s.paypal_enabled === "1" && s.paypal_client_id && s.paypal_client_secret,
          ),
          razorpay: Boolean(
            s.razorpay_enabled === "1" && s.razorpay_key_id && s.razorpay_key_secret,
          ),
          stripe: Boolean(
            s.stripe_enabled === "1" && s.stripe_publishable_key && s.stripe_secret_key,
          ),
          phonepe: Boolean(
            s.phonepe_enabled === "1" &&
              ((s.phonepe_client_id && s.phonepe_client_secret) ||
                (s.phonepe_merchant_id && s.phonepe_salt_key)),
          ),
          cashfree: Boolean(
            s.cashfree_enabled === "1" && s.cashfree_app_id && s.cashfree_secret_key,
          ),
          testMode: s.test_mode === "1",
        },
        turnstile: (await turnstileConfig(c.env)).enabled,
      };
    } catch {
      // Settings table may not exist before migrations; core checks stand.
    }
  }
  return c.json(
    { ok, version: appVersion(c.env), setupDone, checks, migrationLevel, configured },
    ok ? 200 : 503,
  );
});

// Error-capture probe, only reachable while TEST MODE is on (same
// guard as the TEST gateway). Used by the smoke test to prove
// unhandled errors land in error_log and surface in Admin -> Ops.
app.get("/api/__test/error", async (c) => {
  const s = await getSettings(c.env, ["test_mode"]);
  if (s.test_mode !== "1") return c.json({ error: "Not found." }, 404);
  throw new Error("Smoke test error probe");
});

app.get("/setup", async (c) => {
  if ((await adminCount(c.env.DB)) > 0) return c.redirect("/");
  const gate = await setupGate(c.env, "");
  if (!gate.open && !gate.tokenRequired) {
    return c.html(
      simplePage(
        "Setup locked",
        `<span class="badge">First-run setup</span>
         <h1 style="margin-top:14px">Setup window closed</h1>
         <p>${gate.reason}</p>
         <p class="muted">This lock stops the first visitor to a fresh
         workers.dev URL from claiming your store. Setting SETUP_TOKEN
         is the recommended path for every deploy.</p>`,
      ),
      403,
    );
  }
  return c.html(
    simplePage(
      "Set up your store",
      `<span class="badge">First-run setup</span>
       <h1 style="margin-top:14px">Set up your store</h1>
       <p>Create the admin account and name your store. Email and payment
       gateways are configured next, inside the admin panel.</p>
       ${gate.tokenRequired
         ? '<p class="muted">This instance requires the setup token you set as the SETUP_TOKEN secret when deploying.</p>'
         : '<p class="muted"><strong>Complete setup now:</strong> without a SETUP_TOKEN secret, this wizard only stays open for 30 minutes after first deploy, so nobody else can claim the store.</p>'}
       <form id="f">
         ${gate.tokenRequired ? '<label for="setupToken">Setup token</label><input id="setupToken" type="password" required autocomplete="off" placeholder="The SETUP_TOKEN secret from deploy">' : ""}
         <label for="storeName">Store name</label>
         <input id="storeName" required maxlength="80" placeholder="The Everyday Shelf">
         <label for="currency">Default currency</label>
         <select id="currency">
           <option value="USD">USD</option>
           <option value="INR">INR</option>
           <option value="EUR">EUR</option>
           <option value="GBP">GBP</option>
         </select>
         <label for="email">Admin email</label>
         <input id="email" type="email" required autocomplete="username">
         ${passwordField({ id: "password", label: "Admin password", autocomplete: "new-password", required: true, minLength: 10, strength: true, hint: "This is the password you will use to log in to your admin panel. Store it in a password manager." })}
         ${passwordField({ id: "confirmPassword", label: "Confirm admin password", autocomplete: "new-password", required: true, minLength: 10, confirmFor: "password", hint: "Type the same password again so a typo cannot lock you out." })}
         <div class="err" id="err" role="alert"></div>
         <button class="btn" id="setupSubmit" style="width:100%;margin-top:24px" type="submit">Create store</button>
       </form>
       <script>
         document.getElementById('f').addEventListener('submit', async (e) => {
           e.preventDefault();
           const err = document.getElementById('err');
           const btn = document.getElementById('setupSubmit');
           err.style.display = 'none';
           if (document.getElementById('password').value !== document.getElementById('confirmPassword').value) {
             err.textContent = 'Passwords do not match. Check both fields and try again.';
             err.style.display = 'block';
             document.getElementById('confirmPassword').focus();
             return;
           }
           btn.disabled = true;
           btn.classList.add('is-loading');
           btn.textContent = 'Creating your store…';
           document.getElementById('f').setAttribute('aria-busy', 'true');
           let res;
           try {
             res = await fetch('/api/setup', {
             method: 'POST',
             headers: {'content-type': 'application/json'},
             body: JSON.stringify({
               storeName: document.getElementById('storeName').value,
               currency: document.getElementById('currency').value,
               email: document.getElementById('email').value,
               password: document.getElementById('password').value,
               confirmPassword: document.getElementById('confirmPassword').value,
               setupToken: document.getElementById('setupToken')?.value ?? '',
             }),
             });
           } catch (networkError) {
             err.textContent = 'Could not reach the server. Check your connection and try again.';
             err.style.display = 'block';
             btn.disabled = false;
             btn.classList.remove('is-loading');
             btn.textContent = 'Create store';
             document.getElementById('f').removeAttribute('aria-busy');
             return;
           }
           if (res.ok) { location.href = '/admin/login'; return; }
           const data = await res.json().catch(() => ({}));
           err.textContent = data.error || 'Setup failed. Please try again.';
           err.style.display = 'block';
           btn.disabled = false;
           btn.classList.remove('is-loading');
           btn.textContent = 'Create store';
           document.getElementById('f').removeAttribute('aria-busy');
         });
       </script>`,
    ),
  );
});

app.post("/api/setup", async (c) => {
  if (!sameOrigin(c.req.raw.headers, c.req.url)) {
    return c.json({ error: "Cross-origin request rejected." }, 403);
  }
  const rl = await rateLimit(
    c.env,
    "setup",
    await ipHash(c.req.raw.headers),
    RATE_LIMITS.setup.limit,
    RATE_LIMITS.setup.windowSeconds,
  );
  if (!rl.allowed) {
    c.header("Retry-After", String(rl.retryAfterSeconds));
    return c.json({ error: "Too many setup attempts. Try again later." }, 429);
  }
  if ((await adminCount(c.env.DB)) > 0) {
    return c.json({ error: "Setup is already complete." }, 409);
  }
  let body: {
    storeName?: string;
    currency?: string;
    email?: string;
    password?: string;
    confirmPassword?: string;
    setupToken?: string;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid request." }, 400);
  }
  const gate = await setupGate(
    c.env,
    String(body.setupToken ?? c.req.header("x-setup-token") ?? ""),
  );
  if (!gate.open) {
    return c.json({ error: gate.reason }, 403);
  }
  const storeName = (body.storeName ?? "").trim();
  const email = (body.email ?? "").trim().toLowerCase();
  const password = body.password ?? "";
  const currency = (body.currency ?? "USD").trim().toUpperCase();
  if (!storeName || storeName.length > 80) {
    return c.json({ error: "Enter a store name." }, 400);
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return c.json({ error: "Enter a valid admin email." }, 400);
  }
  if (password.length < 10) {
    return c.json({ error: "Password must be at least 10 characters." }, 400);
  }
  // The setup form always sends confirmPassword; API callers that
  // omit it keep working, but a mismatched confirmation is rejected
  // so a typo can never lock the owner out of a fresh store.
  if (
    body.confirmPassword !== undefined &&
    body.confirmPassword !== password
  ) {
    return c.json(
      { error: "Passwords do not match. Check both fields and try again." },
      400,
    );
  }
  if (!/^[A-Z]{3}$/.test(currency)) {
    return c.json({ error: "Invalid currency." }, 400);
  }

  const saltHex = toHex(crypto.getRandomValues(new Uint8Array(16)));
  const passwordHash = await hashPassword(password, saltHex);
  const adminId = crypto.randomUUID();

  try {
    await c.env.DB.batch([
    c.env.DB.prepare(
      "INSERT INTO admin_users (id, email, password_hash, password_salt) VALUES (?, ?, ?, ?)",
    ).bind(adminId, email, passwordHash, saltHex),
    c.env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES ('store_name', ?), ('currency', ?), ('setup_completed_at', datetime('now'))",
    ).bind(storeName, currency),
    c.env.DB.prepare(
      "INSERT INTO audit_log (id, actor, action, detail) VALUES (?, ?, 'setup_completed', ?)",
    ).bind(crypto.randomUUID(), email, storeName),
    ]);
  } catch {
    // Singleton unique index: a concurrent setup won the race.
    return c.json({ error: "Setup is already complete." }, 409);
  }
  await kvMirrorSet(c.env, KV_MIRROR_KEYS.setupDone, "1");
  return c.json({ ok: true });
});

// Hono converts handler throws into responses itself, so unhandled
// errors are captured here (the outermost middleware then adds
// security headers to this response like any other).
app.onError(async (err, c) => {
  await logError(c.env, err, c.req.path, c.req.method);
  if (c.req.path.startsWith("/api/") || c.req.path.startsWith("/admin/api/")) {
    return c.json({ error: "Something went wrong. The error has been logged." }, 500);
  }
  return c.html(
    simplePage(
      "Something went wrong",
      "<h1>Something went wrong</h1><p>The error has been logged. Please try again, or contact the store owner.</p>",
    ),
    500,
  );
});

app.route("/", apiV1);
app.route("/", store);
app.route("/", admin);

app.notFound((c) => c.json({ error: "Not found." }, 404));

export default {
  fetch: app.fetch,

  // Queue consumer (the EMAIL_QUEUE binding carries every message
  // type; renaming it would break existing deploys): email outbox
  // sends via the configured provider, PDF watermark jobs, and
  // outbound webhook deliveries. Queue-level retries with backoff;
  // per-message attempt caps live in the processors.
  async queue(
    batch: MessageBatch<{
      outboxId?: string;
      type?: string;
      jobId?: string;
      deliveryId?: string;
    }>,
    env: Env,
  ): Promise<void> {
    for (const message of batch.messages) {
      try {
        if (message.body.type === "webhook" && message.body.deliveryId) {
          const result = await processWebhookDelivery(
            env,
            message.body.deliveryId,
          );
          if (result.outcome === "retry") {
            message.retry({ delaySeconds: result.delaySeconds });
          } else {
            message.ack();
          }
          continue;
        }
        const result =
          message.body.type === "watermark" && message.body.jobId
            ? await processWatermarkJob(env, message.body.jobId)
            : await processOutboxMessage(env, message.body.outboxId ?? "");
        if (result === "retry") {
          message.retry({ delaySeconds: Math.min(900, 60 * 2 ** message.attempts) });
        } else {
          message.ack();
        }
      } catch (err) {
        // Poison messages must not vanish into the DLQ silently:
        // log structured + error_log on the final attempt. (DLQ
        // depth itself is only visible in the Cloudflare dashboard;
        // the Worker has no DLQ consumer binding — see Ops panel.)
        if (message.attempts >= 5) {
          await logError(
            env,
            err,
            `/queue/${message.body.type ?? "email"}`,
            "QUEUE",
            500,
            message.id,
          ).catch(() => undefined);
          message.ack();
        } else {
          message.retry({ delaySeconds: 120 });
        }
      }
    }
  },

  // Cron: re-queue stuck emails, mark stale checkout sessions abandoned,
  // send abandoned-checkout recovery emails (when enabled; links use
  // the site_url setting), prune expired sessions, purge analytics
  // events past the retention setting (0 days = keep forever).
  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    const cronStarted = Date.now();
    let cronStatus = "ok";
    try {
      const stuck = await env.DB.prepare(
        `SELECT id FROM email_outbox
         WHERE (status = 'queued' AND created_at < datetime('now', '-10 minutes'))
            OR (status = 'sending' AND (claimed_at IS NULL OR claimed_at < datetime('now', '-10 minutes')))
         LIMIT 50`,
      ).all<{ id: string }>();
      for (const row of stuck.results) {
        await env.EMAIL_QUEUE.send({ outboxId: row.id });
      }
      // Sessions about to flip to abandoned: captured first so the
      // checkout.abandoned outbound webhook can fire per session
      // (deduped in lib/outbound.ts, shared with recovery emails).
      const abandoning = await env.DB.prepare(
        `SELECT cs.id, cs.email, cs.product_id, p.title AS product_title,
                p.slug AS product_slug
         FROM checkout_sessions cs
         LEFT JOIN products p ON p.id = cs.product_id
         WHERE cs.status = 'open'
           AND cs.created_at < datetime('now', '-24 hours')
         LIMIT 50`,
      )
        .all<{
          id: string;
          email: string;
          product_id: string;
          product_title: string | null;
          product_slug: string | null;
        }>()
        .catch(() => ({ results: [] as never[] }));
      await env.DB.batch([
        env.DB.prepare(
          `UPDATE checkout_sessions SET status = 'abandoned', updated_at = datetime('now')
           WHERE status = 'open' AND created_at < datetime('now', '-24 hours')`,
        ),
        env.DB.prepare("DELETE FROM sessions WHERE expires_at <= datetime('now')"),
        env.DB.prepare(
          "DELETE FROM rate_limits WHERE window_start < unixepoch() - 86400",
        ),
        env.DB.prepare(
          "DELETE FROM checkout_idempotency WHERE created_at < datetime('now', '-7 days')",
        ),
        env.DB.prepare(
          "DELETE FROM error_log WHERE created_at < datetime('now', '-90 days')",
        ),
      ]);
      const compliance = await getComplianceSettings(env);
      if (compliance.analyticsRetentionDays > 0) {
        await purgeOldEvents(env, compliance.analyticsRetentionDays);
      }
      for (const session of abandoning.results) {
        await emitWebhookEvent(env, "checkout.abandoned", session.id, {
          checkout_session: {
            id: session.id,
            email: session.email,
            product_id: session.product_id,
            product_title: session.product_title,
            product_slug: session.product_slug,
          },
        }).catch(() => undefined);
      }
      await runAbandonedRecovery(env, "").catch(() => undefined);
      await runWebhookSweep(env).catch(() => undefined);
      await runLeadSequences(env, "").catch(() => undefined);
      await runAnalyticsRollup(env).catch(() => undefined);
      await runWatermarkSweep(env).catch(() => undefined);
      // Discount/inventory reservation expiry (also swept lazily on
      // quote): release limited-promotion slots and tracked stock
      // held by orders that never paid within the 30-minute TTL.
      await expirePromotionReservations(env).catch(() => undefined);
      await expireStockReservations(env).catch(() => undefined);
      // Update check: KV-cached, so this hits GitHub at most daily.
      await checkForUpdate(env).catch(() => undefined);
    } catch (err) {
      cronStatus = "error";
      await logError(env, err, "/cron", "CRON").catch(() => undefined);
      // Cron failures must not crash the Worker; next run retries.
    }
    // Heartbeat for Admin -> Ops (stale heartbeat = cron broken).
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO settings (key, value) VALUES ('cron_last_run_at', datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = datetime('now'), updated_at = datetime('now')`,
      ),
      env.DB.prepare(
        `INSERT INTO settings (key, value) VALUES ('cron_last_status', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
      ).bind(cronStatus),
    ]).catch(() => undefined);
    console.log(
      JSON.stringify({
        level: cronStatus === "ok" ? "info" : "error",
        event: "cron",
        status: cronStatus,
        duration_ms: Date.now() - cronStarted,
      }),
    );
  },
};
