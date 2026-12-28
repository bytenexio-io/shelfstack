// Milestone B admin surfaces: Security centre (TOTP 2FA, sessions,
// audit log), Backup (JSON export, CSV exports, products/coupons
// import), and Ops (webhook log + replay, order reconciliation,
// error log). Every route is registered after the auth + CSRF guard
// in admin.ts, so all of these inherit both protections.

import { Hono } from "hono";
import {
  AppEnv,
  SECRET_SETTING_KEYS,
  esc,
  fmtMoney,
  getSetting,
  hashPassword,
  randomToken,
  setSetting,
  slugify,
  timingSafeEqual,
  verifyPassword,
} from "../lib/core";
import { adminPage, adminTabs, passwordField } from "../lib/html";
import { syncCouponPromotion } from "../lib/promotions";
import {
  audit,
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  otpauthUrl,
  recoveryCodeHash,
  verifyTotp,
} from "../lib/security";
import { processWebhookPayload } from "../lib/webhooks";
import { appVersion } from "../lib/updates";
import { cleanRichTextForSave } from "../lib/richtext";
import {
  bumpCacheVersion,
  testimonialImportKey,
} from "../lib/customize";

type Admin = Hono<AppEnv>;

function actor(c: { get: (k: "admin") => { email: string } | undefined }): string {
  return c.get("admin")?.email ?? "admin";
}

// ---------- Security centre ----------

async function securityPage(
  c: { env: AppEnv["Bindings"]; get: (k: "admin") => { id: string; email: string; sessionId?: string } | undefined },
  extra = "",
): Promise<string> {
  const me = c.get("admin")!;
  const user = await c.env.DB.prepare(
    "SELECT totp_enabled FROM admin_users WHERE id = ?",
  )
    .bind(me.id)
    .first<{ totp_enabled: number }>();
  const recoveryLeft = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM recovery_codes WHERE admin_user_id = ? AND used_at IS NULL",
  )
    .bind(me.id)
    .first<{ n: number }>();
  const sessions = await c.env.DB.prepare(
    `SELECT id, ip_hash, user_agent, created_at, last_seen_at, expires_at
     FROM sessions WHERE admin_user_id = ? AND expires_at > datetime('now')
     ORDER BY created_at DESC`,
  )
    .bind(me.id)
    .all<{
      id: string; ip_hash: string; user_agent: string;
      created_at: string; last_seen_at: string | null; expires_at: string;
    }>();
  const twoFactor = user?.totp_enabled === 1
    ? `<p><span class="badge">2FA is ON</span> <span class="muted">${recoveryLeft?.n ?? 0} unused recovery code(s) left.</span></p>
       <form method="post" action="/admin/security/totp/disable" data-confirm="Disable two-factor authentication?">
         ${passwordField({ id: "disable-password", name: "password", label: "Current password", autocomplete: "current-password", required: true })}
         <label for="disable-code">Authenticator or recovery code</label>
         <input id="disable-code" name="code" required autocomplete="one-time-code">
         <p style="margin-top:16px"><button class="btn danger" type="submit">Disable 2FA</button></p>
       </form>`
    : `<p><span class="badge warn">2FA is OFF</span></p>
       <p class="muted">Add an authenticator app (Google Authenticator, 1Password, Authy…) as a second factor for admin login. You will get single-use recovery codes when you enable it — store them somewhere safe.</p>
       <form method="post" action="/admin/security/totp/setup">
         <button class="btn" type="submit">Set up two-factor authentication</button>
       </form>`;
  return adminPage({
    title: "Security",
    active: "security",
    body: `${extra}
    ${adminTabs({ base: "/admin/security", current: "password", label: "Security sections", tabs: [
      { key: "password", label: "Password" },
      { key: "2fa", label: "Two-factor" },
      { key: "sessions", label: "Sessions", count: sessions.results.length },
      { key: "audit", label: "Audit log", href: "/admin/security/audit" },
    ] })}
    <div class="card" data-tab-panel="password"><h2 style="margin-top:0">Change password</h2>
      <p class="muted">Signed in as ${esc(me.email)}. Changing your password signs out every other session; this device stays logged in.</p>
      <form method="post" action="/admin/security/change-password">
        <input type="hidden" name="username" autocomplete="username" value="${esc(me.email)}">
        ${passwordField({ id: "change-current-password", name: "current_password", label: "Current password", autocomplete: "current-password", required: true })}
        ${passwordField({ id: "change-new-password", name: "new_password", label: "New password", autocomplete: "new-password", required: true, minLength: 10, strength: true, hint: "Use a long passphrase you do not use anywhere else, and store it in a password manager." })}
        ${passwordField({ id: "change-confirm-password", name: "confirm_password", label: "Confirm new password", autocomplete: "new-password", required: true, minLength: 10, confirmFor: "change-new-password" })}
        <p style="margin-top:18px"><button class="btn" type="submit">Change password</button></p>
      </form>
    </div>
    <div class="card" data-tab-panel="2fa"><h2 style="margin-top:0">Two-factor authentication (TOTP)</h2>${twoFactor}</div>
    <div class="card" data-tab-panel="sessions"><h2 style="margin-top:0">Active sessions</h2>
      <p class="muted">IP addresses are shown hashed. Revoke any session you do not recognise.</p>
      <table><tr><th scope="col">Session</th><th scope="col">IP (hash)</th><th scope="col">Device</th><th scope="col">Created</th><th scope="col">Last seen</th><th scope="col">Expires</th><th scope="col"></th></tr>
      ${sessions.results.map((sess) => `<tr>
        <td>${sess.id === me.sessionId ? '<span class="badge">this session</span>' : esc(sess.id.slice(0, 8)) + "…"}</td>
        <td>${esc((sess.ip_hash || "—").slice(0, 12))}…</td>
        <td>${esc((sess.user_agent || "unknown").slice(0, 60))}</td>
        <td>${esc(sess.created_at)}</td><td>${esc(sess.last_seen_at ?? "—")}</td><td>${esc(sess.expires_at)}</td>
        <td>${sess.id === me.sessionId ? "" : `<form method="post" action="/admin/security/sessions/${esc(sess.id)}/revoke" style="margin:0"><button class="btn danger small" type="submit">Revoke</button></form>`}</td>
      </tr>`).join("") || '<tr><td colspan="7" class="muted">No sessions.</td></tr>'}
      </table>
      <form method="post" action="/admin/security/sessions/revoke-others" style="margin-top:16px" data-confirm="Revoke every other session? Other devices will be logged out.">
        <button class="btn secondary" type="submit">Revoke all other sessions</button>
      </form>
    </div>
    <div class="card" style="margin-top:18px" data-tab-panel="password 2fa sessions"><h2 style="margin-top:0">Audit log</h2>
      <p class="muted">Setup, logins, settings changes, refunds, anonymisation, 2FA events, exports, imports and webhook replays are recorded.</p>
      <p><a class="btn secondary" href="/admin/security/audit">View audit log</a>
      <a class="btn secondary" href="/admin/ops">Ops: webhooks, reconciliation, errors</a></p>
    </div>`,
  });
}

export function registerAdminOps(admin: Admin): void {
  admin.get("/admin/security", async (c) => c.html(await securityPage(c)));

  // Change password. Auth + CSRF are enforced by the guard in
  // admin.ts. Verifies the current password, enforces the same
  // 10-character minimum as setup, re-salts, revokes every other
  // session and audit-logs the change (never the password itself).
  admin.post("/admin/security/change-password", async (c) => {
    const me = c.get("admin")!;
    const form = await c.req.formData();
    const current = String(form.get("current_password") ?? "");
    const next = String(form.get("new_password") ?? "");
    const confirm = String(form.get("confirm_password") ?? "");
    const fail = async (message: string, status: 400 | 401) =>
      c.html(
        await securityPage(c, `<div class="flash error" role="alert">${esc(message)}</div>`),
        status,
      );
    if (next.length < 10) {
      return fail("New password must be at least 10 characters.", 400);
    }
    if (next !== confirm) {
      return fail("New passwords do not match. Check both fields and try again.", 400);
    }
    if (next === current) {
      return fail("New password must be different from your current password.", 400);
    }
    const user = await c.env.DB.prepare(
      "SELECT password_hash, password_salt FROM admin_users WHERE id = ?",
    )
      .bind(me.id)
      .first<{ password_hash: string; password_salt: string }>();
    if (!user) return c.redirect("/admin/security");
    const currentOk = await verifyPassword(
      current,
      user.password_salt,
      user.password_hash,
    );
    if (!currentOk) {
      await audit(c.env, me.email, "password_change_failed", "");
      return fail("Current password did not match. Your password was not changed.", 401);
    }
    const saltHex = randomToken(16);
    const passwordHash = await hashPassword(next, saltHex);
    const [, revoked] = await c.env.DB.batch([
      c.env.DB.prepare(
        "UPDATE admin_users SET password_hash = ?, password_salt = ? WHERE id = ?",
      ).bind(passwordHash, saltHex, me.id),
      c.env.DB.prepare(
        "DELETE FROM sessions WHERE admin_user_id = ? AND id != ?",
      ).bind(me.id, me.sessionId ?? ""),
    ]);
    await audit(
      c.env,
      me.email,
      "password_changed",
      `revoked ${revoked.meta.changes ?? 0} other session(s)`,
    );
    return c.redirect(
      "/admin/security?msg=" +
        encodeURIComponent("Password changed. Other sessions were signed out."),
    );
  });

  admin.post("/admin/security/totp/setup", async (c) => {
    const me = c.get("admin")!;
    const user = await c.env.DB.prepare(
      "SELECT totp_enabled FROM admin_users WHERE id = ?",
    ).bind(me.id).first<{ totp_enabled: number }>();
    if (user?.totp_enabled === 1) {
      return c.html(await securityPage(c, '<p class="badge warn">2FA is already on. Disable it before setting up a new authenticator.</p>'), 409);
    }
    const secret = generateTotpSecret();
    const storeName = (await getSetting(c.env, "store_name")) ?? "Shelfstack";
    await c.env.DB.prepare(
      `UPDATE admin_users SET totp_pending_secret_enc = ?, totp_pending_at = datetime('now')
       WHERE id = ?`,
    ).bind(await encryptTotpSecret(c.env, secret), me.id).run();
    await audit(c.env, me.email, "totp_setup_started", "");
    const url = otpauthUrl(secret, me.email, storeName);
    return c.html(
      await securityPage(
        c,
        `<div class="card" style="margin-bottom:18px;border-color:#b45309">
          <h2 style="margin-top:0">Add this to your authenticator app</h2>
          <p>Scan the otpauth link with your authenticator app, or enter the secret manually. Then enter the 6-digit code it shows to finish. This secret is shown once; setup expires in 15 minutes.</p>
          <p><strong>Secret:</strong> <code data-totp-secret="${esc(secret)}">${esc(secret)}</code></p>
          <p style="word-break:break-all"><strong>otpauth URL:</strong> <code>${esc(url)}</code></p>
          <form method="post" action="/admin/security/totp/enable">
            <label for="enable-code">6-digit code from your authenticator</label>
            <input id="enable-code" name="code" required autocomplete="one-time-code" inputmode="numeric" placeholder="123456">
            <p style="margin-top:16px"><button class="btn" type="submit">Verify and enable 2FA</button></p>
          </form>
        </div>`,
      ),
    );
  });

  admin.post("/admin/security/totp/enable", async (c) => {
    const me = c.get("admin")!;
    const form = await c.req.formData();
    const code = String(form.get("code") ?? "");
    const user = await c.env.DB.prepare(
      `SELECT totp_pending_secret_enc, totp_pending_at FROM admin_users WHERE id = ?`,
    ).bind(me.id).first<{ totp_pending_secret_enc: string | null; totp_pending_at: string | null }>();
    const fresh =
      user?.totp_pending_at &&
      Date.parse(user.totp_pending_at.replace(" ", "T") + "Z") > Date.now() - 15 * 60_000;
    if (!user?.totp_pending_secret_enc || !fresh) {
      return c.html(await securityPage(c, '<p class="badge bad">Setup expired. Start 2FA setup again.</p>'), 400);
    }
    const secret = await decryptTotpSecret(c.env, user.totp_pending_secret_enc).catch(() => "");
    const counter = secret ? await verifyTotp(secret, code) : -1;
    if (counter < 0) {
      await audit(c.env, me.email, "totp_enable_failed", "");
      return c.html(await securityPage(c, '<p class="badge bad">That code did not match. Check your authenticator and try again.</p>'), 401);
    }
    const recoveryCodes = generateRecoveryCodes(8);
    const statements = [
      c.env.DB.prepare(
        `UPDATE admin_users SET totp_secret_enc = totp_pending_secret_enc,
           totp_pending_secret_enc = NULL, totp_pending_at = NULL,
           totp_enabled = 1, totp_last_counter = ? WHERE id = ?`,
      ).bind(counter, me.id),
      c.env.DB.prepare("DELETE FROM recovery_codes WHERE admin_user_id = ?").bind(me.id),
    ];
    for (const rc of recoveryCodes) {
      statements.push(
        c.env.DB.prepare(
          "INSERT INTO recovery_codes (id, admin_user_id, code_hash) VALUES (?, ?, ?)",
        ).bind(crypto.randomUUID(), me.id, await recoveryCodeHash(rc)),
      );
    }
    await c.env.DB.batch(statements);
    await audit(c.env, me.email, "totp_enabled", "");
    return c.html(
      await securityPage(
        c,
        `<div class="card" style="margin-bottom:18px;border-color:#065f46">
          <h2 style="margin-top:0">2FA is on — save your recovery codes</h2>
          <p>Each code works <strong>once</strong> if you lose your authenticator. They are shown only now and stored hashed. Keep them somewhere safe, offline.</p>
          <ul data-recovery-codes>${recoveryCodes.map((rc) => `<li><code>${esc(rc)}</code></li>`).join("")}</ul>
        </div>`,
      ),
    );
  });

  admin.post("/admin/security/totp/disable", async (c) => {
    const me = c.get("admin")!;
    const form = await c.req.formData();
    const password = String(form.get("password") ?? "");
    const code = String(form.get("code") ?? "").trim();
    const user = await c.env.DB.prepare(
      `SELECT password_hash, password_salt, totp_secret_enc, totp_last_counter
       FROM admin_users WHERE id = ?`,
    ).bind(me.id).first<{
      password_hash: string; password_salt: string;
      totp_secret_enc: string | null; totp_last_counter: number;
    }>();
    if (!user) return c.redirect("/admin/security");
    const passwordOk = await verifyPassword(
      password,
      user.password_salt,
      user.password_hash,
    );
    let codeOk = false;
    if (passwordOk && user.totp_secret_enc) {
      const secret = await decryptTotpSecret(c.env, user.totp_secret_enc).catch(() => "");
      const counter = secret ? await verifyTotp(secret, code) : -1;
      codeOk = counter > user.totp_last_counter;
    }
    if (passwordOk && !codeOk && code) {
      const row = await c.env.DB.prepare(
        `SELECT id FROM recovery_codes WHERE admin_user_id = ? AND code_hash = ? AND used_at IS NULL`,
      ).bind(me.id, await recoveryCodeHash(code)).first<{ id: string }>();
      codeOk = Boolean(row);
    }
    if (!passwordOk || !codeOk) {
      await audit(c.env, me.email, "totp_disable_failed", "");
      return c.html(await securityPage(c, '<p class="badge bad">Password or code did not match. 2FA stays on.</p>'), 401);
    }
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE admin_users SET totp_enabled = 0, totp_secret_enc = NULL,
           totp_pending_secret_enc = NULL, totp_pending_at = NULL,
           totp_last_counter = -1 WHERE id = ?`,
      ).bind(me.id),
      c.env.DB.prepare("DELETE FROM recovery_codes WHERE admin_user_id = ?").bind(me.id),
    ]);
    await audit(c.env, me.email, "totp_disabled", "");
    return c.html(await securityPage(c, '<p class="badge warn">Two-factor authentication disabled.</p>'));
  });

  admin.post("/admin/security/sessions/revoke-others", async (c) => {
    const me = c.get("admin")!;
    const result = await c.env.DB.prepare(
      "DELETE FROM sessions WHERE admin_user_id = ? AND id != ?",
    ).bind(me.id, me.sessionId ?? "").run();
    await audit(c.env, me.email, "sessions_revoked_others", String(result.meta.changes ?? 0));
    return c.redirect("/admin/security");
  });

  admin.post("/admin/security/sessions/:id/revoke", async (c) => {
    const me = c.get("admin")!;
    await c.env.DB.prepare(
      "DELETE FROM sessions WHERE id = ? AND admin_user_id = ?",
    ).bind(c.req.param("id"), me.id).run();
    await audit(c.env, me.email, "session_revoked", c.req.param("id").slice(0, 8));
    return c.redirect("/admin/security");
  });

  admin.get("/admin/security/audit", async (c) => {
    const rows = await c.env.DB.prepare(
      "SELECT actor, action, detail, created_at FROM audit_log ORDER BY created_at DESC, rowid DESC LIMIT 200",
    ).all<{ actor: string; action: string; detail: string; created_at: string }>();
    return c.html(
      adminPage({
        title: "Audit log",
        active: "security",
        body: `<div class="card"><table><tr><th scope="col">When (UTC)</th><th scope="col">Actor</th><th scope="col">Action</th><th scope="col">Detail</th></tr>
        ${rows.results.map((r) => `<tr><td>${esc(r.created_at)}</td><td>${esc(r.actor)}</td><td>${esc(r.action)}</td><td>${esc(r.detail)}</td></tr>`).join("") || '<tr><td colspan="4" class="muted">No audit entries yet.</td></tr>'}
        </table></div>`,
      }),
    );
  });

  // ---------- Backup: export / CSV / import ----------

  admin.get("/admin/data", async (c) => {
    const imported = c.req.query("imported");
    return c.html(
      adminPage({
        title: "Backup & data",
        active: "data",
        body: `${imported ? `<div class="flash success" role="status">Import done: ${esc(imported)}</div>` : ""}
        ${adminTabs({ base: "/admin/data", current: "export", label: "Backup sections", tabs: [
          { key: "export", label: "Export" },
          { key: "import", label: "Import / restore" },
        ] })}
        <div class="card" data-tab-panel="export"><h2 style="margin-top:0">Export</h2>
          <p class="muted">The JSON backup contains products, orders, customers, coupons, policies, testimonials, countdowns, custom pages, custom pixels, product image metadata, geo pricing rules, exchange rates and settings (including theme/custom code and integration IDs). Image files themselves live in R2 and are not in the backup. <strong>Secrets and license keys are never included</strong> — gateway/email/Turnstile credentials, 2FA secrets, API keys and webhook signing secrets stay out (recreate them after a restore), so the file is safe to store and to use for products/coupons import.</p>
          <p style="display:flex;gap:10px;flex-wrap:wrap">
            <a class="btn" href="/admin/data/export.json">Download JSON backup</a>
            <a class="btn secondary" href="/admin/data/orders.csv">Orders CSV</a>
            <a class="btn secondary" href="/admin/data/customers.csv">Customers CSV</a>
          </p>
        </div>
        <div class="card" data-tab-panel="import"><h2 style="margin-top:0">Import / restore</h2>
          <p class="muted">Import a Shelfstack JSON backup. Products are matched by slug, coupons by code, testimonials by content and countdowns by scope: existing ones are updated, new ones created, re-importing the same file changes nothing twice. Orders and customers in the file are <strong>not</strong> imported (they are export-only, to protect accounting history).</p>
          <form method="post" action="/admin/data/import" enctype="multipart/form-data">
            <label for="backup-file">Backup JSON file</label>
            <input id="backup-file" name="file" type="file" accept="application/json,.json">
            <label for="backup-json">…or paste JSON</label>
            <textarea id="backup-json" name="json" rows="6" placeholder='{"format":"shelfstack-backup", …}'></textarea>
            <p style="margin-top:16px"><button class="btn" type="submit" data-confirm-import>Import</button></p>
          </form>
        </div>`,
      }),
    );
  });

  admin.get("/admin/data/export.json", async (c) => {
    const [products, orders, customers, coupons, policies, settingsRows, testimonials, countdowns, pages, customPixels, productImages, geoRules, exchangeRates, leadSteps] =
      await Promise.all([
        c.env.DB.prepare("SELECT * FROM products ORDER BY created_at").all<Record<string, unknown>>(),
        c.env.DB.prepare("SELECT * FROM orders ORDER BY created_at").all<Record<string, unknown>>(),
        c.env.DB.prepare("SELECT * FROM customers ORDER BY created_at").all<Record<string, unknown>>(),
        c.env.DB.prepare("SELECT * FROM coupons ORDER BY created_at").all<Record<string, unknown>>(),
        c.env.DB.prepare("SELECT * FROM policies ORDER BY slug").all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
        c.env.DB.prepare("SELECT key, value FROM settings ORDER BY key").all<{ key: string; value: string }>(),
        c.env.DB.prepare("SELECT * FROM testimonials ORDER BY sort_order, created_at").all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
        c.env.DB.prepare("SELECT * FROM countdown_configs ORDER BY created_at").all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
        c.env.DB.prepare("SELECT * FROM pages ORDER BY sort_order, title").all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
        c.env.DB.prepare("SELECT * FROM custom_pixels ORDER BY created_at").all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
        c.env.DB.prepare("SELECT * FROM product_images ORDER BY product_id, sort_order").all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
        c.env.DB.prepare("SELECT * FROM geo_pricing_rules ORDER BY created_at").all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
        c.env.DB.prepare("SELECT * FROM exchange_rates ORDER BY from_currency, to_currency").all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
        c.env.DB.prepare("SELECT * FROM lead_sequence_steps ORDER BY product_id, delay_days, sort_order").all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
      ]);
    const slugById = new Map(products.results.map((p) => [String(p.id), String(p.slug)]));
    const settings: Record<string, string> = {};
    for (const row of settingsRows.results) {
      if (SECRET_SETTING_KEYS.has(row.key)) continue; // never export secrets
      settings[row.key] = row.value;
    }
    const backup = {
      format: "shelfstack-backup",
      version: 1,
      exported_at: new Date().toISOString(),
      app_version: appVersion(c.env),
      products: products.results.map((p) => {
        let bundleSlugs: string[] = [];
        try {
          const ids = JSON.parse(String(p.bundle_product_ids || "[]")) as unknown;
          if (Array.isArray(ids)) {
            bundleSlugs = ids
              .map((id) => slugById.get(String(id)))
              .filter((x): x is string => Boolean(x));
          }
        } catch {
          bundleSlugs = [];
        }
        const slugOf = (id: unknown) =>
          id ? (slugById.get(String(id)) ?? null) : null;
        return {
          ...p,
          bump_product_slug: slugOf(p.bump_product_id),
          bundle_product_slugs: bundleSlugs,
          upsell_product_slug: slugOf(p.upsell_product_id),
          downsell_product_slug: slugOf(p.downsell_product_id),
          upsell2_product_slug: slugOf(p.upsell2_product_id),
          cross_sell_product_slug: slugOf(p.cross_sell_product_id),
          lead_related_product_slug: slugOf(p.lead_related_product_id),
        };
      }),
      // Saved-instrument token IDs are credential-like: never exported.
      orders: orders.results.map((o) => {
        const copy = { ...o };
        delete copy.stripe_payment_method_id;
        delete copy.paypal_vault_id;
        return copy;
      }),
      customers: customers.results.map((cu) => {
        const copy = { ...cu };
        delete copy.stripe_payment_method_id;
        delete copy.paypal_vault_id;
        return copy;
      }),
      coupons: coupons.results,
      policies: policies.results,
      testimonials: testimonials.results.map((t) => ({
        ...t,
        product_slug: t.product_id ? (slugById.get(String(t.product_id)) ?? null) : null,
      })),
      countdowns: countdowns.results.map((cd) => ({
        ...cd,
        product_slug: cd.product_id ? (slugById.get(String(cd.product_id)) ?? null) : null,
      })),
      pages: pages.results,
      custom_pixels: customPixels.results,
      product_images: productImages.results.map((img) => ({
        ...img,
        product_slug: slugById.get(String(img.product_id)) ?? null,
      })),
      geo_pricing_rules: geoRules.results.map((r) => ({
        ...r,
        product_slug: r.product_id ? (slugById.get(String(r.product_id)) ?? null) : null,
      })),
      exchange_rates: exchangeRates.results,
      // Sequence step definitions only; leads themselves are personal
      // data and are exported separately as CSV from Admin -> Leads.
      lead_sequence_steps: leadSteps.results.map((s) => ({
        ...s,
        product_slug: slugById.get(String(s.product_id)) ?? null,
      })),
      settings,
      note: "Secrets (gateway/email/Turnstile credentials, GA4 API secret, Meta CAPI token, 2FA, API keys, webhook signing secrets) and license keys (encrypted at rest, credential-like) are intentionally excluded. Import restores products, coupons, testimonials, countdowns, custom pages, custom pixels, geo pricing rules, exchange rates and lead sequence steps. Product image files live in R2 and are not imported.",
    };
    await audit(c.env, actor(c), "backup_export", `${products.results.length} products, ${orders.results.length} orders`);
    c.header(
      "Content-Disposition",
      `attachment; filename="shelfstack-backup-${new Date().toISOString().slice(0, 10)}.json"`,
    );
    return c.json(backup);
  });

  const csvCell = (value: unknown): string => {
    let text = value === null || value === undefined ? "" : String(value);
    // Spreadsheet formula-injection guard.
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  };
  const toCsv = (headers: string[], rows: Array<Record<string, unknown>>) =>
    [headers.join(","), ...rows.map((r) => headers.map((h) => csvCell(r[h])).join(","))].join("\r\n") + "\r\n";

  admin.get("/admin/data/orders.csv", async (c) => {
    const orders = await c.env.DB.prepare(
      `SELECT order_number, email, status, currency, subtotal_minor, discount_minor,
              tax_minor, total_minor, coupon_code, gateway, ref, utm_source,
              utm_campaign, created_at, paid_at
       FROM orders ORDER BY created_at`,
    ).all<Record<string, unknown>>();
    await audit(c.env, actor(c), "orders_csv_export", String(orders.results.length));
    c.header("Content-Type", "text/csv; charset=utf-8");
    c.header("Content-Disposition", 'attachment; filename="orders.csv"');
    return c.body(toCsv(
      ["order_number", "email", "status", "currency", "subtotal_minor", "discount_minor", "tax_minor", "total_minor", "coupon_code", "gateway", "ref", "utm_source", "utm_campaign", "created_at", "paid_at"],
      orders.results,
    ));
  });

  admin.get("/admin/data/customers.csv", async (c) => {
    const customers = await c.env.DB.prepare(
      "SELECT email, name, orders_count, total_spent_minor, created_at FROM customers ORDER BY created_at",
    ).all<Record<string, unknown>>();
    await audit(c.env, actor(c), "customers_csv_export", String(customers.results.length));
    c.header("Content-Type", "text/csv; charset=utf-8");
    c.header("Content-Disposition", 'attachment; filename="customers.csv"');
    return c.body(toCsv(
      ["email", "name", "orders_count", "total_spent_minor", "created_at"],
      customers.results,
    ));
  });

  admin.post("/admin/data/import", async (c) => {
    const form = await c.req.formData();
    let raw = String(form.get("json") ?? "").trim();
    const file = form.get("file") as File | string | null;
    if (!raw && file && typeof file === "object" && file.size > 0) {
      raw = await file.text();
    }
    let data: {
      format?: string;
      products?: Array<Record<string, unknown>>;
      coupons?: Array<Record<string, unknown>>;
    };
    try {
      data = JSON.parse(raw);
    } catch {
      return c.html(adminPage({ title: "Backup & data", active: "data", body: '<div class="card"><p role="alert">That is not valid JSON. Nothing was imported.</p><p><a class="btn" href="/admin/data">Back</a></p></div>' }), 400);
    }
    if (data.format !== "shelfstack-backup" || !Array.isArray(data.products) || !Array.isArray(data.coupons)) {
      return c.html(adminPage({ title: "Backup & data", active: "data", body: '<div class="card"><p role="alert">That file is not a Shelfstack backup (missing format/products/coupons). Nothing was imported.</p><p><a class="btn" href="/admin/data">Back</a></p></div>' }), 400);
    }
    const counts = {
      productsCreated: 0, productsUpdated: 0, productsSkipped: 0,
      couponsCreated: 0, couponsUpdated: 0, couponsSkipped: 0,
      testimonialsCreated: 0, testimonialsSkipped: 0,
      countdownsUpserted: 0, countdownsSkipped: 0,
      pagesUpserted: 0, pagesSkipped: 0,
      customPixelsCreated: 0, customPixelsSkipped: 0,
      geoRulesUpserted: 0, geoRulesSkipped: 0,
      exchangeRatesUpserted: 0, exchangeRatesSkipped: 0,
      leadStepsUpserted: 0, leadStepsSkipped: 0,
    };
    const str = (v: unknown, max = 10000) => String(v ?? "").slice(0, max);
    const int = (v: unknown) => {
      const n = Math.round(Number(v));
      return Number.isFinite(n) ? n : null;
    };
    // Pass 1: products by slug (bump links resolved in pass 2).
    for (const p of data.products.slice(0, 1000)) {
      const slug = slugify(str(p.slug, 80) || str(p.title, 200));
      const title = str(p.title, 300).trim();
      const price = int(p.price_minor);
      if (!slug || !title || price === null || price < 0) {
        counts.productsSkipped++;
        continue;
      }
      const status = ["draft", "active", "archived"].includes(str(p.status))
        ? str(p.status)
        : "draft";
      const fields = [
        title, str(p.description), str(p.benefits), str(p.faq_json, 50000) || "[]",
        str(p.guarantee_text), price,
        p.compare_at_minor === null || p.compare_at_minor === undefined ? null : int(p.compare_at_minor),
        /^[A-Z]{3}$/.test(str(p.currency)) ? str(p.currency) : "USD",
        status,
        p.bump_price_minor === null || p.bump_price_minor === undefined ? null : int(p.bump_price_minor),
        str(p.bump_headline, 300), str(p.image_alt, 300),
        ["bundle", "lead_magnet"].includes(str(p.product_type)) ? str(p.product_type) : "standard",
        p.upsell_price_minor === null || p.upsell_price_minor === undefined ? null : int(p.upsell_price_minor),
        str(p.upsell_headline, 300),
        p.downsell_price_minor === null || p.downsell_price_minor === undefined ? null : int(p.downsell_price_minor),
        str(p.downsell_headline, 300),
        p.upsell2_price_minor === null || p.upsell2_price_minor === undefined ? null : int(p.upsell2_price_minor),
        str(p.upsell2_headline, 300),
        p.cross_sell_price_minor === null || p.cross_sell_price_minor === undefined ? null : int(p.cross_sell_price_minor),
        str(p.cross_sell_headline, 300),
        p.ab_enabled === 1 || p.ab_enabled === true ? 1 : 0,
        str(p.ab_headline, 300),
        p.ab_price_minor === null || p.ab_price_minor === undefined ? null : int(p.ab_price_minor),
        ["classic", "minimal", "bold"].includes(str(p.template)) ? str(p.template) : "classic",
        p.show_benefits === 0 || p.show_benefits === false ? 0 : 1,
        p.show_faq === 0 || p.show_faq === false ? 0 : 1,
        p.show_guarantee === 0 || p.show_guarantee === false ? 0 : 1,
        p.show_testimonials === 0 || p.show_testimonials === false ? 0 : 1,
        str(p.meta_title, 200),
        str(p.meta_description, 300),
        str(p.availability_text, 200),
        p.license_enabled === 1 || p.license_enabled === true ? 1 : 0,
        (() => { const n = int(p.license_seats); return n !== null && n >= 0 && n <= 1000 ? n : 1; })(),
        p.license_expiry_days === null || p.license_expiry_days === undefined ? null : int(p.license_expiry_days),
        str(p.license_prefix, 8).toUpperCase().replace(/[^A-Z0-9]/g, ""),
        p.license_auto_generate === 0 || p.license_auto_generate === false ? 0 : 1,
        str(p.product_type) === "lead_magnet" || p.lead_magnet_enabled === 1 ? 1 : 0,
        str(p.lead_headline, 200),
        str(p.lead_button_text, 80),
        ["any", "related", "never"].includes(str(p.lead_stop_mode)) ? str(p.lead_stop_mode) : "any",
        p.pdf_watermark_enabled === 1 || p.pdf_watermark_enabled === true ? 1 : 0,
        // v0.14: inventory fields round-trip too (were dropped).
        str(p.sku, 64).trim() || null,
        /^\d{8,14}$/.test(str(p.gtin, 14).trim()) ? str(p.gtin, 14).trim() : null,
        p.track_stock === 1 || p.track_stock === true ? 1 : 0,
        Math.max(0, int(p.stock_on_hand) ?? 0),
        p.low_stock_threshold === null || p.low_stock_threshold === undefined ? null : Math.max(0, int(p.low_stock_threshold) ?? 0),
        p.allow_backorder === 1 || p.allow_backorder === true ? 1 : 0,
        p.show_available_stock === 1 || p.show_available_stock === true ? 1 : 0,
      ];
      const existing = await c.env.DB.prepare("SELECT id FROM products WHERE slug = ?")
        .bind(slug).first<{ id: string }>();
      if (existing) {
        await c.env.DB.prepare(
          `UPDATE products SET title=?, description=?, benefits=?, faq_json=?,
             guarantee_text=?, price_minor=?, compare_at_minor=?, currency=?,
             status=?, bump_price_minor=?, bump_headline=?, image_alt=?,
             product_type=?, upsell_price_minor=?, upsell_headline=?,
             downsell_price_minor=?, downsell_headline=?,
             upsell2_price_minor=?, upsell2_headline=?,
             cross_sell_price_minor=?, cross_sell_headline=?,
             ab_enabled=?, ab_headline=?, ab_price_minor=?,
             template=?, show_benefits=?, show_faq=?, show_guarantee=?,
             show_testimonials=?, meta_title=?, meta_description=?,
             availability_text=?, license_enabled=?, license_seats=?,
             license_expiry_days=?, license_prefix=?, license_auto_generate=?,
             lead_magnet_enabled=?, lead_headline=?, lead_button_text=?, lead_stop_mode=?,
             pdf_watermark_enabled=?, sku=?, gtin=?, track_stock=?, stock_on_hand=?,
             low_stock_threshold=?, allow_backorder=?, show_available_stock=?,
             updated_at=datetime('now') WHERE slug=?`,
        ).bind(...fields, slug).run();
        counts.productsUpdated++;
      } else {
        await c.env.DB.prepare(
          `INSERT INTO products (id, slug, title, description, benefits, faq_json,
             guarantee_text, price_minor, compare_at_minor, currency, status,
             bump_price_minor, bump_headline, image_alt, product_type,
             upsell_price_minor, upsell_headline, downsell_price_minor,
             downsell_headline, upsell2_price_minor, upsell2_headline,
             cross_sell_price_minor, cross_sell_headline, ab_enabled,
             ab_headline, ab_price_minor, template, show_benefits, show_faq,
             show_guarantee, show_testimonials, meta_title, meta_description,
             availability_text, license_enabled, license_seats,
             license_expiry_days, license_prefix, license_auto_generate,
             lead_magnet_enabled, lead_headline, lead_button_text, lead_stop_mode,
             pdf_watermark_enabled, sku, gtin, track_stock, stock_on_hand,
             low_stock_threshold, allow_backorder, show_available_stock)
           VALUES (${Array(51).fill("?").join(", ")})`,
        ).bind(crypto.randomUUID(), slug, ...fields).run();
        counts.productsCreated++;
      }
    }
    // Pass 2: bump, funnel and bundle product links by slug.
    const idBySlug = async (raw: unknown): Promise<string | null> => {
      const target = raw ? slugify(str(raw, 80)) : "";
      if (!target) return null;
      const row = await c.env.DB.prepare(
        "SELECT id, product_type FROM products WHERE slug = ?",
      )
        .bind(target)
        .first<{ id: string; product_type: string }>();
      return row?.id ?? null;
    };
    for (const p of data.products.slice(0, 1000)) {
      const slug = slugify(str(p.slug, 80));
      if (!slug) continue;
      const bundleSlugs = Array.isArray(p.bundle_product_slugs)
        ? p.bundle_product_slugs
        : [];
      const bundleIds: string[] = [];
      for (const bundleSlug of bundleSlugs) {
        const target = slugify(str(bundleSlug, 80));
        if (!target || target === slug) continue;
        const row = await c.env.DB.prepare(
          "SELECT id, product_type FROM products WHERE slug = ?",
        )
          .bind(target)
          .first<{ id: string; product_type: string }>();
        // Never import a bundle-in-bundle link.
        if (row && row.product_type !== "bundle" && row.product_type !== "lead_magnet") bundleIds.push(row.id);
      }
      await c.env.DB.prepare(
        `UPDATE products SET bump_product_id = ?, upsell_product_id = ?,
           downsell_product_id = ?, upsell2_product_id = ?,
           cross_sell_product_id = ?, bundle_product_ids = ?,
           lead_related_product_id = ?
         WHERE slug = ?`,
      )
        .bind(
          await idBySlug(p.bump_product_slug),
          await idBySlug(p.upsell_product_slug),
          await idBySlug(p.downsell_product_slug),
          await idBySlug(p.upsell2_product_slug),
          await idBySlug(p.cross_sell_product_slug),
          JSON.stringify(bundleIds),
          await idBySlug(p.lead_related_product_slug),
          slug,
        )
        .run();
    }
    for (const cp of data.coupons.slice(0, 1000)) {
      const code = str(cp.code, 64).trim().toUpperCase();
      const kind = str(cp.kind) === "fixed" ? "fixed" : "percent";
      const value = int(cp.value);
      if (!code || value === null || value <= 0) {
        counts.couponsSkipped++;
        continue;
      }
      const existing = await c.env.DB.prepare("SELECT id FROM coupons WHERE code = ?")
        .bind(code).first<{ id: string }>();
      const fields = [
        kind, value,
        /^[A-Z]{3}$/.test(str(cp.currency)) ? str(cp.currency) : "USD",
        cp.active === 0 || cp.active === false ? 0 : 1,
        cp.max_redemptions === null || cp.max_redemptions === undefined ? null : int(cp.max_redemptions),
        cp.expires_at ? str(cp.expires_at, 32) : null,
      ];
      let couponId = existing?.id ?? "";
      if (existing) {
        // Redemptions count is live data: never overwritten by import.
        await c.env.DB.prepare(
          `UPDATE coupons SET kind=?, value=?, currency=?, active=?,
             max_redemptions=?, expires_at=? WHERE code=?`,
        ).bind(...fields, code).run();
        counts.couponsUpdated++;
      } else {
        couponId = crypto.randomUUID();
        await c.env.DB.prepare(
          `INSERT INTO coupons (id, code, kind, value, currency, active, max_redemptions, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(couponId, code, ...fields).run();
        counts.couponsCreated++;
      }
      // Mirror into the discount engine.
      await syncCouponPromotion(c.env, couponId).catch(() => undefined);
    }
    // Testimonials (optional in older backups): deduped by content
    // key, same as CSV import, so re-import never doubles reviews.
    const importTestimonials = Array.isArray(
      (data as { testimonials?: unknown }).testimonials,
    )
      ? ((data as { testimonials: Array<Record<string, unknown>> }).testimonials)
      : [];
    for (const t of importTestimonials.slice(0, 1000)) {
      const name = str(t.name, 120).trim();
      const body = str(t.body, 2000).trim();
      const stars = int(t.stars);
      if (!name || !body || stars === null || stars < 1 || stars > 5) {
        counts.testimonialsSkipped++;
        continue;
      }
      const productId = t.product_slug
        ? await idBySlug(t.product_slug)
        : null;
      if (t.product_slug && !productId) {
        counts.testimonialsSkipped++;
        continue;
      }
      const reviewDate =
        typeof t.review_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(t.review_date)
          ? t.review_date
          : null;
      const importKey =
        typeof t.import_key === "string" && t.import_key
          ? t.import_key
          : await testimonialImportKey(name, body, productId, reviewDate);
      const existingRow = await c.env.DB.prepare(
        `SELECT id FROM testimonials WHERE import_key = ?
           OR (name = ? AND body = ? AND product_id IS ? AND review_date IS ?)`,
      ).bind(importKey, name, body, productId, reviewDate).first<{ id: string }>();
      if (existingRow) {
        counts.testimonialsSkipped++;
        continue;
      }
      const res = await c.env.DB.prepare(
        `INSERT OR IGNORE INTO testimonials
           (id, product_id, name, location, stars, body, review_date, photo_key,
            verified_buyer, visible, sort_order, import_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          crypto.randomUUID(), productId, name, str(t.location, 120), stars,
          body, reviewDate,
          typeof t.photo_key === "string" && t.photo_key.startsWith("images/")
            ? t.photo_key
            : null,
          t.verified_buyer === 1 || t.verified_buyer === true ? 1 : 0,
          t.visible === 0 || t.visible === false ? 0 : 1,
          int(t.sort_order) ?? 0,
          importKey,
        )
        .run();
      if ((res.meta.changes ?? 0) > 0) counts.testimonialsCreated++;
      else counts.testimonialsSkipped++;
    }
    // Countdowns (optional in older backups): upserted by scope
    // (global, or the product slug they belong to).
    const importCountdowns = Array.isArray(
      (data as { countdowns?: unknown }).countdowns,
    )
      ? ((data as { countdowns: Array<Record<string, unknown>> }).countdowns)
      : [];
    for (const cd of importCountdowns.slice(0, 100)) {
      const productId = cd.product_slug
        ? await idBySlug(cd.product_slug)
        : null;
      if (cd.product_slug && !productId) {
        counts.countdownsSkipped++;
        continue;
      }
      const mode = str(cd.mode) === "evergreen" ? "evergreen" : "fixed";
      const expiry = ["hide", "message", "restart"].includes(str(cd.expiry_behavior))
        ? str(cd.expiry_behavior)
        : "hide";
      if (mode === "fixed" && expiry === "restart") {
        counts.countdownsSkipped++;
        continue;
      }
      const values = [
        cd.enabled === 1 || cd.enabled === true ? 1 : 0,
        mode,
        typeof cd.ends_at === "string" && cd.ends_at ? cd.ends_at.slice(0, 19) : null,
        Math.max(1, int(cd.duration_minutes) ?? 60),
        ["never", "daily", "every_visit"].includes(str(cd.reset_policy))
          ? str(cd.reset_policy)
          : "never",
        str(cd.placements, 100) || "pdp",
        str(cd.headline, 200),
        str(cd.subtext, 300),
        /^#[0-9a-fA-F]{6}$/.test(str(cd.bg_color)) ? str(cd.bg_color) : "#1c1917",
        /^#[0-9a-fA-F]{6}$/.test(str(cd.fg_color)) ? str(cd.fg_color) : "#ffffff",
        expiry,
        str(cd.expired_message, 200),
        productId && cd.sale_price_minor !== null && cd.sale_price_minor !== undefined
          ? int(cd.sale_price_minor)
          : null,
      ];
      const existingCd = productId
        ? await c.env.DB.prepare("SELECT id FROM countdown_configs WHERE product_id = ?")
            .bind(productId)
            .first<{ id: string }>()
        : await c.env.DB.prepare("SELECT id FROM countdown_configs WHERE product_id IS NULL")
            .first<{ id: string }>();
      if (existingCd) {
        await c.env.DB.prepare(
          `UPDATE countdown_configs SET enabled=?, mode=?, ends_at=?, duration_minutes=?,
             reset_policy=?, placements=?, headline=?, subtext=?, bg_color=?, fg_color=?,
             expiry_behavior=?, expired_message=?, sale_price_minor=?, updated_at=datetime('now')
           WHERE id=?`,
        ).bind(...values, existingCd.id).run();
      } else {
        await c.env.DB.prepare(
          `INSERT INTO countdown_configs
             (id, product_id, enabled, mode, ends_at, duration_minutes, reset_policy,
              placements, headline, subtext, bg_color, fg_color, expiry_behavior,
              expired_message, sale_price_minor)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(crypto.randomUUID(), productId, ...values).run();
      }
      counts.countdownsUpserted++;
    }
    // Custom pages (optional in older backups): upserted by slug,
    // body sanitised like an admin save.
    const importPages = Array.isArray((data as { pages?: unknown }).pages)
      ? ((data as { pages: Array<Record<string, unknown>> }).pages)
      : [];
    for (const pg of importPages.slice(0, 200)) {
      const slug = slugify(str(pg.slug, 80) || str(pg.title, 200));
      const title = str(pg.title, 200).trim();
      if (!slug || !title) {
        counts.pagesSkipped++;
        continue;
      }
      await c.env.DB.prepare(
        `INSERT INTO pages (id, slug, title, body, meta_title, meta_description, status, show_in_footer, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET title=excluded.title, body=excluded.body,
           meta_title=excluded.meta_title, meta_description=excluded.meta_description,
           status=excluded.status, show_in_footer=excluded.show_in_footer,
           sort_order=excluded.sort_order, updated_at=datetime('now')`,
      )
        .bind(
          crypto.randomUUID(), slug, title,
          cleanRichTextForSave(str(pg.body, 200000)),
          str(pg.meta_title, 200), str(pg.meta_description, 300),
          str(pg.status) === "published" ? "published" : "draft",
          pg.show_in_footer === 1 || pg.show_in_footer === true ? 1 : 0,
          int(pg.sort_order) ?? 0,
        )
        .run()
        .catch(() => undefined);
      counts.pagesUpserted++;
    }
    // Custom pixels: deduped by name+kind+events so re-import is a no-op.
    const importPixels = Array.isArray(
      (data as { custom_pixels?: unknown }).custom_pixels,
    )
      ? ((data as { custom_pixels: Array<Record<string, unknown>> }).custom_pixels)
      : [];
    for (const px of importPixels.slice(0, 100)) {
      const name = str(px.name, 120).trim();
      const kind = str(px.kind) === "script" ? "script" : "image";
      const events = str(px.events, 200)
        .split(",")
        .map((e) => e.trim())
        .filter((e) =>
          ["page_view", "view_item", "begin_checkout", "add_payment_info", "purchase"].includes(e),
        )
        .join(",");
      if (!name || !events) {
        counts.customPixelsSkipped++;
        continue;
      }
      const existingPx = await c.env.DB.prepare(
        "SELECT id FROM custom_pixels WHERE name = ? AND kind = ? AND events = ?",
      )
        .bind(name, kind, events)
        .first<{ id: string }>()
        .catch(() => null);
      if (existingPx) {
        counts.customPixelsSkipped++;
        continue;
      }
      const category = ["necessary", "analytics", "marketing"].includes(
        str(px.consent_category),
      )
        ? str(px.consent_category)
        : "marketing";
      await c.env.DB.prepare(
        `INSERT INTO custom_pixels (id, name, kind, snippet, image_url, events, consent_category, enabled)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          crypto.randomUUID(), name, kind,
          kind === "script" ? str(px.snippet, 20000) : "",
          kind === "image" ? str(px.image_url, 1000) : "",
          events, category,
          px.enabled === 0 || px.enabled === false ? 0 : 1,
        )
        .run()
        .catch(() => undefined);
      counts.customPixelsCreated++;
    }
    // Geo pricing rules (optional in older backups): upserted by
    // (scope, group, currency); product scope resolves by slug.
    const importGeoRules = Array.isArray((data as { geo_pricing_rules?: unknown }).geo_pricing_rules)
      ? ((data as { geo_pricing_rules: Array<Record<string, unknown>> }).geo_pricing_rules)
      : [];
    for (const rule of importGeoRules.slice(0, 1000)) {
      const group = str(rule.country_group, 10);
      const currency = str(rule.currency, 3).toUpperCase();
      const mode = str(rule.mode, 10);
      const charm = ["none", "charm_99", "charm_95", "whole", "nearest_10", "nearest_100"].includes(str(rule.charm_rounding))
        ? str(rule.charm_rounding)
        : "none";
      const priceMinor = rule.price_minor === null || rule.price_minor === undefined ? null : int(rule.price_minor);
      const percentOff = rule.percent_off === null || rule.percent_off === undefined
        ? null
        : Number(rule.percent_off);
      const productId = rule.product_slug ? await idBySlug(rule.product_slug) : null;
      if (
        !["IN", "US", "EU", "REST"].includes(group) ||
        !/^[A-Z]{3}$/.test(currency) ||
        (mode === "explicit" && (priceMinor === null || priceMinor <= 0)) ||
        (mode === "percent" && (percentOff === null || !Number.isFinite(percentOff) || percentOff < 1 || percentOff > 95)) ||
        (mode !== "explicit" && mode !== "percent") ||
        (rule.product_slug && !productId)
      ) {
        counts.geoRulesSkipped++;
        continue;
      }
      const existingRule = productId
        ? await c.env.DB.prepare(
            "SELECT id FROM geo_pricing_rules WHERE product_id = ? AND country_group = ? AND currency = ?",
          ).bind(productId, group, currency).first<{ id: string }>().catch(() => null)
        : await c.env.DB.prepare(
            "SELECT id FROM geo_pricing_rules WHERE product_id IS NULL AND country_group = ? AND currency = ?",
          ).bind(group, currency).first<{ id: string }>().catch(() => null);
      const active = rule.active === 0 || rule.active === false ? 0 : 1;
      if (existingRule) {
        await c.env.DB.prepare(
          `UPDATE geo_pricing_rules SET mode = ?, price_minor = ?, percent_off = ?,
             charm_rounding = ?, active = ?, updated_at = datetime('now') WHERE id = ?`,
        ).bind(mode, priceMinor, percentOff, charm, active, existingRule.id).run().catch(() => undefined);
      } else {
        await c.env.DB.prepare(
          `INSERT INTO geo_pricing_rules
             (id, product_id, country_group, currency, mode, price_minor, percent_off, charm_rounding, active)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(crypto.randomUUID(), productId, group, currency, mode, priceMinor, percentOff, charm, active)
          .run().catch(() => undefined);
      }
      counts.geoRulesUpserted++;
    }
    const importRates = Array.isArray((data as { exchange_rates?: unknown }).exchange_rates)
      ? ((data as { exchange_rates: Array<Record<string, unknown>> }).exchange_rates)
      : [];
    for (const rateRow of importRates.slice(0, 500)) {
      const from = str(rateRow.from_currency, 3).toUpperCase();
      const to = str(rateRow.to_currency, 3).toUpperCase();
      const rate = Number(rateRow.rate);
      if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to) || from === to || !Number.isFinite(rate) || rate <= 0) {
        counts.exchangeRatesSkipped++;
        continue;
      }
      await c.env.DB.prepare(
        `INSERT INTO exchange_rates (from_currency, to_currency, rate, updated_at)
         VALUES (?, ?, ?, datetime('now'))
         ON CONFLICT(from_currency, to_currency)
         DO UPDATE SET rate = excluded.rate, updated_at = datetime('now')`,
      ).bind(from, to, rate).run().catch(() => undefined);
      counts.exchangeRatesUpserted++;
    }
    const importLeadSteps = Array.isArray((data as { lead_sequence_steps?: unknown }).lead_sequence_steps)
      ? ((data as { lead_sequence_steps: Array<Record<string, unknown>> }).lead_sequence_steps)
      : [];
    for (const step of importLeadSteps.slice(0, 1000)) {
      const productId = step.product_slug ? await idBySlug(step.product_slug) : null;
      const delayDays = int(step.delay_days);
      const subject = str(step.subject, 200).trim();
      const body = str(step.body, 20000).trim();
      if (!productId || delayDays === null || delayDays < 0 || delayDays > 365 || !subject || !body) {
        counts.leadStepsSkipped++;
        continue;
      }
      const active = step.active === 0 || step.active === false ? 0 : 1;
      const existingStep = await c.env.DB.prepare(
        "SELECT id FROM lead_sequence_steps WHERE product_id = ? AND delay_days = ? AND subject = ?",
      ).bind(productId, delayDays, subject).first<{ id: string }>().catch(() => null);
      if (existingStep) {
        await c.env.DB.prepare(
          `UPDATE lead_sequence_steps SET body = ?, active = ?,
             sort_order = ?, updated_at = datetime('now') WHERE id = ?`,
        ).bind(body, active, int(step.sort_order) ?? 0, existingStep.id).run().catch(() => undefined);
      } else {
        await c.env.DB.prepare(
          `INSERT INTO lead_sequence_steps (id, product_id, delay_days, subject, body, active, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).bind(crypto.randomUUID(), productId, delayDays, subject, body, active, int(step.sort_order) ?? 0)
          .run().catch(() => undefined);
      }
      counts.leadStepsUpserted++;
    }
    // v0.14 restore drill fix: exported settings were never imported,
    // so a restore lost theme/store configuration. Import an
    // allowlist of non-secret storefront keys only — never secrets,
    // test/demo mode, cache version, or custom JS (re-enable that
    // deliberately in Theme → Custom code).
    let settingsRestored = 0;
    const importSettings = (data as { settings?: unknown }).settings;
    if (importSettings && typeof importSettings === "object") {
      const ALLOWED = new Set([
        "store_name", "currency", "store_tagline", "footer_text",
        "theme_id", "theme_palette", "theme_primary_color", "theme_accent_color",
        "theme_background_color", "theme_text_color", "theme_font",
        "theme_heading_font", "theme_radius", "theme_button_style",
        "theme_header_style", "theme_card_style", "theme_density",
        "announcement_enabled", "announcement_text", "announcement_link",
        "aggregate_rating_enabled", "social_proof_enabled", "social_proof_threshold",
        "exit_intent_enabled", "exit_intent_coupon", "exit_intent_headline",
        "exit_intent_text", "robots_txt", "custom_css",
        "geo_pricing_enabled", "currency_switcher_enabled", "geo_default_charm",
        "consent_banner_enabled",
      ]);
      for (const [key, raw] of Object.entries(importSettings as Record<string, unknown>)) {
        if (!ALLOWED.has(key) || SECRET_SETTING_KEYS.has(key)) continue;
        const value = str(raw, key === "custom_css" ? 20000 : 2000);
        if (key.endsWith("_color") && value && !/^#[0-9a-fA-F]{6}$/.test(value)) continue;
        await setSetting(c.env, key, value);
        settingsRestored++;
      }
    }
    const summary =
      `settings ${settingsRestored} restored; ` +
      `products ${counts.productsCreated} created, ${counts.productsUpdated} updated, ${counts.productsSkipped} skipped; ` +
      `coupons ${counts.couponsCreated} created, ${counts.couponsUpdated} updated, ${counts.couponsSkipped} skipped; ` +
      `testimonials ${counts.testimonialsCreated} created, ${counts.testimonialsSkipped} skipped; ` +
      `countdowns ${counts.countdownsUpserted} upserted, ${counts.countdownsSkipped} skipped; ` +
      `pages ${counts.pagesUpserted} upserted, ${counts.pagesSkipped} skipped; ` +
      `custom pixels ${counts.customPixelsCreated} created, ${counts.customPixelsSkipped} skipped; ` +
      `geo rules ${counts.geoRulesUpserted} upserted, ${counts.geoRulesSkipped} skipped; ` +
      `exchange rates ${counts.exchangeRatesUpserted} upserted, ${counts.exchangeRatesSkipped} skipped; ` +
      `lead steps ${counts.leadStepsUpserted} upserted, ${counts.leadStepsSkipped} skipped`;
    await audit(c.env, actor(c), "backup_import", summary);
    await bumpCacheVersion(c.env);
    if ((c.req.header("accept") ?? "").includes("application/json")) {
      return c.json({ ok: true, counts });
    }
    return c.redirect(`/admin/data?imported=${encodeURIComponent(summary)}`);
  });

  // ---------- Ops: webhooks, reconciliation, errors ----------

  admin.get("/admin/ops", async (c) => {
    const staleSetting = Number(await getSetting(c.env, "reconciliation_stale_hours"));
    const hoursParam = Number(c.req.query("hours"));
    const staleHours = Number.isFinite(hoursParam) && c.req.query("hours") !== undefined
      ? Math.max(0, hoursParam)
      : Number.isFinite(staleSetting) && staleSetting >= 0
        ? staleSetting
        : 24;
    const webhooks = await c.env.DB.prepare(
      `SELECT id, gateway, event_type, external_id, verified, processed,
              error, replay_count, last_replayed_at, created_at
       FROM webhook_log ORDER BY created_at DESC, rowid DESC LIMIT 50`,
    ).all<Record<string, string | number | null>>();
    const stalePending = await c.env.DB.prepare(
      `SELECT id, order_number, email, total_minor, currency, gateway, created_at
       FROM orders WHERE status = 'pending'
         AND created_at <= datetime('now', ?)
       ORDER BY created_at LIMIT 50`,
    ).bind(`-${staleHours} hours`).all<Record<string, string | number>>();
    const mismatches = await c.env.DB.prepare(
      `SELECT o.order_number, o.email, o.currency, o.total_minor,
              COALESCE(SUM(p.amount_minor), 0) AS paid_minor,
              COUNT(p.id) AS payment_rows
       FROM orders o LEFT JOIN payments p ON p.order_id = o.id AND p.status = 'paid'
       WHERE o.status = 'paid'
       GROUP BY o.id
       HAVING paid_minor != o.total_minor OR payment_rows = 0
       ORDER BY o.created_at DESC LIMIT 50`,
    ).all<Record<string, string | number>>();
    const errors = await c.env.DB.prepare(
      "SELECT message, path, method, status, request_id, created_at FROM error_log ORDER BY created_at DESC, rowid DESC LIMIT 50",
    ).all<{ message: string; path: string; method: string; status: number; request_id: string; created_at: string }>();
    // Needs-attention basics (v0.12.0): flagged orders (payment
    // mismatches etc.), failed/unprocessed verified webhooks, stuck
    // or failed email outbox, cron heartbeat. DLQ depth is not
    // readable from the Worker (no DLQ consumer binding); poison
    // messages are logged to the error log on their final attempt
    // and the queue/DLQ depths live in the Cloudflare dashboard.
    const attentionOrders = await c.env.DB.prepare(
      `SELECT id, order_number, email, status, total_minor, currency, gateway,
              needs_attention_reason, created_at
       FROM orders WHERE needs_attention = 1
       ORDER BY created_at DESC LIMIT 50`,
    ).all<Record<string, string | number>>().catch(() => ({ results: [] as Record<string, string | number>[] }));
    const failedWebhooks = await c.env.DB.prepare(
      `SELECT COUNT(*) AS n FROM webhook_log
       WHERE verified = 1 AND processed = 0`,
    ).first<{ n: number }>().catch(() => null);
    const outbox = await c.env.DB.prepare(
      `SELECT
         (SELECT COUNT(*) FROM email_outbox WHERE status = 'failed') AS failed,
         (SELECT COUNT(*) FROM email_outbox WHERE status = 'queued' AND created_at < datetime('now', '-15 minutes')) AS stuck_queued,
         (SELECT COUNT(*) FROM email_outbox WHERE status = 'sending' AND (claimed_at IS NULL OR claimed_at < datetime('now', '-10 minutes'))) AS stuck_sending,
         (SELECT MIN(created_at) FROM email_outbox WHERE status IN ('queued','sending')) AS oldest`,
    ).first<{ failed: number; stuck_queued: number; stuck_sending: number; oldest: string | null }>()
      .catch(() => null);
    const cronLast = await getSetting(c.env, "cron_last_run_at").catch(() => null);
    const cronStatus = await getSetting(c.env, "cron_last_status").catch(() => null);
    const cronAgeMin = cronLast
      ? Math.max(0, Math.round((Date.now() - Date.parse(`${cronLast.replace(" ", "T")}Z`)) / 60000))
      : null;
    const cronStale = cronAgeMin === null || cronAgeMin > 30;
    const attentionCount =
      attentionOrders.results.length +
      (failedWebhooks?.n ?? 0) +
      (outbox?.failed ?? 0) +
      (outbox?.stuck_queued ?? 0) +
      (outbox?.stuck_sending ?? 0) +
      (cronStale ? 1 : 0);
    const replayed = c.req.query("replayed");
    return c.html(
      adminPage({
        title: "Ops",
        active: "ops",
        body: `${replayed ? `<div class="flash success" role="status">Webhook replay: ${esc(replayed)}</div>` : ""}
        ${adminTabs({ base: "/admin/ops", current: "attention", label: "Ops sections", tabs: [
          { key: "attention", label: "Needs attention", count: attentionCount },
          { key: "reconciliation", label: "Reconciliation" },
          { key: "webhooks", label: "Webhook log", count: webhooks.results.length },
          { key: "errors", label: "Error log", count: errors.results.length },
        ] })}
        <div class="card" data-tab-panel="attention"><h2 style="margin-top:0">Needs attention (${attentionCount})</h2>
          ${attentionCount === 0 ? '<p class="muted">Nothing needs attention: no flagged orders, failed webhooks, stuck email, and the cron heartbeat is fresh.</p>' : ""}
          <ul class="health-list">
            <li><span>Flagged orders (payment mismatches, grant cap, late payments)</span><strong>${attentionOrders.results.length}</strong></li>
            <li><span>Verified webhooks not processed</span><strong>${failedWebhooks?.n ?? 0}</strong></li>
            <li><span>Email outbox failed</span><strong>${outbox?.failed ?? 0}</strong></li>
            <li><span>Email outbox stuck (queued &gt;15m / sending &gt;10m)</span><strong>${(outbox?.stuck_queued ?? 0) + (outbox?.stuck_sending ?? 0)}</strong></li>
            <li><span>Oldest queued email</span><strong>${esc(outbox?.oldest ?? "—")}</strong></li>
            <li><span>Cron heartbeat (every 15m)</span><strong>${cronLast ? `${esc(cronLast)} UTC (${cronAgeMin}m ago, ${esc(cronStatus || "ok")})` : "never recorded"}${cronStale ? ' <span class="badge bad">stale</span>' : ""}</strong></li>
            <li><span>Queue / DLQ depth</span><strong>Cloudflare dashboard</strong></li>
          </ul>
          <p class="muted">Queue and dead-letter depths are not readable from inside the Worker; check Workers → Queues in the Cloudflare dashboard. Poison queue messages are written to the error log below on their final attempt instead of vanishing.</p>
          ${attentionOrders.results.length ? `<table><tr><th scope="col">Order</th><th scope="col">Email</th><th scope="col">Status</th><th scope="col">Reason</th></tr>
            ${attentionOrders.results.map((o) => `<tr><td><a href="/admin/orders/${o.id}">${esc(String(o.order_number))}</a></td><td>${esc(String(o.email))}</td><td>${esc(String(o.status))}</td><td>${esc(String(o.needs_attention_reason || "flagged"))}</td></tr>`).join("")}</table>` : ""}
        </div>
        <div class="card" data-tab-panel="reconciliation"><h2 style="margin-top:0">Order reconciliation</h2>
          <p class="muted">Pending orders older than <strong>${staleHours} hour(s)</strong> (Settings → Security) and paid orders whose payment rows do not add up to the order total. A stale pending order usually means the buyer abandoned payment or a webhook was missed — replay the webhook below or check the gateway dashboard before fulfilling manually.</p>
          <h3>Stale pending orders (${stalePending.results.length})</h3>
          ${stalePending.results.length ? `<table><tr><th scope="col">Order</th><th scope="col">Email</th><th scope="col">Total</th><th scope="col">Gateway</th><th scope="col">Created</th></tr>
            ${stalePending.results.map((o) => `<tr><td><a href="/admin/orders/${o.id}">${esc(String(o.order_number))}</a></td><td>${esc(String(o.email))}</td><td>${fmtMoney(Number(o.total_minor), String(o.currency))}</td><td>${esc(String(o.gateway))}</td><td>${esc(String(o.created_at))}</td></tr>`).join("")}</table>`
            : '<p class="muted">None. </p>'}
          <h3>Payment amount mismatches (${mismatches.results.length})</h3>
          ${mismatches.results.length ? `<table><tr><th scope="col">Order</th><th scope="col">Email</th><th scope="col">Order total</th><th scope="col">Payments recorded</th><th scope="col">Payment rows</th></tr>
            ${mismatches.results.map((o) => `<tr><td>${esc(String(o.order_number))}</td><td>${esc(String(o.email))}</td><td>${fmtMoney(Number(o.total_minor), String(o.currency))}</td><td>${fmtMoney(Number(o.paid_minor), String(o.currency))}</td><td>${o.payment_rows}</td></tr>`).join("")}</table>`
            : '<p class="muted">None — every paid order matches its payment rows.</p>'}
        </div>
        <div class="card" data-tab-panel="webhooks"><h2 style="margin-top:0">Webhook log</h2>
          <p class="muted">Replay re-runs a stored, signature-verified payload through the handler. It is idempotent (orders complete once) and unverified payloads can never be replayed.</p>
          <table><tr><th scope="col">When</th><th scope="col">Gateway</th><th scope="col">Event</th><th scope="col">Verified</th><th scope="col">Processed</th><th scope="col">Error</th><th scope="col">Replays</th><th scope="col"></th></tr>
          ${webhooks.results.map((w) => `<tr data-webhook-id="${w.id}" data-verified="${w.verified}">
            <td>${esc(String(w.created_at))}</td><td>${esc(String(w.gateway))}</td>
            <td>${esc(String(w.event_type || "—"))}</td>
            <td>${w.verified ? "yes" : '<span class="badge bad">no</span>'}</td>
            <td>${w.processed ? "yes" : '<span class="badge warn">no</span>'}</td>
            <td>${esc(String(w.error || "—"))}</td><td>${w.replay_count}</td>
            <td>${w.verified ? `<form method="post" action="/admin/ops/webhooks/${w.id}/replay" style="margin:0"><button class="btn secondary small" type="submit">Replay</button></form>` : '<span class="muted">not replayable</span>'}</td>
          </tr>`).join("") || '<tr><td colspan="8" class="muted">No webhooks received yet.</td></tr>'}
          </table>
        </div>
        <div class="card" data-tab-panel="errors"><h2 style="margin-top:0">Error log</h2>
          <p class="muted">Unhandled server errors, captured automatically (kept 90 days).</p>
          <table><tr><th scope="col">When</th><th scope="col">Method</th><th scope="col">Path</th><th scope="col">Status</th><th scope="col">Request ID</th><th scope="col">Message</th></tr>
          ${errors.results.map((e) => `<tr><td>${esc(e.created_at)}</td><td>${esc(e.method)}</td><td>${esc(e.path)}</td><td>${e.status}</td><td>${esc((e.request_id || "—").slice(0, 8))}</td><td>${esc(e.message)}</td></tr>`).join("") || '<tr><td colspan="6" class="muted">No errors logged. </td></tr>'}
          </table>
        </div>`,
      }),
    );
  });

  admin.post("/admin/ops/webhooks/:id/replay", async (c) => {
    const row = await c.env.DB.prepare(
      "SELECT id, gateway, verified, payload_json FROM webhook_log WHERE id = ?",
    ).bind(c.req.param("id")).first<{
      id: string; gateway: string; verified: number; payload_json: string;
    }>();
    if (!row) return c.redirect("/admin/ops?replayed=not+found");
    if (row.verified !== 1) {
      await audit(c.env, actor(c), "webhook_replay_rejected", `${row.gateway} unverified`);
      if ((c.req.header("accept") ?? "").includes("application/json")) {
        return c.json({ ok: false, error: "Unverified webhooks cannot be replayed." }, 400);
      }
      return c.redirect("/admin/ops?replayed=rejected+(unverified)");
    }
    const origin = new URL(c.req.url).origin;
    let outcome;
    try {
      outcome = await processWebhookPayload(c.env, row.gateway, row.payload_json, origin);
    } catch (err) {
      outcome = {
        eventType: "", externalId: "", processed: false,
        error: String(err).slice(0, 300),
      };
    }
    await c.env.DB.prepare(
      `UPDATE webhook_log SET processed = ?, error = ?,
         replay_count = replay_count + 1, last_replayed_at = datetime('now')
       WHERE id = ?`,
    ).bind(outcome.processed ? 1 : 0, outcome.error, row.id).run();
    await audit(
      c.env, actor(c), "webhook_replayed",
      `${row.gateway} ${outcome.eventType} processed=${outcome.processed}`,
    );
    if ((c.req.header("accept") ?? "").includes("application/json")) {
      return c.json({ ok: true, processed: outcome.processed, error: outcome.error });
    }
    return c.redirect(
      `/admin/ops?replayed=${encodeURIComponent(outcome.processed ? "processed" : `failed: ${outcome.error}`)}`,
    );
  });
}
