// Increment F admin: Geo/PPP pricing rules + exchange rates
// (Admin -> Pricing) and license key pools (Admin -> Licenses).
// Registered from admin.ts after the auth + CSRF guard. Every change
// is audit-logged; pricing changes bump the storefront cache version.

import { Hono } from "hono";
import {
  AppEnv,
  decryptSecret,
  esc,
  fmtMoney,
  getSettings,
  parseMoneyToMinor,
  setSetting,
} from "../lib/core";
import { adminPage } from "../lib/html";
import { audit } from "../lib/security";
import { bumpCacheVersion } from "../lib/customize";
import {
  CHARM_OPTIONS,
  COUNTRY_GROUPS,
  GEO_SETTING_KEYS,
  GeoRule,
  exchangeRate,
  validCurrency,
} from "../lib/geo";
import {
  LicenseProduct,
  fillPendingAssignments,
  generateLicenseKey,
  generatePoolKeys,
  insertLicenseKey,
} from "../lib/licenses";
import { enqueueEmail } from "../lib/email";

type Admin = Hono<AppEnv>;

function actor(c: { get: (k: "admin") => { email: string } | undefined }): string {
  return c.get("admin")?.email ?? "admin";
}

function badge(text: string, cls = ""): string {
  return `<span class="badge ${cls}">${esc(text)}</span>`;
}

const CURRENCIES = [
  "USD", "INR", "EUR", "GBP", "AUD", "CAD", "SGD", "AED", "JPY", "CHF",
  "NZD", "ZAR", "BRL", "MXN", "PLN", "SEK", "NOK", "DKK", "HKD", "KRW",
];

function currencyOptions(selected: string): string {
  const list = CURRENCIES.includes(selected)
    ? CURRENCIES
    : [selected, ...CURRENCIES];
  return list
    .map((cur) => `<option value="${cur}" ${cur === selected ? "selected" : ""}>${cur}</option>`)
    .join("");
}

export function registerAdminPricingLicenses(admin: Admin): void {
  // ---------- Geo / PPP pricing ----------
  admin.get("/admin/pricing", async (c) => {
    const [rules, rates, products, settings] = await Promise.all([
      c.env.DB.prepare(
        `SELECT r.*, p.title AS product_title FROM geo_pricing_rules r
         LEFT JOIN products p ON p.id = r.product_id
         ORDER BY (r.product_id IS NULL), r.country_group, r.currency`,
      ).all<GeoRule & { product_title: string | null }>()
        .catch(() => ({ results: [] as Array<GeoRule & { product_title: string | null }> })),
      c.env.DB.prepare(
        "SELECT * FROM exchange_rates ORDER BY from_currency, to_currency",
      ).all<{ from_currency: string; to_currency: string; rate: number; updated_at: string }>()
        .catch(() => ({ results: [] as Array<{ from_currency: string; to_currency: string; rate: number; updated_at: string }> })),
      c.env.DB.prepare(
        "SELECT id, title, currency, price_minor FROM products WHERE status != 'archived' ORDER BY title",
      ).all<{ id: string; title: string; currency: string; price_minor: number }>(),
      getSettings(c.env, GEO_SETTING_KEYS),
    ]);
    const editId = c.req.query("edit") ?? "";
    const editing = rules.results.find((r) => r.id === editId) ?? null;
    const error = c.req.query("error") ?? "";
    const saved = c.req.query("saved") ?? "";
    const ruleForm = `
      <div class="card"><h2 style="margin-top:0">${editing ? "Edit pricing rule" : "New pricing rule"}</h2>
      <form method="post" action="${editing ? `/admin/pricing/rules/${editing.id}` : "/admin/pricing/rules"}">
        <div class="grid cols2">
          <div><label for="rule-product">Applies to</label><select id="rule-product" name="product_id">
            <option value="">Store-wide (all products)</option>
            ${products.results.map((p) => `<option value="${p.id}" ${editing?.product_id === p.id ? "selected" : ""}>${esc(p.title)} (base ${fmtMoney(p.price_minor, p.currency)})</option>`).join("")}
          </select></div>
          <div><label for="rule-group">Country group</label><select id="rule-group" name="country_group">
            ${COUNTRY_GROUPS.map((g) => `<option value="${g.id}" ${editing?.country_group === g.id ? "selected" : ""}>${esc(g.label)}</option>`).join("")}
          </select></div>
          <div><label for="rule-currency">Charge currency</label><select id="rule-currency" name="currency">${currencyOptions(editing?.currency ?? "INR")}</select></div>
          <div><label for="rule-mode">Rule type</label><select id="rule-mode" name="mode">
            <option value="explicit" ${editing?.mode !== "percent" ? "selected" : ""}>Explicit regional price</option>
            <option value="percent" ${editing?.mode === "percent" ? "selected" : ""}>Percent discount off base price</option>
          </select></div>
          <div><label for="rule-price">Explicit price (in charge currency)</label>
          <input id="rule-price" name="price" value="${editing?.price_minor ? (editing.price_minor / 100).toFixed(2) : ""}" placeholder="499.00"></div>
          <div><label for="rule-percent">Percent off (1–95)</label>
          <input id="rule-percent" name="percent_off" type="number" min="1" max="95" step="0.5" value="${editing?.percent_off ?? ""}" placeholder="60"></div>
          <div><label for="rule-charm">Charm rounding</label><select id="rule-charm" name="charm_rounding">
            ${CHARM_OPTIONS.map((o) => `<option value="${o.id}" ${editing?.charm_rounding === o.id ? "selected" : ""}>${esc(o.label)}</option>`).join("")}
          </select></div>
          <div style="align-self:end"><input type="checkbox" id="rule-active" name="active" value="1" ${!editing || editing.active ? "checked" : ""} style="width:auto">
          <label for="rule-active" style="display:inline;font-weight:500;margin:0">Rule active</label></div>
        </div>
        <p style="margin-top:18px"><button class="btn" type="submit">${editing ? "Save rule" : "Create rule"}</button>
        ${editing ? '<a class="btn secondary" href="/admin/pricing">Cancel edit</a>' : ""}</p>
      </form></div>`;
    return c.html(
      adminPage({
        title: "Geo pricing",
        active: "pricing",
        body: `${error ? `<p class="badge bad" role="alert">${esc(error)}</p>` : ""}
        ${saved ? `<p class="badge">${esc(saved)}</p>` : ""}
        <p class="muted">Regional (PPP) pricing resolved <strong>server-side</strong> from the buyer's country (Cloudflare geo). Product rules beat store-wide rules; Rest of world means a known country outside IN/US/EU only; unknown country always pays the base price. Explicit prices scale with countdown/variant sales; percent rules discount the effective price (converted via your exchange rates when the rule currency differs from the product base). The manual currency switcher changes charge currency only — it never grants another region's discount. Razorpay/PhonePe settle INR only; Stripe/PayPal/TEST are multi-currency. Bump and funnel offer prices follow the same resolution in the order currency, and are hidden when they cannot be priced in it.</p>
        <div class="card" style="margin-bottom:18px"><h2 style="margin-top:0">Settings</h2>
          <form method="post" action="/admin/pricing/settings">
            <div style="margin:10px 0"><input type="checkbox" id="geo-enabled" name="geo_pricing_enabled" value="1" ${settings.geo_pricing_enabled !== "0" ? "checked" : ""} style="width:auto">
            <label for="geo-enabled" style="display:inline;font-weight:500;margin:0">Geo/PPP pricing enabled</label></div>
            <div style="margin:10px 0"><input type="checkbox" id="geo-switcher" name="currency_switcher_enabled" value="1" ${settings.currency_switcher_enabled !== "0" ? "checked" : ""} style="width:auto">
            <label for="geo-switcher" style="display:inline;font-weight:500;margin:0">Manual currency switcher on product + checkout pages</label></div>
            <label for="geo-charm">Charm rounding for exchange-rate conversions (no rule)</label>
            <select id="geo-charm" name="geo_default_charm" style="max-width:360px">
              ${CHARM_OPTIONS.map((o) => `<option value="${o.id}" ${settings.geo_default_charm === o.id ? "selected" : ""}>${esc(o.label)}</option>`).join("")}
            </select>
            <p style="margin-top:16px"><button class="btn" type="submit">Save settings</button></p>
          </form>
        </div>
        ${ruleForm}
        <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Pricing rules</h2>
        <table><tr><th scope="col">Scope</th><th scope="col">Group</th><th scope="col">Price</th><th scope="col">Charm</th><th scope="col">Active</th><th scope="col"></th></tr>
        ${rules.results.map((r) => `<tr>
          <td>${r.product_id ? esc(r.product_title ?? r.product_id) : "<strong>Store-wide</strong>"}</td>
          <td>${esc(r.country_group)}</td>
          <td>${r.mode === "explicit" && r.price_minor !== null ? fmtMoney(r.price_minor, r.currency) : `${r.percent_off}% off (${esc(r.currency)})`}</td>
          <td>${esc(r.charm_rounding)}</td>
          <td>${r.active ? badge("active") : badge("off", "grey")}</td>
          <td><a href="/admin/pricing?edit=${r.id}">Edit</a>
            <form method="post" action="/admin/pricing/rules/${r.id}/toggle" style="display:inline;margin-left:8px"><button class="btn secondary small" type="submit">${r.active ? "Disable" : "Enable"}</button></form>
            <form method="post" action="/admin/pricing/rules/${r.id}/delete" style="display:inline;margin-left:8px" data-confirm="Delete this pricing rule? Buyers in that group fall back to the next rule or base price."><button class="btn danger small" type="submit">Delete</button></form>
          </td></tr>`).join("") || '<tr><td colspan="6" class="muted">No rules yet. Every buyer pays the product base price until you add one.</td></tr>'}
        </table></div>
        <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Exchange rates</h2>
        <p class="muted">Used when a buyer switches currency (or a percent rule is priced in another currency) and no explicit regional price exists. The converted price is the charged price. Rates are yours to maintain — there is no live FX feed, so review them when markets move. Reverse pairs are derived automatically.</p>
        <form method="post" action="/admin/pricing/rates">
          <div class="grid cols2">
            <div><label for="rate-from">From</label><select id="rate-from" name="from_currency">${currencyOptions("USD")}</select></div>
            <div><label for="rate-to">To</label><select id="rate-to" name="to_currency">${currencyOptions("INR")}</select></div>
            <div><label for="rate-value">Rate (units of To per 1 From, e.g. USD→INR 83.5)</label>
            <input id="rate-value" name="rate" required placeholder="83.5"></div>
          </div>
          <p style="margin-top:16px"><button class="btn" type="submit">Save rate</button></p>
        </form>
        <table><tr><th scope="col">Pair</th><th scope="col">Rate</th><th scope="col">Updated</th><th scope="col"></th></tr>
        ${rates.results.map((r) => `<tr><td><strong>${esc(r.from_currency)} → ${esc(r.to_currency)}</strong></td><td>${r.rate}</td><td>${esc(r.updated_at)}</td>
          <td><form method="post" action="/admin/pricing/rates/delete" style="margin:0"><input type="hidden" name="from_currency" value="${esc(r.from_currency)}"><input type="hidden" name="to_currency" value="${esc(r.to_currency)}"><button class="btn danger small" type="submit">Delete</button></form></td></tr>`).join("") || '<tr><td colspan="4" class="muted">No exchange rates yet.</td></tr>'}
        </table></div>`,
      }),
    );
  });

  admin.post("/admin/pricing/settings", async (c) => {
    const form = await c.req.formData();
    await setSetting(c.env, "geo_pricing_enabled", form.get("geo_pricing_enabled") === "1" ? "1" : "0");
    await setSetting(c.env, "currency_switcher_enabled", form.get("currency_switcher_enabled") === "1" ? "1" : "0");
    const charm = String(form.get("geo_default_charm") ?? "none");
    await setSetting(
      c.env,
      "geo_default_charm",
      CHARM_OPTIONS.some((o) => o.id === charm) ? charm : "none",
    );
    await audit(c.env, actor(c), "geo_settings_saved", charm);
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/pricing?saved=Settings+saved");
  });

  async function ruleFromForm(c: { req: { formData: () => Promise<FormData> } }) {
    const form = await c.req.formData();
    const productId = String(form.get("product_id") ?? "") || null;
    const group = String(form.get("country_group") ?? "");
    const currency = String(form.get("currency") ?? "").trim().toUpperCase();
    const mode = String(form.get("mode") ?? "explicit");
    const priceRaw = String(form.get("price") ?? "").trim();
    const percentRaw = String(form.get("percent_off") ?? "").trim();
    const charm = String(form.get("charm_rounding") ?? "none");
    const active = form.get("active") === "1" ? 1 : 0;
    if (!COUNTRY_GROUPS.some((g) => g.id === group)) return { error: "Pick a country group." };
    if (!validCurrency(currency)) return { error: "Pick a charge currency." };
    if (!CHARM_OPTIONS.some((o) => o.id === charm)) return { error: "Pick a charm rounding option." };
    if (mode === "explicit") {
      const price = priceRaw ? parseMoneyToMinor(priceRaw) : null;
      if (price === null || price <= 0) return { error: "Explicit rules need a price greater than zero." };
      return { productId, group, currency, mode, priceMinor: price, percentOff: null, charm, active };
    }
    if (mode === "percent") {
      const percent = Number(percentRaw);
      if (!Number.isFinite(percent) || percent < 1 || percent > 95) {
        return { error: "Percent discount must be between 1 and 95." };
      }
      return { productId, group, currency, mode, priceMinor: null, percentOff: percent, charm, active };
    }
    return { error: "Pick a rule type." };
  }

  async function percentRateError(
    c: { env: AppEnv["Bindings"] },
    f: { productId: string | null; currency: string; mode: string },
  ): Promise<string | null> {
    if (f.mode !== "percent" || !f.productId) return null;
    const product = await c.env.DB.prepare(
      "SELECT currency FROM products WHERE id = ?",
    )
      .bind(f.productId)
      .first<{ currency: string }>();
    if (!product || product.currency === f.currency) return null;
    const rate = await exchangeRate(c.env, product.currency, f.currency);
    return rate === null
      ? `This percent rule is priced in ${f.currency} but the product base is ${product.currency} and no exchange rate exists yet. Add a ${product.currency} -> ${f.currency} rate below first, or the rule cannot price anything.`
      : null;
  }

  admin.post("/admin/pricing/rules", async (c) => {
    const f = await ruleFromForm(c);
    if ("error" in f) return c.redirect(`/admin/pricing?error=${encodeURIComponent(f.error!)}`);
    const rateError = await percentRateError(c, f);
    if (rateError) return c.redirect(`/admin/pricing?error=${encodeURIComponent(rateError)}`);
    try {
      await c.env.DB.prepare(
        `INSERT INTO geo_pricing_rules
           (id, product_id, country_group, currency, mode, price_minor, percent_off, charm_rounding, active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(crypto.randomUUID(), f.productId, f.group, f.currency, f.mode, f.priceMinor, f.percentOff, f.charm, f.active)
        .run();
    } catch {
      return c.redirect(`/admin/pricing?error=${encodeURIComponent("A rule already exists for that scope, group and currency. Edit it instead.")}`);
    }
    await audit(c.env, actor(c), "geo_rule_created", `${f.group} ${f.currency} ${f.mode} ${f.productId ?? "store-wide"}`);
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/pricing?saved=Rule+created");
  });

  admin.post("/admin/pricing/rules/:id", async (c) => {
    const f = await ruleFromForm(c);
    if ("error" in f) return c.redirect(`/admin/pricing?error=${encodeURIComponent(f.error!)}`);
    const rateError = await percentRateError(c, f);
    if (rateError) return c.redirect(`/admin/pricing?error=${encodeURIComponent(rateError)}`);
    try {
      await c.env.DB.prepare(
        `UPDATE geo_pricing_rules SET product_id = ?, country_group = ?, currency = ?,
           mode = ?, price_minor = ?, percent_off = ?, charm_rounding = ?, active = ?,
           updated_at = datetime('now') WHERE id = ?`,
      )
        .bind(f.productId, f.group, f.currency, f.mode, f.priceMinor, f.percentOff, f.charm, f.active, c.req.param("id"))
        .run();
    } catch {
      return c.redirect(`/admin/pricing?error=${encodeURIComponent("Another rule already exists for that scope, group and currency.")}`);
    }
    await audit(c.env, actor(c), "geo_rule_updated", `${f.group} ${f.currency} ${f.mode}`);
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/pricing?saved=Rule+saved");
  });

  admin.post("/admin/pricing/rules/:id/toggle", async (c) => {
    await c.env.DB.prepare(
      "UPDATE geo_pricing_rules SET active = CASE WHEN active = 1 THEN 0 ELSE 1 END, updated_at = datetime('now') WHERE id = ?",
    )
      .bind(c.req.param("id"))
      .run();
    await audit(c.env, actor(c), "geo_rule_toggled", c.req.param("id"));
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/pricing");
  });

  admin.post("/admin/pricing/rules/:id/delete", async (c) => {
    await c.env.DB.prepare("DELETE FROM geo_pricing_rules WHERE id = ?")
      .bind(c.req.param("id"))
      .run();
    await audit(c.env, actor(c), "geo_rule_deleted", c.req.param("id"));
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/pricing?saved=Rule+deleted");
  });

  admin.post("/admin/pricing/rates", async (c) => {
    const form = await c.req.formData();
    const from = String(form.get("from_currency") ?? "").trim().toUpperCase();
    const to = String(form.get("to_currency") ?? "").trim().toUpperCase();
    const rate = Number(String(form.get("rate") ?? "").trim());
    if (!validCurrency(from) || !validCurrency(to) || from === to) {
      return c.redirect(`/admin/pricing?error=${encodeURIComponent("Pick two different currencies for the rate.")}`);
    }
    if (!Number.isFinite(rate) || rate <= 0) {
      return c.redirect(`/admin/pricing?error=${encodeURIComponent("Rate must be a number greater than zero.")}`);
    }
    await c.env.DB.prepare(
      `INSERT INTO exchange_rates (from_currency, to_currency, rate, updated_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(from_currency, to_currency)
       DO UPDATE SET rate = excluded.rate, updated_at = datetime('now')`,
    )
      .bind(from, to, rate)
      .run();
    await audit(c.env, actor(c), "exchange_rate_saved", `${from}->${to} ${rate}`);
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/pricing?saved=Rate+saved");
  });

  admin.post("/admin/pricing/rates/delete", async (c) => {
    const form = await c.req.formData();
    const from = String(form.get("from_currency") ?? "");
    const to = String(form.get("to_currency") ?? "");
    await c.env.DB.prepare(
      "DELETE FROM exchange_rates WHERE from_currency = ? AND to_currency = ?",
    )
      .bind(from, to)
      .run();
    await audit(c.env, actor(c), "exchange_rate_deleted", `${from}->${to}`);
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/pricing?saved=Rate+deleted");
  });

  // ---------- License keys ----------
  admin.get("/admin/licenses", async (c) => {
    const q = (c.req.query("q") ?? "").trim();
    const statusFilter = (c.req.query("status") ?? "").trim();
    const [products, poolCounts, pending, keys] = await Promise.all([
      c.env.DB.prepare(
        `SELECT * FROM products WHERE license_enabled = 1 ORDER BY title`,
      ).all<LicenseProduct>().catch(() => ({ results: [] as LicenseProduct[] })),
      c.env.DB.prepare(
        `SELECT product_id, status, COUNT(*) AS n FROM license_keys
         GROUP BY product_id, status`,
      ).all<{ product_id: string; status: string; n: number }>()
        .catch(() => ({ results: [] as Array<{ product_id: string; status: string; n: number }> })),
      c.env.DB.prepare(
        `SELECT COUNT(*) AS n FROM license_assignments
         WHERE license_key_id IS NULL AND revoked_at IS NULL`,
      ).first<{ n: number }>().catch(() => ({ n: 0 })),
      c.env.DB.prepare(
        `SELECT k.id, k.product_id, p.title AS product_title, k.key_last4,
                k.status, k.source, k.expires_at, k.created_at,
                a.email AS buyer_email, o.order_number, o.id AS order_id,
                (SELECT COUNT(*) FROM license_activations act
                 WHERE act.license_key_id = k.id AND act.deactivated_at IS NULL) AS seats_used
         FROM license_keys k
         JOIN products p ON p.id = k.product_id
         LEFT JOIN license_assignments a
           ON a.license_key_id = k.id AND a.revoked_at IS NULL
         LEFT JOIN orders o ON o.id = a.order_id
         WHERE (? = '' OR k.key_last4 LIKE ? OR a.email LIKE ?
                OR o.order_number LIKE ? OR p.title LIKE ?)
           AND (? = '' OR k.status = ?)
         ORDER BY k.created_at DESC, k.rowid DESC LIMIT 200`,
      )
        .bind(q, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, statusFilter, statusFilter)
        .all<{
          id: string; product_id: string; product_title: string;
          key_last4: string; status: string; source: string;
          expires_at: string | null; created_at: string;
          buyer_email: string | null; order_number: string | null;
          order_id: string | null; seats_used: number;
        }>()
        .catch(() => ({ results: [] as never[] })),
    ]);
    const error = c.req.query("error") ?? "";
    const saved = c.req.query("saved") ?? "";
    const countFor = (productId: string, status: string) =>
      poolCounts.results.find((r) => r.product_id === productId && r.status === status)?.n ?? 0;
    const productOptions = products.results
      .map((p) => `<option value="${p.id}">${esc(p.title)} (${countFor(p.id, "available")} in pool)</option>`)
      .join("");
    return c.html(
      adminPage({
        title: "License keys",
        active: "licenses",
        body: `${error ? `<p class="badge bad" role="alert">${esc(error)}</p>` : ""}
        ${saved ? `<p class="badge">${esc(saved)}</p>` : ""}
        <p class="muted">Enable license delivery per product on its edit page (seats, expiry, prefix, auto-generate). Keys are assigned automatically on paid orders — one per unit — and delivered in the email + thank-you page. Full keys are stored encrypted and shown here as last-4 only; revealing one is audit-logged. Buyers activate via <code>POST /api/licenses/activate</code> (validate/deactivate alongside). A full refund revokes the order's keys; a partial refund leaves them live.</p>
        ${(pending?.n ?? 0) > 0 ? `<p class="badge warn" role="alert">${pending!.n} paid order slot(s) are waiting for a key (pool empty, auto-generate off). Generate or import keys below and they fill automatically.</p>` : ""}
        ${products.results.length ? `
        <div class="grid cols2">
          <div class="card"><h2 style="margin-top:0">Generate pool keys</h2>
            <form method="post" action="/admin/licenses/generate">
              <label for="gen-product">Product</label><select id="gen-product" name="product_id">${productOptions}</select>
              <label for="gen-count">How many (1–500)</label><input id="gen-count" name="count" type="number" min="1" max="500" value="10" required>
              <label for="gen-expiry">Pool expiry date (optional, YYYY-MM-DD)</label><input id="gen-expiry" name="expires_at" placeholder="2027-12-31">
              <p style="margin-top:16px"><button class="btn" type="submit">Generate keys</button></p>
              <p class="muted">Generated keys are shown once on the next screen so you can copy them into your own records.</p>
            </form>
          </div>
          <div class="card"><h2 style="margin-top:0">Import keys</h2>
            <form method="post" action="/admin/licenses/import">
              <label for="imp-product">Product</label><select id="imp-product" name="product_id">${productOptions}</select>
              <label for="imp-keys">Keys (one per line; duplicates skipped)</label>
              <textarea id="imp-keys" name="keys" rows="6" required placeholder="XXXXX-XXXXX-XXXXX-XXXXX"></textarea>
              <label for="imp-expiry">Pool expiry date (optional, YYYY-MM-DD)</label><input id="imp-expiry" name="expires_at" placeholder="2027-12-31">
              <p style="margin-top:16px"><button class="btn" type="submit">Import keys</button></p>
            </form>
          </div>
        </div>
        <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Pools</h2>
          <table><tr><th scope="col">Product</th><th scope="col">Seats</th><th scope="col">Available</th><th scope="col">Assigned</th><th scope="col">Revoked</th><th scope="col">Auto-generate</th></tr>
          ${products.results.map((p) => `<tr><td><strong>${esc(p.title)}</strong></td><td>${p.license_seats === 0 ? "unlimited" : p.license_seats}</td><td>${countFor(p.id, "available")}</td><td>${countFor(p.id, "assigned")}</td><td>${countFor(p.id, "revoked")}</td><td>${p.license_auto_generate ? "on" : "off"}</td></tr>`).join("")}
          </table></div>` : `<div class="card"><p>No product has license delivery enabled yet. Open a product's edit page and turn on <strong>License keys</strong>.</p></div>`}
        <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Keys</h2>
          <form method="get" action="/admin/licenses" style="display:flex;gap:10px;flex-wrap:wrap;align-items:end">
            <div><label for="lic-q">Search (last 4, buyer email, order number, product)</label>
            <input id="lic-q" name="q" value="${esc(q)}"></div>
            <div><label for="lic-status">Status</label><select id="lic-status" name="status">
              <option value="" ${statusFilter === "" ? "selected" : ""}>All</option>
              ${["available", "assigned", "revoked"].map((st) => `<option value="${st}" ${statusFilter === st ? "selected" : ""}>${st}</option>`).join("")}
            </select></div>
            <button class="btn secondary" type="submit">Search</button>
          </form>
          <table style="margin-top:14px"><tr><th scope="col">Key</th><th scope="col">Product</th><th scope="col">Status</th><th scope="col">Buyer / order</th><th scope="col">Devices</th><th scope="col">Expires</th><th scope="col">Actions</th></tr>
          ${keys.results.map((k) => `<tr>
            <td><code>••••${esc(k.key_last4)}</code><br><span class="muted">${esc(k.source)}</span></td>
            <td>${esc(k.product_title)}</td>
            <td>${badge(k.status, k.status === "revoked" ? "bad" : k.status === "available" ? "grey" : "")}</td>
            <td>${k.buyer_email ? `${esc(k.buyer_email)}<br><a href="/admin/orders/${k.order_id}">${esc(k.order_number ?? "")}</a>` : '<span class="muted">in pool</span>'}</td>
            <td>${k.seats_used}</td>
            <td>${k.expires_at ? esc(k.expires_at.slice(0, 10)) : "never"}</td>
            <td>
              <form method="post" action="/admin/licenses/${k.id}/reveal" style="display:inline"><button class="btn secondary small" type="submit">Reveal</button></form>
              ${k.status !== "revoked" ? `<form method="post" action="/admin/licenses/${k.id}/revoke" style="display:inline;margin-left:6px" data-confirm="Revoke this key? Activations stop working immediately."><button class="btn danger small" type="submit">Revoke</button></form>` : ""}
              ${k.status === "assigned" ? `<form method="post" action="/admin/licenses/${k.id}/reissue" style="display:inline;margin-left:6px" data-confirm="Reissue? The old key is revoked and a new key is assigned and emailed to the buyer."><button class="btn secondary small" type="submit">Reissue</button></form>` : ""}
              ${k.seats_used > 0 ? `<form method="post" action="/admin/licenses/${k.id}/deactivate-all" style="display:inline;margin-left:6px" data-confirm="Deactivate all devices for this key?"><button class="btn secondary small" type="submit">Free seats</button></form>` : ""}
              <form method="post" action="/admin/licenses/${k.id}/extend" style="display:flex;gap:6px;margin-top:6px">
                <input name="expires_at" placeholder="YYYY-MM-DD" aria-label="New expiry date" style="width:130px">
                <button class="btn secondary small" type="submit">Set expiry</button>
              </form>
            </td></tr>`).join("") || '<tr><td colspan="7" class="muted">No keys match.</td></tr>'}
          </table></div>`,
      }),
    );
  });

  async function licensedProduct(c: { env: AppEnv["Bindings"] }, productId: string) {
    return c.env.DB.prepare("SELECT * FROM products WHERE id = ?")
      .bind(productId)
      .first<LicenseProduct>();
  }

  function parseExpiry(raw: string): string | null | "invalid" {
    const value = raw.trim();
    if (!value) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return "invalid";
    return `${value} 23:59:59`;
  }

  admin.post("/admin/licenses/generate", async (c) => {
    const form = await c.req.formData();
    const product = await licensedProduct(c, String(form.get("product_id") ?? ""));
    if (!product || product.license_enabled !== 1) {
      return c.redirect(`/admin/licenses?error=${encodeURIComponent("Pick a license-enabled product.")}`);
    }
    const count = Math.floor(Number(form.get("count") ?? 0));
    if (!Number.isFinite(count) || count < 1 || count > 500) {
      return c.redirect(`/admin/licenses?error=${encodeURIComponent("Generate between 1 and 500 keys at a time.")}`);
    }
    const expiresAt = parseExpiry(String(form.get("expires_at") ?? ""));
    if (expiresAt === "invalid") {
      return c.redirect(`/admin/licenses?error=${encodeURIComponent("Expiry must be YYYY-MM-DD.")}`);
    }
    const keys = await generatePoolKeys(c.env, product, count, expiresAt);
    const filled = await fillPendingAssignments(c.env, product.id);
    await audit(c.env, actor(c), "license_keys_generated", `${product.title} x${keys.length}${filled ? `, filled ${filled} pending` : ""}`);
    return c.html(
      adminPage({
        title: "Generated license keys",
        active: "licenses",
        body: `<div class="card">
          <p><strong>${keys.length} key(s)</strong> added to the ${esc(product.title)} pool${filled ? `; ${filled} pending order slot(s) filled` : ""}. Copy them now if you keep your own records — lists only ever show the last 4 characters (full keys stay encrypted and are revealed one at a time, audit-logged).</p>
          <textarea rows="${Math.min(20, keys.length + 1)}" readonly aria-label="Generated license keys">${esc(keys.join("\n"))}</textarea>
          <p style="margin-top:16px"><a class="btn" href="/admin/licenses">Back to license keys</a></p>
        </div>`,
      }),
    );
  });

  admin.post("/admin/licenses/import", async (c) => {
    const form = await c.req.formData();
    const product = await licensedProduct(c, String(form.get("product_id") ?? ""));
    if (!product || product.license_enabled !== 1) {
      return c.redirect(`/admin/licenses?error=${encodeURIComponent("Pick a license-enabled product.")}`);
    }
    const expiresAt = parseExpiry(String(form.get("expires_at") ?? ""));
    if (expiresAt === "invalid") {
      return c.redirect(`/admin/licenses?error=${encodeURIComponent("Expiry must be YYYY-MM-DD.")}`);
    }
    const lines = String(form.get("keys") ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 1000);
    let imported = 0;
    let duplicates = 0;
    for (const line of lines) {
      const id = await insertLicenseKey(c.env, product.id, line, "imported", expiresAt);
      if (id) imported++;
      else duplicates++;
    }
    const filled = await fillPendingAssignments(c.env, product.id);
    await audit(c.env, actor(c), "license_keys_imported", `${product.title} +${imported} (${duplicates} duplicates)${filled ? `, filled ${filled} pending` : ""}`);
    return c.redirect(
      `/admin/licenses?saved=${encodeURIComponent(`Imported ${imported} key(s), ${duplicates} duplicate(s) skipped${filled ? `, ${filled} pending slot(s) filled` : ""}.`)}`,
    );
  });

  admin.post("/admin/licenses/:id/reveal", async (c) => {
    const row = await c.env.DB.prepare(
      `SELECT k.key_enc, k.key_last4, k.status, p.title AS product_title
       FROM license_keys k JOIN products p ON p.id = k.product_id WHERE k.id = ?`,
    )
      .bind(c.req.param("id"))
      .first<{ key_enc: string; key_last4: string; status: string; product_title: string }>();
    if (!row) return c.redirect("/admin/licenses");
    const full = await decryptSecret(c.env.MASTER_ENCRYPTION_KEY, row.key_enc).catch(() => "");
    await audit(c.env, actor(c), "license_key_revealed", `${row.product_title} ••••${row.key_last4}`);
    return c.html(
      adminPage({
        title: "License key",
        active: "licenses",
        body: `<div class="card">
          <p>${esc(row.product_title)} · status ${esc(row.status)}</p>
          <p><code style="font-size:18px;font-weight:700;word-break:break-all" data-license-key>${esc(full)}</code></p>
          <p class="muted">This reveal was recorded in the audit log.</p>
          <p><a class="btn" href="/admin/licenses">Back to license keys</a></p>
        </div>`,
      }),
    );
  });

  admin.post("/admin/licenses/:id/revoke", async (c) => {
    const id = c.req.param("id");
    const now = new Date().toISOString().replace("T", " ").slice(0, 19);
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE license_keys SET status = 'revoked', revoked_at = ?,
           revoke_reason = 'revoked by admin', updated_at = datetime('now') WHERE id = ?`,
      ).bind(now, id),
      c.env.DB.prepare(
        "UPDATE license_assignments SET revoked_at = ? WHERE license_key_id = ? AND revoked_at IS NULL",
      ).bind(now, id),
      c.env.DB.prepare(
        "UPDATE license_activations SET deactivated_at = ? WHERE license_key_id = ? AND deactivated_at IS NULL",
      ).bind(now, id),
    ]);
    await audit(c.env, actor(c), "license_key_revoked", id);
    return c.redirect("/admin/licenses?saved=Key+revoked");
  });

  admin.post("/admin/licenses/:id/reissue", async (c) => {
    const id = c.req.param("id");
    const assignment = await c.env.DB.prepare(
      `SELECT a.id AS assignment_id, a.order_id, a.order_item_id, a.product_id,
              a.unit_index, a.email, o.order_number
       FROM license_assignments a JOIN orders o ON o.id = a.order_id
       WHERE a.license_key_id = ? AND a.revoked_at IS NULL`,
    )
      .bind(id)
      .first<{
        assignment_id: string; order_id: string; order_item_id: string;
        product_id: string; unit_index: number; email: string;
        order_number: string;
      }>();
    if (!assignment) {
      return c.redirect(`/admin/licenses?error=${encodeURIComponent("That key is not assigned to an order, so there is nothing to reissue.")}`);
    }
    const product = await licensedProduct(c, assignment.product_id);
    if (!product) return c.redirect("/admin/licenses");
    const now = new Date().toISOString().replace("T", " ").slice(0, 19);
    // Revoke old key + assignment, then mint a fresh key into the slot.
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE license_keys SET status = 'revoked', revoked_at = ?,
           revoke_reason = 'reissued by admin', updated_at = datetime('now') WHERE id = ?`,
      ).bind(now, id),
      c.env.DB.prepare(
        "UPDATE license_assignments SET revoked_at = ? WHERE id = ?",
      ).bind(now, assignment.assignment_id),
      c.env.DB.prepare(
        "UPDATE license_activations SET deactivated_at = ? WHERE license_key_id = ? AND deactivated_at IS NULL",
      ).bind(now, id),
    ]);
    const newKey = generateLicenseKey(product.license_prefix);
    const expiryDays = product.license_expiry_days;
    const expiresAt = expiryDays && expiryDays > 0
      ? new Date(Date.now() + expiryDays * 86400_000).toISOString().replace("T", " ").slice(0, 19)
      : null;
    const newKeyId = await insertLicenseKey(c.env, product.id, newKey, "reissued", expiresAt);
    if (!newKeyId) {
      return c.redirect(`/admin/licenses?error=${encodeURIComponent("Reissue failed while minting the new key. The old key stays revoked; generate a pool key and assign manually.")}`);
    }
    await c.env.DB.batch([
      c.env.DB.prepare(
        "UPDATE license_keys SET status = 'assigned', updated_at = datetime('now') WHERE id = ?",
      ).bind(newKeyId),
      c.env.DB.prepare(
        `INSERT INTO license_assignments
           (id, license_key_id, order_id, order_item_id, product_id, unit_index, email, assigned_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        crypto.randomUUID(), newKeyId, assignment.order_id,
        assignment.order_item_id, assignment.product_id,
        assignment.unit_index, assignment.email, now,
      ),
    ]);
    const settings = await getSettings(c.env, ["store_name"]);
    await enqueueEmail(c.env, {
      idempotencyKey: `license-reissue:${newKeyId}`,
      to: assignment.email,
      subject: `Your new license key — ${settings.store_name || "My Store"}`,
      textBody: `Hi,\n\nYour license key for ${product.title} (order ${assignment.order_number}) has been reissued. Your old key no longer works.\n\nNew license key: ${newKey}${expiresAt ? `\nExpires: ${expiresAt.slice(0, 10)}` : ""}\n\n— ${settings.store_name || "My Store"}`,
      kind: "transactional",
      orderId: assignment.order_id,
    }).catch(() => undefined);
    await audit(c.env, actor(c), "license_key_reissued", `${product.title} order ${assignment.order_number}`);
    return c.html(
      adminPage({
        title: "License key reissued",
        active: "licenses",
        body: `<div class="card">
          <p>The old key is revoked. New key for <strong>${esc(product.title)}</strong> (order ${esc(assignment.order_number)}), emailed to ${esc(assignment.email)}:</p>
          <p><code style="font-size:18px;font-weight:700;word-break:break-all" data-license-key>${esc(newKey)}</code></p>
          <p><a class="btn" href="/admin/licenses">Back to license keys</a></p>
        </div>`,
      }),
    );
  });

  admin.post("/admin/licenses/:id/deactivate-all", async (c) => {
    const id = c.req.param("id");
    const result = await c.env.DB.prepare(
      `UPDATE license_activations SET deactivated_at = datetime('now')
       WHERE license_key_id = ? AND deactivated_at IS NULL`,
    )
      .bind(id)
      .run();
    await audit(c.env, actor(c), "license_seats_freed", `${id} x${result.meta.changes ?? 0}`);
    return c.redirect("/admin/licenses?saved=Seats+freed");
  });

  admin.post("/admin/licenses/:id/extend", async (c) => {
    const form = await c.req.formData();
    const raw = String(form.get("expires_at") ?? "").trim();
    if (raw && !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      return c.redirect(`/admin/licenses?error=${encodeURIComponent("Expiry must be YYYY-MM-DD (blank = never expires).")}`);
    }
    await c.env.DB.prepare(
      "UPDATE license_keys SET expires_at = ?, updated_at = datetime('now') WHERE id = ?",
    )
      .bind(raw ? `${raw} 23:59:59` : null, c.req.param("id"))
      .run();
    await audit(c.env, actor(c), "license_expiry_set", `${c.req.param("id")} ${raw || "never"}`);
    return c.redirect("/admin/licenses?saved=Expiry+updated");
  });
}
