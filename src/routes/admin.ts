import { Context, Hono } from "hono";
import {
  AppEnv,
  SECRET_SETTING_KEYS,
  clearSessionCookie,
  createSession,
  destroySession,
  esc,
  fmtMoney,
  getSettings,
  hashPassword,
  maskSecret,
  parseCookies,
  parseMoneyToMinor,
  randomToken,
  markSessionAuthenticated,
  passwordHashNeedsRehash,
  sessionAdmin,
  sessionAuthFresh,
  sessionCookie,
  setSetting,
  slugify,
  timingSafeEqual,
  verifyPassword,
  escapeLike,
} from "../lib/core";
import { adminPage, adminTabs, emptyState, icon, passwordField, simplePage, statusPill, tabParam } from "../lib/html";
import {
  DEFAULT_TEMPLATE_BODY,
  DEFAULT_TEMPLATE_SUBJECT,
  EMAIL_SETTING_KEYS,
  checkEmailDns,
  enqueueEmail,
  testEmailConnection,
} from "../lib/email";
import {
  COMPLIANCE_SETTING_KEYS,
  getComplianceSettings,
  listPolicies,
  purgeOldEvents,
  unsubscribeUrl,
} from "../lib/compliance";
import {
  PAYMENT_SETTING_KEYS,
  createGrantsAndEmail,
  getOrder,
} from "../lib/payments";
import {
  LOGIN_CSRF_COOKIE,
  RATE_LIMITS,
  SECURITY_SETTING_KEYS,
  audit,
  decryptTotpSecret,
  ipHash as clientIpHash,
  loginCsrfCookie,
  rateLimit,
  recoveryCodeHash,
  sameOrigin,
  turnstileConfig,
  turnstileWidgetHtml,
  validateTurnstileConfig,
  verifyCsrf,
  verifyTotp,
  verifyTurnstile,
} from "../lib/security";
import { registerAdminOps } from "./admin_ops";
import { registerAdminCustomize } from "./admin_customize";
import { registerAdminIntegrations } from "./admin_integrations";
import { registerAdminContent } from "./admin_content";
import { registerAdminPricingLicenses } from "./admin_pricing_licenses";
import { registerAdminLeads } from "./admin_leads";
import { registerAdminWatermarkUpdates } from "./admin_watermark";
import { registerAdminDeveloper } from "./admin_developer";
import { registerAdminPromotions } from "./admin_promotions";
import { syncCouponPromotion } from "../lib/promotions";
import { lowStockProducts, validGtin, normaliseSku, adjustStock } from "../lib/inventory";
import { emitOrderRefunded } from "../lib/outbound";
import {
  DEFAULT_WATERMARK_TEMPLATE,
  WATERMARK_SETTING_KEYS,
  listOrderWatermarks,
} from "../lib/watermark";
import {
  DEFAULT_UPDATE_REPO,
  SYNC_FORK_INSTRUCTIONS,
  UPDATE_SETTING_KEYS,
  appVersion,
  getCachedUpdate,
} from "../lib/updates";
import { listOrderLicenseKeys, revokeOrderLicenses } from "../lib/licenses";
import { cleanRichTextForSave, richTextField } from "../lib/richtext";
import {
  listProductImages,
  mediaUrl,
  parseUploadManifest,
  saveProductImages,
} from "../lib/media";
import { INTEGRATION_SETTING_KEYS } from "../lib/integrations";
import {
  analyticsCsv,
  analyticsReport,
  parseDateRange,
  revenueChartSvg,
} from "../lib/analytics";
import { THEME_SETTING_KEYS, bumpCacheVersion } from "../lib/customize";
import { refundOrder } from "../lib/refunds";
import {
  ABANDONED_SETTING_KEYS,
  runAbandonedRecovery,
} from "../lib/abandoned";
import { abStatsForProduct } from "../lib/experiments";

export const admin = new Hono<AppEnv>();

function isSecure(url: string): boolean {
  return url.startsWith("https://");
}

// ---------- auth ----------

async function renderLogin(
  c: Context<AppEnv>,
  error = "",
  email = "",
  status: 200 | 400 | 401 | 403 = 200,
): Promise<Response> {
  const csrf = randomToken(24);
  c.header("Set-Cookie", loginCsrfCookie(csrf, isSecure(c.req.url)));
  const turnstile = await turnstileConfig(c.env);
  return c.html(
    simplePage(
      "Admin login",
      `<span class="badge">Shelfstack Admin</span>
       <h1 style="margin-top:14px">Admin login</h1>
       <p class="muted">Log in to manage your store, products and orders.</p>
       ${error ? `<p class="flash error" role="alert">${esc(error)}</p>` : ""}
       <form method="post" action="/admin/login">
         <input type="hidden" name="_csrf" value="${csrf}">
         <label for="email">Email</label>
         <input id="email" name="email" type="email" required autocomplete="username" value="${esc(email)}">
         ${passwordField({ id: "password", name: "password", label: "Password", autocomplete: "current-password", required: true })}
         <label for="totp">Two-factor code (only if you enabled 2FA; authenticator code or recovery code)</label>
         <input id="totp" name="totp" autocomplete="one-time-code" inputmode="numeric" placeholder="123456">
         ${turnstileWidgetHtml(turnstile)}
         <button class="btn" style="width:100%;margin-top:22px" type="submit">Log in</button>
       </form>`,
    ),
    status,
  );
}

admin.get("/admin/login", async (c) => {
  const existing = await sessionAdmin(c.env, c.req.header("cookie"));
  if (existing) return c.redirect("/admin");
  return renderLogin(c);
});

admin.post("/admin/login", async (c) => {
  const form = await c.req.formData();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const totpCode = String(form.get("totp") ?? "").trim();
  const ipHash = await clientIpHash(c.req.raw.headers);

  // Login CSRF (double-submit cookie) + origin defence in depth.
  const csrfCookie = parseCookies(c.req.header("cookie"))[LOGIN_CSRF_COOKIE] ?? "";
  const csrfField = String(form.get("_csrf") ?? "");
  if (
    !sameOrigin(c.req.raw.headers, c.req.url) ||
    !csrfCookie ||
    !timingSafeEqual(csrfCookie, csrfField)
  ) {
    return renderLogin(c, "Your session expired. Please try logging in again.", email, 403);
  }

  const rl = await rateLimit(
    c.env, "login", ipHash,
    RATE_LIMITS.login.limit, RATE_LIMITS.login.windowSeconds,
  );
  if (!rl.allowed) {
    c.header("Retry-After", String(rl.retryAfterSeconds));
    return c.html(
      simplePage("Too many attempts", "<h1>Too many login attempts</h1><p>Wait a few minutes and try again.</p>"),
      429,
    );
  }

  const turnstile = await verifyTurnstile(
    c.env,
    String(form.get("cf-turnstile-response") ?? ""),
    c.req.raw.headers,
  );
  if (!turnstile.ok) {
    return renderLogin(c, turnstile.detail, email, 400);
  }

  const recentFails = await c.env.DB.prepare(
    `SELECT COUNT(*) AS n FROM login_attempts
     WHERE email = ? AND success = 0 AND created_at > datetime('now', '-15 minutes')`,
  )
    .bind(email)
    .first<{ n: number }>();
  if ((recentFails?.n ?? 0) >= 10) {
    return c.html(
      simplePage("Too many attempts", "<h1>Too many login attempts</h1><p>Wait 15 minutes and try again.</p>"),
      429,
    );
  }

  const user = await c.env.DB.prepare(
    `SELECT id, email, password_hash, password_salt, totp_enabled,
            totp_secret_enc, totp_last_counter
     FROM admin_users WHERE email = ?`,
  )
    .bind(email)
    .first<{
      id: string; email: string; password_hash: string; password_salt: string;
      totp_enabled: number; totp_secret_enc: string | null; totp_last_counter: number;
    }>();
  let ok = false;
  if (user) {
    ok = await verifyPassword(password, user.password_salt, user.password_hash);
  }

  // Second factor, when enabled: authenticator TOTP (anti-replay via
  // last-used counter) or a single-use recovery code.
  let twoFactorOk = true;
  let usedRecovery = false;
  if (ok && user && user.totp_enabled === 1) {
    twoFactorOk = false;
    if (totpCode && user.totp_secret_enc) {
      const secret = await decryptTotpSecret(c.env, user.totp_secret_enc).catch(() => "");
      const counter = secret ? await verifyTotp(secret, totpCode) : -1;
      if (counter > user.totp_last_counter) {
        twoFactorOk = true;
        await c.env.DB.prepare(
          "UPDATE admin_users SET totp_last_counter = ? WHERE id = ?",
        ).bind(counter, user.id).run();
      }
    }
    if (!twoFactorOk && totpCode) {
      const hash = await recoveryCodeHash(totpCode);
      const row = await c.env.DB.prepare(
        `SELECT id FROM recovery_codes
         WHERE admin_user_id = ? AND code_hash = ? AND used_at IS NULL`,
      ).bind(user.id, hash).first<{ id: string }>();
      if (row) {
        await c.env.DB.prepare(
          "UPDATE recovery_codes SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL",
        ).bind(row.id).run();
        twoFactorOk = true;
        usedRecovery = true;
      }
    }
  }

  const success = ok && twoFactorOk && Boolean(user);
  await c.env.DB.prepare(
    "INSERT INTO login_attempts (id, email, ip_hash, success) VALUES (?, ?, ?, ?)",
  )
    .bind(crypto.randomUUID(), email, ipHash, success ? 1 : 0)
    .run();

  if (!success || !user) {
    if (ok && user && !twoFactorOk) {
      await audit(c.env, email, "login_2fa_failed", "");
      return renderLogin(
        c,
        "Enter a valid two-factor code (authenticator app or an unused recovery code).",
        email,
        401,
      );
    }
    await audit(c.env, email || "unknown", "login_failed", "");
    return renderLogin(c, "Invalid email or password.", email, 401);
  }
  if (usedRecovery) await audit(c.env, user.email, "recovery_code_used", "");
  // Rehash-on-login: legacy/weak PBKDF2 hashes upgrade transparently.
  if (passwordHashNeedsRehash(user.password_hash)) {
    const upgraded = await hashPassword(password, user.password_salt);
    await c.env.DB.prepare(
      "UPDATE admin_users SET password_hash = ? WHERE id = ?",
    ).bind(upgraded, user.id).run().catch(() => undefined);
    await audit(c.env, user.email, "password_rehashed", "pbkdf2 v2");
  }
  await audit(c.env, user.email, "login", "");
  const token = await createSession(c.env, user.id, {
    ipHash,
    userAgent: c.req.header("user-agent") ?? "",
  });
  c.header("Set-Cookie", sessionCookie(token, isSecure(c.req.url)));
  return c.redirect("/admin");
});

admin.post("/admin/logout", async (c) => {
  // Logout is state-changing: require the session-bound CSRF token
  // (injected into the logout form on every admin page).
  const form = await c.req.formData().catch(() => null);
  const provided = String(
    c.req.header("x-csrf-token") ?? form?.get("_csrf") ?? "",
  );
  const user = await sessionAdmin(c.env, c.req.header("cookie"));
  if (user) {
    if (
      !sameOrigin(c.req.raw.headers, c.req.url) ||
      !(await verifyCsrf(c.env, c.req.header("cookie"), provided))
    ) {
      return c.html(
        simplePage("Forbidden", "<h1>Invalid CSRF token</h1><p>Please go back and try again.</p>"),
        403,
      );
    }
    await audit(c.env, user.email, "logout", "");
  }
  await destroySession(c.env, c.req.header("cookie"));
  c.header("Set-Cookie", clearSessionCookie(isSecure(c.req.url)));
  return c.redirect("/admin/login");
});

// Guard everything else under /admin and admin APIs, and enforce CSRF
// on every state-changing admin request (token bound to the session,
// plus Origin/Referer same-origin check as defence in depth).
admin.use("/admin/*", async (c, next) => {
  if (c.req.path === "/admin/login") return next();
  const user = await sessionAdmin(c.env, c.req.header("cookie"));
  if (!user) {
    if (c.req.path.startsWith("/admin/api/")) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    return c.redirect("/admin/login");
  }
  c.set("admin", user);
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    let provided = c.req.header("x-csrf-token") ?? "";
    if (!provided) {
      const contentType = c.req.header("content-type") ?? "";
      if (
        contentType.includes("application/x-www-form-urlencoded") ||
        contentType.includes("multipart/form-data")
      ) {
        const form = await c.req.formData().catch(() => null);
        provided = String(form?.get("_csrf") ?? "");
      } else if (contentType.includes("application/json")) {
        const body = (await c.req.json().catch(() => ({}))) as { _csrf?: string };
        provided = String(body._csrf ?? "");
      }
    }
    if (
      !sameOrigin(c.req.raw.headers, c.req.url) ||
      !(await verifyCsrf(c.env, c.req.header("cookie"), provided))
    ) {
      if (c.req.path.startsWith("/admin/api/")) {
        return c.json({ error: "Invalid or missing CSRF token." }, 403);
      }
      return c.html(
        simplePage(
          "Forbidden",
          "<h1>Invalid CSRF token</h1><p>Your session may have changed. Go back, reload the page and try again.</p>",
        ),
        403,
      );
    }
  }
  // Step-up authentication: sensitive actions need the password
  // proved within 10 minutes (login or re-entry). See core.ts.
  if (c.req.path !== "/admin/step-up" && !sessionAuthFresh(user)) {
    const sensitive = await isSensitiveAdminAction(c);
    if (sensitive) {
      const providedPassword = await stepUpPasswordFrom(c);
      let verified = false;
      if (providedPassword) {
        const row = await c.env.DB.prepare(
          "SELECT password_hash, password_salt FROM admin_users WHERE id = ?",
        )
          .bind(user.id)
          .first<{ password_hash: string; password_salt: string }>();
        verified = row
          ? await verifyPassword(providedPassword, row.password_salt, row.password_hash)
          : false;
      }
      if (verified) {
        await markSessionAuthenticated(c.env, user.sessionId);
        user.authenticatedAt = new Date()
          .toISOString()
          .replace("T", " ")
          .slice(0, 19);
        c.set("admin", user);
        await audit(c.env, user.email, "step_up_auth", c.req.path);
      } else {
        await audit(c.env, user.email, "step_up_required", c.req.path);
        if (
          c.req.path.startsWith("/admin/api/") ||
          (c.req.header("accept") ?? "").includes("application/json")
        ) {
          return c.json(
            {
              error:
                "Step-up authentication required: re-enter your password (x-stepup-password header) and retry.",
              stepUpRequired: true,
            },
            401,
          );
        }
        return c.html(await stepUpPage(c), 401);
      }
    }
  }
  return next();
});

// Which admin actions are sensitive enough for step-up auth:
// gateway/email secret changes, custom code, API keys, webhook
// secrets, refunds, backup/data exports + import, password/2FA
// changes (those forms already re-enter the password, which counts).
async function isSensitiveAdminAction(
  c: Context<AppEnv>,
): Promise<boolean> {
  const path = c.req.path;
  const method = c.req.method;
  if (method === "GET") {
    return (
      path === "/admin/data/export.json" ||
      path === "/admin/data/orders.csv" ||
      path === "/admin/data/customers.csv" ||
      /^\/admin\/customers\/[^/]+\/export$/.test(path) ||
      path === "/admin/analytics/export.csv" ||
      path === "/admin/leads/export.csv"
    );
  }
  if (method !== "POST") return false;
  if (
    path.startsWith("/admin/integrations") ||
    path === "/admin/api-keys" ||
    /^\/admin\/api-keys\/[^/]+\/revoke$/.test(path) ||
    path === "/admin/webhooks" ||
    /^\/admin\/webhooks\/[^/]+(\/rotate-secret|\/delete)?$/.test(path) ||
    /^\/admin\/orders\/[^/]+\/refund/.test(path) ||
    path === "/admin/data/import" ||
    path.startsWith("/admin/security/")
  ) {
    return true;
  }
  if (path === "/admin/settings" || path === "/admin/theme") {
    const form = await c.req.formData().catch(() => null);
    if (!form) return path === "/admin/settings";
    for (const [key, value] of form.entries()) {
      if (typeof value !== "string") continue;
      if (SECRET_SETTING_KEYS.has(key) && value.trim()) return true;
      if (
        [
          "test_mode",
          "paypal_enabled", "paypal_mode", "paypal_client_id",
          "razorpay_enabled", "razorpay_key_id",
          "stripe_enabled", "stripe_publishable_key", "stripe_save_card",
          "phonepe_enabled", "phonepe_env", "phonepe_merchant_id",
          "phonepe_client_id", "phonepe_webhook_username",
          "cashfree_enabled", "cashfree_env", "cashfree_app_id",
          "email_from_address", "email_from_name", "smtp_port",
          "smtp_username", "smtp_from",
          "custom_code_enabled",
          "custom_code_head",
          "custom_code_body_start",
          "custom_code_footer",
          "custom_js",
          "custom_css",
          "email_provider",
          "smtp_host",
          "zeptomail_api_key",
        ].includes(key) &&
        (form.has(`_checkbox_${key}`) || value.trim())
      ) {
        return true;
      }
    }
    return false;
  }
  return false;
}

async function stepUpPasswordFrom(c: Context<AppEnv>): Promise<string> {
  const header = c.req.header("x-stepup-password");
  if (header) return header;
  if (c.req.method === "POST") {
    const contentType = c.req.header("content-type") ?? "";
    if (
      contentType.includes("application/x-www-form-urlencoded") ||
      contentType.includes("multipart/form-data")
    ) {
      const form = await c.req.formData().catch(() => null);
      // Change-password / 2FA forms already re-enter the password.
      return String(
        form?.get("_stepup_password") ??
          form?.get("current_password") ??
          "",
      );
    }
    if (contentType.includes("application/json")) {
      const body = (await c.req.json().catch(() => ({}))) as {
        _stepup_password?: string;
      };
      return String(body._stepup_password ?? "");
    }
  }
  return "";
}

// Password re-entry page. For POST actions the original form fields
// are carried as hidden inputs (files cannot be carried and must be
// re-attached); for GET exports it posts to /admin/step-up and
// redirects back. The CSRF field is injected by index.ts middleware.
async function stepUpPage(c: Context<AppEnv>): Promise<string> {
  const isPost = c.req.method === "POST";
  let hidden = "";
  let action = c.req.path;
  if (isPost) {
    const form = await c.req.formData().catch(() => null);
    if (form) {
      for (const [key, value] of form.entries()) {
        if (typeof value !== "string") continue;
        if (key === "_csrf" || key === "_stepup_password") continue;
        hidden += `<input type="hidden" name="${esc(key)}" value="${esc(value)}">`;
      }
    }
  } else {
    action = "/admin/step-up";
    hidden = `<input type="hidden" name="return_to" value="${esc(c.req.path)}">`;
  }
  return simplePage(
    "Confirm your password",
    `<span class="badge">Step-up authentication</span>
     <h1 style="margin-top:14px">Confirm your password</h1>
     <p class="muted">This is a sensitive action and your session was
     authenticated more than 10 minutes ago. Re-enter your admin
     password to continue. Your entries are kept.</p>
     <form method="post" action="${esc(action)}">
       ${hidden}
       ${passwordField({ id: "stepup-password", name: "_stepup_password", label: "Admin password", autocomplete: "current-password", required: true })}
       <button class="btn" style="width:100%;margin-top:20px" type="submit">Confirm and continue</button>
     </form>
     <p class="muted" style="margin-top:14px"><a href="/admin">Cancel and go to dashboard</a></p>`,
  );
}

admin.post("/admin/step-up", async (c) => {
  const me = c.get("admin")!;
  const form = await c.req.formData().catch(() => null);
  const password = String(form?.get("_stepup_password") ?? "");
  const returnToRaw = String(form?.get("return_to") ?? "/admin");
  const returnTo =
    returnToRaw.startsWith("/admin") && !returnToRaw.startsWith("//")
      ? returnToRaw
      : "/admin";
  const row = await c.env.DB.prepare(
    "SELECT password_hash, password_salt FROM admin_users WHERE id = ?",
  )
    .bind(me.id)
    .first<{ password_hash: string; password_salt: string }>();
  const ok = row
    ? await verifyPassword(password, row.password_salt, row.password_hash)
    : false;
  if (!ok) {
    await audit(c.env, me.email, "step_up_failed", returnTo);
    return c.html(
      simplePage(
        "Confirm your password",
        `<h1>Password did not match</h1><p>Go back and try again.</p><p><a class="btn" href="${esc(returnTo)}">Back</a></p>`,
      ),
      401,
    );
  }
  await markSessionAuthenticated(c.env, me.sessionId);
  await audit(c.env, me.email, "step_up_auth", returnTo);
  return c.redirect(returnTo);
});

// ---------- dashboard ----------

// Gateway configuration status, shared by the dashboard health
// panel, the onboarding checklist and the Settings badges. Mirrors
// the /api/health "configured" logic; mode distinguishes test
// credentials from live ones so the owner can see at a glance
// whether real money can move.
function gatewayStatus(s: Record<string, string>): Array<{
  key: string;
  name: string;
  configured: boolean;
  mode: "live" | "test" | "off";
}> {
  return [
    {
      key: "paypal",
      name: "PayPal",
      configured: Boolean(
        s.paypal_enabled === "1" && s.paypal_client_id && s.paypal_client_secret,
      ),
      mode: s.paypal_mode === "live" ? "live" : "test",
    },
    {
      key: "razorpay",
      name: "Razorpay",
      configured: Boolean(
        s.razorpay_enabled === "1" && s.razorpay_key_id && s.razorpay_key_secret,
      ),
      mode: (s.razorpay_key_id ?? "").startsWith("rzp_test_") ? "test" : "live",
    },
    {
      key: "stripe",
      name: "Stripe",
      configured: Boolean(
        s.stripe_enabled === "1" && s.stripe_publishable_key && s.stripe_secret_key,
      ),
      mode: (s.stripe_publishable_key ?? "").startsWith("pk_test_") ? "test" : "live",
    },
    {
      key: "phonepe",
      name: "PhonePe",
      configured: Boolean(
        s.phonepe_enabled === "1" &&
          ((s.phonepe_client_id && s.phonepe_client_secret) ||
            (s.phonepe_merchant_id && s.phonepe_salt_key)),
      ),
      mode: s.phonepe_env === "production" ? "live" : "test",
    },
    {
      key: "cashfree",
      name: "Cashfree",
      configured: Boolean(
        s.cashfree_enabled === "1" && s.cashfree_app_id && s.cashfree_secret_key,
      ),
      mode: s.cashfree_env === "production" ? "live" : "test",
    },
  ];
}

function gatewayBadge(g: { configured: boolean; mode: "live" | "test" | "off" }): string {
  if (!g.configured) return `<span class="badge off">Not configured</span>`;
  return g.mode === "live"
    ? `<span class="badge live">Live</span>`
    : `<span class="badge test">Test mode</span>`;
}

function emailConfigured(s: Record<string, string>): boolean {
  return Boolean(s.email_from_address && (s.zeptomail_api_key || s.smtp_host));
}

// Sparkline: polyline + amber end dot, decorative (value is in text).
function sparklineSvg(values: number[], label: string): string {
  const w = 96, h = 30, pad = 3;
  const max = Math.max(1, ...values);
  const pts = values.map((v, i) => {
    const x = pad + (values.length > 1 ? (i / (values.length - 1)) * (w - pad * 2) : w / 2);
    const y = h - pad - (v / max) * (h - pad * 2);
    return [x, y] as const;
  });
  const line = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const last = pts[pts.length - 1] ?? [w - pad, h - pad];
  return `<svg class="sparkline" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}"><polyline points="${line}" fill="none" stroke="var(--ss-accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="3" fill="#F59E0B"/></svg>`;
}

function deltaPill(current: number, previous: number, invert = false): string {
  if (previous === 0 && current === 0) return `<span class="kpi-delta flat">No change</span>`;
  if (previous === 0) return `<span class="kpi-delta">New</span>`;
  const pct = ((current - previous) / previous) * 100;
  const good = invert ? pct < 0 : pct > 0;
  const cls = Math.abs(pct) < 0.05 ? "flat" : good ? "" : "down";
  const arrow = pct > 0.05 ? "↑" : pct < -0.05 ? "↓" : "→";
  return `<span class="kpi-delta ${cls}">${arrow} ${Math.abs(pct).toFixed(1)}%</span>`;
}

// Revenue chart: gridlines + y ticks, current bars, previous-period
// dashed line, per-day <title> tooltips, text summary for AT.
function dashboardChartSvg(opts: {
  days: string[];
  current: number[];
  previous: number[];
  currency: string;
  periodDays: number;
}): string {
  const { days, current, previous, currency, periodDays } = opts;
  const w = 720, h = 240, padL = 64, padR = 10, padT = 14, padB = 30;
  const chartW = w - padL - padR, chartH = h - padT - padB;
  const max = Math.max(1, ...current, ...previous);
  const y = (v: number) => padT + chartH - (v / max) * chartH;
  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const gy = y(max * f);
    return `<line x1="${padL}" y1="${gy.toFixed(1)}" x2="${w - padR}" y2="${gy.toFixed(1)}" stroke="var(--ss-border)" stroke-dasharray="${f === 0 ? "0" : "3 4"}"/><text x="${padL - 8}" y="${(gy + 4).toFixed(1)}" font-size="11.5" fill="var(--ss-muted-text)" text-anchor="end">${esc(fmtMoney(Math.round(max * f), currency))}</text>`;
  }).join("");
  const barW = chartW / Math.max(1, days.length);
  const bars = current.map((v, i) => {
    const bh = Math.max(v > 0 ? 2 : 0, (v / max) * chartH);
    return `<rect x="${(padL + i * barW + 0.5).toFixed(1)}" y="${(padT + chartH - bh).toFixed(1)}" width="${Math.max(1, barW - 1.5).toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="var(--ss-accent)"><title>${esc(days[i])}: ${esc(fmtMoney(v, currency))} (previous period day: ${esc(fmtMoney(previous[i] ?? 0, currency))})</title></rect>`;
  }).join("");
  const prevLine = previous.map((v, i) =>
    `${(padL + i * barW + barW / 2).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const total = current.reduce((a, b) => a + b, 0);
  const prevTotal = previous.reduce((a, b) => a + b, 0);
  const label = `Revenue last ${periodDays} days: ${fmtMoney(total, currency)}, versus ${fmtMoney(prevTotal, currency)} in the previous ${periodDays} days. Peak day ${fmtMoney(Math.max(0, ...current), currency)}.`;
  return `<div class="chart-wrap"><svg data-ss-revenue-chart viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="${esc(label)}" style="display:block">
    ${grid}${bars}
    <polyline points="${prevLine}" fill="none" stroke="var(--ss-muted-text)" stroke-width="2" stroke-dasharray="5 4" stroke-linejoin="round"/>
    <text x="${padL}" y="${h - 8}" font-size="11.5" fill="var(--ss-muted-text)">${esc(days[0] ?? "")}</text>
    <text x="${w - padR}" y="${h - 8}" font-size="11.5" fill="var(--ss-muted-text)" text-anchor="end">${esc(days[days.length - 1] ?? "")}</text>
  </svg>
  <div class="chart-legend"><span><span class="sw"></span>Last ${periodDays} days</span><span><span class="sw prev"></span>Previous ${periodDays} days</span></div></div>`;
}

admin.get("/admin", async (c) => {
  const origin = new URL(c.req.url).origin;
  const periodDays = [7, 30, 90].includes(Number(c.req.query("days")))
    ? Number(c.req.query("days")) : 30;
  const [revenue, funnel, recent, counts, firstActive, revenueByDay, topProducts, s, periodAgg, prevAgg, periodEvents, prevEvents] =
    await Promise.all([
      c.env.DB.prepare(
        `SELECT currency, COUNT(*) AS orders, COALESCE(SUM(total_minor - COALESCE(refunded_minor,0)),0) AS total
         FROM orders WHERE status IN ('paid','refunded') AND gateway != 'test' GROUP BY currency ORDER BY total DESC`,
      ).all<{ currency: string; orders: number; total: number }>(),
      c.env.DB.prepare(
        `SELECT event_type, COUNT(*) AS n FROM events
         WHERE event_type IN ('view_product','checkout_start','purchase') AND meta_json NOT LIKE '%"gateway":"test"%' GROUP BY event_type`,
      ).all<{ event_type: string; n: number }>(),
      c.env.DB.prepare(
        "SELECT * FROM orders ORDER BY created_at DESC, rowid DESC LIMIT 8",
      ).all<Record<string, string | number>>(),
      c.env.DB.prepare(
        `SELECT
           (SELECT COUNT(*) FROM products) AS products,
           (SELECT COUNT(*) FROM products WHERE status = 'active') AS active_products,
           (SELECT COUNT(*) FROM orders WHERE status = 'paid' AND gateway != 'test') AS paid_orders,
           (SELECT COUNT(*) FROM orders WHERE status = 'paid' AND gateway = 'test') AS test_orders`,
      ).first<{ products: number; active_products: number; paid_orders: number; test_orders: number }>(),
      c.env.DB.prepare(
        "SELECT slug, title FROM products WHERE status = 'active' ORDER BY created_at ASC LIMIT 1",
      ).first<{ slug: string; title: string }>(),
      c.env.DB.prepare(
        `SELECT date(created_at) AS day, currency, COUNT(*) AS orders,
                COALESCE(SUM(total_minor - COALESCE(refunded_minor,0)),0) AS revenue
         FROM orders
         WHERE status IN ('paid','refunded') AND gateway != 'test' AND created_at >= datetime('now', ?)
         GROUP BY day, currency ORDER BY day ASC`,
      ).bind(`-${periodDays * 2 - 1} days`).all<{ day: string; currency: string; orders: number; revenue: number }>(),
      c.env.DB.prepare(
        `SELECT oi.title_snapshot AS title, o.currency AS currency,
                SUM(oi.quantity) AS units,
                SUM(oi.price_minor * oi.quantity) AS revenue
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE o.status = 'paid' AND o.gateway != 'test'
         GROUP BY oi.title_snapshot, o.currency
         ORDER BY units DESC, revenue DESC LIMIT 5`,
      ).all<{ title: string; currency: string; units: number; revenue: number }>(),
      getSettings(c.env, [
        "store_name", "currency", "site_url", "test_mode",
        "email_from_address", "zeptomail_api_key", "smtp_host",
        "paypal_enabled", "paypal_mode", "paypal_client_id", "paypal_client_secret",
        "razorpay_enabled", "razorpay_key_id", "razorpay_key_secret",
        "stripe_enabled", "stripe_publishable_key", "stripe_secret_key",
        "phonepe_enabled", "phonepe_env", "phonepe_client_id",
        "phonepe_client_secret", "phonepe_merchant_id", "phonepe_salt_key",
        "cashfree_enabled", "cashfree_env", "cashfree_app_id", "cashfree_secret_key",
      ]),
      c.env.DB.prepare(
        `SELECT currency, COUNT(*) AS orders, COALESCE(SUM(total_minor - COALESCE(refunded_minor,0)),0) AS total
         FROM orders WHERE status IN ('paid','refunded') AND gateway != 'test' AND created_at >= datetime('now', ?)
         GROUP BY currency`,
      ).bind(`-${periodDays - 1} days`).all<{ currency: string; orders: number; total: number }>(),
      c.env.DB.prepare(
        `SELECT currency, COUNT(*) AS orders, COALESCE(SUM(total_minor - COALESCE(refunded_minor,0)),0) AS total
         FROM orders WHERE status IN ('paid','refunded') AND gateway != 'test'
           AND created_at >= datetime('now', ?) AND created_at < datetime('now', ?)
         GROUP BY currency`,
      ).bind(`-${periodDays * 2 - 1} days`, `-${periodDays - 1} days`).all<{ currency: string; orders: number; total: number }>(),
      c.env.DB.prepare(
        `SELECT event_type, COUNT(*) AS n FROM events
         WHERE event_type IN ('view_product','checkout_start','purchase')
           AND meta_json NOT LIKE '%"gateway":"test"%'
           AND created_at >= datetime('now', ?) GROUP BY event_type`,
      ).bind(`-${periodDays - 1} days`).all<{ event_type: string; n: number }>(),
      c.env.DB.prepare(
        `SELECT event_type, COUNT(*) AS n FROM events
         WHERE event_type IN ('view_product','checkout_start','purchase')
           AND meta_json NOT LIKE '%"gateway":"test"%'
           AND created_at >= datetime('now', ?) AND created_at < datetime('now', ?)
         GROUP BY event_type`,
      ).bind(`-${periodDays * 2 - 1} days`, `-${periodDays - 1} days`).all<{ event_type: string; n: number }>(),
    ]);
  const funnelMap = Object.fromEntries(funnel.results.map((r) => [r.event_type, r.n]));
  const gateways = gatewayStatus(s);
  const anyGateway = gateways.some((g) => g.configured);
  const liveGateway = gateways.some((g) => g.configured && g.mode === "live");
  const testMode = s.test_mode === "1";
  const emailOk = emailConfigured(s);
  const productCount = counts?.products ?? 0;
  const activeCount = counts?.active_products ?? 0;
  const paidOrders = counts?.paid_orders ?? 0;
  const shareUrl = firstActive ? `${origin}/p/${firstActive.slug}` : `${origin}/`;
  const currency = revenue.results[0]?.currency || s.currency || "USD";
  const cur = periodAgg.results.find((r) => r.currency === currency) ?? { orders: 0, total: 0 };
  const prev = prevAgg.results.find((r) => r.currency === currency) ?? { orders: 0, total: 0 };
  const curEv = Object.fromEntries(periodEvents.results.map((r) => [r.event_type, r.n]));
  const prevEv = Object.fromEntries(prevEvents.results.map((r) => [r.event_type, r.n]));
  const conv = (ev: Record<string, number>) =>
    ev.checkout_start ? ((ev.purchase ?? 0) / ev.checkout_start) * 100 : 0;
  const aov = cur.orders ? Math.round(cur.total / cur.orders) : 0;
  const prevAov = prev.orders ? Math.round(prev.total / prev.orders) : 0;

  // Daily series for sparkline + chart (current vs previous period).
  const isoDay = (offset: number) =>
    new Date(Date.now() - offset * 86400_000).toISOString().slice(0, 10);
  const dayMap = new Map<string, { revenue: number; orders: number }>();
  for (const r of revenueByDay.results) {
    if (r.currency !== currency) continue;
    const entry = dayMap.get(r.day) ?? { revenue: 0, orders: 0 };
    entry.revenue += r.revenue; entry.orders += r.orders;
    dayMap.set(r.day, entry);
  }
  const days: string[] = [], curRev: number[] = [], prevRev: number[] = [], curOrd: number[] = [];
  for (let i = periodDays - 1; i >= 0; i--) {
    const d = isoDay(i);
    days.push(d);
    curRev.push(dayMap.get(d)?.revenue ?? 0);
    curOrd.push(dayMap.get(d)?.orders ?? 0);
    prevRev.push(dayMap.get(isoDay(i + periodDays))?.revenue ?? 0);
  }
  const sparkBuckets = (values: number[]) => {
    const bucketCount = Math.min(14, values.length);
    const size = Math.ceil(values.length / bucketCount);
    const out: number[] = [];
    for (let i = 0; i < values.length; i += size) {
      out.push(values.slice(i, i + size).reduce((a, b) => a + b, 0));
    }
    return out;
  };

  const steps: Array<{ done: boolean; required: boolean; title: string; desc: string; href: string; cta: string }> = [
    {
      done: activeCount > 0, required: true,
      title: "Add a product",
      desc: activeCount > 0
        ? `${activeCount} active product${activeCount === 1 ? "" : "s"} live in your store.`
        : productCount > 0
          ? "You have a draft product — publish it (status: active) so buyers can see it."
          : "Create your first digital product with a price and delivery file.",
      href: activeCount > 0 ? "/admin/products" : "/admin/products/new",
      cta: activeCount > 0 ? "View products" : "Add product",
    },
    {
      done: anyGateway, required: true,
      title: "Set up payments",
      desc: liveGateway
        ? "A live payment gateway is configured — real money can move."
        : anyGateway
          ? "A gateway is configured with test credentials. Switch to live keys before selling for real."
          : testMode
            ? "TEST MODE is on, so you can try checkout now. Add PayPal, Razorpay, Stripe, PhonePe or Cashfree to take real payments."
            : "Connect PayPal, Razorpay, Stripe, PhonePe or Cashfree so buyers can pay you.",
      href: "/admin/settings#payments",
      cta: "Payment settings",
    },
    {
      done: emailOk, required: true,
      title: "Set up email delivery",
      desc: emailOk
        ? `Delivery emails send from ${s.email_from_address}.`
        : "Buyers get their download links by email — connect ZeptoMail or SMTP and set a From address.",
      href: "/admin/settings#email",
      cta: "Email settings",
    },
    {
      done: paidOrders > 0, required: false,
      title: "Place a test order",
      desc: paidOrders > 0
        ? `${paidOrders} paid order${paidOrders === 1 ? "" : "s"} so far${counts?.test_orders ? ` (including ${counts.test_orders} test)` : ""}.`
        : "Buy your own product through checkout (TEST MODE makes this free) to see exactly what buyers see.",
      href: firstActive ? `/p/${firstActive.slug}` : "/admin/products",
      cta: firstActive ? "Open product page" : "Add a product first",
    },
    {
      done: Boolean(firstActive && s.site_url), required: false,
      title: "Share your store link",
      desc: firstActive
        ? `Share ${shareUrl} — add ?ref=instagram (or any source) to track where buyers come from.`
        : "Once a product is active, share its link anywhere your buyers are.",
      href: "/admin/analytics",
      cta: "See traffic sources",
    },
  ];
  const doneCount = steps.filter((step) => step.done).length;
  const progressPct = Math.round((doneCount / steps.length) * 100);
  const checkSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12.5 9.5 18 20 6.5"/></svg>`;
  const nextStep = steps.find((step) => !step.done);
  const onboardingInner = `
      ${nextStep ? `<div class="onboarding-next"><div class="grow"><span class="${nextStep.required ? "req-tag" : "opt-tag"}">Next step · ${nextStep.required ? "Required" : "Optional"}</span>
        <strong style="display:block;font-size:16px;margin-top:3px">${esc(nextStep.title)}</strong>
        <span class="muted">${esc(nextStep.desc)}</span></div>
        <a class="btn" href="${esc(nextStep.href)}">${esc(nextStep.cta)}</a></div>` : ""}
      <div class="progress" role="progressbar" aria-valuenow="${progressPct}" aria-valuemin="0" aria-valuemax="100" aria-label="Setup progress" style="margin-top:14px"><span style="width:${progressPct}%"></span></div>
      <ul class="onboarding-list">
      ${steps.map((step) => `<li class="${step.done ? "done" : ""}"><span class="onboarding-check" aria-hidden="true">${step.done ? checkSvg : ""}</span><div class="onboarding-body"><strong>${esc(step.title)} <span class="${step.required ? "req-tag" : "opt-tag"}">${step.required ? "Required" : "Optional"}</span>${step.done ? ' <span class="ss-sr-only">(done)</span>' : ""}</strong><span>${esc(step.desc)}</span></div>${step.done ? "" : `<a class="btn secondary small" href="${esc(step.href)}">${esc(step.cta)}</a>`}</li>`).join("")}
      </ul>
      ${firstActive ? `<label for="share-link">Your product link — copy and share it</label><div class="slug-field"><input id="share-link" readonly value="${esc(shareUrl)}" data-share-link><button type="button" class="copy-btn" data-copy="#share-link" aria-label="Copy product link">${icon("copy", 16)}</button></div>` : ""}`;
  const onboarding = doneCount === steps.length
    ? `<details class="card" data-dismiss-key="onboarding-complete" style="margin-bottom:18px"><summary style="cursor:pointer;font-weight:700;min-height:44px;display:flex;align-items:center;gap:10px">Your store is ready to sell <span class="badge live">${doneCount} of ${steps.length} done</span><button type="button" class="btn ghost small" data-dismiss style="margin-left:auto">Dismiss</button></summary>${onboardingInner}</details>`
    : `<div class="card" style="margin-bottom:18px">
      <div class="settings-section-head"><h2>Get your store ready to sell</h2><span class="badge warn">${doneCount} of ${steps.length} done</span></div>
      ${onboardingInner}
    </div>`;

  const isZeroState = paidOrders === 0 && (funnelMap.view_product ?? 0) === 0;
  const kpiCard = (label: string, value: string, delta: string, sub: string, spark: string) =>
    `<div class="card kpi-card"><div class="kpi-label">${label}</div><div class="kpi-value">${value}</div>
     <div class="kpi-foot"><div>${delta}<div class="kpi-sub" style="margin-top:5px">${sub}</div></div>${spark}</div></div>`;
  const kpiBand = isZeroState
    ? `<div class="ghost-preview" aria-hidden="true"><div class="ghost-grid">${[1, 2, 3, 4].map(() =>
        `<div class="card kpi-card"><div class="ghost-bar" style="width:55%"></div><div class="ghost-bar" style="width:80%;height:26px"></div><div class="ghost-bar" style="width:65%"></div></div>`).join("")}</div></div>
       <div class="card" style="margin-top:14px">${emptyState({
         icon: "chart",
         title: "Your numbers will live here",
         why: "Net revenue, orders, average order value and conversion — with previous-period deltas — appear after your first product view or sale. Finish the setup steps above to get there.",
         ctaHref: nextStep?.href ?? "/admin/products/new",
         ctaLabel: nextStep?.cta ?? "Add a product",
         secondaryHref: "/admin/demo", secondaryLabel: "Explore the demo store",
       })}</div>`
    : `<div class="kpi-band">
        ${kpiCard(`Net revenue (${esc(currency)})`, fmtMoney(cur.total, currency), deltaPill(cur.total, prev.total), `vs previous ${periodDays} days`, sparklineSvg(sparkBuckets(curRev), `Revenue trend, last ${periodDays} days`))}
        ${kpiCard("Orders", String(cur.orders), deltaPill(cur.orders, prev.orders), `paid, last ${periodDays} days`, sparklineSvg(sparkBuckets(curOrd), `Orders trend, last ${periodDays} days`))}
        ${kpiCard("Average order value", fmtMoney(aov, currency), deltaPill(aov, prevAov), `vs previous ${periodDays} days`, sparklineSvg(sparkBuckets(curRev.map((r, i) => (curOrd[i] ? Math.round(r / curOrd[i]) : 0))), "Average order value trend"))}
        ${kpiCard("Checkout conversion", `${conv(curEv).toFixed(1)}%`, deltaPill(conv(curEv), conv(prevEv)), `${curEv.purchase ?? 0} purchases / ${curEv.checkout_start ?? 0} checkout starts`, sparklineSvg(sparkBuckets(days.map((_, i) => curOrd[i] ?? 0)), "Purchases trend"))}
      </div>`;

  const funnelMax = Math.max(1, curEv.view_product ?? 0, curEv.checkout_start ?? 0, curEv.purchase ?? 0);
  const funnelRow = (label: string, n: number) =>
    `<div class="funnel-row"><span>${label}</span><span class="bar"><span style="width:${Math.round((n / funnelMax) * 100)}%"></span></span><span class="n">${n}</span></div>`;

  const allTimeTotal = revenue.results.find((r) => r.currency === currency)?.total ?? 0;
  const keptEstimate = Math.round(allTimeTotal * 0.05);
  const lowStock = await lowStockProducts(c.env).catch(() => []);
  const exceptions = [
    lowStock.length ? `<div class="exception-banner" role="alert">${icon("alert", 20)}<div><strong>Low stock:</strong> ${lowStock.map((prod) => `${esc(prod.title)} (${prod.available} available)`).join(", ")}. <a href="/admin/inventory">Manage inventory</a>.</div></div>` : "",
    testMode ? `<div class="exception-banner" role="note">${icon("alert", 20)}<div><strong>TEST MODE is on.</strong> Checkout uses the simulated TEST gateway — no real money moves. Turn it off in <a href="/admin/settings#store">Settings → Store</a> before selling for real.</div></div>` : "",
    !anyGateway && !testMode ? `<div class="exception-banner" role="note">${icon("alert", 20)}<div><strong>No payment gateway is configured.</strong> Buyers cannot pay yet. <a href="/admin/settings#payments">Connect PayPal, Razorpay, Stripe, PhonePe or Cashfree</a>.</div></div>` : "",
    !emailOk ? `<div class="exception-banner" role="note">${icon("mail", 20)}<div><strong>Email delivery is not set up.</strong> Buyers receive download links by email. <a href="/admin/settings#email">Connect ZeptoMail or SMTP</a>.</div></div>` : "",
  ].join("");

  return c.html(
    adminPage({
      title: "Dashboard",
      active: "dashboard",
      storeName: s.store_name,
      version: appVersion(c.env),
      actionHtml: `<a class="btn" href="/admin/products/new">${icon("plus", 16)} New product</a>`,
      body: `${exceptions}
        ${onboarding}
        <div class="dash-toolbar"><h2 style="margin:0;font-size:17px">Performance</h2>
          <nav class="seg" aria-label="Dashboard period">${[7, 30, 90].map((d) =>
            `<a href="/admin?days=${d}" class="${periodDays === d ? "on" : ""}"${periodDays === d ? ' aria-current="true"' : ""}>${d} days</a>`).join("")}</nav>
        </div>
        ${kpiBand}
        ${keptEstimate > 0 ? `<div class="card" style="margin-top:14px"><div class="kept-counter">
          <div class="grow" style="flex:1;min-width:240px"><strong>You kept 100% of ${fmtMoney(allTimeTotal, currency)}</strong>
          <div class="muted">Shelfstack charges no platform fee. A 5% platform fee on your real paid orders would have cost about <strong>${fmtMoney(keptEstimate, currency)}</strong> (estimate; gateway fees still apply).</div></div>
          <div class="big" aria-label="Estimated platform fee avoided">${fmtMoney(keptEstimate, currency)}</div>
        </div></div>` : ""}
        <div class="grid cols2" style="margin-top:18px">
          <div class="card"><div class="card-head"><h2>Revenue — last ${periodDays} days (${esc(currency)})</h2></div>
            ${curRev.some((v) => v > 0) || prevRev.some((v) => v > 0)
              ? dashboardChartSvg({ days, current: curRev, previous: prevRev, currency, periodDays })
              : emptyState({ icon: "chart", title: `No revenue in the last ${periodDays} days`, why: "Share a product link to get your first sale, or place a test order to check checkout end to end.", ctaHref: firstActive ? `/p/${firstActive.slug}` : "/admin/products/new", ctaLabel: firstActive ? "Open product page" : "Add a product" })}
          </div>
          <div class="card"><div class="card-head"><h2>Sales funnel</h2><span class="badge grey">Last ${periodDays} days</span></div>
            <div class="funnel-bars">
              ${funnelRow("Product views", curEv.view_product ?? 0)}
              ${funnelRow("Checkout starts", curEv.checkout_start ?? 0)}
              ${funnelRow("Purchases", curEv.purchase ?? 0)}
            </div>
            <p class="muted" style="margin-top:14px">Conversion from checkout start to purchase: <strong>${conv(curEv).toFixed(1)}%</strong>. Full breakdown in <a href="/admin/analytics">Analytics</a>.</p>
          </div>
        </div>
        <div class="grid cols2" style="margin-top:18px">
          <div class="card"><div class="card-head"><h2>Recent orders</h2><a href="/admin/orders">View all</a></div>
          ${recent.results.length ? `<div class="table-wrap"><table class="table-cards"><thead><tr><th scope="col">Order</th><th scope="col">Email</th><th scope="col">Status</th><th scope="col" class="num">Total</th><th scope="col">Date</th></tr></thead><tbody>
            ${recent.results.map((o) => `<tr><td data-label="Order"><a class="row-primary" href="/admin/orders/${o.id}">${esc(String(o.order_number))}</a></td><td data-label="Email">${esc(String(o.email))}</td><td data-label="Status">${statusPill(String(o.status))}</td><td data-label="Total" class="num">${fmtMoney(Number(o.total_minor), String(o.currency))}</td><td data-label="Date">${esc(String(o.created_at).slice(0, 10))}</td></tr>`).join("")}
            </tbody></table></div>` : emptyState({ icon: "receipt", title: "No orders yet", why: "Share a product link with ?ref=your-source to start tracking where buyers come from.", ctaHref: "/admin/products", ctaLabel: "Go to products" })}
          </div>
          <div class="card"><div class="card-head"><h2>Top products</h2></div>
          ${topProducts.results.length ? `<div class="table-wrap"><table><thead><tr><th scope="col">Product</th><th scope="col" class="num">Units</th><th scope="col" class="num">Revenue</th></tr></thead><tbody>
            ${topProducts.results.map((prod) => `<tr><td><strong>${esc(prod.title)}</strong></td><td class="num">${prod.units}</td><td class="num">${fmtMoney(prod.revenue, prod.currency)}</td></tr>`).join("")}
            </tbody></table></div>` : emptyState({ icon: "box", title: "Nothing sold yet", why: "Your best sellers by units will rank here after the first paid orders." })}
          </div>
        </div>
        <div class="grid cols2" style="margin-top:18px">
          <div class="card"><div class="card-head"><h2>Store health</h2></div>
            <ul class="health-list">
              <li><span>Email delivery</span>${emailOk ? `<span class="badge live"><span class="dot"></span>Configured</span>` : `<span class="badge warn"><span class="dot"></span>Not set up</span>`}</li>
              ${gateways.map((g) => `<li><span>${esc(g.name)}</span>${gatewayBadge(g)}</li>`).join("")}
              <li><span>Test mode</span>${testMode ? `<span class="badge test"><span class="dot"></span>On — no real money</span>` : `<span class="badge off"><span class="dot"></span>Off</span>`}</li>
              <li><span>Shelfstack version</span><span class="badge grey">v${esc(appVersion(c.env))}</span></li>
            </ul>
          </div>
          <div class="card"><div class="card-head"><h2>Quick actions</h2></div>
            <div class="quick-actions">
              <a class="btn" href="/admin/products/new">${icon("plus", 16)} New product</a>
              <a class="btn secondary" href="/" target="_blank" rel="noopener">View store</a>
              <a class="btn secondary" href="/admin/coupons">Create a coupon</a>
              <a class="btn secondary" href="/admin/settings">Settings</a>
              <a class="btn secondary" href="/admin/analytics">Analytics</a>
              <a class="btn secondary" href="/admin/data">Backup</a>
            </div>
            <p class="muted" style="margin-top:14px">Tip: add <code>?ref=source</code> to any product link (for example <code>?ref=youtube</code>) and Analytics will show which source actually sells. Press <kbd>⌘K</kbd> anywhere in admin to jump to a page.</p>
          </div>
        </div>`,
    }),
  );
});

function statusBadge(status: string): string {
  return statusPill(status);
}


// List toolbar + pagination shared by products/orders/customers.
function listToolbar(opts: {
  action: string;
  q: string;
  qLabel: string;
  qPlaceholder: string;
  filterName?: string;
  filterLabel?: string;
  filterValue?: string;
  filterOptions?: Array<[string, string]>;
}): string {
  return `<form method="get" action="${opts.action}" class="list-toolbar" role="search">
    <div class="grow"><label for="list-q">${esc(opts.qLabel)}</label>
    <input id="list-q" name="q" type="search" value="${esc(opts.q)}" placeholder="${esc(opts.qPlaceholder)}"></div>
    ${opts.filterName ? `<div><label for="list-filter">${esc(opts.filterLabel ?? "Filter")}</label>
    <select id="list-filter" name="${esc(opts.filterName)}">${(opts.filterOptions ?? []).map(([v, l]) =>
      `<option value="${esc(v)}" ${opts.filterValue === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></div>` : ""}
    <button class="btn secondary" type="submit">Search</button>
    ${opts.q || opts.filterValue ? `<a class="btn ghost" href="${opts.action}">Clear</a>` : ""}
  </form>`;
}

function paginationHtml(opts: {
  base: string;
  page: number;
  pageSize: number;
  total: number;
  params: Record<string, string>;
}): string {
  const pages = Math.max(1, Math.ceil(opts.total / opts.pageSize));
  const from = opts.total === 0 ? 0 : (opts.page - 1) * opts.pageSize + 1;
  const to = Math.min(opts.total, opts.page * opts.pageSize);
  const link = (page: number, label: string) => {
    const qs = new URLSearchParams({ ...opts.params, page: String(page) }).toString();
    return `<a class="btn secondary small" href="${opts.base}?${qs}">${label}</a>`;
  };
  return `<nav class="pagination" aria-label="Pagination">
    <span>Showing ${from}–${to} of ${opts.total}</span>
    ${opts.page > 1 ? link(opts.page - 1, "← Previous") : ""}
    <span>Page ${opts.page} of ${pages}</span>
    ${opts.page < pages ? link(opts.page + 1, "Next →") : ""}
  </nav>`;
}

function pageParams(c: { req: { query: (k: string) => string | undefined } }) {
  const page = Math.max(1, Math.min(10000, Number(c.req.query("page")) || 1));
  return { page, pageSize: 25, offset: (page - 1) * 25 };
}

// ---------- products ----------

interface ProductRow {
  id: string;
  slug: string;
  title: string;
  description: string;
  benefits: string;
  faq_json: string;
  guarantee_text: string;
  image_key: string | null;
  image_alt: string;
  price_minor: number;
  compare_at_minor: number | null;
  currency: string;
  status: string;
  bump_product_id: string | null;
  bump_price_minor: number | null;
  bump_headline: string;
  product_type: string;
  bundle_product_ids: string;
  upsell_product_id: string | null;
  upsell_price_minor: number | null;
  upsell_headline: string;
  downsell_product_id: string | null;
  downsell_price_minor: number | null;
  downsell_headline: string;
  upsell2_product_id: string | null;
  upsell2_price_minor: number | null;
  upsell2_headline: string;
  cross_sell_product_id: string | null;
  cross_sell_price_minor: number | null;
  cross_sell_headline: string;
  ab_enabled: number;
  ab_headline: string;
  ab_price_minor: number | null;
  template: string;
  show_benefits: number;
  show_faq: number;
  show_guarantee: number;
  show_testimonials: number;
  meta_title: string;
  meta_description: string;
  availability_text: string;
  license_enabled: number;
  license_seats: number;
  license_expiry_days: number | null;
  license_prefix: string;
  license_auto_generate: number;
  lead_magnet_enabled: number;
  lead_headline: string;
  lead_button_text: string;
  lead_stop_mode: string;
  lead_related_product_id: string | null;
  pdf_watermark_enabled: number;
  sku: string | null;
  gtin: string | null;
  track_stock: number;
  stock_on_hand: number;
  stock_reserved: number;
  low_stock_threshold: number | null;
  allow_backorder: number;
  show_available_stock: number;
}

admin.get("/admin/products", async (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 120);
  const status = ["draft", "active", "archived"].includes(c.req.query("status") ?? "")
    ? c.req.query("status")! : "";
  const { page, pageSize, offset } = pageParams(c);
  const where: string[] = [];
  const binds: string[] = [];
  if (q) { where.push("(title LIKE ? ESCAPE '\\' OR slug LIKE ? ESCAPE '\\')"); binds.push(`%${escapeLike(q)}%`, `%${escapeLike(q)}%`); }
  if (status) { where.push("status = ?"); binds.push(status); }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const [products, totalRow] = await Promise.all([
    c.env.DB.prepare(
      `SELECT * FROM products ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    ).bind(...binds, pageSize, offset).all<ProductRow>(),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM products ${whereSql}`)
      .bind(...binds).first<{ n: number }>(),
  ]);
  const total = totalRow?.n ?? 0;
  return c.html(
    adminPage({
      title: "Products",
      active: "products",
      actionHtml: `<a class="btn" href="/admin/products/new">${icon("plus", 16)} New product</a>`,
      body: `${listToolbar({
        action: "/admin/products", q, qLabel: "Search products", qPlaceholder: "Title or slug…",
        filterName: "status", filterLabel: "Status", filterValue: status,
        filterOptions: [["", "All statuses"], ["active", "Active"], ["draft", "Draft"], ["archived", "Archived"]],
      })}
      <div class="card">${products.results.length ? `<div class="table-wrap"><table class="table-cards"><thead><tr><th scope="col">Title</th><th scope="col">Slug</th><th scope="col" class="num">Price</th><th scope="col">Status</th><th scope="col"><span class="ss-sr-only">Actions</span></th></tr></thead><tbody>
      ${products.results.map((prod) => `<tr><td data-label="Title"><a class="row-primary" href="/admin/products/${prod.id}">${esc(prod.title)}</a>${prod.product_type !== "standard" ? ` <span class="badge grey">${esc(prod.product_type.replace(/_/g, " "))}</span>` : ""}</td><td data-label="Slug"><code>/p/${esc(prod.slug)}</code></td><td data-label="Price" class="num">${fmtMoney(prod.price_minor, prod.currency)}</td><td data-label="Status">${statusPill(prod.status)}</td><td data-label="Actions"><a class="btn secondary small" href="/admin/products/${prod.id}">Edit</a> <a class="btn ghost small" href="/p/${esc(prod.slug)}" target="_blank" rel="noopener">View</a></td></tr>`).join("")}
      </tbody></table></div>
      ${paginationHtml({ base: "/admin/products", page, pageSize, total, params: { ...(q ? { q } : {}), ...(status ? { status } : {}) } })}`
      : emptyState({
          icon: "box",
          title: q || status ? "No products match" : "No products yet",
          why: q || status
            ? "Try a different search or clear the status filter."
            : "Create your first digital product with a price and delivery file — it takes about two minutes.",
          ctaHref: q || status ? "/admin/products" : "/admin/products/new",
          ctaLabel: q || status ? "Clear filters" : "Add a product",
          secondaryHref: q || status ? undefined : "/admin/demo",
          secondaryLabel: q || status ? undefined : "Explore the demo store",
        })}</div>`,
    }),
  );
});

function faqToLines(faqJson: string): string {
  try {
    const faq = JSON.parse(faqJson || "[]") as Array<{ q: string; a: string }>;
    return faq.map((f) => `${f.q} | ${f.a}`).join("\n");
  } catch {
    return "";
  }
}

function linesToFaq(lines: string): string {
  const faq = lines
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const idx = l.indexOf("|");
      return idx > 0
        ? { q: l.slice(0, idx).trim(), a: l.slice(idx + 1).trim() }
        : { q: l, a: "" };
    });
  return JSON.stringify(faq);
}

async function productForm(
  c: { env: AppEnv["Bindings"] },
  p: Partial<ProductRow> | null,
  files: Array<{ id: string; filename: string; size_bytes: number }>,
): Promise<string> {
  const others = await c.env.DB.prepare(
    "SELECT id, title, product_type FROM products WHERE id != ? AND status != 'archived' ORDER BY title",
  )
    .bind(p?.id ?? "")
    .all<{ id: string; title: string; product_type: string }>();
  let bundleIds: string[] = [];
  try {
    const parsed = JSON.parse(p?.bundle_product_ids || "[]") as unknown;
    if (Array.isArray(parsed)) bundleIds = parsed.filter((x) => typeof x === "string");
  } catch {
    bundleIds = [];
  }
  const offerSelect = (
    name: string,
    label: string,
    selected: string | null | undefined,
    priceMinor: number | null | undefined,
    headline: string | undefined,
  ) => `
      <label for="${name}_product_id">${label} product</label><select id="${name}_product_id" name="${name}_product_id">
        <option value="">None</option>
        ${others.results.map((o) => `<option value="${o.id}" ${selected === o.id ? "selected" : ""}>${esc(o.title)}</option>`).join("")}
      </select>
      <div class="grid cols2">
        <div><label for="${name}_price">${label} price (blank = product price)</label>
        <input id="${name}_price" name="${name}_price" value="${priceMinor ? (priceMinor / 100).toFixed(2) : ""}" placeholder="9.99"></div>
        <div><label for="${name}_headline">${label} headline (optional)</label>
        <input id="${name}_headline" name="${name}_headline" value="${esc(headline ?? "")}" placeholder="Add this to your order"></div>
      </div>`;
  const abStats = p?.id
    ? await abStatsForProduct(c.env, p.id, p.currency ?? "USD")
    : [];
  const isNew = !p?.id;
  const galleryImages = p?.id
    ? await listProductImages(c.env, {
        id: p.id,
        image_key: p.image_key ?? null,
        image_alt: p.image_alt ?? "",
      })
    : [];
  const gallerySection = galleryImages.length
    ? `<div style="margin-top:16px"><strong>Image gallery</strong> <span class="muted">(first image is the cover; shoppers can browse all of them on the product page)</span>
      ${galleryImages.map((img, i) => img.legacy
        ? `<div style="display:flex;gap:12px;align-items:center;margin-top:10px"><img src="${esc(mediaUrl(img.r2_key))}" alt="" width="76" height="57" style="object-fit:cover;border-radius:8px"><span class="muted">Legacy cover image. Upload new images above to start a gallery; this cover keeps showing until then.</span></div>`
        : `<div style="display:flex;gap:12px;align-items:flex-start;margin-top:12px;flex-wrap:wrap">
            <img src="${esc(mediaUrl(img.variants["400"] ?? img.r2_key))}" alt="" width="76" height="57" style="object-fit:cover;border-radius:8px">
            <div style="flex:1;min-width:220px">
              <div class="muted">#${i + 1}${i === 0 ? " · cover" : ""}${img.width ? ` · ${img.width}×${img.height}` : ""}${Object.keys(img.variants).length ? ` · variants ${Object.keys(img.variants).sort().join("/")}` : " · no variants"}</div>
              <form method="post" action="/admin/products/${p!.id}/images/${img.id}" style="display:flex;gap:8px;margin-top:6px;flex-wrap:wrap">
                <input name="alt" value="${esc(img.alt)}" placeholder="Alt text for this image" aria-label="Alt text for image ${i + 1}" style="flex:1;min-width:180px">
                <input name="sort_order" type="number" step="1" value="${img.sort_order}" aria-label="Sort order for image ${i + 1}" style="width:90px">
                <button class="btn secondary small" type="submit">Save</button>
              </form>
              <div style="display:flex;gap:8px;margin-top:6px">
                <form method="post" action="/admin/products/${p!.id}/images/${img.id}/move"><input type="hidden" name="direction" value="up"><button class="btn secondary small" type="submit" ${i === 0 ? "disabled" : ""}>Move up</button></form>
                <form method="post" action="/admin/products/${p!.id}/images/${img.id}/move"><input type="hidden" name="direction" value="down"><button class="btn secondary small" type="submit" ${i === galleryImages.length - 1 ? "disabled" : ""}>Move down</button></form>
                <form method="post" action="/admin/products/${p!.id}/images/${img.id}/delete" data-confirm="Delete this image from the gallery?"><button class="btn danger small" type="submit">Delete</button></form>
              </div>
            </div>
          </div>`).join("")}
      </div>`
    : '<p class="muted">No gallery images yet. Upload above — the first image becomes the cover.</p>';
  const currencySymbol = ({ USD: "$", INR: "₹", EUR: "€", GBP: "£", AUD: "$", CAD: "$", SGD: "$", AED: "د.إ", JPY: "¥" } as Record<string, string>)[p?.currency ?? "USD"] ?? (p?.currency ?? "USD");
  const discountPct = p?.compare_at_minor && p.price_minor && p.compare_at_minor > p.price_minor
    ? Math.round((1 - p.price_minor / p.compare_at_minor) * 100) : 0;
  const statusValue = p?.status ?? "draft";
  return `${adminTabs({ base: isNew ? "/admin/products/new" : `/admin/products/${p!.id}`, current: "details", label: "Product sections", tabs: [
      { key: "details", label: "Details" },
      { key: "media", label: "Media & files" },
      { key: "pricing", label: "Pricing & stock" },
      { key: "funnel", label: "Funnel" },
      { key: "advanced", label: "Advanced" },
    ] })}
  <form method="post" id="product-form" data-unsaved-warn novalidate action="${isNew ? "/admin/products" : `/admin/products/${p!.id}`}" enctype="multipart/form-data">
    <div class="editor-grid"><div class="editor-main">
    <div class="card" data-tab-panel="details">
      <div class="card-head"><h2>Product details</h2>${statusPill(statusValue)}</div>
      <label for="title">Title</label><input id="title" name="title" required value="${esc(p?.title ?? "")}" aria-describedby="title-hint">
      <p class="field-hint" id="title-hint">The headline buyers see on the product page and in search results.</p>
      ${richTextField({ id: "description", name: "description", label: "Description", value: p?.description ?? "", rows: 6, hint: "Rich text: bold, headings, lists, links and images from your uploaded media. Unsafe markup is stripped on save." })}
      <label for="benefits">Benefits (one per line)</label><textarea id="benefits" name="benefits" rows="4">${esc(p?.benefits ?? "")}</textarea>
      <label for="faq">FAQ (one per line: Question | Answer)</label><textarea id="faq" name="faq" rows="4">${esc(faqToLines(p?.faq_json ?? "[]"))}</textarea>
      <label for="guarantee_text">Guarantee text</label><textarea id="guarantee_text" name="guarantee_text" rows="2">${esc(p?.guarantee_text ?? "")}</textarea>
    </div>
    <div class="card" data-tab-panel="pricing">
      <div class="card-head"><h2>Pricing</h2>${discountPct ? `<span class="badge warn">${discountPct}% off compare-at</span>` : ""}</div>
      <div class="grid cols2">
        <div><label for="price">Price</label><div class="price-field"><span class="cur" aria-hidden="true">${esc(currencySymbol)}</span><input id="price" name="price" required inputmode="decimal" value="${p ? (p.price_minor! / 100).toFixed(2) : ""}" placeholder="14.99"></div>
        ${discountPct ? `<p class="discount-hint">Buyers see ${discountPct}% off — one clear discount signal on the product page.</p>` : `<p class="field-hint">Add a compare-at price to show a discount.</p>`}</div>
        <div><label for="compare_at">Compare-at price (optional)</label><div class="price-field"><span class="cur" aria-hidden="true">${esc(currencySymbol)}</span><input id="compare_at" name="compare_at" inputmode="decimal" value="${p?.compare_at_minor ? (p.compare_at_minor / 100).toFixed(2) : ""}" placeholder="19.99"></div></div>
        <div><label for="currency">Currency</label><select id="currency" name="currency">
          ${[...new Set([p?.currency ?? "USD", "USD", "INR", "EUR", "GBP", "AUD", "CAD", "SGD", "AED", "JPY", "CHF", "NZD", "ZAR", "BRL", "MXN", "PLN", "SEK", "NOK", "DKK", "HKD", "KRW"])].map((cur) => `<option value="${cur}" ${p?.currency === cur ? "selected" : ""}>${cur}</option>`).join("")}
        </select></div>
      </div>
    </div>
    <details class="adv" data-tab-panel="pricing" open><summary>Inventory ${p?.track_stock ? `<span class="badge">${Math.max(0, (p.stock_on_hand ?? 0) - (p.stock_reserved ?? 0))} available</span>` : `<span class="badge grey">Untracked</span>`}<span class="chev" aria-hidden="true"></span></summary><div class="adv-body">
      <p class="muted">Opt-in light inventory: no locations or variants. Checkout reserves tracked stock for 30 minutes before payment; payment commits it, failure or expiry releases it. Sold-out products disable purchase and show OutOfStock in structured data. Manage levels and see the movement ledger in <a href="/admin/inventory">Admin → Inventory</a>.</p>
      <div style="margin:14px 0"><input type="hidden" name="_inventory_marker" value="1"><input type="checkbox" id="track_stock" name="track_stock" value="1" ${p?.track_stock ? "checked" : ""} style="width:auto">
      <label for="track_stock" style="display:inline;font-weight:500;margin:0">Track stock for this product</label></div>
      <div class="grid cols2">
        <div><label for="sku">SKU (unique, optional)</label>
        <input id="sku" name="sku" value="${esc(p?.sku ?? "")}" placeholder="BOOK-001" maxlength="64"></div>
        <div><label for="gtin">GTIN / UPC / EAN (8/12/13/14 digits, optional)</label>
        <input id="gtin" name="gtin" value="${esc(p?.gtin ?? "")}" placeholder="9781234567897" inputmode="numeric" maxlength="14"></div>
        <div><label for="stock_on_hand">Stock on hand</label>
        <input id="stock_on_hand" name="stock_on_hand" type="number" step="1" value="${p?.stock_on_hand ?? 0}">
        <p class="field-hint">Reserved now: ${p?.stock_reserved ?? 0}. Changing on hand writes a stock movement.</p></div>
        <div><label for="low_stock_threshold">Low-stock threshold (blank = no alert)</label>
        <input id="low_stock_threshold" name="low_stock_threshold" type="number" min="0" step="1" value="${p?.low_stock_threshold ?? ""}" placeholder="5"></div>
      </div>
      <div style="margin:10px 0"><input type="checkbox" id="allow_backorder" name="allow_backorder" value="1" ${p?.allow_backorder ? "checked" : ""} style="width:auto">
      <label for="allow_backorder" style="display:inline;font-weight:500;margin:0">Allow backorders (keep selling at zero available)</label></div>
      <div style="margin:10px 0"><input type="checkbox" id="show_available_stock" name="show_available_stock" value="1" ${p?.show_available_stock ? "checked" : ""} style="width:auto">
      <label for="show_available_stock" style="display:inline;font-weight:500;margin:0">Show available count on the product page</label></div>
    </div>
    </details>
    <div class="card" data-tab-panel="media">
      <div class="card-head"><h2>Media</h2><span class="badge grey">${galleryImages.length} image${galleryImages.length === 1 ? "" : "s"}</span></div>
      <label for="image">Product images (upload one or more; compressed and resized in your browser, responsive variants generated)</label>
      <input id="image" type="file" name="image" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" multiple data-ss-image-optimize data-ss-variants>
      <label for="image_alt">Cover image alt text (for screen readers; blank uses the title)</label>
      <input id="image_alt" name="image_alt" value="${esc(p?.image_alt ?? "")}" placeholder="Cover of the cookbook showing a bowl of lentil soup">
      ${p?.id ? '<p class="muted">Manage the gallery (reorder, per-image alt text, delete) in the Image gallery card below the form.</p>' : '<p class="muted">Save the product to manage its image gallery (reorder, per-image alt text, delete).</p>'}
    </div>
    <div class="card" style="margin-top:18px" data-tab-panel="media">
      <div class="card-head"><h2>Deliverable files</h2><span class="badge ${files.length ? "" : "warn"}">${files.length} file${files.length === 1 ? "" : "s"}</span></div>
      <p class="muted">What buyers download after paying, via signed expiring links.</p>
      ${files.length ? `<table><tr><th scope="col">File</th><th scope="col">Size</th></tr>${files.map((f) => `<tr><td>${esc(f.filename)}</td><td>${(f.size_bytes / 1024).toFixed(1)} KB</td></tr>`).join("")}</table>` : "<p class='muted'>No files yet. Buyers receive these as signed download links.</p>"}
      <label for="deliverable">Add file (PDF, zip, audio…)</label><input id="deliverable" type="file" name="deliverable">
    </div>
    <details class="adv" data-tab-panel="funnel" open><summary>Order bump ${p?.bump_product_id ? `<span class="badge">On</span>` : `<span class="badge grey">Off</span>`}<span class="chev" aria-hidden="true"></span></summary><div class="adv-body">
      <p class="muted">Offered as a checkbox at checkout, charged in the same payment.</p>
      <label for="bump_product_id">Bump product</label><select id="bump_product_id" name="bump_product_id">
        <option value="">No bump</option>
        ${others.results.map((o) => `<option value="${o.id}" ${p?.bump_product_id === o.id ? "selected" : ""}>${esc(o.title)}</option>`).join("")}
      </select>
      <label for="bump_price">Bump price (blank = bump product's own price)</label>
      <input id="bump_price" name="bump_price" value="${p?.bump_price_minor ? (p.bump_price_minor / 100).toFixed(2) : ""}" placeholder="7.99">
      <label for="bump_headline">Bump headline</label><input id="bump_headline" name="bump_headline" value="${esc(p?.bump_headline ?? "")}" placeholder="Yes, add the companion guide">
    </div>
    </details>
    <details class="adv" data-tab-panel="funnel" open><summary>Bundle ${p?.product_type === "bundle" ? `<span class="badge">Bundle</span>` : `<span class="badge grey">Standard</span>`}<span class="chev" aria-hidden="true"></span></summary><div class="adv-body">
      <p class="muted">A bundle has its own price and delivers its own files plus every included product\'s files. Bundles cannot contain other bundles.</p>
      <p class="muted">Product type is set in the rail on the right. Included products below apply to bundles.</p>
      <fieldset><legend>Included products (bundles only)</legend>
      ${others.results.filter((o) => o.product_type !== "bundle" && o.product_type !== "lead_magnet").map((o) => `<div style="margin:8px 0"><input type="checkbox" id="bundle-${o.id}" name="bundle_product_ids" value="${o.id}" ${bundleIds.includes(o.id) ? "checked" : ""} style="width:auto"> <label for="bundle-${o.id}" style="display:inline;font-weight:500;margin:0">${esc(o.title)}</label></div>`).join("") || '<p class="muted">No other products yet.</p>'}
      </fieldset>
    </div>
    </details>
    <details class="adv" data-tab-panel="funnel" open><summary>Post-purchase funnel ${p?.upsell_product_id || p?.downsell_product_id || p?.upsell2_product_id || p?.cross_sell_product_id ? `<span class="badge">Configured</span>` : `<span class="badge grey">Off</span>`}<span class="chev" aria-hidden="true"></span></summary><div class="adv-body">
      <p class="muted">After payment, buyers see the upsell (one-click where the gateway saved their payment method), then the downsell if they decline, then the second upsell, then a cross-sell on the thank-you page. Offer prices follow geo/PPP pricing in the order currency (Admin - Geo pricing); offers that cannot be priced in that currency are hidden.</p>
      ${offerSelect("upsell", "Upsell", p?.upsell_product_id, p?.upsell_price_minor, p?.upsell_headline)}
      ${offerSelect("downsell", "Downsell (shown when upsell is declined)", p?.downsell_product_id, p?.downsell_price_minor, p?.downsell_headline)}
      ${offerSelect("upsell2", "Second upsell", p?.upsell2_product_id, p?.upsell2_price_minor, p?.upsell2_headline)}
      ${offerSelect("cross_sell", "Thank-you cross-sell", p?.cross_sell_product_id, p?.cross_sell_price_minor, p?.cross_sell_headline)}
    </div>
    </details>
    <details class="adv" data-tab-panel="funnel" open><summary>A/B test ${p?.ab_enabled ? `<span class="badge warn">Running</span>` : `<span class="badge grey">Off</span>`}<span class="chev" aria-hidden="true"></span></summary><div class="adv-body">
      <p class="muted">Visitors are split 50/50 (sticky cookie). Variant B can change the headline and/or the real price charged. Stats and winner selection appear below once the product exists.</p>
      <div style="margin:14px 0"><input type="checkbox" id="ab_enabled" name="ab_enabled" value="1" ${p?.ab_enabled ? "checked" : ""} style="width:auto">
      <label for="ab_enabled" style="display:inline;font-weight:500;margin:0">Enable A/B test for this product</label></div>
      <label for="ab_headline">Variant B headline (blank = same title)</label>
      <input id="ab_headline" name="ab_headline" value="${esc(p?.ab_headline ?? "")}" placeholder="The cookbook that makes weeknights easy">
      <label for="ab_price">Variant B price (blank = same price)</label>
      <input id="ab_price" name="ab_price" value="${p?.ab_price_minor ? (p.ab_price_minor / 100).toFixed(2) : ""}" placeholder="12.99">
    </div>
    </details>
    <details class="adv" data-tab-panel="advanced" open><summary>Page design, sections &amp; SEO <span class="badge grey">${esc(p?.template ?? "classic")}</span><span class="chev" aria-hidden="true"></span></summary><div class="adv-body">
      <label for="template">Product page template</label>
      <select id="template" name="template">
        <option value="classic" ${p?.template !== "minimal" && p?.template !== "bold" ? "selected" : ""}>Classic (two-column)</option>
        <option value="minimal" ${p?.template === "minimal" ? "selected" : ""}>Minimal (single column)</option>
        <option value="bold" ${p?.template === "bold" ? "selected" : ""}>Bold (long-form sales page)</option>
      </select>
      ${!isNew && p?.slug ? `<p class="muted">Preview (admin session required; works for drafts too):
        <a href="/p/${esc(p.slug)}?preview_template=classic" target="_blank" rel="noopener">Classic</a> ·
        <a href="/p/${esc(p.slug)}?preview_template=minimal" target="_blank" rel="noopener">Minimal</a> ·
        <a href="/p/${esc(p.slug)}?preview_template=bold" target="_blank" rel="noopener">Bold</a></p>` : ""}
      <fieldset><legend>Sections shown on the product page</legend>
        ${[["show_benefits", "Benefits list"], ["show_faq", "FAQ"], ["show_guarantee", "Guarantee"], ["show_testimonials", "Testimonials / reviews"]].map(([name, label]) => `
        <div style="margin:8px 0"><input type="hidden" name="_section_${name}" value="1"><input type="checkbox" id="${name}" name="${name}" value="1" ${!p || (p as unknown as Record<string, number>)[name] !== 0 ? "checked" : ""} style="width:auto">
        <label for="${name}" style="display:inline;font-weight:500;margin:0">${label}</label></div>`).join("")}
      </fieldset>
      <p class="muted">Reviews themselves are managed in <a href="/admin/testimonials">Admin → Testimonials</a>; a countdown for this product (with optional sale price) in <a href="/admin/countdowns${p?.id ? `?product=${p.id}` : ""}">Admin → Countdowns</a>.</p>
      <label for="availability_text">Availability line (optional; only shown when you write one — keep it honest)</label>
      <input id="availability_text" name="availability_text" value="${esc(p?.availability_text ?? "")}" placeholder="Instant download, updated for 2027">
      <label for="meta_title">SEO meta title (blank = product title)</label>
      <input id="meta_title" name="meta_title" value="${esc(p?.meta_title ?? "")}" maxlength="200">
      <label for="meta_description">SEO meta description (blank = start of description)</label>
      <textarea id="meta_description" name="meta_description" rows="2" maxlength="300">${esc(p?.meta_description ?? "")}</textarea>
    </div>
    </details>
    <details class="adv" data-tab-panel="advanced" open><summary>License keys ${p?.license_enabled ? `<span class="badge">On</span>` : `<span class="badge grey">Off</span>`}<span class="chev" aria-hidden="true"></span></summary><div class="adv-body">
      <p class="muted">When enabled, every paid order gets one license key per unit, delivered in the email and on the thank-you page. Keys come from the pool in <a href="/admin/licenses">Admin → Licenses</a> (generate/import there), or are minted automatically at purchase when auto-generate is on. Buyers activate devices via the public license API; the seat limit caps simultaneous devices. Bundles license their included license-enabled products too.</p>
      <div style="margin:14px 0"><input type="hidden" name="_license_marker" value="1"><input type="checkbox" id="license_enabled" name="license_enabled" value="1" ${p?.license_enabled ? "checked" : ""} style="width:auto">
      <label for="license_enabled" style="display:inline;font-weight:500;margin:0">Deliver a license key with this product</label></div>
      <div class="grid cols2">
        <div><label for="license_seats">Device seats per key (0 = unlimited)</label>
        <input id="license_seats" name="license_seats" type="number" min="0" max="1000" step="1" value="${p?.license_seats ?? 1}"></div>
        <div><label for="license_expiry_days">Key expiry in days from purchase (blank = never)</label>
        <input id="license_expiry_days" name="license_expiry_days" type="number" min="1" step="1" value="${p?.license_expiry_days ?? ""}" placeholder="365"></div>
        <div><label for="license_prefix">Key prefix (optional, up to 8 letters/digits)</label>
        <input id="license_prefix" name="license_prefix" value="${esc(p?.license_prefix ?? "")}" placeholder="PRO" maxlength="12"></div>
        <div style="align-self:end"><input type="checkbox" id="license_auto_generate" name="license_auto_generate" value="1" ${!p || p.license_auto_generate !== 0 ? "checked" : ""} style="width:auto">
        <label for="license_auto_generate" style="display:inline;font-weight:500;margin:0">Auto-generate when pool is empty</label></div>
      </div>
    </div>
    </details>
    <details class="adv" data-tab-panel="advanced" open><summary>Lead magnet ${p?.product_type === "lead_magnet" ? `<span class="badge">Lead magnet</span>` : `<span class="badge grey">Off</span>`}<span class="chev" aria-hidden="true"></span></summary><div class="adv-body">
      <p class="muted">Set the product type above to <strong>Lead magnet (free)</strong>, price 0, attach the free file under Deliverable files, and set status active. The landing page lives at <code>/free/${esc(p?.slug ?? "your-slug")}</code>; signup is double opt-in, then the file is delivered by signed download link. Sequence emails, leads, analytics and the embeddable form are in <a href="/admin/leads">Admin → Leads</a>. Lead magnets are hidden from the storefront grid and cannot be checked out.</p>
      <label for="lead_headline">Landing headline (blank = product title)</label>
      <input id="lead_headline" name="lead_headline" value="${esc(p?.lead_headline ?? "")}" placeholder="Get the free starter guide">
      <label for="lead_button_text">Signup button text</label>
      <input id="lead_button_text" name="lead_button_text" value="${esc(p?.lead_button_text ?? "")}" placeholder="Send me the free download">
      <div class="grid cols2">
        <div><label for="lead_stop_mode">Stop sequence emails when the lead buys</label>
        <select id="lead_stop_mode" name="lead_stop_mode">
          <option value="any" ${p?.lead_stop_mode !== "related" && p?.lead_stop_mode !== "never" ? "selected" : ""}>Any product</option>
          <option value="related" ${p?.lead_stop_mode === "related" ? "selected" : ""}>Only the related product</option>
          <option value="never" ${p?.lead_stop_mode === "never" ? "selected" : ""}>Never (keep sending)</option>
        </select></div>
        <div><label for="lead_related_product_id">Related product (sequence {{product_url}} + related stop rule)</label>
        <select id="lead_related_product_id" name="lead_related_product_id">
          <option value="">None</option>
          ${others.results.filter((o) => o.product_type !== "lead_magnet").map((o) => `<option value="${o.id}" ${p?.lead_related_product_id === o.id ? "selected" : ""}>${esc(o.title)}</option>`).join("")}
        </select></div>
      </div>
    </div>
    </details>
    <details class="adv" data-tab-panel="advanced" open><summary>PDF watermark ${p?.pdf_watermark_enabled ? `<span class="badge">On</span>` : `<span class="badge grey">Off</span>`}<span class="chev" aria-hidden="true"></span></summary><div class="adv-body">
      <p class="muted">When on, every buyer of this product gets a personalised copy of its PDF files, stamped with their email and order number (diagonal and/or footer; template, opacity, position and size in <a href="/admin/settings#watermark">Settings → PDF watermark</a>). The stamped copy is generated in the background after payment and cached per order; until it is ready — and if a PDF cannot be stamped (encrypted, corrupt, over the size guard) — buyers download the original, so nobody is ever blocked. The original file is never modified. Non-PDF files are unaffected. Bundles: files are stamped when the bundle or the file's own product has this on. Per-order status and regenerate live on the order page.</p>
      <div style="margin:14px 0"><input type="hidden" name="_watermark_marker" value="1"><input type="checkbox" id="pdf_watermark_enabled" name="pdf_watermark_enabled" value="1" ${p?.pdf_watermark_enabled ? "checked" : ""} style="width:auto">
      <label for="pdf_watermark_enabled" style="display:inline;font-weight:500;margin:0">Stamp buyer email + order number onto PDF downloads</label></div>
    </div>
    </details>
    </div>
<aside class="editor-rail" aria-label="Product status and publishing">
      <div class="card">
        <p class="rail-label" id="status-label">Status</p>
        <div class="seg" role="radiogroup" aria-labelledby="status-label" style="display:flex">
          ${["draft", "active", "archived"].map((st) => `<label style="flex:1;justify-content:center"><input type="radio" name="status" value="${st}" ${statusValue === st ? "checked" : ""}>${st.replace(/^./, (ch) => ch.toUpperCase())}</label>`).join("")}
        </div>
        <p class="field-hint">${statusValue === "active" ? "Live in your store — buyers can purchase." : statusValue === "archived" ? "Hidden from the store; past orders keep their downloads." : "Not visible to buyers yet. Set Active to publish."}</p>
        <label for="product_type">Product type</label><select id="product_type" name="product_type">
          <option value="standard" ${p?.product_type !== "bundle" && p?.product_type !== "lead_magnet" ? "selected" : ""}>Standard product</option>
          <option value="bundle" ${p?.product_type === "bundle" ? "selected" : ""}>Bundle</option>
          <option value="lead_magnet" ${p?.product_type === "lead_magnet" ? "selected" : ""}>Lead magnet (free)</option>
        </select>
        <label for="slug">Product URL</label>
        <div class="slug-field"><span class="prefix" aria-hidden="true">/p/</span><input id="slug" name="slug" value="${esc(p?.slug ?? "")}" placeholder="auto-from-title" aria-describedby="slug-hint"><button type="button" class="copy-btn" data-copy="#slug" aria-label="Copy product slug">${icon("copy", 16)}</button></div>
        <p class="field-hint" id="slug-hint">Blank = generated from the title on save.</p>
        ${!isNew && p?.slug ? `<p style="margin:14px 0 0"><a class="btn secondary" style="width:100%" href="/p/${esc(p.slug)}" target="_blank" rel="noopener">${icon("external", 16)} Preview product page</a></p>` : ""}
      </div>
      <div class="card">
        <p class="rail-label">Search preview</p>
        <div class="seo-preview" aria-label="Search result preview">
          <div class="seo-url">/p/${esc(p?.slug ?? "your-product")}</div>
          <div class="seo-title">${esc(p?.meta_title || p?.title || "Your product title")}</div>
          <div class="seo-desc">${esc((p?.meta_description || "").slice(0, 160) || "Your meta description (or the start of the product description) shows here in search results.")}</div>
        </div>
        <p class="field-hint">Edit SEO title/description under Page design, sections &amp; SEO.</p>
      </div>
      <div class="card">
        <p class="rail-label">At a glance</p>
        <div class="spec-rows" style="margin-top:0;border-top:0">
          <div class="spec-row"><span class="k">Price</span><span class="v">${p ? fmtMoney(p.price_minor!, p.currency ?? "USD") : "Not set"}</span></div>
          <div class="spec-row"><span class="k">Deliverables</span><span class="v">${files.length} file${files.length === 1 ? "" : "s"}</span></div>
          <div class="spec-row"><span class="k">Images</span><span class="v">${galleryImages.length}</span></div>
          <div class="spec-row"><span class="k">Template</span><span class="v">${esc(p?.template ?? "classic")}</span></div>
        </div>
      </div>
    </aside>
    </div>
    <div class="sticky-save-bar" data-dirty-bar hidden>
      <p class="muted" data-dirty-note>Unsaved changes</p>
      <a class="btn secondary" href="/admin/products">Back to products</a>
      <button class="btn" type="submit">${isNew ? "Create product" : "Save product"}</button>
    </div>
    <p style="margin-top:18px"><button class="btn" type="submit">${isNew ? "Create product" : "Save product"}</button>
    <a class="btn secondary" href="/admin/products">Back</a></p>
  </form>
  ${!isNew ? `<div class="card" style="margin-top:18px" data-tab-panel="media"><h2 style="margin-top:0">Image gallery</h2>${gallerySection}
    <form method="post" action="/admin/products/${p!.id}/images" enctype="multipart/form-data" style="margin-top:16px">
      <label for="gallery-images">Add gallery images (compressed/resized in your browser, variants generated)</label>
      <input id="gallery-images" type="file" name="images" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" multiple data-ss-image-optimize data-ss-variants>
      <label for="gallery-alt">Alt text for the new image(s)</label>
      <input id="gallery-alt" name="gallery_alt" placeholder="Inside pages showing the recipe layout">
      <p style="margin-top:12px"><button class="btn secondary" type="submit">Add images</button></p>
    </form>
  </div>` : ""}
  ${!isNew ? `<div class="card" style="margin-top:18px" data-tab-panel="funnel">
      <h2 style="margin-top:0">A/B test results</h2>
      ${p?.ab_enabled ? '<p><span class="badge warn">Experiment running</span></p>' : '<p class="muted">Experiment is off. Enable it above and save to start splitting traffic.</p>'}
      <table><tr><th scope="col">Variant</th><th scope="col">Views</th><th scope="col">Checkouts</th><th scope="col">Purchases</th><th scope="col">Revenue</th><th scope="col">Conversion</th></tr>
      ${abStats.map((v) => `<tr><td><strong>${v.variant}</strong></td><td>${v.views}</td><td>${v.checkouts}</td><td>${v.purchases}</td><td>${fmtMoney(v.revenueMinor, v.currency)}</td><td>${v.views ? ((v.purchases / v.views) * 100).toFixed(1) : "0.0"}%</td></tr>`).join("")}
      </table>
      <div style="display:flex;gap:10px;margin-top:16px;flex-wrap:wrap">
        <form method="post" action="/admin/products/${p!.id}/ab/promote" data-confirm="Promote variant B? Its headline and price become the product title and price, and the experiment stops.">
          <button class="btn" type="submit">Promote variant B as winner</button></form>
        <form method="post" action="/admin/products/${p!.id}/ab/stop" data-confirm="Stop the experiment and keep variant A (current title and price)?">
          <button class="btn secondary" type="submit">Stop experiment (keep A)</button></form>
      </div>
    </div>` : ""}`;
}

admin.get("/admin/products/new", async (c) => {
  return c.html(
    adminPage({ title: "New product", active: "products", actionHtml: `<button class="btn" type="submit" form="product-form">Create product</button>`, body: await productForm(c, null, []) }),
  );
});

admin.get("/admin/products/:id", async (c) => {
  const p = await c.env.DB.prepare("SELECT * FROM products WHERE id = ?")
    .bind(c.req.param("id"))
    .first<ProductRow>();
  if (!p) return c.html(adminPage({ title: "Not found", active: "products", body: "<p>Product not found.</p>" }), 404);
  const files = await c.env.DB.prepare(
    "SELECT id, filename, size_bytes FROM product_files WHERE product_id = ?",
  )
    .bind(p.id)
    .all<{ id: string; filename: string; size_bytes: number }>();
  return c.html(
    adminPage({
      title: `Edit: ${p.title}`,
      active: "products",
      actionHtml: `<a class="btn secondary" href="/p/${esc(p.slug)}" target="_blank" rel="noopener">Preview</a><button class="btn" type="submit" form="product-form">Save product</button>`,
      body: await productForm(c, p, files.results),
    }),
  );
});

async function saveProductUploads(
  env: AppEnv["Bindings"],
  productId: string,
  form: FormData,
): Promise<void> {
  // Gallery pipeline: client-optimised images + responsive variants
  // (manifest) when JS ran; plain originals otherwise. Legacy
  // image_key cover is kept in sync by saveProductImages.
  const imageFiles = ([...form.getAll("image"), ...form.getAll("images")] as unknown[]).filter(
    (f): f is File => typeof f === "object" && f !== null && "size" in (f as File),
  );
  if (imageFiles.length) {
    const manifest = parseUploadManifest(
      typeof form.get("image_manifest") === "string"
        ? (form.get("image_manifest") as string)
        : null,
    );
    const alt = String(form.get("image_alt") ?? "").trim();
    await saveProductImages(env, productId, imageFiles, manifest, alt);
  }
  const deliverable = form.get("deliverable") as File | string | null;
  if (deliverable && typeof deliverable === "object" && deliverable.size > 0) {
    const key = `files/${productId}/${crypto.randomUUID()}-${deliverable.name.replace(/[^A-Za-z0-9._-]/g, "_")}`;
    await env.FILES.put(key, await deliverable.arrayBuffer(), {
      httpMetadata: { contentType: deliverable.type || "application/octet-stream" },
    });
    await env.DB.prepare(
      "INSERT INTO product_files (id, product_id, r2_key, filename, content_type, size_bytes) VALUES (?, ?, ?, ?, ?, ?)",
    )
      .bind(
        crypto.randomUUID(),
        productId,
        key,
        deliverable.name,
        deliverable.type || "application/octet-stream",
        deliverable.size,
      )
      .run();
  }
}

function productFieldsFromForm(form: FormData) {
  const title = String(form.get("title") ?? "").trim();
  const slug = slugify(String(form.get("slug") ?? "") || title);
  const price = parseMoneyToMinor(String(form.get("price") ?? ""));
  const compareRaw = String(form.get("compare_at") ?? "").trim();
  const bumpPriceRaw = String(form.get("bump_price") ?? "").trim();
  const offerFields = (name: string) => {
    const priceRaw = String(form.get(`${name}_price`) ?? "").trim();
    return {
      product_id: String(form.get(`${name}_product_id`) ?? "") || null,
      price_minor: priceRaw ? parseMoneyToMinor(priceRaw) : null,
      headline: String(form.get(`${name}_headline`) ?? "").trim().slice(0, 200),
    };
  };
  const upsell = offerFields("upsell");
  const downsell = offerFields("downsell");
  const upsell2 = offerFields("upsell2");
  const crossSell = offerFields("cross_sell");
  const abPriceRaw = String(form.get("ab_price") ?? "").trim();
  const productType = ["bundle", "lead_magnet"].includes(String(form.get("product_type")))
    ? String(form.get("product_type"))
    : "standard";
  return {
    title,
    slug,
    description: cleanRichTextForSave(String(form.get("description") ?? "")),
    benefits: String(form.get("benefits") ?? ""),
    faq_json: linesToFaq(String(form.get("faq") ?? "")),
    guarantee_text: String(form.get("guarantee_text") ?? ""),
    // Lead magnets are free by definition; never store a price.
    price_minor: productType === "lead_magnet" ? 0 : price,
    compare_at_minor: compareRaw ? parseMoneyToMinor(compareRaw) : null,
    currency: String(form.get("currency") ?? "USD"),
    status: String(form.get("status") ?? "draft"),
    bump_product_id: String(form.get("bump_product_id") ?? "") || null,
    bump_price_minor: bumpPriceRaw ? parseMoneyToMinor(bumpPriceRaw) : null,
    bump_headline: String(form.get("bump_headline") ?? ""),
    image_alt: String(form.get("image_alt") ?? "").trim().slice(0, 300),
    product_type: productType,
    lead_headline: String(form.get("lead_headline") ?? "").trim().slice(0, 200),
    lead_button_text: String(form.get("lead_button_text") ?? "").trim().slice(0, 80),
    lead_stop_mode: ["any", "related", "never"].includes(String(form.get("lead_stop_mode")))
      ? String(form.get("lead_stop_mode"))
      : "any",
    lead_related_product_id: String(form.get("lead_related_product_id") ?? "") || null,
    bundle_product_ids: form
      .getAll("bundle_product_ids")
      .map((v) => String(v))
      .filter(Boolean),
    upsell_product_id: upsell.product_id,
    upsell_price_minor: upsell.price_minor,
    upsell_headline: upsell.headline,
    downsell_product_id: downsell.product_id,
    downsell_price_minor: downsell.price_minor,
    downsell_headline: downsell.headline,
    upsell2_product_id: upsell2.product_id,
    upsell2_price_minor: upsell2.price_minor,
    upsell2_headline: upsell2.headline,
    cross_sell_product_id: crossSell.product_id,
    cross_sell_price_minor: crossSell.price_minor,
    cross_sell_headline: crossSell.headline,
    ab_enabled: form.get("ab_enabled") === "1" ? 1 : 0,
    ab_headline: String(form.get("ab_headline") ?? "").trim().slice(0, 200),
    ab_price_minor: abPriceRaw ? parseMoneyToMinor(abPriceRaw) : null,
    template: ["classic", "minimal", "bold"].includes(String(form.get("template")))
      ? String(form.get("template"))
      : "classic",
    // Section toggles default ON when the admin form markers are
    // absent (older forms / programmatic creation).
    show_benefits: !form.has("_section_show_benefits") || form.get("show_benefits") === "1" ? 1 : 0,
    show_faq: !form.has("_section_show_faq") || form.get("show_faq") === "1" ? 1 : 0,
    show_guarantee: !form.has("_section_show_guarantee") || form.get("show_guarantee") === "1" ? 1 : 0,
    show_testimonials: !form.has("_section_show_testimonials") || form.get("show_testimonials") === "1" ? 1 : 0,
    meta_title: String(form.get("meta_title") ?? "").trim().slice(0, 200),
    meta_description: String(form.get("meta_description") ?? "").trim().slice(0, 300),
    availability_text: String(form.get("availability_text") ?? "").trim().slice(0, 200),
    // License fields default to off/1 seat when the marker is absent
    // (older forms / programmatic creation), like section toggles.
    license_enabled: form.has("_license_marker") && form.get("license_enabled") === "1" ? 1 : 0,
    license_seats: (() => {
      const n = Math.floor(Number(form.get("license_seats") ?? 1));
      return Number.isFinite(n) && n >= 0 && n <= 1000 ? n : 1;
    })(),
    license_expiry_days: (() => {
      const raw = String(form.get("license_expiry_days") ?? "").trim();
      const n = Math.floor(Number(raw));
      return raw && Number.isFinite(n) && n > 0 ? n : null;
    })(),
    license_prefix: String(form.get("license_prefix") ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8),
    license_auto_generate: !form.has("_license_marker") || form.get("license_auto_generate") === "1" ? 1 : 0,
    pdf_watermark_enabled: form.has("_watermark_marker") && form.get("pdf_watermark_enabled") === "1" ? 1 : 0,
    // Inventory defaults to untracked when the marker is absent
    // (older forms / programmatic creation).
    sku: normaliseSku(String(form.get("sku") ?? "")) || null,
    gtin: String(form.get("gtin") ?? "").trim() || null,
    track_stock: form.has("_inventory_marker") && form.get("track_stock") === "1" ? 1 : 0,
    stock_on_hand: (() => {
      const n = Math.floor(Number(form.get("stock_on_hand") ?? 0));
      return Number.isFinite(n) ? n : 0;
    })(),
    low_stock_threshold: (() => {
      const raw = String(form.get("low_stock_threshold") ?? "").trim();
      const n = Math.floor(Number(raw));
      return raw && Number.isFinite(n) && n >= 0 ? n : null;
    })(),
    allow_backorder: form.has("_inventory_marker") && form.get("allow_backorder") === "1" ? 1 : 0,
    show_available_stock: form.has("_inventory_marker") && form.get("show_available_stock") === "1" ? 1 : 0,
  };
}

// Bundle validation: included products must exist, must not be
// bundles themselves (no bundle-in-bundle loops), and a product that
// is included in another bundle cannot become a bundle.
async function validateBundle(
  env: AppEnv["Bindings"],
  productId: string | null,
  productType: string,
  bundleIds: string[],
): Promise<string | null> {
  if (productType !== "bundle") return null;
  if (productId && bundleIds.includes(productId)) {
    return "A bundle cannot include itself.";
  }
  for (const id of bundleIds) {
    const row = await env.DB.prepare(
      "SELECT title, product_type FROM products WHERE id = ?",
    )
      .bind(id)
      .first<{ title: string; product_type: string }>();
    if (!row) return "An included bundle product no longer exists.";
    if (row.product_type === "bundle") {
      return `"${row.title}" is itself a bundle. Bundles cannot contain other bundles.`;
    }
  }
  if (productId) {
    const bundles = await env.DB.prepare(
      "SELECT title, bundle_product_ids FROM products WHERE product_type = 'bundle' AND id != ?",
    )
      .bind(productId)
      .all<{ title: string; bundle_product_ids: string }>();
    for (const b of bundles.results) {
      try {
        const ids = JSON.parse(b.bundle_product_ids || "[]") as unknown;
        if (Array.isArray(ids) && ids.includes(productId)) {
          return `This product is included in the bundle "${b.title}", so it cannot become a bundle itself. Remove it from that bundle first.`;
        }
      } catch {
        // ignore malformed legacy data
      }
    }
  }
  return null;
}

// SKU (case-insensitive) and GTIN (check digit) validation for the
// product editor; uniqueness is also enforced by partial indexes.
async function validateInventoryFields(
  env: AppEnv["Bindings"],
  productId: string | null,
  f: { sku: string | null; gtin: string | null },
): Promise<string | null> {
  if (f.gtin && !validGtin(f.gtin)) {
    return "GTIN must be 8, 12, 13 or 14 digits with a valid check digit.";
  }
  if (f.sku) {
    const clash = await env.DB.prepare(
      "SELECT title FROM products WHERE LOWER(sku) = LOWER(?) AND id != ?",
    ).bind(f.sku, productId ?? "").first<{ title: string }>().catch(() => null);
    if (clash) return `SKU "${f.sku}" is already used by "${clash.title}".`;
  }
  if (f.gtin) {
    const clash = await env.DB.prepare(
      "SELECT title FROM products WHERE gtin = ? AND id != ?",
    ).bind(f.gtin, productId ?? "").first<{ title: string }>().catch(() => null);
    if (clash) return `GTIN ${f.gtin} is already used by "${clash.title}".`;
  }
  return null;
}

admin.post("/admin/products", async (c) => {
  const form = await c.req.formData();
  const f = productFieldsFromForm(form);
  if (!f.title || f.price_minor === null) {
    return c.html(adminPage({ title: "New product", active: "products", body: "<p>Title and a valid price are required.</p>" }), 400);
  }
  const bundleError = await validateBundle(c.env, null, f.product_type, f.bundle_product_ids);
  if (bundleError) {
    return c.html(adminPage({ title: "New product", active: "products", body: `<p role="alert">${esc(bundleError)}</p><p><a class="btn" href="/admin/products/new">Back</a></p>` }), 400);
  }
  const inventoryError = await validateInventoryFields(c.env, null, f);
  if (inventoryError) {
    return c.html(adminPage({ title: "New product", active: "products", body: `<p role="alert">${esc(inventoryError)}</p><p><a class="btn" href="/admin/products/new">Back</a></p>` }), 400);
  }
  const id = crypto.randomUUID();
  try {
    await c.env.DB.prepare(
      `INSERT INTO products (id, slug, title, description, benefits, faq_json, guarantee_text,
         price_minor, compare_at_minor, currency, status, bump_product_id, bump_price_minor, bump_headline, image_alt,
         product_type, bundle_product_ids,
         upsell_product_id, upsell_price_minor, upsell_headline,
         downsell_product_id, downsell_price_minor, downsell_headline,
         upsell2_product_id, upsell2_price_minor, upsell2_headline,
         cross_sell_product_id, cross_sell_price_minor, cross_sell_headline,
         ab_enabled, ab_headline, ab_price_minor, ab_started_at,
         template, show_benefits, show_faq, show_guarantee, show_testimonials,
         meta_title, meta_description, availability_text,
         license_enabled, license_seats, license_expiry_days, license_prefix, license_auto_generate,
         lead_magnet_enabled, lead_headline, lead_button_text, lead_stop_mode, lead_related_product_id,
         pdf_watermark_enabled,
         sku, gtin, track_stock, stock_on_hand, low_stock_threshold, allow_backorder, show_available_stock)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? THEN datetime('now') ELSE NULL END, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(id, f.slug, f.title, f.description, f.benefits, f.faq_json, f.guarantee_text,
        f.price_minor, f.compare_at_minor, f.currency, f.status, f.bump_product_id,
        f.bump_price_minor, f.bump_headline, f.image_alt,
        f.product_type, JSON.stringify(f.product_type === "bundle" ? f.bundle_product_ids : []),
        f.upsell_product_id, f.upsell_price_minor, f.upsell_headline,
        f.downsell_product_id, f.downsell_price_minor, f.downsell_headline,
        f.upsell2_product_id, f.upsell2_price_minor, f.upsell2_headline,
        f.cross_sell_product_id, f.cross_sell_price_minor, f.cross_sell_headline,
        f.ab_enabled, f.ab_headline, f.ab_price_minor, f.ab_enabled,
        f.template, f.show_benefits, f.show_faq, f.show_guarantee,
        f.show_testimonials, f.meta_title, f.meta_description, f.availability_text,
        f.license_enabled, f.license_seats, f.license_expiry_days, f.license_prefix, f.license_auto_generate,
        f.product_type === "lead_magnet" ? 1 : 0, f.lead_headline, f.lead_button_text,
        f.lead_stop_mode, f.lead_related_product_id, f.pdf_watermark_enabled,
        f.sku, f.gtin, f.track_stock, f.stock_on_hand, f.low_stock_threshold,
        f.allow_backorder, f.show_available_stock)
      .run();
  } catch {
    return c.html(adminPage({ title: "New product", active: "products", body: "<p>That slug, SKU or GTIN is already used by another product. Change it and try again.</p>" }), 400);
  }
  if (f.track_stock) {
    await adjustStock(c.env, id, {
      setOnHand: f.stock_on_hand, reason: "initial stock",
      actor: c.get("admin")?.email ?? "admin",
    }).catch(() => undefined);
  }
  await saveProductUploads(c.env, id, form);
  await audit(c.env, c.get("admin")?.email ?? "admin", "product_created", f.slug);
  await bumpCacheVersion(c.env);
  return c.redirect(`/admin/products/${id}`);
});

admin.post("/admin/products/:id", async (c) => {
  const id = c.req.param("id");
  const form = await c.req.formData();
  const f = productFieldsFromForm(form);
  if (!f.title || f.price_minor === null) {
    return c.html(adminPage({ title: "Edit product", active: "products", body: "<p>Title and a valid price are required.</p>" }), 400);
  }
  const bundleError = await validateBundle(c.env, id, f.product_type, f.bundle_product_ids);
  if (bundleError) {
    return c.html(adminPage({ title: "Edit product", active: "products", body: `<p role="alert">${esc(bundleError)}</p><p><a class="btn" href="/admin/products/${id}">Back</a></p>` }), 400);
  }
  const inventoryError = await validateInventoryFields(c.env, id, f);
  if (inventoryError) {
    return c.html(adminPage({ title: "Edit product", active: "products", body: `<p role="alert">${esc(inventoryError)}</p><p><a class="btn" href="/admin/products/${id}">Back</a></p>` }), 400);
  }
  const beforeStock = await c.env.DB.prepare(
    "SELECT stock_on_hand FROM products WHERE id = ?",
  ).bind(id).first<{ stock_on_hand: number }>().catch(() => null);
  try {
    await c.env.DB.prepare(
      `UPDATE products SET slug = ?, title = ?, description = ?, benefits = ?, faq_json = ?,
         guarantee_text = ?, price_minor = ?, compare_at_minor = ?, currency = ?, status = ?,
         bump_product_id = ?, bump_price_minor = ?, bump_headline = ?, image_alt = ?,
         product_type = ?, bundle_product_ids = ?,
         upsell_product_id = ?, upsell_price_minor = ?, upsell_headline = ?,
         downsell_product_id = ?, downsell_price_minor = ?, downsell_headline = ?,
         upsell2_product_id = ?, upsell2_price_minor = ?, upsell2_headline = ?,
         cross_sell_product_id = ?, cross_sell_price_minor = ?, cross_sell_headline = ?,
         ab_enabled = ?, ab_headline = ?, ab_price_minor = ?,
         ab_started_at = CASE WHEN ? = 1 AND ab_enabled = 0 THEN datetime('now') ELSE ab_started_at END,
         template = ?, show_benefits = ?, show_faq = ?, show_guarantee = ?,
         show_testimonials = ?, meta_title = ?, meta_description = ?,
         availability_text = ?,
         license_enabled = ?, license_seats = ?, license_expiry_days = ?,
         license_prefix = ?, license_auto_generate = ?,
         lead_magnet_enabled = ?, lead_headline = ?, lead_button_text = ?,
         lead_stop_mode = ?, lead_related_product_id = ?,
         pdf_watermark_enabled = ?,
         sku = ?, gtin = ?, track_stock = ?, low_stock_threshold = ?,
         allow_backorder = ?, show_available_stock = ?,
         updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(f.slug, f.title, f.description, f.benefits, f.faq_json, f.guarantee_text,
        f.price_minor, f.compare_at_minor, f.currency, f.status, f.bump_product_id,
        f.bump_price_minor, f.bump_headline, f.image_alt,
        f.product_type, JSON.stringify(f.product_type === "bundle" ? f.bundle_product_ids : []),
        f.upsell_product_id, f.upsell_price_minor, f.upsell_headline,
        f.downsell_product_id, f.downsell_price_minor, f.downsell_headline,
        f.upsell2_product_id, f.upsell2_price_minor, f.upsell2_headline,
        f.cross_sell_product_id, f.cross_sell_price_minor, f.cross_sell_headline,
        f.ab_enabled, f.ab_headline, f.ab_price_minor, f.ab_enabled,
        f.template, f.show_benefits, f.show_faq, f.show_guarantee,
        f.show_testimonials, f.meta_title, f.meta_description, f.availability_text,
        f.license_enabled, f.license_seats, f.license_expiry_days, f.license_prefix, f.license_auto_generate,
        f.product_type === "lead_magnet" ? 1 : 0, f.lead_headline, f.lead_button_text,
        f.lead_stop_mode, f.lead_related_product_id, f.pdf_watermark_enabled,
        f.sku, f.gtin, f.track_stock, f.low_stock_threshold,
        f.allow_backorder, f.show_available_stock, id)
      .run();
  } catch {
    return c.html(adminPage({ title: "Edit product", active: "products", body: "<p>That slug, SKU or GTIN is already used by another product.</p>" }), 400);
  }
  if (beforeStock && beforeStock.stock_on_hand !== f.stock_on_hand) {
    await adjustStock(c.env, id, {
      setOnHand: f.stock_on_hand, reason: "product editor",
      actor: c.get("admin")?.email ?? "admin",
    }).catch(() => undefined);
    if (!f.track_stock) {
      // adjustStock opts the product in; respect the editor toggle.
      await c.env.DB.prepare("UPDATE products SET track_stock = 0 WHERE id = ?")
        .bind(id).run().catch(() => undefined);
    }
  }
  await saveProductUploads(c.env, id, form);
  await audit(c.env, c.get("admin")?.email ?? "admin", "product_updated", f.slug);
  await bumpCacheVersion(c.env);
  return c.redirect(`/admin/products/${id}`);
});

admin.post("/admin/products/:id/ab/promote", async (c) => {
  const id = c.req.param("id");
  const p = await c.env.DB.prepare("SELECT * FROM products WHERE id = ?")
    .bind(id)
    .first<ProductRow>();
  if (!p) return c.redirect("/admin/products");
  await c.env.DB.prepare(
    `UPDATE products SET
       title = CASE WHEN ab_headline != '' THEN ab_headline ELSE title END,
       price_minor = COALESCE(ab_price_minor, price_minor),
       ab_enabled = 0, updated_at = datetime('now')
     WHERE id = ?`,
  )
    .bind(id)
    .run();
  await audit(c.env, c.get("admin")?.email ?? "admin", "ab_promoted_b", p.slug);
  await bumpCacheVersion(c.env);
  return c.redirect(`/admin/products/${id}`);
});

admin.post("/admin/products/:id/ab/stop", async (c) => {
  const id = c.req.param("id");
  const p = await c.env.DB.prepare("SELECT slug FROM products WHERE id = ?")
    .bind(id)
    .first<{ slug: string }>();
  await c.env.DB.prepare(
    "UPDATE products SET ab_enabled = 0, updated_at = datetime('now') WHERE id = ?",
  )
    .bind(id)
    .run();
  await audit(c.env, c.get("admin")?.email ?? "admin", "ab_stopped", p?.slug ?? id);
  await bumpCacheVersion(c.env);
  return c.redirect(`/admin/products/${id}`);
});

// ---------- orders ----------

admin.get("/admin/orders", async (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 120);
  const status = ["paid", "pending", "refunded", "failed"].includes(c.req.query("status") ?? "")
    ? c.req.query("status")! : "";
  const { page, pageSize, offset } = pageParams(c);
  const where: string[] = [];
  const binds: string[] = [];
  if (q) { where.push("(order_number LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\')"); binds.push(`%${escapeLike(q)}%`, `%${escapeLike(q)}%`); }
  if (status) { where.push("status = ?"); binds.push(status); }
  const gateway = ["test", "stripe", "paypal", "razorpay", "phonepe", "cashfree", "coupon"].includes(c.req.query("gateway") ?? "")
    ? c.req.query("gateway")! : "";
  if (gateway) { where.push("gateway = ?"); binds.push(gateway); }
  const attention = c.req.query("attention") === "1";
  if (attention) where.push("needs_attention = 1");
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const [orders, totalRow] = await Promise.all([
    c.env.DB.prepare(
      `SELECT * FROM orders ${whereSql} ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`,
    ).bind(...binds, pageSize, offset).all<Record<string, string | number>>(),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM orders ${whereSql}`)
      .bind(...binds).first<{ n: number }>(),
  ]);
  const total = totalRow?.n ?? 0;
  return c.html(
    adminPage({
      title: "Orders",
      active: "orders",
      body: `${listToolbar({
        action: "/admin/orders", q, qLabel: "Search orders", qPlaceholder: "Order number or buyer email…",
        filterName: "status", filterLabel: "Status", filterValue: status,
        filterOptions: [["", "All statuses"], ["paid", "Paid"], ["pending", "Pending"], ["refunded", "Refunded"], ["failed", "Failed"]],
      })}
      <p class="muted" style="margin:10px 0">Segregate: <a href="/admin/orders?gateway=test">TEST orders</a> · <a href="/admin/orders?attention=1">Needs attention</a> · <a href="/admin/orders">All orders</a>. TEST orders never count as revenue.</p>
      <div class="card">${orders.results.length ? `<div class="table-wrap"><table class="table-cards"><thead><tr><th scope="col">Order</th><th scope="col">Email</th><th scope="col">Status</th><th scope="col" class="num">Total</th><th scope="col">Gateway</th><th scope="col">Ref / UTM</th><th scope="col">Date</th></tr></thead><tbody>
      ${orders.results.map((o) => `<tr><td data-label="Order"><a class="row-primary" href="/admin/orders/${o.id}">${esc(String(o.order_number))}</a>${o.funnel_step ? ` <span class="badge warn">${esc(String(o.funnel_step))}</span>` : ""}${o.variant ? ` <span class="badge grey">variant ${esc(String(o.variant))}</span>` : ""}</td><td data-label="Email">${esc(String(o.email))}</td><td data-label="Status">${statusPill(String(o.status))}</td><td data-label="Total" class="num">${fmtMoney(Number(o.total_minor), String(o.currency))}</td><td data-label="Gateway">${o.gateway === "test" ? '<span class="badge test">TEST</span>' : esc(String(o.gateway))}${o.needs_attention ? ' <span class="badge bad">needs attention</span>' : ""}</td><td data-label="Ref / UTM">${esc(String(o.ref || o.utm_source || "—"))}</td><td data-label="Date">${esc(String(o.created_at).slice(0, 10))}</td></tr>`).join("")}
      </tbody></table></div>
      ${paginationHtml({ base: "/admin/orders", page, pageSize, total, params: { ...(q ? { q } : {}), ...(status ? { status } : {}) } })}`
      : emptyState({
          icon: "receipt",
          title: q || status ? "No orders match" : "No orders yet",
          why: q || status
            ? "Try a different search or clear the status filter."
            : "Orders appear here the moment a buyer checks out. Share a product link to get the first one.",
          ctaHref: q || status ? "/admin/orders" : "/admin/products",
          ctaLabel: q || status ? "Clear filters" : "Go to products",
        })}</div>`,
    }),
  );
});

admin.get("/admin/orders/:id", async (c) => {
  const order = await getOrder(c.env, c.req.param("id"));
  if (!order) return c.html(adminPage({ title: "Not found", active: "orders", body: "<p>Order not found.</p>" }), 404);
  const items = await c.env.DB.prepare(
    "SELECT * FROM order_items WHERE order_id = ?",
  )
    .bind(order.id)
    .all<{ title_snapshot: string; price_minor: number; is_bump: number }>();
  const refunds = await c.env.DB.prepare(
    "SELECT gateway, gateway_refund_id, amount_minor, currency, status, actor, created_at FROM refunds WHERE order_id = ? ORDER BY created_at DESC",
  )
    .bind(order.id)
    .all<{ gateway: string; gateway_refund_id: string; amount_minor: number; currency: string; status: string; actor: string; created_at: string }>();
  const orderDiscounts = await c.env.DB.prepare(
    "SELECT name_snapshot, code_snapshot, stage, amount_minor, currency FROM order_discounts WHERE order_id = ? ORDER BY created_at, rowid",
  ).bind(order.id).all<{ name_snapshot: string; code_snapshot: string; stage: string; amount_minor: number; currency: string }>()
    .catch(() => ({ results: [] as never[] }));
  const orderLicenses = await listOrderLicenseKeys(c.env, order.id).catch(() => []);
  const orderWatermarks = await listOrderWatermarks(c.env, order.id).catch(() => []);
  const refundedMinor = order.refunded_minor ?? 0;
  const refundable = order.total_minor - refundedMinor;
  const refundError = c.req.query("refund_error");
  const refundDone = c.req.query("refunded");
  const emails = await c.env.DB.prepare(
    "SELECT status, provider, attempts, last_error, created_at FROM email_outbox WHERE order_id = ? ORDER BY created_at DESC",
  )
    .bind(order.id)
    .all<{ status: string; provider: string; attempts: number; last_error: string; created_at: string }>();
  return c.html(
    adminPage({
      title: `Order ${order.order_number}`,
      active: "orders",
      body: `${refundError ? `<div class="flash error" role="alert">Refund failed: ${esc(refundError)}</div>` : ""}
      ${refundDone ? `<div class="flash success" role="status">Refund issued: ${esc(refundDone)}</div>` : ""}
      ${adminTabs({ base: `/admin/orders/${order.id}`, current: "overview", label: "Order sections", tabs: [
        { key: "overview", label: "Overview" },
        { key: "refunds", label: "Refunds", count: refunds.results.length },
        { key: "delivery", label: "Delivery & emails", count: emails.results.length },
      ] })}
      <div class="card" data-tab-panel="overview">
        <p><strong>Email:</strong> ${esc(order.email)} · <strong>Status:</strong> ${statusBadge(order.status)} ·
        <strong>Total:</strong> ${fmtMoney(order.total_minor, order.currency)}
        ${order.discount_minor ? `(discount ${fmtMoney(order.discount_minor, order.currency)}${order.coupon_code ? `, coupon ${esc(order.coupon_code)}` : ""})` : ""}</p>
        <p class="muted">${order.tax_minor ? `${esc(order.tax_label || "Tax")} (${order.tax_rate_percent}%${order.prices_include_tax ? ", included in prices" : ", added at checkout"}): ${fmtMoney(order.tax_minor, order.currency)} · ` : ""}Terms: ${order.terms_accepted_at ? `accepted ${esc(order.terms_accepted_at)} UTC (policy v${order.terms_policy_version ?? "?"}, hash ${esc((order.terms_policy_hash || "").slice(0, 12))}…)` : "not recorded (legacy order)"} · Analytics consent: ${order.consent_given === 1 ? "accepted" : order.consent_given === 0 ? "declined" : "unknown"}</p>
        <p class="muted">Buyer country: ${esc(order.buyer_country || "unknown")}${order.country_group ? ` (${esc(order.country_group)})` : ""} · Pricing: ${esc(order.pricing_source || "base")}${order.pricing_rule_id ? ` · rule ${esc(order.pricing_rule_id.slice(0, 8))}…` : ""} · Currency: ${esc(order.currency)}</p>
        ${orderLicenses.length ? `<p class="muted">License keys: ${orderLicenses.map((k) => `${esc(k.productTitle)} ••••${esc(k.last4 || "????")} (${esc(k.status)}${k.expiresAt ? `, expires ${esc(k.expiresAt.slice(0, 10))}` : ""})`).join(" · ")} — manage in <a href="/admin/licenses?q=${encodeURIComponent(order.order_number)}">Licenses</a></p>` : ""}
        ${orderDiscounts.results.length ? `<p class="muted">Discounts applied: ${orderDiscounts.results.map((d) => `${esc(d.name_snapshot)}${d.code_snapshot ? ` (${esc(d.code_snapshot)})` : ""} [${esc(d.stage)}] -${fmtMoney(d.amount_minor, d.currency)}`).join(" · ")}</p>` : ""}
        ${order.needs_attention ? `<p class="flash error" role="alert">Needs attention: ${esc(order.needs_attention_reason || "flagged by the system")}</p>` : ""}
        <p class="muted">Gateway: ${order.gateway === "test" ? "TEST (simulated, excluded from revenue)" : esc(order.gateway)} · Ref: ${esc(order.ref || "—")} · UTM: ${esc([order.utm_source, order.utm_medium, order.utm_campaign].filter(Boolean).join(" / ") || "—")} · ${esc(order.created_at)}</p>
        ${order.parent_order_id ? `<p class="muted">Funnel add-on (${esc(order.funnel_step)}) of <a href="/admin/orders/${order.parent_order_id}">parent order</a>.</p>` : ""}
        ${order.variant ? `<p class="muted">A/B variant: <strong>${esc(order.variant)}</strong></p>` : ""}
        ${order.recovered_from_session_id ? `<p class="muted">Recovered from an abandoned checkout.</p>` : ""}
        ${refundedMinor > 0 ? `<p class="muted">Refunded so far: <strong>${fmtMoney(refundedMinor, order.currency)}</strong> of ${fmtMoney(order.total_minor, order.currency)}${order.status === "paid" ? " (partial — downloads still active)" : ""}</p>` : ""}
        ${order.stripe_payment_method_id ? `<p class="muted">Saved card on file with Stripe for one-click offers.</p>` : ""}
        ${order.paypal_vault_id ? `<p class="muted">Saved PayPal wallet (vault) on file for one-click offers.</p>` : ""}
        <table><tr><th scope="col">Item</th><th scope="col">Price</th><th scope="col"></th></tr>
        ${items.results.map((i) => `<tr><td>${esc(i.title_snapshot)}</td><td>${fmtMoney(i.price_minor, order.currency)}</td><td>${i.is_bump ? '<span class="badge warn">bump</span>' : ""}</td></tr>`).join("")}
        </table>
        <div style="display:flex;gap:10px;margin-top:20px;flex-wrap:wrap">
          ${order.status === "paid" ? `<form method="post" action="/admin/orders/${order.id}/resend"><button class="btn" type="submit">Resend delivery email</button></form>` : ""}
        </div>
        ${order.status === "paid" && refundable > 0 ? `
        <div style="margin-top:22px;border-top:1px solid #e7e5e4;padding-top:16px">
          <h2 style="font-size:17px;margin:0 0 8px">Refund via ${esc(order.gateway || "gateway")}</h2>
          <p class="muted">Refundable remainder: <strong>${fmtMoney(refundable, order.currency)}</strong>. Leave the amount blank for a full refund. A full refund stops download links and revokes license keys; a partial refund keeps both active.</p>
          <form method="post" action="/admin/orders/${order.id}/refund" data-confirm="Issue this refund at the gateway? This moves real money and cannot be undone.">
            <label for="refund_amount">Refund amount (blank = full ${fmtMoney(refundable, order.currency)})</label>
            <div style="display:flex;gap:10px;max-width:480px">
              <input id="refund_amount" name="amount" placeholder="${(refundable / 100).toFixed(2)}">
              <button class="btn danger" type="submit">Refund via gateway</button>
            </div>
          </form>
          <form method="post" action="/admin/orders/${order.id}/refund/mark-only" style="margin-top:12px" data-confirm="Mark refunded WITHOUT a gateway refund? Use only if you already refunded in the gateway dashboard. Download links stop working.">
            <button class="btn secondary small" type="submit">Mark refunded only (already refunded in dashboard)</button>
          </form>
        </div>` : ""}
      </div>
      ${refunds.results.length ? `<div class="card" data-tab-panel="refunds"><h2 style="margin-top:0">Refunds</h2>
        <table><tr><th scope="col">Amount</th><th scope="col">Gateway</th><th scope="col">Refund ID</th><th scope="col">Status</th><th scope="col">By</th><th scope="col">Date</th></tr>
        ${refunds.results.map((r) => `<tr><td>${fmtMoney(r.amount_minor, r.currency)}</td><td>${esc(r.gateway)}</td><td>${esc(r.gateway_refund_id)}</td><td>${esc(r.status)}</td><td>${esc(r.actor)}</td><td>${esc(r.created_at)}</td></tr>`).join("")}
        </table></div>` : ""}
      ${!refunds.results.length ? `<div class="card" data-tab-panel="refunds"><p class="muted" style="margin:0">No refunds on this order. Issue one from the Overview tab.</p></div>` : ""}
      ${orderWatermarks.length ? `<div class="card" style="margin-bottom:18px" data-tab-panel="delivery"><h2 style="margin-top:0">PDF watermarks</h2>
      <p class="muted">Buyer-stamped PDF copies for this order. Downloads serve the stamped copy when one exists and the original otherwise, so pending/unsupported/failed never blocks the buyer.</p>
      <table><tr><th scope="col">File</th><th scope="col">Status</th><th scope="col">Stamp</th><th scope="col">Pages</th><th scope="col">Updated</th><th scope="col"></th></tr>
      ${orderWatermarks.map((j) => `<tr><td>${esc(j.filename)}${j.detail ? `<div class="muted">${esc(j.detail)}</div>` : ""}</td><td>${statusBadge(j.status)}${j.reason ? ` <span class="muted">${esc(j.reason)}</span>` : ""}</td><td>${esc(j.stamp_text || "—")}</td><td>${j.page_count ?? "—"}</td><td>${esc(j.updated_at)}</td>
        <td><form method="post" action="/admin/orders/${order.id}/watermarks/${j.id}/regenerate"><button class="btn secondary small" type="submit">Regenerate</button></form></td></tr>`).join("")}
      </table></div>` : ""}
      <div class="card" data-tab-panel="delivery"><h2 style="margin-top:0">Emails</h2>
      ${emails.results.length ? `<table><tr><th scope="col">Status</th><th scope="col">Provider</th><th scope="col">Attempts</th><th scope="col">Error</th><th scope="col">Date</th></tr>
        ${emails.results.map((e) => `<tr><td>${statusBadge(e.status)}</td><td>${esc(e.provider || "—")}</td><td>${e.attempts}</td><td>${esc(e.last_error || "—")}</td><td>${esc(e.created_at)}</td></tr>`).join("")}</table>` : "<p class='muted'>No emails for this order.</p>"}
      </div>`,
    }),
  );
});

admin.post("/admin/orders/:id/resend", async (c) => {
  const order = await getOrder(c.env, c.req.param("id"));
  if (!order || order.status !== "paid") return c.redirect("/admin/orders");
  const origin = new URL(c.req.url).origin;
  await createGrantsAndEmail(c.env, order, origin, `resend:${Date.now()}`);
  await audit(c.env, c.get("admin")?.email ?? "admin", "delivery_resent", order.order_number);
  return c.redirect(`/admin/orders/${order.id}`);
});

admin.post("/admin/orders/:id/refund", async (c) => {
  const order = await getOrder(c.env, c.req.param("id"));
  if (!order) return c.redirect("/admin/orders");
  const form = await c.req.formData().catch(() => null);
  const amountRaw = String(form?.get("amount") ?? "").trim();
  const amountMinor = amountRaw ? parseMoneyToMinor(amountRaw) : null;
  if (amountRaw && (amountMinor === null || amountMinor <= 0)) {
    return c.redirect(
      `/admin/orders/${order.id}?refund_error=${encodeURIComponent("Enter a valid refund amount.")}`,
    );
  }
  try {
    const result = await refundOrder(
      c.env,
      order.id,
      amountMinor,
      c.get("admin")?.email ?? "admin",
      new URL(c.req.url).origin,
    );
    return c.redirect(
      `/admin/orders/${order.id}?refunded=${encodeURIComponent(
        `${fmtMoney(result.amountMinor, order.currency)} via ${order.gateway} (${result.gatewayRefundId})`,
      )}`,
    );
  } catch (err) {
    return c.redirect(
      `/admin/orders/${order.id}?refund_error=${encodeURIComponent(
        String(err).replace(/^Error:\s*/, "").slice(0, 300),
      )}`,
    );
  }
});

admin.post("/admin/orders/:id/refund/mark-only", async (c) => {
  const order = await getOrder(c.env, c.req.param("id"));
  if (!order) return c.redirect("/admin/orders");
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE orders SET status = 'refunded', refunded_minor = total_minor,
         refunded_at = datetime('now'), updated_at = datetime('now')
       WHERE id = ? AND status = 'paid'`,
    ).bind(order.id),
    c.env.DB.prepare(
      "UPDATE download_grants SET revoked_at = datetime('now') WHERE order_id = ? AND revoked_at IS NULL",
    ).bind(order.id),
  ]);
  await revokeOrderLicenses(c.env, order.id, "order refunded (mark only)").catch(() => undefined);
  await audit(c.env, c.get("admin")?.email ?? "admin", "order_refunded_mark_only", order.order_number);
  if (order.status === "paid") {
    await emitOrderRefunded(c.env, order.id, {
      refundId: `mark-only:${order.id}`,
      amountMinor: order.total_minor - (order.refunded_minor ?? 0),
      full: true,
      gatewayRefundId: "",
    }).catch(() => undefined);
  }
  return c.redirect(`/admin/orders/${order.id}`);
});

// ---------- customers & coupons ----------

admin.get("/admin/customers", async (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 120);
  const { page, pageSize, offset } = pageParams(c);
  const whereSql = q ? "WHERE email LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\'" : "";
  const binds = q ? [`%${escapeLike(q)}%`, `%${escapeLike(q)}%`] : [];
  const [customers, totalRow] = await Promise.all([
    c.env.DB.prepare(
      `SELECT * FROM customers ${whereSql} ORDER BY total_spent_minor DESC LIMIT ? OFFSET ?`,
    ).bind(...binds, pageSize, offset)
      .all<{ id: string; email: string; name: string; orders_count: number; total_spent_minor: number; created_at: string }>(),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM customers ${whereSql}`)
      .bind(...binds).first<{ n: number }>(),
  ]);
  const total = totalRow?.n ?? 0;
  const anonymised = c.req.query("anonymised");
  return c.html(
    adminPage({
      title: "Customers",
      active: "customers",
      body: `${anonymised ? '<p class="badge">Customer anonymised. Orders retained without personal data.</p>' : ""}
      <p class="muted">Per-customer privacy tools (export / anonymise) are in each row — for GDPR/CCPA requests.</p>
      ${listToolbar({ action: "/admin/customers", q, qLabel: "Search customers", qPlaceholder: "Email or name…" })}
      <div class="card">${customers.results.length ? `<div class="table-wrap"><table class="table-cards"><thead><tr><th scope="col">Email</th><th scope="col" class="num">Orders</th><th scope="col" class="num">Total spent (minor units, mixed currencies)</th><th scope="col">Since</th><th scope="col">Privacy</th></tr></thead><tbody>
      ${customers.results.map((cu) => `<tr><td data-label="Email"><strong>${esc(cu.email)}</strong>${cu.name ? `<div class="muted">${esc(cu.name)}</div>` : ""}</td><td data-label="Orders" class="num">${cu.orders_count}</td><td data-label="Total spent" class="num">${cu.total_spent_minor.toLocaleString("en-US")}</td><td data-label="Since">${esc(cu.created_at.slice(0, 10))}</td>
        <td data-label="Privacy"><a href="/admin/customers/${cu.id}/export" aria-label="Export data for ${esc(cu.email)}">Export JSON</a>
        <form method="post" action="/admin/customers/${cu.id}/anonymise" style="display:inline;margin-left:10px" data-confirm="Anonymise this customer? Email and name are scrubbed from the customer, orders, checkout sessions and emails. Order totals stay for accounting. This cannot be undone.">
          <button class="btn danger small" type="submit" aria-label="Anonymise ${esc(cu.email)}">Anonymise</button></form></td></tr>`).join("")}
      </tbody></table></div>
      ${paginationHtml({ base: "/admin/customers", page, pageSize, total, params: q ? { q } : {} })}`
      : emptyState({
          icon: "inbox",
          title: q ? "No customers match" : "No customers yet",
          why: q ? "Try a different email or name search." : "Buyers appear here after their first order, with export and privacy tools.",
          ctaHref: q ? "/admin/customers" : "/admin/products",
          ctaLabel: q ? "Clear search" : "Go to products",
        })}</div>`,
    }),
  );
});

async function customerExport(env: AppEnv["Bindings"], customerId: string, origin: string) {
  const customer = await env.DB.prepare("SELECT * FROM customers WHERE id = ?")
    .bind(customerId)
    .first<Record<string, unknown>>();
  if (!customer) return null;
  const email = String(customer.email);
  const orders = await env.DB.prepare(
    "SELECT * FROM orders WHERE customer_id = ? OR email = ? ORDER BY created_at",
  ).bind(customerId, email).all<Record<string, unknown>>();
  const orderIds = orders.results.map((o) => String(o.id));
  const items = orderIds.length
    ? await env.DB.prepare(
        `SELECT * FROM order_items WHERE order_id IN (${orderIds.map(() => "?").join(",")})`,
      ).bind(...orderIds).all<Record<string, unknown>>()
    : { results: [] };
  const events = orderIds.length
    ? await env.DB.prepare(
        `SELECT * FROM events WHERE order_id IN (${orderIds.map(() => "?").join(",")}) ORDER BY created_at`,
      ).bind(...orderIds).all<Record<string, unknown>>()
    : { results: [] };
  const checkoutSessions = await env.DB.prepare(
    "SELECT * FROM checkout_sessions WHERE email = ? ORDER BY created_at",
  ).bind(email).all<Record<string, unknown>>();
  const emails = await env.DB.prepare(
    "SELECT id, to_email, subject, text_body, kind, status, provider, created_at, sent_at FROM email_outbox WHERE to_email = ? ORDER BY created_at",
  ).bind(email).all<Record<string, unknown>>();
  const licenseAssignments = orderIds.length
    ? await env.DB.prepare(
        `SELECT a.product_id, a.unit_index, a.assigned_at, a.revoked_at,
                k.key_last4, k.status, k.expires_at
         FROM license_assignments a
         LEFT JOIN license_keys k ON k.id = a.license_key_id
         WHERE a.order_id IN (${orderIds.map(() => "?").join(",")})`,
      ).bind(...orderIds).all<Record<string, unknown>>().catch(() => ({ results: [] }))
    : { results: [] };
  const leads = await env.DB.prepare(
    `SELECT l.id, p.title AS magnet, l.email, l.name, l.status, l.source,
            l.ref, l.utm_source, l.utm_medium, l.utm_campaign,
            l.created_at, l.confirmed_at, l.unsubscribed_at, l.converted_at
     FROM leads l JOIN products p ON p.id = l.product_id
     WHERE l.email = ? ORDER BY l.created_at`,
  ).bind(email).all<Record<string, unknown>>().catch(() => ({ results: [] }));
  const suppression = await env.DB.prepare(
    "SELECT * FROM suppressions WHERE email = ?",
  ).bind(email).first<Record<string, unknown>>();
  const scrub = (row: Record<string, unknown>) => {
    const copy = { ...row };
    delete copy.stripe_payment_method_id;
    delete copy.paypal_vault_id;
    return copy;
  };
  return {
    exported_at: new Date().toISOString(),
    customer: scrub(customer),
    orders: orders.results.map(scrub),
    order_items: items.results,
    analytics_events_linked_to_orders: events.results,
    checkout_sessions: checkoutSessions.results,
    emails_sent: emails.results,
    license_keys_last4_only: licenseAssignments.results,
    lead_magnet_signups: leads.results,
    marketing_suppression: suppression ?? null,
    unsubscribe_url: email.endsWith("@anonymised.invalid")
      ? null
      : await unsubscribeUrl(env, origin, email),
    note: "Analytics events not linked to an order carry only a browser session id and campaign tags, with no email, so they cannot be attributed to this customer.",
  };
}

admin.get("/admin/customers/:id/export", async (c) => {
  const data = await customerExport(c.env, c.req.param("id"), new URL(c.req.url).origin);
  if (!data) return c.json({ error: "Customer not found." }, 404);
  await audit(c.env, c.get("admin")?.email ?? "admin", "customer_export", c.req.param("id"));
  c.header("Content-Disposition", `attachment; filename="customer-${c.req.param("id")}-export.json"`);
  return c.json(data);
});

admin.post("/admin/customers/:id/anonymise", async (c) => {
  const customer = await c.env.DB.prepare("SELECT id, email FROM customers WHERE id = ?")
    .bind(c.req.param("id"))
    .first<{ id: string; email: string }>();
  if (!customer) return c.redirect("/admin/customers");
  const scrubbed = `deleted-${customer.id}@anonymised.invalid`;
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE customers SET email = ?, name = '', stripe_customer_id = '', stripe_payment_method_id = '', paypal_vault_id = '', updated_at = datetime('now') WHERE id = ?").bind(scrubbed, customer.id),
    c.env.DB.prepare("UPDATE orders SET email = ?, stripe_customer_id = '', stripe_payment_method_id = '', paypal_vault_id = '', updated_at = datetime('now') WHERE customer_id = ? OR email = ?").bind(scrubbed, customer.id, customer.email),
    c.env.DB.prepare("UPDATE funnel_sessions SET email = ? WHERE email = ?").bind(scrubbed, customer.email),
    c.env.DB.prepare("UPDATE license_assignments SET email = ? WHERE email = ?").bind(scrubbed, customer.email),
    c.env.DB.prepare("UPDATE checkout_sessions SET email = ?, updated_at = datetime('now') WHERE email = ?").bind(scrubbed, customer.email),
    c.env.DB.prepare("UPDATE email_outbox SET to_email = ?, subject = '[removed]', html_body = '[removed]', text_body = '[removed]' WHERE to_email = ?").bind(scrubbed, customer.email),
    c.env.DB.prepare("UPDATE email_events SET email = ?, detail_json = '{}' WHERE email = ?").bind(scrubbed, customer.email),
    c.env.DB.prepare("UPDATE leads SET email = 'deleted-' || id || '@anonymised.invalid', name = '', status = 'unsubscribed', confirm_token_hash = NULL, confirm_expires_at = NULL, updated_at = datetime('now') WHERE email = ?").bind(customer.email),
    c.env.DB.prepare("DELETE FROM suppressions WHERE email = ?").bind(customer.email),
    c.env.DB.prepare("INSERT INTO audit_log (id, actor, action, detail) VALUES (?, ?, 'customer_anonymised', ?)").bind(
      crypto.randomUUID(), c.get("admin")?.email ?? "admin", customer.id,
    ),
  ]);
  return c.redirect("/admin/customers?anonymised=1");
});

admin.get("/admin/coupons", async (c) => {
  const coupons = await c.env.DB.prepare(
    "SELECT * FROM coupons ORDER BY created_at DESC",
  ).all<Record<string, string | number | null>>();
  return c.html(
    adminPage({
      title: "Discount codes",
      active: "coupons",
      body: `${c.req.query("error") ? `<div class="flash error" role="alert">${esc(c.req.query("error") ?? "")}</div>` : ""}
      ${adminTabs({ base: "/admin/coupons", current: "codes", label: "Discount sections", tabs: [
        { key: "codes", label: "Discount codes", href: "/admin/coupons" },
        { key: "automatic", label: "Automatic discounts", href: "/admin/promotions" },
        { key: "simulator", label: "Simulator", href: "/admin/promotions/simulator" },
      ] })}
      <p class="muted">Codes buyers type at checkout. Offers that apply on their own live under Automatic discounts.</p>
      <div class="card"><h2 style="margin-top:0">New discount code</h2>
        <form method="post" action="/admin/coupons">
          <div class="grid cols2">
            <div><label for="code">Code</label><input id="code" name="code" required placeholder="SAVE10"></div>
            <div><label for="kind">Type</label><select id="kind" name="kind"><option value="percent">Percent off</option><option value="fixed">Fixed amount off</option></select></div>
            <div><label for="value">Value (percent, or amount like 5.00)</label><input id="value" name="value" required placeholder="10"></div>
            <div><label for="currency">Currency (fixed only)</label><select id="currency" name="currency">${["USD", "INR", "EUR", "GBP", "AUD", "CAD", "SGD", "AED", "JPY", "CHF", "NZD", "ZAR", "BRL", "MXN", "PLN", "SEK", "NOK", "DKK", "HKD", "KRW"].map((cur) => `<option>${cur}</option>`).join("")}</select></div>
            <div><label for="max_redemptions">Max redemptions (blank = unlimited)</label><input id="max_redemptions" name="max_redemptions" type="number" min="1"></div>
            <div><label for="expires_at">Expires (YYYY-MM-DD, optional)</label><input id="expires_at" name="expires_at" placeholder="2027-01-31"></div>
          </div>
          <p style="margin-top:18px"><button class="btn" type="submit">Create code</button></p>
        </form></div>
      <div class="card" style="margin-top:18px"><table><tr><th scope="col">Code</th><th scope="col">Discount</th><th scope="col">Redeemed</th><th scope="col">Active</th><th scope="col"></th></tr>
      ${coupons.results.map((cp) => `<tr><td><strong>${esc(String(cp.code))}</strong></td><td>${cp.kind === "percent" ? `${cp.value}%` : fmtMoney(Number(cp.value), String(cp.currency))}</td><td>${cp.redemptions}${cp.max_redemptions ? ` / ${cp.max_redemptions}` : ""}</td><td>${cp.active ? "yes" : "no"}</td>
        <td><form method="post" action="/admin/coupons/${cp.id}/toggle" style="margin:0"><button class="btn secondary small" type="submit">${cp.active ? "Deactivate" : "Activate"}</button></form></td></tr>`).join("") || '<tr><td colspan="5" class="muted">No coupons yet.</td></tr>'}
      </table></div>`,
    }),
  );
});

admin.post("/admin/coupons", async (c) => {
  const form = await c.req.formData();
  const code = String(form.get("code") ?? "").trim().toUpperCase();
  const kind = String(form.get("kind") ?? "percent");
  const rawValue = String(form.get("value") ?? "");
  const value = kind === "percent"
    ? Math.round(Number(rawValue))
    : (parseMoneyToMinor(rawValue) ?? 0);
  const maxRaw = String(form.get("max_redemptions") ?? "").trim();
  const expiresRaw = String(form.get("expires_at") ?? "").trim();
  // v0.14: validate instead of storing junk (percent >100, NaN limits
  // that 500 at the DB bind, unparseable expiry dates).
  const maxRedemptions = maxRaw ? Math.floor(Number(maxRaw)) : null;
  if (
    !code || !Number.isFinite(value) || value <= 0 ||
    (kind === "percent" && value > 100) ||
    (kind !== "percent" && kind !== "fixed") ||
    (maxRaw !== "" && (!Number.isFinite(maxRedemptions) || (maxRedemptions as number) < 1)) ||
    (expiresRaw !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(expiresRaw))
  ) {
    return c.redirect("/admin/coupons?error=" + encodeURIComponent("Check the coupon: code required, percent 1-100 or a valid amount, max redemptions a positive number, expiry YYYY-MM-DD."));
  }
  const couponId = crypto.randomUUID();
  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO coupons (id, code, kind, value, currency, max_redemptions, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      couponId,
      code,
      kind,
      value,
      String(form.get("currency") ?? "USD"),
      maxRedemptions,
      expiresRaw ? `${expiresRaw} 23:59:59` : null,
    )
    .run();
  await bumpCacheVersion(c.env);
  return c.redirect("/admin/coupons");
});

admin.post("/admin/coupons/:id/toggle", async (c) => {
  await c.env.DB.prepare(
    "UPDATE coupons SET active = CASE WHEN active = 1 THEN 0 ELSE 1 END WHERE id = ?",
  )
    .bind(c.req.param("id"))
    .run();
  await bumpCacheVersion(c.env);
  return c.redirect("/admin/coupons");
});

// ---------- analytics ----------

admin.get("/admin/analytics/export.csv", async (c) => {
  const range = parseDateRange({
    range: c.req.query("range"),
    from: c.req.query("from"),
    to: c.req.query("to"),
  });
  const csv = await analyticsCsv(c.env, range);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="shelfstack-analytics-${range.from}-${range.to}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
});

admin.get("/admin/analytics", async (c) => {
  const range = parseDateRange({
    range: c.req.query("range"),
    from: c.req.query("from"),
    to: c.req.query("to"),
  });
  const fromTs = `${range.from} 00:00:00`;
  const toTs = `${range.to} 23:59:59`;
  const report = await analyticsReport(c.env, range);
  const funnel = await c.env.DB.prepare(
    `SELECT event_type, COUNT(*) AS n FROM events
     WHERE created_at >= ? AND created_at <= ?
     GROUP BY event_type ORDER BY n DESC LIMIT 40`,
  )
    .bind(fromTs, toTs)
    .all<{ event_type: string; n: number }>();
  const byRef = await c.env.DB.prepare(
    `SELECT COALESCE(NULLIF(ref,''), NULLIF(utm_source,''), '(direct)') AS source,
       COUNT(*) AS orders, SUM(total_minor) AS revenue, currency
     FROM orders WHERE status = 'paid'
       AND COALESCE(paid_at, created_at) >= ? AND COALESCE(paid_at, created_at) <= ?
     GROUP BY source, currency ORDER BY revenue DESC LIMIT 30`,
  )
    .bind(fromTs, toTs)
    .all<{ source: string; orders: number; revenue: number; currency: string }>();
  const topProducts = await c.env.DB.prepare(
    `SELECT i.title_snapshot AS title, COUNT(*) AS sales, SUM(i.price_minor) AS revenue, o.currency AS currency
     FROM order_items i JOIN orders o ON o.id = i.order_id
     WHERE o.status = 'paid'
       AND COALESCE(o.paid_at, o.created_at) >= ? AND COALESCE(o.paid_at, o.created_at) <= ?
     GROUP BY i.title_snapshot, o.currency ORDER BY revenue DESC LIMIT 20`,
  )
    .bind(fromTs, toTs)
    .all<{ title: string; sales: number; revenue: number; currency: string }>();
  const byCountry = await c.env.DB.prepare(
    `SELECT COALESCE(NULLIF(buyer_country,''), '(unknown)') AS country,
       COALESCE(NULLIF(country_group,''), 'UNKNOWN') AS country_group,
       COUNT(*) AS orders, SUM(total_minor) AS revenue, currency
     FROM orders WHERE status = 'paid'
       AND COALESCE(paid_at, created_at) >= ? AND COALESCE(paid_at, created_at) <= ?
     GROUP BY country, country_group, currency ORDER BY revenue DESC LIMIT 40`,
  )
    .bind(fromTs, toTs)
    .all<{ country: string; country_group: string; orders: number; revenue: number; currency: string }>()
    .catch(() => ({ results: [] as Array<{ country: string; country_group: string; orders: number; revenue: number; currency: string }> }));
  const bumpStats = await c.env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM events WHERE event_type = 'bump_shown' AND created_at >= ? AND created_at <= ?) AS shown,
       (SELECT COUNT(*) FROM events WHERE event_type = 'bump_taken' AND created_at >= ? AND created_at <= ?) AS taken,
       (SELECT COUNT(*) FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.is_bump = 1 AND o.status = 'paid' AND COALESCE(o.paid_at, o.created_at) >= ? AND COALESCE(o.paid_at, o.created_at) <= ?) AS sold`,
  )
    .bind(fromTs, toTs, fromTs, toTs, fromTs, toTs)
    .first<{ shown: number; taken: number; sold: number }>();

  const funnelSteps = await c.env.DB.prepare(
    `SELECT event_type, COUNT(*) AS n FROM events
     WHERE event_type IN ('upsell_shown','upsell_accepted','upsell_declined',
       'downsell_shown','downsell_accepted','downsell_declined',
       'upsell2_shown','upsell2_accepted','upsell2_declined',
       'cross_sell_shown','cross_sell_accepted','cross_sell_declined',
       'abandoned_email_sent','abandoned_recovered','refund')
       AND created_at >= ? AND created_at <= ?
     GROUP BY event_type`,
  )
    .bind(fromTs, toTs)
    .all<{ event_type: string; n: number }>();
  const stepMap = Object.fromEntries(funnelSteps.results.map((r) => [r.event_type, r.n]));
  const takeRate = (step: string) => {
    const shown = stepMap[`${step}_shown`] ?? 0;
    const accepted = stepMap[`${step}_accepted`] ?? 0;
    return shown ? `${((accepted / shown) * 100).toFixed(1)}%` : "—";
  };
  const abProducts = await c.env.DB.prepare(
    `SELECT id, title, currency, ab_enabled FROM products
     WHERE ab_enabled = 1 OR id IN (SELECT DISTINCT i.product_id FROM order_items i
       JOIN orders o ON o.id = i.order_id WHERE o.variant != '')
     ORDER BY title LIMIT 20`,
  ).all<{ id: string; title: string; currency: string; ab_enabled: number }>();
  const abRows: string[] = [];
  for (const prod of abProducts.results) {
    const stats = await abStatsForProduct(c.env, prod.id, prod.currency);
    for (const v of stats) {
      abRows.push(
        `<tr><td>${esc(prod.title)}${prod.ab_enabled ? ' <span class="badge warn">running</span>' : ""}</td><td><strong>${v.variant}</strong></td><td>${v.views}</td><td>${v.checkouts}</td><td>${v.purchases}</td><td>${fmtMoney(v.revenueMinor, v.currency)}</td><td>${v.views ? ((v.purchases / v.views) * 100).toFixed(1) : "0.0"}%</td></tr>`,
      );
    }
  }
  const compliance = await getComplianceSettings(c.env);
  const purged = c.req.query("purged");
  const pct = (v: number | null) => (v === null ? "—" : `${v.toFixed(1)}%`);
  const rangeQuery = `from=${range.from}&to=${range.to}`;
  const tab = tabParam(c.req.query("tab"), ["funnel", "sources", "products"], "overview");
  const tabHref = (key: string) => `/admin/analytics?tab=${key}&${rangeQuery}`;
  const upgradeHtml = `
      ${adminTabs({ base: "/admin/analytics", current: tab, label: "Analytics sections", tabs: [
        { key: "overview", label: "Overview", href: tabHref("overview") },
        { key: "funnel", label: "Funnel", href: tabHref("funnel") },
        { key: "sources", label: "Sources", href: tabHref("sources") },
        { key: "products", label: "Products", href: tabHref("products") },
      ] })}
      <div class="card" style="margin-bottom:18px;padding:16px 20px">
        <p class="muted" style="margin:0 0 10px">Showing <strong>${esc(range.label)}</strong> (${esc(range.from)} to ${esc(range.to)}), consented visitors only. <a href="/admin/analytics/export.csv?${rangeQuery}">Download CSV</a></p>
        <p>${[7, 30, 90, 365].map((d) => `<a class="btn secondary small" href="/admin/analytics?range=${d}&tab=${tab}">Last ${d} days</a>`).join(" ")}</p>
        <form method="get" action="/admin/analytics" class="filter-bar" style="margin:0"><input type="hidden" name="tab" value="${tab}">
          <div><label for="range-from">From</label><input id="range-from" name="from" type="date" value="${esc(range.from)}"></div>
          <div><label for="range-to">To</label><input id="range-to" name="to" type="date" value="${esc(range.to)}"></div>
          <button class="btn secondary" type="submit">Apply range</button>
        </form>
      </div>
      <div class="grid cols2" data-tab-panel="overview funnel">
        <div class="card"><h2 style="margin-top:0">Conversion funnel</h2>
          <table><tr><th scope="col">Step</th><th scope="col">Count</th><th scope="col">From previous</th><th scope="col">Drop-off</th><th scope="col">From start</th></tr>
          ${report.funnel.map((step) => `<tr><td>${esc(step.label)}</td><td>${step.count}</td><td>${pct(step.fromPreviousPct)}</td><td>${pct(step.dropOffPct)}</td><td>${pct(step.fromStartPct)}</td></tr>`).join("")}
          </table>
          <p class="muted">Paid orders in range: ${report.totals.orders} · Revenue (${esc(report.totals.currency)}): ${fmtMoney(report.totals.revenueMinor, report.totals.currency)}</p>
        </div>
        <div class="card"><h2 style="margin-top:0">Revenue by day (${esc(report.chartCurrency)})</h2>
          ${revenueChartSvg(report)}
          ${report.revenueByDay.length ? `<table><tr><th scope="col">Day</th><th scope="col">Orders</th><th scope="col">Revenue</th></tr>
          ${report.revenueByDay.slice(-14).map((r) => `<tr><td>${esc(r.day)}</td><td>${r.orders}</td><td>${fmtMoney(r.revenueMinor, r.currency)}</td></tr>`).join("")}
          </table>` : '<p class="muted">No paid orders in this range.</p>'}
        </div>
      </div>
      <div class="grid cols2" style="margin-top:18px" data-tab-panel="sources">
        <div class="card"><h2 style="margin-top:0">Traffic source / UTM</h2>
          <table><tr><th scope="col">Source</th><th scope="col">Medium</th><th scope="col">Campaign</th><th scope="col">Views</th><th scope="col">Checkouts</th><th scope="col">Purchases</th><th scope="col">Revenue</th></tr>
          ${report.sources.map((src) => `<tr><td>${esc(src.source)}</td><td>${esc(src.medium || "—")}</td><td>${esc(src.campaign || "—")}</td><td>${src.views}</td><td>${src.checkouts}</td><td>${src.purchases}</td><td>${fmtMoney(src.revenueMinor, src.currency)}</td></tr>`).join("") || '<tr><td colspan="7" class="muted">No consented traffic in this range.</td></tr>'}
          </table>
        </div>
        <div class="card"><h2 style="margin-top:0">Devices</h2>
          <table><tr><th scope="col">Device</th><th scope="col">Events</th><th scope="col">Share</th></tr>
          ${report.devices.map((d) => `<tr><td>${esc(d.device)}</td><td>${d.events}</td><td>${d.pct.toFixed(1)}%</td></tr>`).join("") || '<tr><td colspan="3" class="muted">No device data yet (recorded at ingestion for consented visitors).</td></tr>'}
          </table>
          <h3>Top pages</h3>
          <table><tr><th scope="col">Page</th><th scope="col">Views</th></tr>
          ${report.topPages.map((pg) => `<tr><td>${esc(pg.path)}</td><td>${pg.views}</td></tr>`).join("") || '<tr><td colspan="2" class="muted">No page views recorded in this range.</td></tr>'}
          </table>
        </div>
      </div>
      <div style="height:18px"></div>`;
  return c.html(
    adminPage({
      title: "Analytics",
      active: "analytics",
      body: `${purged !== null && purged !== undefined ? `<p class="badge">Purged ${esc(purged)} analytics event(s).</p>` : ""}
      ${upgradeHtml}
      <details class="adv" data-tab-panel="overview" style="margin-bottom:18px"><summary>Data retention<span class="chev" aria-hidden="true"></span></summary><div class="adv-body">
        <p class="muted">Analytics events older than <strong>${compliance.analyticsRetentionDays} days</strong> are purged automatically by cron (change it in Settings → Privacy; 0 keeps events forever). You can also purge manually now:</p>
        <form method="post" action="/admin/analytics/purge" data-confirm="Delete analytics events older than the chosen age? Orders and revenue are not affected.">
          <label for="older_than_days">Delete events older than (days; 0 = all events up to now)</label>
          <div style="display:flex;gap:10px;max-width:420px"><input id="older_than_days" name="older_than_days" type="number" min="0" step="any" value="${compliance.analyticsRetentionDays}">
          <button class="btn secondary" type="submit">Purge now</button></div>
        </form>
      </div></details>
      <div class="grid cols2" data-tab-panel="funnel sources">
        <div class="card"><h2 style="margin-top:0">Funnel events</h2>
          <table><tr><th scope="col">Event</th><th scope="col">Count</th></tr>
          ${funnel.results.map((f) => `<tr><td>${esc(f.event_type)}</td><td>${f.n}</td></tr>`).join("") || '<tr><td colspan="2" class="muted">No events yet.</td></tr>'}
          </table>
          <p class="muted">Order bump: shown ${bumpStats?.shown ?? 0} · checkbox ticked ${bumpStats?.taken ?? 0} · actually sold ${bumpStats?.sold ?? 0}</p>
        </div>
        <div class="card"><h2 style="margin-top:0">Revenue by ref / source</h2>
          <p class="muted">Add <code>?ref=page-or-video-name</code> to any product link to attribute sales.</p>
          <table><tr><th scope="col">Source</th><th scope="col">Orders</th><th scope="col">Revenue</th></tr>
          ${byRef.results.map((r) => `<tr><td>${esc(r.source)}</td><td>${r.orders}</td><td>${fmtMoney(r.revenue, r.currency)}</td></tr>`).join("") || '<tr><td colspan="3" class="muted">No paid orders yet.</td></tr>'}
          </table>
        </div>
      </div>
      <div class="grid cols2" style="margin-top:18px" data-tab-panel="funnel">
        <div class="card"><h2 style="margin-top:0">Post-purchase funnel</h2>
          <table><tr><th scope="col">Offer</th><th scope="col">Shown</th><th scope="col">Accepted</th><th scope="col">Declined</th><th scope="col">Take rate</th></tr>
          ${[["upsell", "Upsell"], ["downsell", "Downsell"], ["upsell2", "Second upsell"], ["cross_sell", "Thank-you cross-sell"]].map(([step, label]) => `<tr><td>${label}</td><td>${stepMap[`${step}_shown`] ?? 0}</td><td>${stepMap[`${step}_accepted`] ?? 0}</td><td>${stepMap[`${step}_declined`] ?? 0}</td><td><strong>${takeRate(step)}</strong></td></tr>`).join("")}
          </table>
          <p class="muted">Refunds issued: ${stepMap.refund ?? 0}</p>
        </div>
        <div class="card"><h2 style="margin-top:0">Abandoned checkout recovery</h2>
          <table><tr><th scope="col">Metric</th><th scope="col">Count</th></tr>
          <tr><td>Recovery emails sent</td><td>${stepMap.abandoned_email_sent ?? 0}</td></tr>
          <tr><td>Recovered orders</td><td>${stepMap.abandoned_recovered ?? 0}</td></tr>
          <tr><td>Recovery rate</td><td><strong>${stepMap.abandoned_email_sent ? (((stepMap.abandoned_recovered ?? 0) / stepMap.abandoned_email_sent) * 100).toFixed(1) + "%" : "—"}</strong></td></tr>
          </table>
          <p class="muted">Configure delay, reminders and templates in Settings → Abandoned checkout recovery.</p>
        </div>
      </div>
      <div class="card" style="margin-top:18px" data-tab-panel="funnel products"><h2 style="margin-top:0">A/B tests</h2>
        ${abRows.length ? `<table><tr><th scope="col">Product</th><th scope="col">Variant</th><th scope="col">Views</th><th scope="col">Checkouts</th><th scope="col">Purchases</th><th scope="col">Revenue</th><th scope="col">Conversion</th></tr>${abRows.join("")}</table>
        <p class="muted">Promote a winner or stop an experiment on the product edit page.</p>` : '<p class="muted">No A/B tests yet. Enable one on a product edit page.</p>'}
      </div>
      <div class="card" style="margin-top:18px" data-tab-panel="sources"><h2 style="margin-top:0">Revenue by country</h2>
        <p class="muted">Buyer country recorded at checkout (Cloudflare geo). Orders before geo pricing, or with no geo signal, show as (unknown). Configure regional prices in <a href="/admin/pricing">Geo pricing</a>.</p>
        <table><tr><th scope="col">Country</th><th scope="col">Group</th><th scope="col">Orders</th><th scope="col">Revenue</th></tr>
        ${byCountry.results.map((r) => `<tr><td>${esc(r.country)}</td><td>${esc(r.country_group)}</td><td>${r.orders}</td><td>${fmtMoney(r.revenue, r.currency)}</td></tr>`).join("") || '<tr><td colspan="4" class="muted">No paid orders in this range.</td></tr>'}
        </table></div>
      <div class="card" style="margin-top:18px" data-tab-panel="overview products"><h2 style="margin-top:0">Top products</h2>
        <table><tr><th scope="col">Product</th><th scope="col">Sales</th><th scope="col">Revenue</th></tr>
        ${topProducts.results.map((t) => `<tr><td>${esc(t.title)}</td><td>${t.sales}</td><td>${fmtMoney(t.revenue, t.currency)}</td></tr>`).join("") || '<tr><td colspan="3" class="muted">No sales yet.</td></tr>'}
        </table></div>`,
    }),
  );
});

admin.post("/admin/analytics/purge", async (c) => {
  const form = await c.req.formData().catch(() => null);
  const days = Number(form?.get("older_than_days") ?? NaN);
  const compliance = await getComplianceSettings(c.env);
  const useDays = Number.isFinite(days) && days >= 0 ? days : compliance.analyticsRetentionDays;
  const purged = await purgeOldEvents(c.env, useDays);
  return c.redirect(`/admin/analytics?purged=${purged}`);
});

// ---------- policies ----------

admin.get("/admin/policies", async (c) => {
  const policies = await listPolicies(c.env);
  const saved = c.req.query("saved");
  const tab = tabParam(c.req.query("tab") ?? saved ?? undefined, policies.map((pol) => pol.slug), policies[0]?.slug ?? "");
  return c.html(
    adminPage({
      title: "Policies",
      active: "policies",
      body: `${saved ? `<div class="flash success" role="status">Saved ${esc(saved)}. Its version was bumped.</div>` : ""}
      ${adminTabs({ base: "/admin/policies", current: tab, label: "Policies", tabs: policies.map((pol) => ({ key: pol.slug, label: pol.title })) })}
      <p class="muted">Starter text is a <strong>template, not legal advice</strong> — adapt it, then remove the template notice. Saving bumps the version buyers accept at checkout.</p>
      ${policies.filter((pol) => pol.slug === tab).map((pol) => `<div class="card">
        <h2 style="margin-top:0">${esc(pol.title)} <span class="badge grey">v${pol.version}</span></h2>
        <p class="muted">Public page: <a href="/policies/${esc(pol.slug)}" target="_blank" rel="noopener">/policies/${esc(pol.slug)}</a> · Updated ${esc(pol.updated_at)} UTC.</p>
        <form method="post" action="/admin/policies/${esc(pol.slug)}">
          <label for="title-${esc(pol.slug)}">Title</label>
          <input id="title-${esc(pol.slug)}" name="title" required value="${esc(pol.title)}">
          ${richTextField({ id: `body-${pol.slug}`, name: "body", label: `${pol.title} text`, value: pol.body, rows: 14 })}
          <p style="margin-top:16px"><button class="btn" type="submit">Save ${esc(pol.title)}</button></p>
        </form>
      </div>`).join("")}`,
    }),
  );
});

admin.post("/admin/policies/:slug", async (c) => {
  const slug = c.req.param("slug");
  const form = await c.req.formData();
  const title = String(form.get("title") ?? "").trim().slice(0, 120);
  const body = cleanRichTextForSave(String(form.get("body") ?? "").trim());
  if (!title || !body) return c.redirect("/admin/policies");
  await listPolicies(c.env); // ensure seeded before update
  await c.env.DB.prepare(
    "UPDATE policies SET title = ?, body = ?, version = version + 1, updated_at = datetime('now') WHERE slug = ?",
  ).bind(title, body, slug).run();
  await audit(c.env, c.get("admin")?.email ?? "admin", "policy_updated", slug);
  await bumpCacheVersion(c.env);
  return c.redirect(`/admin/policies?tab=${encodeURIComponent(slug)}&saved=${encodeURIComponent(slug)}`);
});

// ---------- settings ----------

const SETTINGS_FORM_KEYS = [
  ...new Set([
    "store_name",
    "currency",
    ...EMAIL_SETTING_KEYS,
    ...PAYMENT_SETTING_KEYS,
    ...COMPLIANCE_SETTING_KEYS,
    ...SECURITY_SETTING_KEYS,
    ...ABANDONED_SETTING_KEYS,
    ...THEME_SETTING_KEYS,
    ...INTEGRATION_SETTING_KEYS,
    ...WATERMARK_SETTING_KEYS,
    ...UPDATE_SETTING_KEYS,
  ]),
];

const CHECKBOX_SETTING_KEYS = new Set([
  "test_mode",
  "paypal_enabled",
  "paypal_vault_enabled",
  "razorpay_enabled",
  "stripe_enabled",
  "stripe_save_card",
  "phonepe_enabled",
  "cashfree_enabled",
  "consent_banner_enabled",
  "tax_prices_include_tax",
  "turnstile_enabled",
  "abandoned_enabled",
  "meta_advanced_matching",
  "custom_code_enabled",
  "cf_image_resizing_enabled",
  "update_check_enabled",
]);

admin.get("/admin/settings", async (c) => {
  const s = await getSettings(c.env, SETTINGS_FORM_KEYS);
  const updateInfo = await getCachedUpdate(c.env).catch(() => null);
  const updateStatusHtml = !updateInfo
    ? `<p class="muted">Not checked yet. Automatic checks run at most once a day (cron + admin visits); use the button to check now.</p>`
    : updateInfo.status === "disabled"
      ? `<p class="muted">Update checks are off.</p>`
      : updateInfo.status === "error"
        ? `<p class="muted">Could not check for updates${updateInfo.checkedAt ? ` (last tried ${esc(updateInfo.checkedAt.slice(0, 16).replace("T", " "))} UTC)` : ""}. ${esc(updateInfo.detail)}</p>`
        : updateInfo.updateAvailable
          ? `<p><strong>Shelfstack ${esc(updateInfo.latestVersion ?? "")} is available</strong> (you are on ${esc(updateInfo.currentVersion)})${updateInfo.dismissed ? " — banner dismissed for this version" : ""}. ${updateInfo.releaseUrl ? `<a href="${esc(updateInfo.releaseUrl)}" target="_blank" rel="noopener">View release &amp; changelog</a>` : ""}</p>`
          : `<p class="muted">You are on the latest known version (${esc(updateInfo.latestVersion ?? updateInfo.currentVersion)}${updateInfo.checkedAt ? `, checked ${esc(updateInfo.checkedAt.slice(0, 16).replace("T", " "))} UTC` : ""}).</p>`;
  const secretField = (key: string, label: string) => `
    <label for="${key}">${label}</label>
    <div class="secret-wrap"><input id="${key}" name="${key}" type="password" autocomplete="off"
      aria-describedby="${key}-status"
      placeholder="${s[key] ? "Leave blank to keep the saved value" : "Not set"}">
    <button type="button" class="secret-show" data-secret-show="${key}" aria-label="Show typed value for ${esc(label)}">Show</button></div>
    <p class="secret-status ${s[key] ? "saved" : "unset"}" id="${key}-status">${s[key] ? `${icon("check", 14)} Saved (${esc(maskSecret(s[key]))}) — leave blank to keep it` : "Not set yet"}</p>`;
  const textField = (key: string, label: string, placeholder = "", fallback = "") => `
    <label for="${key}">${label}</label><input id="${key}" name="${key}" value="${esc(s[key] || fallback)}" placeholder="${esc(placeholder)}">`;
  const selectField = (key: string, label: string, options: Array<[string, string]>) => `
    <label for="${key}">${label}</label><select id="${key}" name="${key}">
      ${options.map(([v, l]) => `<option value="${v}" ${s[key] === v ? "selected" : ""}>${l}</option>`).join("")}
    </select>`;
  // Hidden marker lets the POST handler tell "checkbox present but
  // unchecked" apart from "field not in this form submission".
  const checkField = (key: string, label: string, defaultOn = false) => `
    <div style="margin:12px 0"><input type="hidden" name="_checkbox_${key}" value="1">
    <label class="check" for="${key}"><input type="checkbox" id="${key}" name="${key}" value="1" ${(defaultOn ? s[key] !== "0" : s[key] === "1") ? "checked" : ""}>
    <span class="check-body"><span class="check-title" style="font-weight:500">${label}</span></span></label></div>`;

  const gateways = Object.fromEntries(gatewayStatus(s).map((g) => [g.key, g]));
  const emailOk = emailConfigured(s);
  return c.html(
    adminPage({
      title: "Settings",
      active: "settings",
      storeName: s.store_name,
      version: appVersion(c.env),
      body: `<div class="settings-layout">
      <nav class="settings-subnav" aria-label="Settings sections" data-settings-subnav>
        <a href="#store">Store</a><a href="#email">Email</a><a href="#payments">PayPal</a><a href="#razorpay">Razorpay</a><a href="#stripe">Stripe</a><a href="#phonepe">PhonePe</a><a href="#cashfree">Cashfree</a><a href="#funnel">Funnel &amp; recovery</a><a href="#meta">Meta tracking</a><a href="#tax">Tax &amp; business</a><a href="#advanced">Privacy &amp; consent</a><a href="#turnstile">Turnstile</a><a href="#watermark">PDF watermark</a><a href="#updates">Updates</a><a href="/admin/integrations">Integrations</a><a href="#danger">Danger zone</a>
      </nav>
      <div class="settings-main">
      <form method="post" action="/admin/settings" data-unsaved-warn>
      <div class="card settings-section" id="store"><div class="settings-section-head"><h2>Store</h2>${s.test_mode === "1" ? '<span class="badge test">TEST MODE on</span>' : '<span class="badge live">Live store</span>'}</div>
        ${textField("store_name", "Store name")}
        ${textField("site_url", "Site URL (your public store address, used for cron recovery links)", "https://store.example.com")}
        ${selectField("currency", "Default currency", [["USD", "USD"], ["INR", "INR"], ["EUR", "EUR"], ["GBP", "GBP"]])}
        ${checkField("test_mode", "<strong>TEST MODE</strong> — enables the simulated TEST gateway at checkout. Turn OFF before selling for real.")}
        <p class="flash error" role="alert" style="margin-top:10px"><strong>Warning:</strong> while TEST MODE is on, anyone can complete a simulated checkout for free. TEST orders are segregated and never count as revenue, but downloads are issued. If a live gateway is configured, enabling TEST MODE needs the explicit confirmation below.</p>
        <label style="display:flex;gap:8px;align-items:flex-start;margin-top:10px"><input type="checkbox" name="confirm_test_mode_with_live" value="1"> <span>I understand — enable TEST MODE even though a live payment gateway is configured.</span></label>
      </div>

      <div class="card settings-section" style="margin-top:18px" id="email"><div class="settings-section-head"><h2>Email</h2>${emailOk ? '<span class="badge live">Configured</span>' : '<span class="badge warn">Not set up</span>'}</div>
        <p class="muted">Delivery emails with download links are sent from here. Set a From address and one provider, save, then use the test buttons below.</p>
        ${selectField("email_provider", "Provider", [
          ["zeptomail_api", "ZeptoMail API (recommended)"],
          ["zeptomail_smtp", "ZeptoMail SMTP"],
          ["custom_smtp", "Custom SMTP (manual)"],
          ["gws_smtp", "Google Workspace SMTP (app password)"],
        ])}
        <p class="muted">Gmail API OAuth connect is coming in Phase 2. Google Workspace works today via SMTP with an app password.</p>
        <div class="grid cols2">
          <div>${textField("email_from_name", "From name")}</div>
          <div>${textField("email_from_address", "From address", "orders@yourdomain.com")}</div>
          <div>${textField("email_reply_to", "Reply-to (optional)")}</div>
          <div>${selectField("zeptomail_region", "ZeptoMail region", [["in", "India (.in)"], ["com", "US (.com)"], ["eu", "EU (.eu)"]])}</div>
        </div>
        ${secretField("zeptomail_api_key", "ZeptoMail API key (Send Mail Token)")}
        ${secretField("zeptomail_webhook_secret", "ZeptoMail webhook secret (optional, you choose it)")}
        <div class="grid cols2">
          <div>${textField("smtp_host", "SMTP host", "smtp.zeptomail.in / smtp.gmail.com")}</div>
          <div>${textField("smtp_port", "SMTP port", "587")}</div>
          <div>${textField("smtp_username", "SMTP username", "emailapikey")}</div>
          <div>${selectField("smtp_encryption", "SMTP encryption", [["starttls", "STARTTLS (587)"], ["ssl", "SSL/TLS (465)"]])}</div>
        </div>
        ${secretField("smtp_password", "SMTP password / app password")}
        <p class="muted">Port 25 is blocked on Cloudflare Workers — use 587 or 465. Credentials are encrypted at rest and only shown masked.</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px">
          <button class="btn secondary" type="button" id="testConn">Test connection</button>
          <button class="btn secondary" type="button" id="testSend">Send test email to me</button>
          <button class="btn secondary" type="button" id="dnsCheck">Check SPF / DKIM / DMARC</button>
        </div>
        <div id="emailTestResult" style="margin-top:14px"></div>
        <label for="email_template_subject">Delivery email subject</label>
        <input id="email_template_subject" name="email_template_subject" value="${esc(s.email_template_subject || DEFAULT_TEMPLATE_SUBJECT)}">
        ${richTextField({ id: "email_template_body", name: "email_template_body", label: "Delivery email body — variables: {{store_name}} {{customer_name}} {{order_number}} {{download_links}} {{business_name}} {{business_tax_id}} {{business_address}} {{tax_label}} {{tax_amount}} {{order_total}} {{reorder_url}}", value: s.email_template_body || DEFAULT_TEMPLATE_BODY, rows: 9, hint: "Rich text is sent as HTML email with a plain-text version alongside; plain text keeps working as before. Keep {{download_links}} in the body so buyers get their files." })}
      </div>

      <div class="card settings-section" style="margin-top:18px" id="payments"><div class="settings-section-head"><h2>PayPal</h2>${gatewayBadge(gateways.paypal)}</div>
        <p class="muted">Payments start here: enable a gateway below, paste its keys, save, then place a test order before switching to live keys.</p>
        ${checkField("paypal_enabled", "Enable PayPal")}
        ${selectField("paypal_mode", "Mode", [["sandbox", "Sandbox (testing)"], ["live", "Live (real money)"]])}
        ${textField("paypal_client_id", "Client ID")}
        ${secretField("paypal_client_secret", "Client secret")}
        ${textField("paypal_webhook_id", "Webhook ID (for verified webhooks)")}
        ${checkField("paypal_vault_enabled", "Save PayPal wallet at checkout for one-click funnel offers (requires Vault enabled + approved on your PayPal account; leave off until PayPal confirms)")}
        <p class="muted">Webhook URL: <code>${esc(new URL(c.req.url).origin)}/webhooks/paypal</code> — subscribe to PAYMENT.CAPTURE.COMPLETED.</p>
      </div>

      <div class="card settings-section" style="margin-top:18px" id="razorpay"><div class="settings-section-head"><h2>Razorpay (INR)</h2>${gatewayBadge(gateways.razorpay)}</div>
        ${checkField("razorpay_enabled", "Enable Razorpay")}
        ${textField("razorpay_key_id", "Key ID", "rzp_test_…")}
        ${secretField("razorpay_key_secret", "Key secret")}
        ${secretField("razorpay_webhook_secret", "Webhook secret")}
        <p class="muted">Webhook URL: <code>${esc(new URL(c.req.url).origin)}/webhooks/razorpay</code> — subscribe to payment.captured.</p>
      </div>

      <div class="card settings-section" style="margin-top:18px" id="stripe"><div class="settings-section-head"><h2>Stripe (cards, hosted checkout)</h2>${gatewayBadge(gateways.stripe)}</div>
        ${checkField("stripe_enabled", "Enable Stripe")}
        ${textField("stripe_publishable_key", "Publishable key", "pk_test_… / pk_live_…")}
        ${secretField("stripe_secret_key", "Secret key")}
        ${secretField("stripe_webhook_secret", "Webhook signing secret")}
        ${checkField("stripe_save_card", "Save card at checkout for one-click funnel offers (Stripe shows the buyer the required notice)", true)}
        <p class="muted">Use test keys first (pk_test_/sk_test_). Webhook URL: <code>${esc(new URL(c.req.url).origin)}/webhooks/stripe</code> — subscribe to checkout.session.completed, payment_intent.succeeded and charge.refunded, then paste the signing secret (whsec_…) above. Refunds are issued from the order page.</p>
      </div>

      <div class="card settings-section" style="margin-top:18px" id="phonepe"><div class="settings-section-head"><h2>PhonePe (INR, UPI/cards)</h2>${gatewayBadge(gateways.phonepe)}</div>
        ${checkField("phonepe_enabled", "Enable PhonePe (INR products only)")}
        ${selectField("phonepe_env", "Environment", [["sandbox", "Sandbox (UAT testing)"], ["production", "Production (real money)"]])}
        ${textField("phonepe_merchant_id", "Merchant ID")}
        <p class="muted"><strong>Current credentials (Standard Checkout v2):</strong> Client ID, Client Secret and Client Version from PhonePe Business Dashboard → Developer Settings. Webhooks use the username/password you set there.</p>
        ${textField("phonepe_client_id", "Client ID (v2)")}
        ${secretField("phonepe_client_secret", "Client secret (v2)")}
        ${textField("phonepe_client_version", "Client version (v2, usually 1)", "1", "1")}
        ${textField("phonepe_webhook_username", "Webhook username (v2)")}
        ${secretField("phonepe_webhook_password", "Webhook password (v2)")}
        <p class="muted">Webhook URL: <code>${esc(new URL(c.req.url).origin)}/webhooks/phonepe</code> — subscribe to checkout.order.completed / checkout.order.failed.</p>
        <p class="muted"><strong>Legacy salt credentials (v1, deprecated by PhonePe):</strong> only for existing merchants who still hold a salt key. If v2 credentials above are set, they take precedence.</p>
        ${secretField("phonepe_salt_key", "Salt key (legacy v1)")}
        ${textField("phonepe_salt_index", "Salt index (legacy v1, usually 1)", "1", "1")}
      </div>

      <div class="card settings-section" style="margin-top:18px" id="cashfree"><div class="settings-section-head"><h2>Cashfree (INR, UPI/cards/netbanking)</h2>${gatewayBadge(gateways.cashfree)}</div>
        ${checkField("cashfree_enabled", "Enable Cashfree (INR products only)")}
        ${selectField("cashfree_env", "Environment", [["sandbox", "Sandbox (testing)"], ["production", "Production (real money)"]])}
        ${textField("cashfree_app_id", "App ID", "Cashfree dashboard → Developers → API Keys")}
        ${secretField("cashfree_secret_key", "Secret key")}
        <p class="muted">Use sandbox keys first (Cashfree dashboard → Developers → API Keys, Test mode), place a test order, then switch Environment to Production with live keys. Cashfree needs the buyer's 10-digit Indian mobile number, so checkout asks for it when Cashfree is chosen. Webhook URL: <code>${esc(new URL(c.req.url).origin)}/webhooks/cashfree</code> — in the Cashfree dashboard (Developers → Webhooks) subscribe to PAYMENT_SUCCESS_WEBHOOK, PAYMENT_FAILED_WEBHOOK and REFUND_STATUS_WEBHOOK. Signatures are verified with your secret key; no separate webhook secret is needed.</p>
      </div>

      <div class="card settings-section" style="margin-top:18px" id="funnel"><h2 style="margin-top:0">Funnel &amp; abandoned checkout recovery</h2>
        <label for="funnel_link_hours">Funnel offer link validity (hours)</label>
        <input id="funnel_link_hours" name="funnel_link_hours" type="number" min="1" step="1" value="${esc(s.funnel_link_hours || "72")}" style="max-width:220px">
        <p class="muted">Upsell/downsell/cross-sell offers are configured per product (Admin → Products → edit). One-click charging needs Stripe card saving or PayPal vault above; Razorpay/PhonePe/Cashfree buyers confirm on a prefilled second checkout.</p>
        ${checkField("abandoned_enabled", "<strong>Abandoned-checkout recovery emails</strong> — marketing email with an unsubscribe link to buyers who started checkout but did not pay")}
        <div class="grid cols2">
          <div><label for="abandoned_delay_hours">Send first reminder after (hours)</label>
          <input id="abandoned_delay_hours" name="abandoned_delay_hours" type="number" min="0" step="any" value="${esc(s.abandoned_delay_hours || "1")}"></div>
          <div><label for="abandoned_max_reminders">Max reminders per checkout</label>
          <input id="abandoned_max_reminders" name="abandoned_max_reminders" type="number" min="1" max="5" step="1" value="${esc(s.abandoned_max_reminders || "2")}"></div>
          <div><label for="abandoned_spacing_hours">Spacing between reminders (hours)</label>
          <input id="abandoned_spacing_hours" name="abandoned_spacing_hours" type="number" min="0" step="any" value="${esc(s.abandoned_spacing_hours || "24")}"></div>
        </div>
        ${textField("abandoned_email_subject", "Recovery email subject — variables: {{store_name}} {{product_title}} {{customer_name}} {{recovery_url}}", "", "You left {{product_title}} behind — {{store_name}}")}
        <label for="abandoned_email_body">Recovery email body (same variables; unsubscribe link is appended automatically)</label>
        <textarea id="abandoned_email_body" name="abandoned_email_body" rows="7">${esc(s.abandoned_email_body || "Hi {{customer_name}},\n\nYou started checkout for {{product_title}} at {{store_name}} but did not finish. Your checkout is saved — pick up where you left off:\n\n{{recovery_url}}\n\nThe link is valid for 7 days. If you already bought it, ignore this email.\n\n— {{store_name}}")}</textarea>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px">
          <button class="btn secondary" type="button" id="abandonedRun">Run recovery now</button>
        </div>
        <div id="abandonedResult" style="margin-top:14px"></div>
        <p class="muted">Recovery also runs automatically on cron. Set Site URL above so cron-built links point at your store. Converted, unsubscribed and anonymised addresses are never emailed.</p>
      </div>

      <div class="card settings-section" style="margin-top:18px" id="meta"><h2 style="margin-top:0">Meta (Facebook) tracking</h2>
        ${textField("meta_pixel_id", "Pixel ID")}
        ${secretField("meta_capi_token", "Conversions API access token")}
        <p class="muted">Browser Pixel + server Conversions API purchase events, deduplicated by order ID. GA4, GTM, TikTok/Pinterest/Snapchat/X, Search Console/Bing verification, custom code and custom pixels live in <a href="/admin/integrations">Admin → Integrations</a>.</p>
      </div>

      <div class="card settings-section" style="margin-top:18px" id="tax"><h2 style="margin-top:0">Tax &amp; business details</h2>
        <p class="muted"><strong>You own tax compliance.</strong> Self-hosting means you are the merchant of record: registering for, collecting and remitting GST/VAT/sales tax in your buyers' jurisdictions is your responsibility. Shelfstack only applies the single rate below to checkout math — it does not determine rates by location or file anything.</p>
        ${checkField("tax_prices_include_tax", "Prices include tax (tax is carved out of the listed price; otherwise tax is added on top at checkout)")}
        <div class="grid cols2">
          <div><label for="tax_rate_percent">Tax rate % (0 = no tax)</label>
          <input id="tax_rate_percent" name="tax_rate_percent" type="number" min="0" max="100" step="0.01" value="${esc(s.tax_rate_percent || "0")}"></div>
          <div>${textField("tax_label", "Tax label", "GST / VAT / Sales tax", "Tax")}</div>
          <div>${textField("business_name", "Business / legal name (shown on invoices)", "Your Business Ltd")}</div>
          <div>${textField("business_tax_id", "GSTIN / VAT ID / tax ID", "22AAAAA0000A1Z5")}</div>
        </div>
        <label for="business_address">Business address (shown on order confirmation and delivery email)</label>
        <textarea id="business_address" name="business_address" rows="3">${esc(s.business_address ?? "")}</textarea>
      </div>

      <div class="card settings-section" style="margin-top:18px" id="advanced"><h2 style="margin-top:0">Privacy &amp; consent</h2>
        ${checkField("consent_banner_enabled", "<strong>Cookie consent banner</strong> — analytics events and the Meta Pixel (browser and server-side purchase) only run after the visitor accepts. Recommended on.", true)}
        <label for="analytics_retention_days">Analytics retention (days; older events purged by cron; 0 = keep forever)</label>
        <input id="analytics_retention_days" name="analytics_retention_days" type="number" min="0" step="1" value="${esc(s.analytics_retention_days || "365")}" style="max-width:220px">
        <p class="muted">Policy pages (privacy, terms, refunds, delivery, cookies) are edited under <a href="/admin/policies">Admin → Policies</a>. Customer data export and anonymisation live under <a href="/admin/customers">Admin → Customers</a>.</p>
      </div>

      <div class="card settings-section" style="margin-top:18px" id="turnstile"><h2 style="margin-top:0">Security: Cloudflare Turnstile (optional captcha)</h2>
        <p class="muted">Off by default. When enabled, checkout and admin login require a Turnstile check (verified server-side). Create a widget in Cloudflare Dashboard → Turnstile for your domain, then paste the site key and secret. Enabling without both keys is rejected so you cannot lock yourself out. Two-factor authentication, sessions and the audit log live under <a href="/admin/security">Admin → Security</a>.</p>
        ${checkField("turnstile_enabled", "Enable Turnstile on checkout + admin login")}
        ${textField("turnstile_site_key", "Turnstile site key")}
        ${secretField("turnstile_secret", "Turnstile secret key")}
        <label for="reconciliation_stale_hours">Reconciliation: flag pending orders older than (hours)</label>
        <input id="reconciliation_stale_hours" name="reconciliation_stale_hours" type="number" min="0" step="1" value="${esc(s.reconciliation_stale_hours || "24")}" style="max-width:220px">
      </div>

      <div class="card settings-section" style="margin-top:18px" id="watermark"><h2 style="margin-top:0">PDF watermark</h2>
        <p class="muted">Applies to products with PDF watermarking on (Admin → Products → edit). Each buyer gets a copy stamped with the text below; the original file is never modified, and buyers always get a download — the stamped copy once it is ready, the original until then or if stamping is not possible. Supported: unencrypted PDFs with a classic xref table or an xref stream, including dictionaries compressed in FlateDecode object streams (modern pdfTeX/qpdf/Adobe output). Encrypted PDFs cannot be stamped and fall back to the original; the order page shows the reason. <strong>CPU limits:</strong> stamping parses the whole PDF in the Worker. The free plan allows about 10ms CPU per invocation — enough only for small PDFs; <strong>Workers Paid is recommended</strong> for watermarking beyond a few MB or a few dozen pages. Guidance: keep stamped PDFs under ~10MB / ~200 pages on Paid, smaller on free; the guards below bound each job.</p>
        ${textField("watermark_text_template", "Stamp text — variables: {{email}} {{order_number}} {{order_id}} {{store_name}} {{product_title}} {{date}}", "", DEFAULT_WATERMARK_TEMPLATE)}
        <div class="grid cols2">
          <div>${selectField("watermark_position", "Position", [["both", "Diagonal + footer"], ["diagonal", "Diagonal only"], ["footer", "Footer only"]])}</div>
          <div><label for="watermark_opacity_percent">Diagonal opacity % (3–90; footer stays at least 40% so it remains legible)</label>
          <input id="watermark_opacity_percent" name="watermark_opacity_percent" type="number" min="3" max="90" step="1" value="${esc(s.watermark_opacity_percent || "18")}"></div>
          <div><label for="watermark_font_size">Diagonal font size (pt; footer size is derived, both shrink to fit)</label>
          <input id="watermark_font_size" name="watermark_font_size" type="number" min="10" max="96" step="1" value="${esc(s.watermark_font_size || "28")}"></div>
          <div><label for="watermark_max_size_mb">Size guard: do not stamp PDFs larger than (MB)</label>
          <input id="watermark_max_size_mb" name="watermark_max_size_mb" type="number" min="0" step="any" value="${esc(s.watermark_max_size_mb || "25")}"></div>
          <div><label for="watermark_max_pages">Page guard: do not stamp PDFs with more pages than</label>
          <input id="watermark_max_pages" name="watermark_max_pages" type="number" min="1" step="1" value="${esc(s.watermark_max_pages || "500")}"></div>
        </div>
      </div>

      <div class="card settings-section" style="margin-top:18px" id="updates"><h2 style="margin-top:0">Updates</h2>
        <p class="muted">Current version: <strong>Shelfstack v${esc(appVersion(c.env))}</strong>. Shelfstack checks the GitHub repo below for a newer release (releases first, then version tags) at most once a day and shows a banner in admin when one exists. It never updates itself. The default repo is a placeholder — set it to the repo you deployed from (your fork's upstream) once that exists. A private repo or one with no releases simply shows "could not check" here, with no banner.</p>
        ${updateStatusHtml}
        ${textField("update_repo", "Update source repo (owner/repo)", DEFAULT_UPDATE_REPO, DEFAULT_UPDATE_REPO)}
        ${checkField("update_check_enabled", "Check for updates automatically (at most once a day)", true)}
        <p class="muted">${esc(SYNC_FORK_INSTRUCTIONS)}</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px">
          <button class="btn secondary" type="button" id="updateCheck">Check for updates now</button>
        </div>
        <div id="updateCheckResult" style="margin-top:14px"></div>
      </div>

      <div class="sticky-save-bar" data-dirty-bar hidden><p class="muted" data-dirty-note>Unsaved changes</p><span class="muted">Secret fields left blank keep their saved value.</span><button class="btn" type="submit">Save settings</button></div>
      <p style="margin-top:18px"><button class="btn" type="submit">Save settings</button></p>
      </form>
      <div class="card danger-zone settings-section" style="margin-top:18px" id="danger">
        <div class="card-head"><h2>Danger zone</h2><span class="badge bad"><span class="dot"></span>Careful</span></div>
        <p class="muted">Changes here can stop real sales or lock you out. <strong>TEST MODE</strong> (Store section) replaces real gateways with a simulated one — never leave it on for a live store. Switching gateway keys from test to live moves real money. Before big changes, <a href="/admin/data">download a backup</a>; password, 2FA and sessions live in <a href="/admin/security">Security</a>.</p>
      </div>
      </div></div>
      <script>
        async function call(path, btn) {
          var box = document.getElementById('emailTestResult');
          box.innerHTML = '<p class="muted">Working… (save settings first if you just changed them)</p>';
          try {
            var csrf = (document.querySelector('meta[name="csrf-token"]') || {}).content || '';
            var res = await fetch(path, {method:'POST', headers:{'content-type':'application/json','x-csrf-token':csrf}, body:'{}'});
            var data = await res.json();
            if (data.results) {
              box.innerHTML = data.results.map(function(r){
                return '<p><span class="badge ' + (r.ok ? '' : 'bad') + '">' + (r.ok ? 'OK' : 'Check') + '</span> <strong>' + r.check + '</strong> — ' + r.detail + '</p>';
              }).join('');
            } else {
              box.innerHTML = '<p><span class="badge ' + (data.ok ? '' : 'bad') + '">' + (data.ok ? 'OK' : 'Check') + '</span> ' + (data.detail || data.error || 'Done') + '</p>';
            }
          } catch (e) { box.innerHTML = '<p><span class="badge bad">Error</span> ' + e.message + '</p>'; }
        }
        document.getElementById('testConn').addEventListener('click', function(){ call('/admin/api/email/test-connection'); });
        document.getElementById('testSend').addEventListener('click', function(){ call('/admin/api/email/test-send'); });
        document.getElementById('dnsCheck').addEventListener('click', function(){ call('/admin/api/email/dns-check'); });
        var updateBtn = document.getElementById('updateCheck');
        if (updateBtn) updateBtn.addEventListener('click', async function(){
          var box = document.getElementById('updateCheckResult');
          box.innerHTML = '<p class="muted">Checking GitHub… (save settings first if you just changed the repo)</p>';
          try {
            var csrf = (document.querySelector('meta[name="csrf-token"]') || {}).content || '';
            var res = await fetch('/admin/api/updates/check', {method:'POST', headers:{'content-type':'application/json','x-csrf-token':csrf}, body: JSON.stringify({force:true})});
            var data = await res.json();
            var u = data.update || {};
            if (u.status === 'ok' && u.updateAvailable) {
              box.innerHTML = '<p><span class="badge">Update</span> <strong>Shelfstack ' + u.latestVersion + ' is available</strong> (you are on ' + u.currentVersion + '). Reload the page to see the banner and update instructions.</p>';
            } else if (u.status === 'ok') {
              box.innerHTML = '<p><span class="badge">OK</span> You are on the latest known version (' + (u.latestVersion || u.currentVersion) + ').</p>';
            } else if (u.status === 'disabled') {
              box.innerHTML = '<p>Update checks are off. Enable them above and save settings first.</p>';
            } else {
              box.innerHTML = '<p><span class="badge bad">Error</span> ' + (u.detail || data.error || 'Could not check for updates.') + '</p>';
            }
          } catch (e) { box.innerHTML = '<p><span class="badge bad">Error</span> ' + e.message + '</p>'; }
        });
        var abandonedBtn = document.getElementById('abandonedRun');
        if (abandonedBtn) abandonedBtn.addEventListener('click', async function(){
          var box = document.getElementById('abandonedResult');
          box.innerHTML = '<p class="muted">Working… (save settings first if you just changed them)</p>';
          try {
            var csrf = (document.querySelector('meta[name="csrf-token"]') || {}).content || '';
            var res = await fetch('/admin/api/abandoned/run', {method:'POST', headers:{'content-type':'application/json','x-csrf-token':csrf}, body:'{}'});
            var data = await res.json();
            box.innerHTML = '<p>' + (data.note || data.error || 'Done') + '</p>';
          } catch (e) { box.innerHTML = '<p><span class="badge bad">Error</span> ' + e.message + '</p>'; }
        });
      </script>`,
    }),
  );
});

admin.post("/admin/settings", async (c) => {
  const form = await c.req.formData();
  // TEST gateway guard: enabling test mode while a live gateway is
  // configured requires explicit confirmation (anyone could then
  // check out free via the simulated gateway).
  if (form.has("_checkbox_test_mode") || form.has("test_mode")) {
    const prospectiveTest = form.get("test_mode") === "1";
    if (prospectiveTest) {
      const current = await getSettings(c.env, [
        "test_mode",
        "paypal_enabled", "paypal_mode", "paypal_client_id", "paypal_client_secret",
        "razorpay_enabled", "razorpay_key_id", "razorpay_key_secret",
        "stripe_enabled", "stripe_publishable_key", "stripe_secret_key",
        "phonepe_enabled", "phonepe_env", "phonepe_client_id",
        "phonepe_client_secret", "phonepe_merchant_id", "phonepe_salt_key",
        "cashfree_enabled", "cashfree_env", "cashfree_app_id", "cashfree_secret_key",
      ]);
      const liveGateway = gatewayStatus(current).some(
        (g) => g.configured && g.mode === "live",
      );
      if (
        liveGateway &&
        current.test_mode !== "1" &&
        form.get("confirm_test_mode_with_live") !== "1"
      ) {
        await audit(
          c.env,
          c.get("admin")?.email ?? "admin",
          "test_mode_enable_blocked",
          "live gateway configured, no explicit confirmation",
        );
        return c.html(
          adminPage({
            title: "Settings",
            active: "settings",
            body: `<div class="card"><h2 style="margin-top:0">TEST MODE not enabled</h2><p role="alert">A live payment gateway is configured. Enabling TEST MODE would let anyone complete a simulated checkout for free (downloads are issued; TEST orders never count as revenue). Tick the explicit confirmation under TEST MODE in Settings and save again if you really want this.</p><p><a class="btn" href="/admin/settings">Back to settings</a></p></div>`,
          }),
          400,
        );
      }
    }
  }
  // Turnstile config validation on the prospective values, so a
  // half-configured captcha can never be saved.
  if (
    form.has("_checkbox_turnstile_enabled") ||
    form.has("turnstile_site_key") ||
    form.has("turnstile_secret")
  ) {
    const current = await getSettings(c.env, [
      "turnstile_enabled",
      "turnstile_site_key",
      "turnstile_secret",
    ]);
    const enabled = form.has("_checkbox_turnstile_enabled")
      ? form.get("turnstile_enabled") === "1"
      : current.turnstile_enabled === "1";
    const siteKey = form.has("turnstile_site_key")
      ? String(form.get("turnstile_site_key") ?? "").trim()
      : current.turnstile_site_key;
    const hasSecret = form.has("turnstile_secret") &&
      String(form.get("turnstile_secret") ?? "").trim()
      ? true
      : Boolean(current.turnstile_secret);
    const configError = validateTurnstileConfig(enabled, siteKey, hasSecret);
    if (configError) {
      return c.html(
        adminPage({
          title: "Settings",
          active: "settings",
          body: `<div class="card"><h2 style="margin-top:0">Settings not saved</h2><p role="alert">${esc(configError)}</p><p><a class="btn" href="/admin/settings">Back to settings</a></p></div>`,
        }),
        400,
      );
    }
  }
  const changedKeys: string[] = [];
  for (const key of SETTINGS_FORM_KEYS) {
    if (CHECKBOX_SETTING_KEYS.has(key)) {
      // Only touch checkboxes that were part of this submission (marker),
      // so partial form posts never silently flip unrelated toggles.
      if (!form.has(`_checkbox_${key}`) && !form.has(key)) continue;
      await setSetting(c.env, key, form.get(key) === "1" ? "1" : "0");
      changedKeys.push(key);
      continue;
    }
    if (!form.has(key)) continue; // partial save: leave other settings alone
    let value = String(form.get(key) ?? "").trim();
    if (key === "email_template_body") value = cleanRichTextForSave(value);
    if (SECRET_SETTING_KEYS.has(key) && value === "") continue; // keep existing
    await setSetting(c.env, key, value);
    changedKeys.push(key);
  }
  // Key names only — secret values never enter the audit log.
  await audit(
    c.env,
    c.get("admin")?.email ?? "admin",
    "settings_changed",
    changedKeys.join(","),
  );
  await bumpCacheVersion(c.env);
  return c.redirect("/admin/settings?saved=1");
});

admin.post("/admin/api/email/test-connection", async (c) => {
  const result = await testEmailConnection(c.env);
  return c.json(result);
});

admin.post("/admin/api/email/test-send", async (c) => {
  const adminUser = c.get("admin")!;
  const s = await getSettings(c.env, ["store_name", "email_from_address"]);
  if (!s.email_from_address) {
    return c.json({ ok: false, detail: "Set the From address and save settings first." });
  }
  const outboxId = await enqueueEmail(c.env, {
    idempotencyKey: `test:${Date.now()}`,
    to: adminUser.email,
    subject: `Test email from ${s.store_name || "your store"}`,
    textBody: "This is a test email from your Shelfstack store.\n\nIf you received this, transactional email is working.",
    kind: "transactional",
  });
  return c.json({
    ok: true,
    detail: `Test email queued to ${adminUser.email} (outbox ${outboxId.slice(0, 8)}…). It sends via the queue within seconds; check your inbox and spam folder.`,
  });
});

admin.post("/admin/api/email/dns-check", async (c) => {
  const s = await getSettings(c.env, ["email_from_address", "email_provider"]);
  const domain = (s.email_from_address.split("@")[1] ?? "").trim();
  if (!domain) {
    return c.json({ results: [{ check: "Domain", ok: false, detail: "Set the From address and save settings first." }] });
  }
  const selector =
    s.email_provider === "gws_smtp" ? "google" : "zeptomail";
  const results = await checkEmailDns(domain, selector);
  return c.json({ results });
});

admin.post("/admin/api/abandoned/run", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    simulateHoursAhead?: number;
  };
  let nowMs = Date.now();
  if (typeof body.simulateHoursAhead === "number" && body.simulateHoursAhead !== 0) {
    const s = await getSettings(c.env, ["test_mode"]);
    if (s.test_mode !== "1") {
      return c.json({ error: "Simulated clock is only available in test mode." }, 403);
    }
    nowMs += body.simulateHoursAhead * 3600_000;
  }
  const result = await runAbandonedRecovery(
    c.env,
    new URL(c.req.url).origin,
    nowMs,
  );
  await audit(
    c.env,
    c.get("admin")?.email ?? "admin",
    "abandoned_recovery_run",
    `sent ${result.sent}`,
  );
  return c.json(result);
});

// Masked settings API (never returns plaintext secrets).
admin.get("/admin/api/settings", async (c) => {
  const s = await getSettings(c.env, SETTINGS_FORM_KEYS);
  const out: Record<string, string> = {};
  for (const key of SETTINGS_FORM_KEYS) {
    out[key] = SECRET_SETTING_KEYS.has(key) ? maskSecret(s[key] ?? "") : (s[key] ?? "");
  }
  return c.json(out);
});

// Milestone B: security centre, backup/import, ops (webhooks,
// reconciliation, error + audit viewers). Registered after the auth
// + CSRF guard above, so every route here inherits both.
registerAdminOps(admin);
registerAdminCustomize(admin);
registerAdminIntegrations(admin);
registerAdminContent(admin);
registerAdminPricingLicenses(admin);
registerAdminLeads(admin);
registerAdminWatermarkUpdates(admin);
registerAdminDeveloper(admin);
registerAdminPromotions(admin);
