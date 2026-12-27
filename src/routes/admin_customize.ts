// Milestone D admin: Theme editor, Testimonials manager, Countdown
// timers. Registered from admin.ts after the auth + CSRF guard, so
// every route here inherits both. Custom CSS/JS saves, testimonial
// and countdown changes are audit-logged and bump the edge-cache
// version so storefront pages refresh immediately.

import { Hono } from "hono";
import {
  AppEnv,
  esc,
  fmtMoney,
  parseMoneyToMinor,
  setSetting,
} from "../lib/core";
import { adminPage } from "../lib/html";
import { audit } from "../lib/security";
import {
  COUNTDOWN_SCRIPT,
  CountdownRow,
  FONT_STACKS,
  SOCIAL_PROOF_COMPLIANCE_NOTE,
  TestimonialRow,
  bumpCacheVersion,
  countdownHtml,
  getTheme,
  parseCsv,
  sanitizeCustomCss,
  starsHtml,
  testimonialImportKey,
  themeContrastWarnings,
  validHexColor,
} from "../lib/customize";

type Admin = Hono<AppEnv>;

function actor(c: { get: (k: "admin") => { email: string } | undefined }): string {
  return c.get("admin")?.email ?? "admin";
}

const check = (name: string, label: string, on: boolean) => `
  <div style="margin:12px 0"><input type="checkbox" id="${name}" name="${name}" value="1" ${on ? "checked" : ""} style="width:auto">
  <label for="${name}" style="display:inline;font-weight:500;margin:0">${label}</label></div>`;

export function registerAdminCustomize(admin: Admin): void {
  // ---------- Theme ----------

  admin.get("/admin/theme", async (c) => {
    const t = await getTheme(c.env);
    const warnings = themeContrastWarnings(t);
    const saved = c.req.query("saved");
    const colorField = (name: string, label: string, value: string) => `
      <div><label for="${name}">${label}</label>
      <input id="${name}" name="${name}" type="color" value="${esc(value)}" style="height:48px;padding:4px">
      <div class="muted">${esc(value)}</div></div>`;
    return c.html(
      adminPage({
        title: "Theme & conversion",
        active: "theme",
        body: `${saved ? '<p class="badge">Theme saved. Storefront pages were refreshed.</p>' : ""}
        ${warnings.length ? `<div class="card" style="background:#fffbeb;border-color:#f59e0b;margin-bottom:18px"><strong>Contrast warning</strong><ul style="margin:8px 0 0;line-height:1.7">${warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul><p class="muted">You can keep these colours, but readable text sells better and is an accessibility requirement in many places.</p></div>` : ""}
        <form method="post" action="/admin/theme" enctype="multipart/form-data">
        <div class="card"><h2 style="margin-top:0">Brand</h2>
          <label for="logo">Logo (upload; replaces the store-name text in the header)</label>
          <input id="logo" type="file" name="logo" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" data-ss-image-optimize>
          ${t.logoKey ? `<p class="muted">Current logo: ${esc(t.logoKey)}</p>${check("remove_logo", "Remove current logo", false)}` : ""}
          <div class="grid cols4">
            ${colorField("theme_primary_color", "Primary (buttons)", t.primary)}
            ${colorField("theme_accent_color", "Accent (links)", t.accent)}
            ${colorField("theme_background_color", "Background", t.background)}
            ${colorField("theme_text_color", "Text", t.text)}
          </div>
          <label for="theme_font">Font (system stacks — no external font requests)</label>
          <select id="theme_font" name="theme_font">
            ${Object.entries(FONT_STACKS).map(([key, f]) => `<option value="${key}" ${t.font === key ? "selected" : ""}>${esc(f.label)}</option>`).join("")}
          </select>
          <label for="store_tagline">Store tagline (home page + search description)</label>
          <input id="store_tagline" name="store_tagline" value="${esc(t.tagline)}" placeholder="Practical cookbooks for real kitchens">
          <label for="footer_text">Footer text (blank = default line)</label>
          <textarea id="footer_text" name="footer_text" rows="2">${esc(t.footerText)}</textarea>
        </div>
        <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Announcement bar</h2>
          ${check("announcement_enabled", "Show announcement bar", t.announcementEnabled)}
          <label for="announcement_text">Text</label>
          <input id="announcement_text" name="announcement_text" value="${esc(t.announcementText)}" placeholder="Launch week: 20% off everything">
          <label for="announcement_link">Link (optional; /path or https://…)</label>
          <input id="announcement_link" name="announcement_link" value="${esc(t.announcementLink)}" placeholder="/p/my-book">
        </div>
        <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Reviews &amp; social proof</h2>
          <p class="muted">${esc(SOCIAL_PROOF_COMPLIANCE_NOTE)}</p>
          ${check("aggregate_rating_enabled", "Include aggregate rating in product structured data (JSON-LD) — only ever from real visible reviews in Admin → Testimonials", t.aggregateRatingEnabled)}
          ${check("social_proof_enabled", "Show real order counts (“X orders delivered”) on product pages", t.socialProofEnabled)}
          <label for="social_proof_threshold">Only show order counts at or above (so small numbers never display)</label>
          <input id="social_proof_threshold" name="social_proof_threshold" type="number" min="1" step="1" value="${t.socialProofThreshold}" style="max-width:220px">
        </div>
        <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Exit-intent coupon</h2>
          <p class="muted">Shown once per session on product pages when a visitor looks like leaving (desktop mouse to the top of the window; mobile back-button / fast scroll-up heuristic). The coupon must exist and be active, or the modal never shows.</p>
          ${check("exit_intent_enabled", "Enable exit-intent coupon modal", t.exitIntentEnabled)}
          <label for="exit_intent_coupon">Coupon code (must exist in Admin → Coupons)</label>
          <input id="exit_intent_coupon" name="exit_intent_coupon" value="${esc(t.exitIntentCoupon)}" placeholder="SAVE10">
          <label for="exit_intent_headline">Headline</label>
          <input id="exit_intent_headline" name="exit_intent_headline" value="${esc(t.exitIntentHeadline)}" placeholder="Wait — take 10% off">
          <label for="exit_intent_text">Text</label>
          <textarea id="exit_intent_text" name="exit_intent_text" rows="2">${esc(t.exitIntentText)}</textarea>
        </div>
        <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Search engines</h2>
          <label for="robots_txt">robots.txt (blank = sensible default; the sitemap line is added automatically)</label>
          <textarea id="robots_txt" name="robots_txt" rows="6" placeholder="User-agent: *&#10;Allow: /&#10;Disallow: /admin">${esc(t.robotsTxt)}</textarea>
          <p class="muted">Sitemap: <a href="/sitemap.xml" target="_blank" rel="noopener">/sitemap.xml</a> · Robots: <a href="/robots.txt" target="_blank" rel="noopener">/robots.txt</a>. Per-product meta title/description live on each product's edit page.</p>
        </div>
        <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Custom CSS</h2>
          <p class="muted">Applied to the storefront, checkout and policy pages (never the admin, so you cannot lock yourself out). Dangerous constructs are stripped on save: @import, scriptable url(), expression(), behavior. Saves are audit-logged.</p>
          <label for="custom_css">Custom CSS</label>
          <textarea id="custom_css" name="custom_css" rows="8" placeholder=".price { letter-spacing: .5px }">${esc(t.customCss)}</textarea>
        </div>
        <div class="card" style="margin-top:18px;background:#fef2f2;border-color:#fecaca"><h2 style="margin-top:0">Custom JavaScript — advanced</h2>
          <p><strong>Warning:</strong> custom JavaScript runs in your buyers' browsers with full access to the page. Only paste code you wrote or fully trust — a malicious snippet can steal checkouts. It runs only after the visitor accepts cookie consent (or immediately if you disabled the consent banner), never in the admin, and every change is audit-logged.</p>
          ${check("custom_js_enabled", "Enable custom JavaScript on the storefront", t.customJsEnabled)}
          ${check("custom_js_ack", "I understand the warning above and this code is mine / fully trusted", false)}
          <label for="custom_js">Custom JavaScript</label>
          <textarea id="custom_js" name="custom_js" rows="8">${esc(t.customJs)}</textarea>
        </div>
        <p style="margin-top:22px"><button class="btn" type="submit">Save theme</button></p>
        </form>`,
      }),
    );
  });

  admin.post("/admin/theme", async (c) => {
    const form = await c.req.formData();
    const before = await getTheme(c.env);
    const str = (name: string, max = 2000) =>
      String(form.get(name) ?? "").slice(0, max);
    const jsEnabled = form.get("custom_js_enabled") === "1";
    const customJs = str("custom_js", 50000);
    if (
      jsEnabled &&
      customJs.trim() &&
      (!before.customJsEnabled || before.customJs !== customJs) &&
      form.get("custom_js_ack") !== "1"
    ) {
      return c.html(
        adminPage({
          title: "Theme & conversion",
          active: "theme",
          body: `<div class="card"><h2 style="margin-top:0">Custom JavaScript not saved</h2>
            <p role="alert">Tick “I understand the warning…” to enable or change custom JavaScript. Nothing was saved.</p>
            <p><a class="btn" href="/admin/theme">Back to theme</a></p></div>`,
        }),
        400,
      );
    }
    const exitEnabled = form.get("exit_intent_enabled") === "1";
    const exitCoupon = str("exit_intent_coupon", 64).trim().toUpperCase();
    if (exitEnabled) {
      const coupon = exitCoupon
        ? await c.env.DB.prepare(
            "SELECT id FROM coupons WHERE code = ? AND active = 1",
          )
            .bind(exitCoupon)
            .first<{ id: string }>()
        : null;
      if (!coupon) {
        return c.html(
          adminPage({
            title: "Theme & conversion",
            active: "theme",
            body: `<div class="card"><h2 style="margin-top:0">Exit-intent coupon not saved</h2>
              <p role="alert">The exit-intent modal needs a coupon code that exists and is active in Admin → Coupons. Nothing was saved.</p>
              <p><a class="btn" href="/admin/theme">Back to theme</a></p></div>`,
          }),
          400,
        );
      }
    }
    const { css: cleanCss, removed } = sanitizeCustomCss(str("custom_css", 20000));
    const thresholdRaw = Math.round(Number(form.get("social_proof_threshold")));
    const values: Record<string, string> = {
      theme_primary_color: validHexColor(str("theme_primary_color", 7), before.primary),
      theme_accent_color: validHexColor(str("theme_accent_color", 7), before.accent),
      theme_background_color: validHexColor(str("theme_background_color", 7), before.background),
      theme_text_color: validHexColor(str("theme_text_color", 7), before.text),
      theme_font: FONT_STACKS[str("theme_font", 32)] ? str("theme_font", 32) : "system",
      store_tagline: str("store_tagline", 200).trim(),
      footer_text: str("footer_text", 500).trim(),
      announcement_enabled: form.get("announcement_enabled") === "1" ? "1" : "0",
      announcement_text: str("announcement_text", 200).trim(),
      announcement_link: str("announcement_link", 500).trim(),
      aggregate_rating_enabled: form.get("aggregate_rating_enabled") === "1" ? "1" : "0",
      social_proof_enabled: form.get("social_proof_enabled") === "1" ? "1" : "0",
      social_proof_threshold: String(
        Number.isFinite(thresholdRaw) && thresholdRaw > 0 ? thresholdRaw : 25,
      ),
      exit_intent_enabled: exitEnabled ? "1" : "0",
      exit_intent_coupon: exitCoupon,
      exit_intent_headline: str("exit_intent_headline", 200).trim(),
      exit_intent_text: str("exit_intent_text", 1000).trim(),
      robots_txt: str("robots_txt", 4000).trim(),
      custom_css: cleanCss,
      custom_js: customJs,
      custom_js_enabled: jsEnabled ? "1" : "0",
    };
    for (const [key, value] of Object.entries(values)) {
      await setSetting(c.env, key, value);
    }
    // Logo upload / removal (R2, served via /media/images/…).
    const logo = form.get("logo") as File | string | null;
    if (logo && typeof logo === "object" && logo.size > 0) {
      const key = `images/logo/${crypto.randomUUID()}-${logo.name.replace(/[^A-Za-z0-9._-]/g, "_")}`;
      await c.env.FILES.put(key, await logo.arrayBuffer(), {
        httpMetadata: { contentType: logo.type || "application/octet-stream" },
      });
      await setSetting(c.env, "theme_logo_key", key);
    } else if (form.get("remove_logo") === "1") {
      await setSetting(c.env, "theme_logo_key", "");
    }
    await audit(c.env, actor(c), "theme_saved", Object.keys(values).join(","));
    if (cleanCss !== before.customCss) {
      await audit(
        c.env, actor(c), "custom_css_changed",
        `${cleanCss.length} chars${removed.length ? `; stripped: ${removed.join(", ")}` : ""}`,
      );
    }
    if (customJs !== before.customJs || jsEnabled !== before.customJsEnabled) {
      await audit(
        c.env, actor(c), "custom_js_changed",
        `enabled=${jsEnabled ? 1 : 0}; ${customJs.length} chars`,
      );
    }
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/theme?saved=1");
  });

  // ---------- Testimonials ----------

  async function testimonialForm(
    c: { env: AppEnv["Bindings"] },
    row: TestimonialRow | null,
  ): Promise<string> {
    const products = await c.env.DB.prepare(
      "SELECT id, title FROM products WHERE status != 'archived' ORDER BY title",
    ).all<{ id: string; title: string }>();
    const isNew = !row;
    return `<form method="post" action="${isNew ? "/admin/testimonials" : `/admin/testimonials/${row!.id}`}" enctype="multipart/form-data">
      <div class="grid cols2">
        <div><label for="t-name">Name</label><input id="t-name" name="name" required value="${esc(row?.name ?? "")}"></div>
        <div><label for="t-location">Location (optional)</label><input id="t-location" name="location" value="${esc(row?.location ?? "")}" placeholder="Punjab, India"></div>
        <div><label for="t-stars">Stars (1–5)</label><select id="t-stars" name="stars">
          ${[5, 4, 3, 2, 1].map((n) => `<option value="${n}" ${(row?.stars ?? 5) === n ? "selected" : ""}>${n} star${n === 1 ? "" : "s"}</option>`).join("")}
        </select></div>
        <div><label for="t-date">Review date (optional)</label><input id="t-date" name="review_date" type="date" value="${esc(row?.review_date ?? "")}"></div>
        <div><label for="t-product">Product (blank = store-wide)</label><select id="t-product" name="product_id">
          <option value="">Store-wide (all pages)</option>
          ${products.results.map((p) => `<option value="${p.id}" ${row?.product_id === p.id ? "selected" : ""}>${esc(p.title)}</option>`).join("")}
        </select></div>
        <div><label for="t-sort">Sort order (lower first)</label><input id="t-sort" name="sort_order" type="number" step="1" value="${row?.sort_order ?? 0}"></div>
      </div>
      <label for="t-body">Review text</label>
      <textarea id="t-body" name="body" rows="4" required>${esc(row?.body ?? "")}</textarea>
      <label for="t-photo">Photo / avatar (optional upload)</label>
      <input id="t-photo" type="file" name="photo" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" data-ss-image-optimize>
      ${row?.photo_key ? `<p class="muted">Current photo: ${esc(row.photo_key)}</p>` : ""}
      ${check("verified_buyer", "Verified buyer badge (only when they really bought from you)", row?.verified_buyer === 1)}
      ${check("visible", "Visible on the storefront", row ? row.visible === 1 : true)}
      <p style="margin-top:16px"><button class="btn" type="submit">${isNew ? "Add testimonial" : "Save testimonial"}</button>
      ${isNew ? "" : '<a class="btn secondary" href="/admin/testimonials">Cancel edit</a>'}</p>
    </form>`;
  }

  admin.get("/admin/testimonials", async (c) => {
    const rows = await c.env.DB.prepare(
      `SELECT t.*, p.title AS product_title FROM testimonials t
       LEFT JOIN products p ON p.id = t.product_id
       ORDER BY t.sort_order ASC, t.created_at ASC`,
    ).all<TestimonialRow & { product_title: string | null }>();
    const editId = c.req.query("edit") ?? "";
    const editing = rows.results.find((r) => r.id === editId) ?? null;
    const saved = c.req.query("saved");
    return c.html(
      adminPage({
        title: "Testimonials",
        active: "testimonials",
        body: `${saved ? '<p class="badge">Saved.</p>' : ""}
        <div class="card" style="background:#fffbeb;border-color:#f59e0b"><strong>Before you publish</strong>
        <p style="margin:8px 0 0;line-height:1.65">${esc(SOCIAL_PROOF_COMPLIANCE_NOTE)}</p></div>
        <div class="card" style="margin-top:18px"><h2 style="margin-top:0">${editing ? `Edit testimonial — ${esc(editing.name)}` : "Add testimonial"}</h2>
        ${await testimonialForm(c, editing)}</div>
        <div class="card" style="margin-top:18px"><h2 style="margin-top:0">All testimonials (${rows.results.length})</h2>
        ${rows.results.length ? `<table><tr><th scope="col">Name</th><th scope="col">Stars</th><th scope="col">Product</th><th scope="col">Visible</th><th scope="col">Order</th><th scope="col">Actions</th></tr>
          ${rows.results.map((r) => `<tr>
            <td><strong>${esc(r.name)}</strong>${r.location ? ` <span class="muted">${esc(r.location)}</span>` : ""}${r.verified_buyer ? ' <span class="badge">Verified buyer</span>' : ""}<div class="muted">${esc(r.body.slice(0, 90))}${r.body.length > 90 ? "…" : ""}</div></td>
            <td>${starsHtml(r.stars)}</td>
            <td>${r.product_title ? esc(r.product_title) : '<span class="muted">Store-wide</span>'}</td>
            <td>${r.visible ? "yes" : "hidden"}</td>
            <td>${r.sort_order}</td>
            <td style="white-space:nowrap">
              <a href="/admin/testimonials?edit=${r.id}">Edit</a>
              <form method="post" action="/admin/testimonials/${r.id}/toggle" style="display:inline;margin:0"><button class="btn secondary small" type="submit">${r.visible ? "Hide" : "Show"}</button></form>
              <form method="post" action="/admin/testimonials/${r.id}/move" style="display:inline;margin:0"><input type="hidden" name="direction" value="up"><button class="btn secondary small" type="submit" aria-label="Move up">↑</button></form>
              <form method="post" action="/admin/testimonials/${r.id}/move" style="display:inline;margin:0"><input type="hidden" name="direction" value="down"><button class="btn secondary small" type="submit" aria-label="Move down">↓</button></form>
              <form method="post" action="/admin/testimonials/${r.id}/delete" data-confirm="Delete this testimonial?" style="display:inline;margin:0"><button class="btn danger small" type="submit">Delete</button></form>
            </td></tr>`).join("")}
          </table>` : '<p class="muted">No testimonials yet. Nothing is seeded — add genuine customer reviews above, or import a CSV below.</p>'}
        </div>
        <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Import from CSV</h2>
          <p class="muted">Header row required: <code>name,location,stars,body,date,product_slug,verified,visible,sort_order</code> (only name, stars and body are required per row; product_slug blank = store-wide). Re-importing the same file skips duplicates. Invalid rows are reported, never silently dropped.</p>
          <form method="post" action="/admin/testimonials/import" enctype="multipart/form-data">
            <label for="csv-file">CSV file</label><input id="csv-file" type="file" name="file" accept=".csv,text/csv">
            <label for="csv-text">…or paste CSV</label>
            <textarea id="csv-text" name="csv" rows="6" placeholder="name,location,stars,body,date,product_slug,verified,visible,sort_order"></textarea>
            <p style="margin-top:14px"><button class="btn" type="submit">Import testimonials</button></p>
          </form>
        </div>`,
      }),
    );
  });

  async function testimonialFields(
    c: { env: AppEnv["Bindings"] },
    form: FormData,
  ): Promise<
    | { error: string }
    | {
        name: string; location: string; stars: number; body: string;
        reviewDate: string | null; productId: string | null;
        verified: number; visible: number; sortOrder: number;
      }
  > {
    const name = String(form.get("name") ?? "").trim().slice(0, 120);
    const body = String(form.get("body") ?? "").trim().slice(0, 2000);
    const stars = Math.round(Number(form.get("stars")));
    if (!name || !body) return { error: "Name and review text are required." };
    if (!Number.isFinite(stars) || stars < 1 || stars > 5) {
      return { error: "Stars must be between 1 and 5." };
    }
    const dateRaw = String(form.get("review_date") ?? "").trim();
    if (dateRaw && !/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) {
      return { error: "Review date must be YYYY-MM-DD." };
    }
    const productId = String(form.get("product_id") ?? "") || null;
    if (productId) {
      const product = await c.env.DB.prepare("SELECT id FROM products WHERE id = ?")
        .bind(productId)
        .first<{ id: string }>();
      if (!product) return { error: "That product no longer exists." };
    }
    const sortOrder = Math.round(Number(form.get("sort_order")));
    return {
      name,
      location: String(form.get("location") ?? "").trim().slice(0, 120),
      stars,
      body,
      reviewDate: dateRaw || null,
      productId,
      verified: form.get("verified_buyer") === "1" ? 1 : 0,
      visible: form.get("visible") === "1" ? 1 : 0,
      sortOrder: Number.isFinite(sortOrder) ? sortOrder : 0,
    };
  }

  async function saveTestimonialPhoto(
    env: AppEnv["Bindings"],
    id: string,
    form: FormData,
  ): Promise<void> {
    const photo = form.get("photo") as File | string | null;
    if (photo && typeof photo === "object" && photo.size > 0) {
      const key = `images/testimonials/${id}/${crypto.randomUUID()}-${photo.name.replace(/[^A-Za-z0-9._-]/g, "_")}`;
      await env.FILES.put(key, await photo.arrayBuffer(), {
        httpMetadata: { contentType: photo.type || "application/octet-stream" },
      });
      await env.DB.prepare("UPDATE testimonials SET photo_key = ? WHERE id = ?")
        .bind(key, id)
        .run();
    }
  }

  admin.post("/admin/testimonials", async (c) => {
    const form = await c.req.formData();
    const f = await testimonialFields(c, form);
    if ("error" in f) {
      return c.html(adminPage({ title: "Testimonials", active: "testimonials", body: `<div class="card"><p role="alert">${esc(f.error)}</p><p><a class="btn" href="/admin/testimonials">Back</a></p></div>` }), 400);
    }
    const id = crypto.randomUUID();
    // Stamp the dedupe key on manual rows too (when free), so a later
    // CSV/backup import of the same review skips instead of doubling.
    const importKey = await testimonialImportKey(f.name, f.body, f.productId, f.reviewDate);
    const keyTaken = await c.env.DB.prepare(
      "SELECT id FROM testimonials WHERE import_key = ?",
    ).bind(importKey).first<{ id: string }>();
    await c.env.DB.prepare(
      `INSERT INTO testimonials (id, product_id, name, location, stars, body, review_date, verified_buyer, visible, sort_order, import_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(id, f.productId, f.name, f.location, f.stars, f.body, f.reviewDate, f.verified, f.visible, f.sortOrder, keyTaken ? null : importKey)
      .run();
    await saveTestimonialPhoto(c.env, id, form);
    await audit(c.env, actor(c), "testimonial_created", f.name);
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/testimonials?saved=1");
  });

  admin.post("/admin/testimonials/import", async (c) => {
    const form = await c.req.formData();
    let raw = String(form.get("csv") ?? "").trim();
    const file = form.get("file") as File | string | null;
    if (!raw && file && typeof file === "object" && file.size > 0) {
      raw = await file.text();
    }
    const rows = parseCsv(raw);
    const counts = { created: 0, skippedDuplicate: 0, invalid: 0 };
    const errors: string[] = [];
    if (rows.length < 2) {
      errors.push("CSV needs a header row plus at least one data row.");
      counts.invalid = 1;
    } else {
      const header = rows[0].map((h) => h.trim().toLowerCase());
      const col = (name: string) => header.indexOf(name);
      const idx = {
        name: col("name"), location: col("location"), stars: col("stars"),
        body: col("body"), date: col("date"), slug: col("product_slug"),
        verified: col("verified"), visible: col("visible"), sort: col("sort_order"),
      };
      if (idx.name < 0 || idx.stars < 0 || idx.body < 0) {
        errors.push("Header must include at least name, stars and body columns.");
        counts.invalid = 1;
      } else {
        for (const [i, cells] of rows.slice(1, 1001).entries()) {
          const get = (j: number) => (j >= 0 ? (cells[j] ?? "").trim() : "");
          const name = get(idx.name).slice(0, 120);
          const body = get(idx.body).slice(0, 2000);
          const stars = Math.round(Number(get(idx.stars)));
          const dateRaw = get(idx.date);
          const slug = get(idx.slug);
          let productId: string | null = null;
          let problem = "";
          if (!name || !body) problem = "name and body are required";
          else if (!Number.isFinite(stars) || stars < 1 || stars > 5) problem = "stars must be 1-5";
          else if (dateRaw && !/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) problem = "date must be YYYY-MM-DD";
          else if (slug) {
            const product = await c.env.DB.prepare("SELECT id FROM products WHERE slug = ?")
              .bind(slug)
              .first<{ id: string }>();
            if (!product) problem = `unknown product_slug "${slug}"`;
            else productId = product.id;
          }
          if (problem) {
            counts.invalid++;
            if (errors.length < 10) errors.push(`Row ${i + 2}: ${problem}.`);
            continue;
          }
          const importKey = await testimonialImportKey(name, body, productId, dateRaw || null);
          const existingRow = await c.env.DB.prepare(
            `SELECT id FROM testimonials WHERE import_key = ?
               OR (name = ? AND body = ? AND product_id IS ? AND review_date IS ?)`,
          ).bind(importKey, name, body, productId, dateRaw || null).first<{ id: string }>();
          if (existingRow) {
            counts.skippedDuplicate++;
            continue;
          }
          const truthy = (v: string) => ["1", "true", "yes", "y"].includes(v.toLowerCase());
          const sortOrder = Math.round(Number(get(idx.sort)));
          const res = await c.env.DB.prepare(
            `INSERT OR IGNORE INTO testimonials
               (id, product_id, name, location, stars, body, review_date, verified_buyer, visible, sort_order, import_key)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
            .bind(
              crypto.randomUUID(), productId, name,
              get(idx.location).slice(0, 120), stars, body, dateRaw || null,
              truthy(get(idx.verified)) ? 1 : 0,
              idx.visible < 0 || get(idx.visible) === "" || truthy(get(idx.visible)) ? 1 : 0,
              Number.isFinite(sortOrder) ? sortOrder : 0,
              importKey,
            )
            .run();
          if ((res.meta.changes ?? 0) > 0) counts.created++;
          else counts.skippedDuplicate++;
        }
      }
    }
    const summary = `${counts.created} created, ${counts.skippedDuplicate} duplicates skipped, ${counts.invalid} invalid`;
    await audit(c.env, actor(c), "testimonials_imported", summary);
    if (counts.created > 0) await bumpCacheVersion(c.env);
    return c.html(
      adminPage({
        title: "Testimonials",
        active: "testimonials",
        body: `<div class="card"><h2 style="margin-top:0">CSV import done</h2>
          <p>Testimonials import: <strong>${esc(summary)}</strong>.</p>
          ${errors.length ? `<ul style="line-height:1.7">${errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
          <p><a class="btn" href="/admin/testimonials">Back to testimonials</a></p></div>`,
      }),
    );
  });

  admin.post("/admin/testimonials/:id", async (c) => {
    const id = c.req.param("id");
    const form = await c.req.formData();
    const f = await testimonialFields(c, form);
    if ("error" in f) {
      return c.html(adminPage({ title: "Testimonials", active: "testimonials", body: `<div class="card"><p role="alert">${esc(f.error)}</p><p><a class="btn" href="/admin/testimonials">Back</a></p></div>` }), 400);
    }
    await c.env.DB.prepare(
      `UPDATE testimonials SET product_id = ?, name = ?, location = ?, stars = ?, body = ?,
         review_date = ?, verified_buyer = ?, visible = ?, sort_order = ?, updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(f.productId, f.name, f.location, f.stars, f.body, f.reviewDate, f.verified, f.visible, f.sortOrder, id)
      .run();
    await saveTestimonialPhoto(c.env, id, form);
    await audit(c.env, actor(c), "testimonial_updated", f.name);
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/testimonials?saved=1");
  });

  admin.post("/admin/testimonials/:id/toggle", async (c) => {
    await c.env.DB.prepare(
      "UPDATE testimonials SET visible = CASE WHEN visible = 1 THEN 0 ELSE 1 END, updated_at = datetime('now') WHERE id = ?",
    )
      .bind(c.req.param("id"))
      .run();
    await audit(c.env, actor(c), "testimonial_toggled", c.req.param("id"));
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/testimonials?saved=1");
  });

  admin.post("/admin/testimonials/:id/move", async (c) => {
    const form = await c.req.formData();
    const direction = String(form.get("direction") ?? "up") === "down" ? 1 : -1;
    const rows = await c.env.DB.prepare(
      "SELECT id, sort_order FROM testimonials ORDER BY sort_order ASC, created_at ASC",
    ).all<{ id: string; sort_order: number }>();
    const ids = rows.results.map((r) => r.id);
    const at = ids.indexOf(c.req.param("id"));
    const swapWith = at + direction;
    if (at >= 0 && swapWith >= 0 && swapWith < ids.length) {
      [ids[at], ids[swapWith]] = [ids[swapWith], ids[at]];
      // Renumber so ordering stays total and stable.
      await c.env.DB.batch(
        ids.map((id, i) =>
          c.env.DB.prepare("UPDATE testimonials SET sort_order = ? WHERE id = ?").bind(i * 10, id),
        ),
      );
      await bumpCacheVersion(c.env);
    }
    return c.redirect("/admin/testimonials?saved=1");
  });

  admin.post("/admin/testimonials/:id/delete", async (c) => {
    await c.env.DB.prepare("DELETE FROM testimonials WHERE id = ?")
      .bind(c.req.param("id"))
      .run();
    await audit(c.env, actor(c), "testimonial_deleted", c.req.param("id"));
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/testimonials?saved=1");
  });

  // ---------- Countdowns ----------

  interface CountdownFormRow {
    id: string; product_id: string | null; enabled: number; mode: string;
    ends_at: string | null; duration_minutes: number; reset_policy: string;
    placements: string; headline: string; subtext: string;
    bg_color: string; fg_color: string; expiry_behavior: string;
    expired_message: string; sale_price_minor: number | null;
  }

  function countdownForm(opts: {
    action: string;
    row: CountdownFormRow | null;
    productScope: boolean;
    currency?: string;
  }): string {
    const r = opts.row;
    const placements = new Set((r?.placements ?? "pdp").split(","));
    const placeCheck = (value: string, label: string) => `
      <div style="margin:8px 0"><input type="checkbox" id="${opts.action}-${value}" name="placements" value="${value}" ${placements.has(value) ? "checked" : ""} style="width:auto">
      <label for="${opts.action}-${value}" style="display:inline;font-weight:500;margin:0">${label}</label></div>`;
    const endsLocal = r?.ends_at ? r.ends_at.replace(" ", "T").slice(0, 16) : "";
    return `<form method="post" action="${opts.action}">
      ${check("enabled", "Enable this countdown", r?.enabled === 1)}
      <div class="grid cols2">
        <div><label>Mode</label><select name="mode">
          <option value="fixed" ${r?.mode !== "evergreen" ? "selected" : ""}>Fixed end date/time (same for everyone)</option>
          <option value="evergreen" ${r?.mode === "evergreen" ? "selected" : ""}>Evergreen duration per visitor</option>
        </select></div>
        <div><label>Fixed end (UTC)</label><input name="ends_at" type="datetime-local" value="${esc(endsLocal)}"></div>
        <div><label>Evergreen duration (minutes)</label><input name="duration_minutes" type="number" min="1" step="1" value="${r?.duration_minutes ?? 60}"></div>
        <div><label>Evergreen reset</label><select name="reset_policy">
          <option value="never" ${r?.reset_policy === "never" || !r ? "selected" : ""}>Never for that visitor (once expired, stays expired)</option>
          <option value="daily" ${r?.reset_policy === "daily" ? "selected" : ""}>Reset daily</option>
          <option value="every_visit" ${r?.reset_policy === "every_visit" ? "selected" : ""}>Reset every visit</option>
        </select></div>
        <div><label>On expiry</label><select name="expiry_behavior">
          <option value="hide" ${r?.expiry_behavior === "hide" || !r ? "selected" : ""}>Hide the timer</option>
          <option value="message" ${r?.expiry_behavior === "message" ? "selected" : ""}>Show expired message</option>
          <option value="restart" ${r?.expiry_behavior === "restart" ? "selected" : ""}>Restart (evergreen only)</option>
        </select></div>
        <div><label>Expired message</label><input name="expired_message" value="${esc(r?.expired_message ?? "")}" placeholder="This offer has ended."></div>
      </div>
      <fieldset><legend>Placements</legend>
        ${placeCheck("announcement", "Announcement bar area")}
        ${placeCheck("pdp", "Product page, above the buy button")}
        ${placeCheck("sticky", "Sticky buy bar")}
        ${placeCheck("checkout", "Checkout page")}
      </fieldset>
      <label>Headline</label><input name="headline" value="${esc(r?.headline ?? "")}" placeholder="Launch offer ends in">
      <label>Subtext (optional)</label><input name="subtext" value="${esc(r?.subtext ?? "")}">
      <div class="grid cols2">
        <div><label>Background colour</label><input name="bg_color" type="color" value="${esc(validHexColor(r?.bg_color ?? "", "#1c1917"))}" style="height:48px;padding:4px"></div>
        <div><label>Text colour</label><input name="fg_color" type="color" value="${esc(validHexColor(r?.fg_color ?? "", "#ffffff"))}" style="height:48px;padding:4px"></div>
      </div>
      ${opts.productScope ? `<label>Sale price while the countdown is live (optional, ${esc(opts.currency ?? "USD")}; blank = normal price)</label>
      <input name="sale_price" value="${r?.sale_price_minor !== null && r?.sale_price_minor !== undefined ? (r.sale_price_minor / 100).toFixed(2) : ""}" placeholder="9.99">
      <p class="muted">Fixed mode: after the end time the normal price applies again automatically, enforced at checkout. Evergreen mode: the timer is per-visitor, so the sale price applies to everyone while the countdown is enabled — use fixed mode for a hard price revert.</p>` : `<p class="muted">Sale-price tie-in is per product (edit a product countdown below); a global countdown is display-only.</p>`}
      <p style="margin-top:16px"><button class="btn" type="submit">Save countdown</button></p>
    </form>`;
  }

  admin.get("/admin/countdowns", async (c) => {
    const configs = await c.env.DB.prepare(
      `SELECT cd.*, p.title AS product_title, p.slug AS product_slug, p.currency AS product_currency
       FROM countdown_configs cd LEFT JOIN products p ON p.id = cd.product_id
       ORDER BY cd.product_id IS NOT NULL, p.title`,
    ).all<CountdownFormRow & { product_title: string | null; product_slug: string | null; product_currency: string | null }>();
    const products = await c.env.DB.prepare(
      "SELECT id, title, slug, currency FROM products WHERE status != 'archived' ORDER BY title",
    ).all<{ id: string; title: string; slug: string; currency: string }>();
    const global = configs.results.find((r) => r.product_id === null) ?? null;
    const selectedProductId = c.req.query("product") ?? "";
    const selectedProduct = products.results.find((p) => p.id === selectedProductId) ?? null;
    const selectedConfig = selectedProduct
      ? configs.results.find((r) => r.product_id === selectedProduct.id) ?? null
      : null;
    const saved = c.req.query("saved");
    const previewRow = global?.enabled
      ? global
      : configs.results.find((r) => r.enabled) ?? null;
    return c.html(
      adminPage({
        title: "Countdown timers",
        active: "countdowns",
        body: `${saved ? '<p class="badge">Countdown saved.</p>' : ""}
        <div class="card" style="background:#fffbeb;border-color:#f59e0b"><strong>Before you enable a timer</strong>
        <p style="margin:8px 0 0;line-height:1.65">${esc(SOCIAL_PROOF_COMPLIANCE_NOTE)}</p></div>
        ${previewRow ? `<div class="card" style="margin-top:18px"><h2 style="margin-top:0">Live preview</h2>${countdownHtml(previewRow as CountdownRow, "pdp")}${COUNTDOWN_SCRIPT}</div>` : ""}
        <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Global countdown (all products without their own)</h2>
        ${countdownForm({ action: "/admin/countdowns/global", row: global, productScope: false })}</div>
        <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Per-product countdown</h2>
          <form method="get" action="/admin/countdowns">
            <label for="cd-product">Product</label>
            <select id="cd-product" name="product">
              <option value="">Choose a product…</option>
              ${products.results.map((p) => `<option value="${p.id}" ${selectedProduct?.id === p.id ? "selected" : ""}>${esc(p.title)} (/p/${esc(p.slug)})</option>`).join("")}
            </select>
            <p style="margin-top:12px"><button class="btn secondary" type="submit">Edit its countdown</button></p>
          </form>
          ${selectedProduct ? `<h3>${esc(selectedProduct.title)}</h3>${countdownForm({ action: `/admin/countdowns/product/${selectedProduct.id}`, row: selectedConfig, productScope: true, currency: selectedProduct.currency })}` : ""}
        </div>
        <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Configured countdowns (${configs.results.length})</h2>
        ${configs.results.length ? `<table><tr><th scope="col">Scope</th><th scope="col">Mode</th><th scope="col">Enabled</th><th scope="col">Placements</th><th scope="col">Sale price</th><th scope="col"></th></tr>
          ${configs.results.map((r) => `<tr><td>${r.product_title ? `${esc(r.product_title)} <span class="muted">/p/${esc(r.product_slug ?? "")}</span>` : "Global"}</td>
            <td>${esc(r.mode)}${r.mode === "fixed" ? ` <span class="muted">ends ${esc(r.ends_at ?? "")} UTC</span>` : ` <span class="muted">${r.duration_minutes} min, reset ${esc(r.reset_policy)}</span>`}</td>
            <td>${r.enabled ? "yes" : "no"}</td><td>${esc(r.placements)}</td>
            <td>${r.sale_price_minor !== null && r.product_currency ? fmtMoney(r.sale_price_minor, r.product_currency) : "—"}</td>
            <td><form method="post" action="/admin/countdowns/${r.id}/delete" data-confirm="Delete this countdown?" style="margin:0"><button class="btn danger small" type="submit">Delete</button></form></td></tr>`).join("")}
          </table>` : '<p class="muted">No countdowns configured. None is seeded — timers only exist when you create them.</p>'}
        </div>`,
      }),
    );
  });

  async function saveCountdown(
    c: { env: AppEnv["Bindings"]; get: (k: "admin") => { email: string } | undefined },
    productId: string | null,
    form: FormData,
  ): Promise<string | null> {
    const mode = String(form.get("mode") ?? "fixed") === "evergreen" ? "evergreen" : "fixed";
    const endsRaw = String(form.get("ends_at") ?? "").trim();
    const expiry = ["hide", "message", "restart"].includes(String(form.get("expiry_behavior")))
      ? String(form.get("expiry_behavior"))
      : "hide";
    if (mode === "fixed" && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(endsRaw)) {
      return "Fixed mode needs an end date/time (UTC).";
    }
    if (mode === "fixed" && expiry === "restart") {
      return "Restart on expiry only works in evergreen mode. A fixed end time cannot restart.";
    }
    const duration = Math.round(Number(form.get("duration_minutes")));
    if (mode === "evergreen" && (!Number.isFinite(duration) || duration < 1)) {
      return "Evergreen duration must be at least 1 minute.";
    }
    const placements = form
      .getAll("placements")
      .map((v) => String(v))
      .filter((v) => ["announcement", "pdp", "sticky", "checkout"].includes(v));
    if (!placements.length) return "Choose at least one placement.";
    const saleRaw = String(form.get("sale_price") ?? "").trim();
    const salePrice = productId && saleRaw ? parseMoneyToMinor(saleRaw) : null;
    if (productId && saleRaw && salePrice === null) return "Sale price is not a valid amount.";
    const reset = ["never", "daily", "every_visit"].includes(String(form.get("reset_policy")))
      ? String(form.get("reset_policy"))
      : "never";
    const values = [
      form.get("enabled") === "1" ? 1 : 0,
      mode,
      mode === "fixed" ? `${endsRaw.replace("T", " ").slice(0, 16)}:00` : null,
      Number.isFinite(duration) && duration > 0 ? duration : 60,
      reset,
      placements.join(","),
      String(form.get("headline") ?? "").trim().slice(0, 200),
      String(form.get("subtext") ?? "").trim().slice(0, 300),
      validHexColor(String(form.get("bg_color") ?? ""), "#1c1917"),
      validHexColor(String(form.get("fg_color") ?? ""), "#ffffff"),
      expiry,
      String(form.get("expired_message") ?? "").trim().slice(0, 200),
      salePrice,
    ];
    const existing = productId
      ? await c.env.DB.prepare("SELECT id FROM countdown_configs WHERE product_id = ?")
          .bind(productId)
          .first<{ id: string }>()
      : await c.env.DB.prepare("SELECT id FROM countdown_configs WHERE product_id IS NULL")
          .first<{ id: string }>();
    if (existing) {
      await c.env.DB.prepare(
        `UPDATE countdown_configs SET enabled = ?, mode = ?, ends_at = ?, duration_minutes = ?,
           reset_policy = ?, placements = ?, headline = ?, subtext = ?, bg_color = ?, fg_color = ?,
           expiry_behavior = ?, expired_message = ?, sale_price_minor = ?, updated_at = datetime('now')
         WHERE id = ?`,
      )
        .bind(...values, existing.id)
        .run();
    } else {
      await c.env.DB.prepare(
        `INSERT INTO countdown_configs
           (id, product_id, enabled, mode, ends_at, duration_minutes, reset_policy, placements,
            headline, subtext, bg_color, fg_color, expiry_behavior, expired_message, sale_price_minor)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(crypto.randomUUID(), productId, ...values)
        .run();
    }
    await audit(
      c.env, actor(c), "countdown_saved",
      `${productId ? `product ${productId}` : "global"}; mode=${mode}; enabled=${values[0]}`,
    );
    await bumpCacheVersion(c.env);
    return null;
  }

  const countdownError = (message: string) =>
    adminPage({
      title: "Countdown timers",
      active: "countdowns",
      body: `<div class="card"><p role="alert">${esc(message)}</p><p><a class="btn" href="/admin/countdowns">Back</a></p></div>`,
    });

  admin.post("/admin/countdowns/global", async (c) => {
    const error = await saveCountdown(c, null, await c.req.formData());
    if (error) return c.html(countdownError(error), 400);
    return c.redirect("/admin/countdowns?saved=1");
  });

  admin.post("/admin/countdowns/product/:id", async (c) => {
    const product = await c.env.DB.prepare("SELECT id FROM products WHERE id = ?")
      .bind(c.req.param("id"))
      .first<{ id: string }>();
    if (!product) return c.html(countdownError("That product no longer exists."), 404);
    const error = await saveCountdown(c, product.id, await c.req.formData());
    if (error) return c.html(countdownError(error), 400);
    return c.redirect(`/admin/countdowns?saved=1&product=${product.id}`);
  });

  admin.post("/admin/countdowns/:id/delete", async (c) => {
    await c.env.DB.prepare("DELETE FROM countdown_configs WHERE id = ?")
      .bind(c.req.param("id"))
      .run();
    await audit(c.env, actor(c), "countdown_deleted", c.req.param("id"));
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/countdowns?saved=1");
  });
}
