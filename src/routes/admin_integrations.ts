// Milestone E admin: Integrations page (GA4, Search Console/Bing,
// Meta, GTM, preset pixels, custom code, custom pixels, health
// panel). Registered from admin.ts after the auth + CSRF guard.
// Every save is audit-logged (key names only, never secret values)
// and bumps the edge-cache version so storefront pages refresh.

import { Hono } from "hono";
import {
  AppEnv,
  SECRET_SETTING_KEYS,
  esc,
  getSettings,
  maskSecret,
  setSetting,
} from "../lib/core";
import { adminPage, adminTabs } from "../lib/html";
import { audit } from "../lib/security";
import { bumpCacheVersion } from "../lib/customize";
import {
  INTEGRATION_EVENTS,
  INTEGRATION_SETTING_KEYS,
  getIntegrations,
  integrationHealth,
  validateIntegrationIds,
} from "../lib/integrations";

type Admin = Hono<AppEnv>;

function actor(c: { get: (k: "admin") => { email: string } | undefined }): string {
  return c.get("admin")?.email ?? "admin";
}

const CHECKBOX_KEYS = new Set([
  "meta_advanced_matching",
  "custom_code_enabled",
  "cf_image_resizing_enabled",
]);

export function registerAdminIntegrations(admin: Admin): void {
  admin.get("/admin/integrations", async (c) => {
    const s = await getSettings(c.env, INTEGRATION_SETTING_KEYS);
    const cfg = await getIntegrations(c.env);
    const health = await integrationHealth(c.env, cfg);
    const saved = c.req.query("saved");
    const origin = new URL(c.req.url).origin;
    const textField = (key: string, label: string, placeholder = "") => `
      <label for="${key}">${label}</label>
      <input id="${key}" name="${key}" value="${esc(s[key] ?? "")}" placeholder="${esc(placeholder)}">`;
    const secretField = (key: string, label: string) => `
      <label for="${key}">${label}</label>
      <input id="${key}" name="${key}" type="password" autocomplete="off"
        placeholder="${s[key] ? `Saved: ${esc(maskSecret(s[key]))} — leave blank to keep` : "Not set"}">`;
    const checkField = (key: string, label: string) => `
      <div style="margin:14px 0"><input type="hidden" name="_checkbox_${key}" value="1">
      <input type="checkbox" id="${key}" name="${key}" value="1" ${s[key] === "1" ? "checked" : ""} style="width:auto">
      <label for="${key}" style="display:inline;font-weight:500;margin:0">${label}</label></div>`;
    const statusBadge = (configured: boolean) =>
      configured
        ? '<span class="badge">configured</span>'
        : '<span class="badge grey">not configured</span>';

    return c.html(
      adminPage({
        title: "Integrations",
        active: "integrations",
        body: `${saved ? '<div class="flash success" role="status">Integrations saved. Storefront pages were refreshed.</div>' : ""}
      ${adminTabs({ base: "/admin/integrations", current: "overview", label: "Integration sections", tabs: [
        { key: "overview", label: "Overview" },
        { key: "analytics", label: "Analytics & search" },
        { key: "marketing", label: "Marketing pixels" },
        { key: "code", label: "Custom code" },
      ] })}
      <p class="muted">Nothing tracks anyone until you paste an ID; with the consent banner on, tools run only after the visitor accepts.</p>
      <div class="card" data-tab-panel="overview"><h2 style="margin-top:0">Integration health</h2>
        <table><tr><th scope="col">Destination</th><th scope="col">Status</th><th scope="col">Last server purchase event</th></tr>
        ${health.map((h) => `<tr><td>${esc(h.label)}</td><td>${statusBadge(h.configured)}</td><td>${h.serverEvents ? (h.lastStatus ? `${esc(h.lastStatus)} · ${esc(h.lastAt)} UTC${h.lastDetail ? ` · ${esc(h.lastDetail)}` : ""}` : "none sent yet") : '<span class="muted">browser events only</span>'}</td></tr>`).join("")}
        </table>
      </div>

      <form method="post" action="/admin/integrations">
      <div class="card" data-tab-panel="analytics"><h2 style="margin-top:0">Google Analytics 4</h2>
        ${textField("ga4_measurement_id", "Measurement ID", "G-XXXXXXXXXX")}
        ${secretField("ga4_api_secret", "Measurement Protocol API secret (optional, for server-side purchase events)")}
        <p class="muted">Browser events: page_view, view_item, begin_checkout, add_payment_info, purchase (with items, value, currency). Consent Mode v2: defaults denied, updated to granted when the visitor accepts the banner. With an API secret, purchases are also sent server-side (joined to the browser user via the GA client ID captured at checkout when the buyer consented). Create the secret in GA4 → Admin → Data streams → Measurement Protocol API secrets.</p>
      </div>

      <div class="card" style="margin-top:18px" data-tab-panel="analytics"><h2 style="margin-top:0">Search engines</h2>
        ${textField("google_site_verification", "Google Search Console verification token (HTML tag method — paste only the content value)")}
        ${textField("bing_site_verification", "Bing Webmaster Tools verification token (msvalidate.01 content value)")}
        <p class="muted">After saving, verify ownership in Search Console / Bing, then submit your sitemap: <code>${esc(origin)}/sitemap.xml</code> (Search Console → Sitemaps → enter <code>sitemap.xml</code>; Bing → Sitemaps → Submit sitemap). robots.txt is editable in <a href="/admin/theme">Admin → Theme</a> and points at the sitemap automatically. Current: <a href="/robots.txt" target="_blank" rel="noopener">/robots.txt</a> · <a href="/sitemap.xml" target="_blank" rel="noopener">/sitemap.xml</a>.</p>
      </div>

      <div class="card" data-tab-panel="marketing"><h2 style="margin-top:0">Meta (Facebook) Pixel + Conversions API</h2>
        ${textField("meta_pixel_id", "Pixel ID", "123456789012345")}
        ${secretField("meta_capi_token", "Conversions API access token")}
        ${textField("meta_test_event_code", "Test event code (optional, from Events Manager → Test Events; sent with server events while testing)", "TEST12345")}
        ${checkField("meta_advanced_matching", "Advanced matching — send the buyer's SHA-256-hashed email with browser events (only after consent; improves match quality)")}
        <p class="muted">Browser events PageView, ViewContent, InitiateCheckout, AddPaymentInfo, Purchase; server Purchase via CAPI deduplicated by order ID. Same fields as Settings → Meta tracking.</p>
      </div>

      <div class="card" style="margin-top:18px" data-tab-panel="analytics"><h2 style="margin-top:0">Google Tag Manager</h2>
        ${textField("gtm_container_id", "Container ID", "GTM-XXXXXXX")}
        <p class="muted">Loads with Consent Mode defaults denied; the standard events are pushed to the dataLayer (event + ecommerce items/value/currency). Tags inside your container must respect the consent signals — if you only need GA4, use the native GA4 field above instead of duplicating it in GTM. The noscript iframe is only emitted when the consent banner is disabled.</p>
      </div>

      <div class="card" style="margin-top:18px" data-tab-panel="marketing"><h2 style="margin-top:0">Preset pixels</h2>
        <div class="grid cols2">
          <div>${textField("tiktok_pixel_id", "TikTok Pixel ID")}</div>
          <div>${textField("pinterest_tag_id", "Pinterest Tag ID")}</div>
          <div>${textField("snapchat_pixel_id", "Snapchat Pixel ID")}</div>
          <div>${textField("x_pixel_id", "X (Twitter) Pixel ID")}</div>
        </div>
        <p class="muted">Standard events are mapped automatically (view content, initiate checkout, add payment info, purchase/complete payment, with value/currency/items) and load only after consent. For X, define a Purchase conversion event in Ads Manager so the tracked event is attributed.</p>
      </div>

      <div class="card" data-tab-panel="code"><h2 style="margin-top:0">Image delivery</h2>
        ${checkField("cf_image_resizing_enabled", "Use Cloudflare Image Resizing (/cdn-cgi/image/) for responsive images instead of stored R2 variants")}
        <p class="muted">Requires Image Resizing enabled on your Cloudflare zone (paid add-on on some plans). If resizing is not actually available, the storefront falls back to the plain image URL automatically. Stored 400/800/1200w variants are generated in your browser at upload either way, so most stores can leave this off.</p>
      </div>

      <div class="card danger-zone" style="margin-top:18px" data-tab-panel="code"><h2 style="margin-top:0">Custom code — advanced</h2>
        <p><strong>Warning:</strong> custom code runs in your buyers' browsers with full access to the page. Only paste code you wrote or fully trust — a malicious snippet can steal checkouts. Enabling custom code relaxes the Content-Security-Policy for scripts/images/connections to <code>https:</code> (never <code>*</code>) while it is enabled, because arbitrary third-party code cannot be allow-listed in advance. Every change is audit-logged, and it never runs in the admin.</p>
        ${checkField("custom_code_enabled", "Enable custom code on the storefront")}
        <div style="margin:14px 0"><input type="checkbox" id="custom_code_ack" name="custom_code_ack" value="1" style="width:auto">
        <label for="custom_code_ack" style="display:inline;font-weight:500;margin:0">I understand the warning above and this code is mine / fully trusted</label></div>
        <label for="custom_code_consent_category">Consent category</label>
        <select id="custom_code_consent_category" name="custom_code_consent_category">
          <option value="analytics" ${cfg.customCodeCategory === "analytics" ? "selected" : ""}>Analytics — run after consent accept (recommended)</option>
          <option value="marketing" ${cfg.customCodeCategory === "marketing" ? "selected" : ""}>Marketing — run after consent accept</option>
          <option value="necessary" ${cfg.customCodeCategory === "necessary" ? "selected" : ""}>Necessary — always run (only for code that must run pre-consent)</option>
        </select>
        <label for="custom_code_head">Head code (inside &lt;head&gt;)</label>
        <textarea id="custom_code_head" name="custom_code_head" rows="5">${esc(cfg.customCodeHead)}</textarea>
        <label for="custom_code_body_start">Body-start code (right after &lt;body&gt;)</label>
        <textarea id="custom_code_body_start" name="custom_code_body_start" rows="5">${esc(cfg.customCodeBodyStart)}</textarea>
        <label for="custom_code_footer">Footer code (before &lt;/body&gt;)</label>
        <textarea id="custom_code_footer" name="custom_code_footer" rows="5">${esc(cfg.customCodeFooter)}</textarea>
      </div>

      <div class="sticky-save-bar" data-tab-panel="overview analytics marketing code"><p class="muted">One save for every tab.</p><button class="btn" type="submit">Save integrations</button></div>
      </form>

      <div class="card" style="margin-top:18px" data-tab-panel="marketing"><h2 style="margin-top:0">Custom pixels</h2>
        <p class="muted">Fire an image URL or a script snippet on chosen storefront events, gated by consent category. Image URLs may contain <code>{{event}}</code>; event/value/currency are appended as <code>ss_event</code>/<code>ss_value</code>/<code>ss_currency</code> query parameters. Script snippets run with <code>window.__shelfstackCustomEvent</code> set to <code>{name, data}</code> and carry the same warning as custom code (enabling one relaxes CSP to <code>https:</code> while enabled).</p>
        ${cfg.customPixels.length ? `<table><tr><th scope="col">Name</th><th scope="col">Kind</th><th scope="col">Events</th><th scope="col">Consent</th><th scope="col">Enabled</th><th scope="col"></th></tr>
        ${cfg.customPixels.map((px) => `<tr><td><strong>${esc(px.name)}</strong></td><td>${esc(px.kind)}</td><td>${esc(px.events)}</td><td>${esc(px.consent_category)}</td><td>${px.enabled ? "yes" : "no"}</td>
          <td><form method="post" action="/admin/integrations/pixels/${px.id}/toggle" style="display:inline"><button class="btn secondary small" type="submit">${px.enabled ? "Disable" : "Enable"}</button></form>
          <form method="post" action="/admin/integrations/pixels/${px.id}/delete" data-confirm="Delete this custom pixel?" style="display:inline"><button class="btn danger small" type="submit">Delete</button></form></td></tr>`).join("")}
        </table>` : '<p class="muted">No custom pixels yet.</p>'}
        <form method="post" action="/admin/integrations/pixels">
          <div class="grid cols2">
            <div><label for="px-name">Name</label><input id="px-name" name="name" required placeholder="Partner affiliate pixel"></div>
            <div><label for="px-kind">Kind</label><select id="px-kind" name="kind">
              <option value="image">Image URL</option>
              <option value="script">Script snippet</option>
            </select></div>
            <div><label for="px-category">Consent category</label><select id="px-category" name="consent_category">
              <option value="marketing">Marketing — after consent accept</option>
              <option value="analytics">Analytics — after consent accept</option>
              <option value="necessary">Necessary — always</option>
            </select></div>
          </div>
          <fieldset><legend>Fire on events</legend>
          ${INTEGRATION_EVENTS.map((ev) => `<div style="margin:6px 0"><input type="checkbox" id="px-ev-${ev}" name="events" value="${ev}" ${ev === "purchase" ? "checked" : ""} style="width:auto"> <label for="px-ev-${ev}" style="display:inline;font-weight:500;margin:0">${ev}</label></div>`).join("")}
          </fieldset>
          <label for="px-image-url">Image URL (https, for image pixels)</label>
          <input id="px-image-url" name="image_url" placeholder="https://partner.example.com/pixel.gif?event={{event}}">
          <label for="px-snippet">Script snippet (for script pixels; JavaScript only, no &lt;script&gt; tags)</label>
          <textarea id="px-snippet" name="snippet" rows="4" placeholder="partnerTrack(window.__shelfstackCustomEvent);"></textarea>
          <p style="margin-top:16px"><button class="btn" type="submit">Add custom pixel</button></p>
        </form>
      </div>`,
      }),
    );
  });

  admin.post("/admin/integrations", async (c) => {
    const form = await c.req.formData();
    const before = await getIntegrations(c.env);
    const values: Record<string, string> = {};
    for (const key of INTEGRATION_SETTING_KEYS) {
      if (CHECKBOX_KEYS.has(key)) {
        if (form.has(`_checkbox_${key}`) || form.has(key)) {
          values[key] = form.get(key) === "1" ? "1" : "0";
        }
        continue;
      }
      if (!form.has(key)) continue;
      const value = String(form.get(key) ?? "");
      // Code fields keep their exact content; IDs are trimmed.
      values[key] = key.startsWith("custom_code_") && key !== "custom_code_consent_category"
        ? value.slice(0, 50000)
        : value.trim().slice(0, 500);
    }
    const idError = validateIntegrationIds(values);
    if (idError) {
      return c.html(
        adminPage({
          title: "Integrations",
          active: "integrations",
          body: `<div class="card"><h2 style="margin-top:0">Integrations not saved</h2><p role="alert">${esc(idError)}</p><p><a class="btn" href="/admin/integrations">Back to integrations</a></p></div>`,
        }),
        400,
      );
    }
    const category = values.custom_code_consent_category;
    if (category && !["necessary", "analytics", "marketing"].includes(category)) {
      values.custom_code_consent_category = "analytics";
    }
    // Custom code gate: enabling or changing code needs the ack.
    const codeEnabled = values.custom_code_enabled === "1";
    const codeChanged =
      (values.custom_code_head ?? before.customCodeHead) !== before.customCodeHead ||
      (values.custom_code_body_start ?? before.customCodeBodyStart) !== before.customCodeBodyStart ||
      (values.custom_code_footer ?? before.customCodeFooter) !== before.customCodeFooter ||
      codeEnabled !== before.customCodeEnabled;
    const hasCode = Boolean(
      (values.custom_code_head ?? before.customCodeHead).trim() ||
      (values.custom_code_body_start ?? before.customCodeBodyStart).trim() ||
      (values.custom_code_footer ?? before.customCodeFooter).trim(),
    );
    if (codeEnabled && hasCode && codeChanged && form.get("custom_code_ack") !== "1") {
      return c.html(
        adminPage({
          title: "Integrations",
          active: "integrations",
          body: `<div class="card"><h2 style="margin-top:0">Custom code not saved</h2><p role="alert">Tick “I understand the warning…” to enable or change custom code. Nothing was saved.</p><p><a class="btn" href="/admin/integrations">Back to integrations</a></p></div>`,
        }),
        400,
      );
    }
    const changedKeys: string[] = [];
    for (const [key, value] of Object.entries(values)) {
      if (SECRET_SETTING_KEYS.has(key) && value === "") continue; // keep existing
      await setSetting(c.env, key, value);
      changedKeys.push(key);
    }
    await audit(c.env, actor(c), "integrations_saved", changedKeys.join(","));
    if (codeChanged) {
      await audit(
        c.env, actor(c), "custom_code_changed",
        `enabled=${codeEnabled ? 1 : 0}; category=${values.custom_code_consent_category ?? before.customCodeCategory}`,
      );
    }
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/integrations?saved=1");
  });

  admin.post("/admin/integrations/pixels", async (c) => {
    const form = await c.req.formData();
    const name = String(form.get("name") ?? "").trim().slice(0, 120);
    const kind = String(form.get("kind") ?? "image") === "script" ? "script" : "image";
    const categoryRaw = String(form.get("consent_category") ?? "marketing");
    const category = ["necessary", "analytics", "marketing"].includes(categoryRaw)
      ? categoryRaw
      : "marketing";
    const events = form
      .getAll("events")
      .map((v) => String(v))
      .filter((v) => (INTEGRATION_EVENTS as readonly string[]).includes(v));
    const imageUrl = String(form.get("image_url") ?? "").trim().slice(0, 1000);
    const snippet = String(form.get("snippet") ?? "").slice(0, 20000);
    const fail = (message: string) =>
      c.html(
        adminPage({
          title: "Integrations",
          active: "integrations",
          body: `<div class="card"><h2 style="margin-top:0">Custom pixel not added</h2><p role="alert">${esc(message)}</p><p><a class="btn" href="/admin/integrations">Back to integrations</a></p></div>`,
        }),
        400,
      );
    if (!name) return fail("Give the pixel a name.");
    if (!events.length) return fail("Choose at least one event for the pixel to fire on.");
    if (kind === "image") {
      let ok = false;
      try {
        ok = new URL(imageUrl.replaceAll("{{event}}", "page_view")).protocol === "https:";
      } catch {
        ok = false;
      }
      if (!ok) return fail("Image pixels need a valid https:// image URL.");
    }
    if (kind === "script" && !snippet.trim()) {
      return fail("Script pixels need a JavaScript snippet.");
    }
    const id = crypto.randomUUID();
    await c.env.DB.prepare(
      `INSERT INTO custom_pixels (id, name, kind, snippet, image_url, events, consent_category, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
    )
      .bind(id, name, kind, kind === "script" ? snippet : "", kind === "image" ? imageUrl : "", events.join(","), category)
      .run();
    await audit(c.env, actor(c), "custom_pixel_created", `${name} (${kind}, ${category}, ${events.join("+")})`);
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/integrations?saved=1");
  });

  admin.post("/admin/integrations/pixels/:id/toggle", async (c) => {
    const id = c.req.param("id");
    await c.env.DB.prepare(
      "UPDATE custom_pixels SET enabled = 1 - enabled, updated_at = datetime('now') WHERE id = ?",
    )
      .bind(id)
      .run();
    await audit(c.env, actor(c), "custom_pixel_toggled", id);
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/integrations?saved=1");
  });

  admin.post("/admin/integrations/pixels/:id/delete", async (c) => {
    const id = c.req.param("id");
    await c.env.DB.prepare("DELETE FROM custom_pixels WHERE id = ?").bind(id).run();
    await audit(c.env, actor(c), "custom_pixel_deleted", id);
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/integrations?saved=1");
  });
}
