// Milestone E admin: custom pages CRUD (rich-text editor) and the
// product image gallery manager (add/reorder/alt/delete) plus the
// media list API the editor's image picker uses. Registered from
// admin.ts after the auth + CSRF guard.

import { Hono } from "hono";
import { AppEnv, esc, slugify } from "../lib/core";
import { adminPage } from "../lib/html";
import { audit } from "../lib/security";
import { bumpCacheVersion } from "../lib/customize";
import { cleanRichTextForSave, richTextField } from "../lib/richtext";
import {
  listProductImages,
  mediaUrl,
  parseUploadManifest,
  saveProductImages,
} from "../lib/media";

type Admin = Hono<AppEnv>;

function actor(c: { get: (k: "admin") => { email: string } | undefined }): string {
  return c.get("admin")?.email ?? "admin";
}

interface PageRow {
  id: string;
  slug: string;
  title: string;
  body: string;
  meta_title: string;
  meta_description: string;
  status: string;
  show_in_footer: number;
  sort_order: number;
  updated_at: string;
}

function pageForm(page: PageRow | null): string {
  const isNew = !page;
  return `<form method="post" action="${isNew ? "/admin/pages" : `/admin/pages/${page!.id}`}">
    <div class="card">
      <label for="page-title">Title</label>
      <input id="page-title" name="title" required value="${esc(page?.title ?? "")}" placeholder="About us">
      <label for="page-slug">Slug (URL: /pages/…)</label>
      <input id="page-slug" name="slug" value="${esc(page?.slug ?? "")}" placeholder="auto from title">
      ${richTextField({
        id: "page-body",
        name: "body",
        label: "Page content",
        value: page?.body ?? "",
        rows: 12,
        hint: "Formatting is cleaned on save (scripts and unsafe markup are stripped). Without JavaScript you can paste HTML or plain text here.",
      })}
      <div class="grid cols2">
        <div><label for="page-status">Status</label><select id="page-status" name="status">
          <option value="draft" ${page?.status !== "published" ? "selected" : ""}>Draft (not public)</option>
          <option value="published" ${page?.status === "published" ? "selected" : ""}>Published</option>
        </select></div>
        <div><label for="page-sort">Footer sort order (lower first)</label>
        <input id="page-sort" name="sort_order" type="number" step="1" value="${page?.sort_order ?? 0}"></div>
      </div>
      <div style="margin:14px 0"><input type="checkbox" id="page-footer" name="show_in_footer" value="1" ${page?.show_in_footer ? "checked" : ""} style="width:auto">
      <label for="page-footer" style="display:inline;font-weight:500;margin:0">Link in the storefront footer</label></div>
      <label for="page-meta-title">SEO meta title (blank = page title)</label>
      <input id="page-meta-title" name="meta_title" value="${esc(page?.meta_title ?? "")}" maxlength="200">
      <label for="page-meta-description">SEO meta description (blank = start of content)</label>
      <textarea id="page-meta-description" name="meta_description" rows="2" maxlength="300">${esc(page?.meta_description ?? "")}</textarea>
      <p style="margin-top:18px"><button class="btn" type="submit">${isNew ? "Create page" : "Save page"}</button>
      <a class="btn secondary" href="/admin/pages">Back</a></p>
    </div>
  </form>`;
}

export function registerAdminContent(admin: Admin): void {
  // ---------- custom pages ----------
  admin.get("/admin/pages", async (c) => {
    const rows = await c.env.DB.prepare(
      "SELECT * FROM pages ORDER BY sort_order, title",
    )
      .all<PageRow>()
      .catch(() => ({ results: [] as PageRow[] }));
    const saved = c.req.query("saved");
    return c.html(
      adminPage({
        title: "Pages",
        active: "pages",
        body: `${saved ? '<p class="badge">Page saved.</p>' : ""}
        <p><a class="btn" href="/admin/pages/new">+ New page</a></p>
        <p class="muted">Custom pages (About, FAQ, shipping notes…) with the rich-text editor. Published pages appear in the sitemap; tick “link in footer” to add them next to the policy links.</p>
        <div class="card"><table><tr><th scope="col">Title</th><th scope="col">URL</th><th scope="col">Status</th><th scope="col">Footer</th><th scope="col"></th></tr>
        ${rows.results.map((pg) => `<tr><td><strong>${esc(pg.title)}</strong></td><td>/pages/${esc(pg.slug)}</td><td><span class="badge ${pg.status === "published" ? "" : "warn"}">${esc(pg.status)}</span></td><td>${pg.show_in_footer ? "yes" : "no"}</td>
          <td><a href="/admin/pages/${pg.id}">Edit</a>${pg.status === "published" ? ` · <a href="/pages/${esc(pg.slug)}" target="_blank" rel="noopener">View</a>` : ""}
          <form method="post" action="/admin/pages/${pg.id}/delete" data-confirm="Delete this page permanently?" style="display:inline"><button class="btn danger small" type="submit">Delete</button></form></td></tr>`).join("") || '<tr><td colspan="5" class="muted">No custom pages yet.</td></tr>'}
        </table></div>`,
      }),
    );
  });

  admin.get("/admin/pages/new", async (c) => {
    return c.html(adminPage({ title: "New page", active: "pages", body: pageForm(null) }));
  });

  admin.get("/admin/pages/:id", async (c) => {
    const page = await c.env.DB.prepare("SELECT * FROM pages WHERE id = ?")
      .bind(c.req.param("id"))
      .first<PageRow>()
      .catch(() => null);
    if (!page) {
      return c.html(adminPage({ title: "Not found", active: "pages", body: "<p>Page not found.</p>" }), 404);
    }
    return c.html(adminPage({ title: `Edit: ${page.title}`, active: "pages", body: pageForm(page) }));
  });

  async function pageFields(c: { req: { formData: () => Promise<FormData> } }) {
    const form = await c.req.formData();
    const title = String(form.get("title") ?? "").trim().slice(0, 200);
    return {
      title,
      slug: slugify(String(form.get("slug") ?? "") || title),
      body: cleanRichTextForSave(String(form.get("body") ?? "")),
      meta_title: String(form.get("meta_title") ?? "").trim().slice(0, 200),
      meta_description: String(form.get("meta_description") ?? "").trim().slice(0, 300),
      status: String(form.get("status") ?? "draft") === "published" ? "published" : "draft",
      show_in_footer: form.get("show_in_footer") === "1" ? 1 : 0,
      sort_order: Math.round(Number(form.get("sort_order")) || 0),
    };
  }

  admin.post("/admin/pages", async (c) => {
    const f = await pageFields(c);
    if (!f.title || !f.slug) {
      return c.html(adminPage({ title: "New page", active: "pages", body: "<p>A title is required.</p>" }), 400);
    }
    const id = crypto.randomUUID();
    try {
      await c.env.DB.prepare(
        `INSERT INTO pages (id, slug, title, body, meta_title, meta_description, status, show_in_footer, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(id, f.slug, f.title, f.body, f.meta_title, f.meta_description, f.status, f.show_in_footer, f.sort_order)
        .run();
    } catch {
      return c.html(adminPage({ title: "New page", active: "pages", body: "<p>That slug is already used by another page. Change the slug and try again.</p>" }), 400);
    }
    await audit(c.env, actor(c), "page_created", f.slug);
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/pages?saved=1");
  });

  admin.post("/admin/pages/:id", async (c) => {
    const id = c.req.param("id");
    const f = await pageFields(c);
    if (!f.title || !f.slug) {
      return c.html(adminPage({ title: "Edit page", active: "pages", body: "<p>A title is required.</p>" }), 400);
    }
    try {
      await c.env.DB.prepare(
        `UPDATE pages SET slug = ?, title = ?, body = ?, meta_title = ?, meta_description = ?,
           status = ?, show_in_footer = ?, sort_order = ?, updated_at = datetime('now')
         WHERE id = ?`,
      )
        .bind(f.slug, f.title, f.body, f.meta_title, f.meta_description, f.status, f.show_in_footer, f.sort_order, id)
        .run();
    } catch {
      return c.html(adminPage({ title: "Edit page", active: "pages", body: "<p>That slug is already used by another page.</p>" }), 400);
    }
    await audit(c.env, actor(c), "page_updated", f.slug);
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/pages?saved=1");
  });

  admin.post("/admin/pages/:id/delete", async (c) => {
    const id = c.req.param("id");
    const page = await c.env.DB.prepare("SELECT slug FROM pages WHERE id = ?")
      .bind(id)
      .first<{ slug: string }>()
      .catch(() => null);
    await c.env.DB.prepare("DELETE FROM pages WHERE id = ?").bind(id).run();
    await audit(c.env, actor(c), "page_deleted", page?.slug ?? id);
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/pages?saved=1");
  });

  // ---------- media list for the editor image picker ----------
  admin.get("/admin/api/media", async (c) => {
    const rows = await c.env.DB.prepare(
      `SELECT r2_key, alt FROM product_images ORDER BY created_at DESC, rowid DESC LIMIT 50`,
    )
      .all<{ r2_key: string; alt: string }>()
      .catch(() => ({ results: [] as Array<{ r2_key: string; alt: string }> }));
    const legacy = await c.env.DB.prepare(
      "SELECT image_key, image_alt, title FROM products WHERE image_key IS NOT NULL AND image_key != '' LIMIT 50",
    )
      .all<{ image_key: string; image_alt: string; title: string }>()
      .catch(() => ({ results: [] as Array<{ image_key: string; image_alt: string; title: string }> }));
    const seen = new Set<string>();
    const images: Array<{ url: string; alt: string }> = [];
    for (const row of rows.results) {
      if (seen.has(row.r2_key)) continue;
      seen.add(row.r2_key);
      images.push({ url: mediaUrl(row.r2_key), alt: row.alt });
    }
    for (const row of legacy.results) {
      if (seen.has(row.image_key)) continue;
      seen.add(row.image_key);
      images.push({ url: mediaUrl(row.image_key), alt: row.image_alt || row.title });
    }
    return c.json({ images: images.slice(0, 50) });
  });

  // ---------- product gallery ----------
  // Add images (multiple, with client-generated variants + manifest).
  admin.post("/admin/products/:id/images", async (c) => {
    const productId = c.req.param("id");
    const product = await c.env.DB.prepare(
      "SELECT id, title, image_alt FROM products WHERE id = ?",
    )
      .bind(productId)
      .first<{ id: string; title: string; image_alt: string }>();
    if (!product) return c.redirect("/admin/products");
    const form = await c.req.formData();
    const files = ([
      ...form.getAll("images"),
      ...form.getAll("image"),
    ] as unknown[]).filter(
      (f): f is File => typeof f === "object" && f !== null && "size" in (f as File),
    );
    const manifest = parseUploadManifest(
      typeof form.get("image_manifest") === "string"
        ? (form.get("image_manifest") as string)
        : null,
    );
    const alt = String(form.get("gallery_alt") ?? "").trim().slice(0, 300);
    const created = await saveProductImages(
      c.env,
      productId,
      files,
      manifest,
      alt || product.image_alt || product.title,
    );
    await audit(c.env, actor(c), "product_images_added", `${productId} +${created.length}`);
    await bumpCacheVersion(c.env);
    return c.redirect(`/admin/products/${productId}`);
  });

  // Per-image alt text + sort order.
  admin.post("/admin/products/:id/images/:imageId", async (c) => {
    const { id, imageId } = c.req.param();
    const form = await c.req.formData();
    const alt = String(form.get("alt") ?? "").trim().slice(0, 300);
    const sort = Math.round(Number(form.get("sort_order")) || 0);
    await c.env.DB.prepare(
      "UPDATE product_images SET alt = ?, sort_order = ? WHERE id = ? AND product_id = ?",
    )
      .bind(alt, sort, imageId, id)
      .run();
    await syncLegacyCover(c.env, id);
    await audit(c.env, actor(c), "product_image_updated", imageId);
    await bumpCacheVersion(c.env);
    return c.redirect(`/admin/products/${id}`);
  });

  // Move up/down (swap sort_order with the neighbour).
  admin.post("/admin/products/:id/images/:imageId/move", async (c) => {
    const { id, imageId } = c.req.param();
    const form = await c.req.formData();
    const direction = String(form.get("direction") ?? "up") === "down" ? 1 : -1;
    const product = await c.env.DB.prepare(
      "SELECT id, image_key, image_alt FROM products WHERE id = ?",
    )
      .bind(id)
      .first<{ id: string; image_key: string | null; image_alt: string }>();
    if (product) {
      const images = (await listProductImages(c.env, product)).filter((i) => !i.legacy);
      const idx = images.findIndex((i) => i.id === imageId);
      const swap = idx + direction;
      if (idx >= 0 && swap >= 0 && swap < images.length) {
        // Normalise sort orders to positions, then swap.
        const order = images.map((i) => i.id);
        [order[idx], order[swap]] = [order[swap], order[idx]];
        await c.env.DB.batch(
          order.map((imgId, pos) =>
            c.env.DB.prepare(
              "UPDATE product_images SET sort_order = ? WHERE id = ? AND product_id = ?",
            ).bind(pos, imgId, id),
          ),
        );
        await syncLegacyCover(c.env, id);
      }
    }
    await audit(c.env, actor(c), "product_image_moved", imageId);
    await bumpCacheVersion(c.env);
    return c.redirect(`/admin/products/${id}`);
  });

  admin.post("/admin/products/:id/images/:imageId/delete", async (c) => {
    const { id, imageId } = c.req.param();
    const row = await c.env.DB.prepare(
      "SELECT r2_key, variants_json FROM product_images WHERE id = ? AND product_id = ?",
    )
      .bind(imageId, id)
      .first<{ r2_key: string; variants_json: string }>();
    if (row) {
      await c.env.DB.prepare("DELETE FROM product_images WHERE id = ?").bind(imageId).run();
      const keys = [row.r2_key];
      try {
        const variants = JSON.parse(row.variants_json || "{}") as Record<string, unknown>;
        for (const v of Object.values(variants)) if (typeof v === "string") keys.push(v);
      } catch {
        // ignore malformed variants
      }
      for (const key of keys) await c.env.FILES.delete(key).catch(() => undefined);
      await syncLegacyCover(c.env, id);
    }
    await audit(c.env, actor(c), "product_image_deleted", imageId);
    await bumpCacheVersion(c.env);
    return c.redirect(`/admin/products/${id}`);
  });
}

// Keep products.image_key/image_alt pointing at the first gallery
// image (legacy cover for older code paths); clear when gallery empties.
async function syncLegacyCover(env: AppEnv["Bindings"], productId: string): Promise<void> {
  const first = await env.DB.prepare(
    `SELECT r2_key, alt FROM product_images WHERE product_id = ?
     ORDER BY sort_order, created_at, rowid LIMIT 1`,
  )
    .bind(productId)
    .first<{ r2_key: string; alt: string }>()
    .catch(() => null);
  await env.DB.prepare(
    "UPDATE products SET image_key = ?, image_alt = ? WHERE id = ?",
  )
    .bind(first?.r2_key ?? null, first?.alt ?? "", productId)
    .run()
    .catch(() => undefined);
}
