import { Hono } from "hono";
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
  parseMoneyToMinor,
  sessionAdmin,
  sessionCookie,
  setSetting,
  sha256Hex,
  slugify,
  timingSafeEqual,
} from "../lib/core";
import { adminPage, simplePage } from "../lib/html";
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

export const admin = new Hono<AppEnv>();

function isSecure(url: string): boolean {
  return url.startsWith("https://");
}

// ---------- auth ----------

admin.get("/admin/login", async (c) => {
  const existing = await sessionAdmin(c.env, c.req.header("cookie"));
  if (existing) return c.redirect("/admin");
  return c.html(
    simplePage(
      "Admin login",
      `<h1>Admin login</h1>
       <form method="post" action="/admin/login">
         <label for="email">Email</label>
         <input id="email" name="email" type="email" required autocomplete="username">
         <label for="password">Password</label>
         <input id="password" name="password" type="password" required autocomplete="current-password">
         <button class="btn" style="width:100%;margin-top:22px" type="submit">Log in</button>
       </form>`,
    ),
  );
});

admin.post("/admin/login", async (c) => {
  const form = await c.req.formData();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const ipHash = await sha256Hex(c.req.header("cf-connecting-ip") ?? "local");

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
    "SELECT id, email, password_hash, password_salt FROM admin_users WHERE email = ?",
  )
    .bind(email)
    .first<{ id: string; email: string; password_hash: string; password_salt: string }>();
  let ok = false;
  if (user) {
    const hash = await hashPassword(password, user.password_salt);
    ok = timingSafeEqual(hash, user.password_hash);
  }
  await c.env.DB.prepare(
    "INSERT INTO login_attempts (id, email, ip_hash, success) VALUES (?, ?, ?, ?)",
  )
    .bind(crypto.randomUUID(), email, ipHash, ok ? 1 : 0)
    .run();

  if (!ok || !user) {
    return c.html(
      simplePage(
        "Admin login",
        `<h1>Admin login</h1><p style="color:#b91c1c">Invalid email or password.</p>
         <form method="post" action="/admin/login">
           <label for="email">Email</label>
           <input id="email" name="email" type="email" required value="${esc(email)}">
           <label for="password">Password</label>
           <input id="password" name="password" type="password" required>
           <button class="btn" style="width:100%;margin-top:22px" type="submit">Log in</button>
         </form>`,
      ),
      401,
    );
  }
  const token = await createSession(c.env, user.id);
  c.header("Set-Cookie", sessionCookie(token, isSecure(c.req.url)));
  return c.redirect("/admin");
});

admin.post("/admin/logout", async (c) => {
  await destroySession(c.env, c.req.header("cookie"));
  c.header("Set-Cookie", clearSessionCookie(isSecure(c.req.url)));
  return c.redirect("/admin/login");
});

// Guard everything else under /admin and admin APIs.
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
  return next();
});

// ---------- dashboard ----------

admin.get("/admin", async (c) => {
  const revenue = await c.env.DB.prepare(
    `SELECT currency, COUNT(*) AS orders, COALESCE(SUM(total_minor),0) AS total
     FROM orders WHERE status = 'paid' GROUP BY currency`,
  ).all<{ currency: string; orders: number; total: number }>();
  const funnel = await c.env.DB.prepare(
    `SELECT event_type, COUNT(*) AS n FROM events
     WHERE event_type IN ('view_product','checkout_start','purchase') GROUP BY event_type`,
  ).all<{ event_type: string; n: number }>();
  const funnelMap = Object.fromEntries(funnel.results.map((r) => [r.event_type, r.n]));
  const conversion = funnelMap.checkout_start
    ? ((funnelMap.purchase ?? 0) / funnelMap.checkout_start * 100).toFixed(1)
    : "0.0";
  const recent = await c.env.DB.prepare(
    "SELECT * FROM orders ORDER BY created_at DESC LIMIT 10",
  ).all<Record<string, string | number>>();
  const revCards = revenue.results.length
    ? revenue.results
        .map(
          (r) => `<div class="card"><div class="muted">Revenue (${esc(r.currency)})</div>
            <div class="stat">${fmtMoney(r.total, r.currency)}</div>
            <div class="muted">${r.orders} paid orders · AOV ${fmtMoney(r.orders ? Math.round(r.total / r.orders) : 0, r.currency)}</div></div>`,
        )
        .join("")
    : `<div class="card"><div class="muted">Revenue</div><div class="stat">—</div><div class="muted">No paid orders yet</div></div>`;

  return c.html(
    adminPage({
      title: "Dashboard",
      active: "dashboard",
      body: `<div class="grid cols4">
          ${revCards}
          <div class="card"><div class="muted">Product views</div><div class="stat">${funnelMap.view_product ?? 0}</div></div>
          <div class="card"><div class="muted">Checkout starts</div><div class="stat">${funnelMap.checkout_start ?? 0}</div></div>
          <div class="card"><div class="muted">Checkout → purchase</div><div class="stat">${conversion}%</div></div>
        </div>
        <div class="card" style="margin-top:22px"><h2 style="margin-top:0">Recent orders</h2>
        ${recent.results.length ? `<table><tr><th scope="col">Order</th><th scope="col">Email</th><th scope="col">Status</th><th scope="col">Total</th><th scope="col">Gateway</th><th scope="col">Ref</th><th scope="col">Date</th></tr>
          ${recent.results.map((o) => `<tr><td><a href="/admin/orders/${o.id}">${esc(String(o.order_number))}</a></td><td>${esc(String(o.email))}</td><td>${statusBadge(String(o.status))}</td><td>${fmtMoney(Number(o.total_minor), String(o.currency))}</td><td>${esc(String(o.gateway))}</td><td>${esc(String(o.ref || "—"))}</td><td>${esc(String(o.created_at))}</td></tr>`).join("")}
          </table>` : "<p class='muted'>No orders yet. Share a product link with ?ref=your-source to start tracking.</p>"}
        </div>`,
    }),
  );
});

function statusBadge(status: string): string {
  const cls = status === "paid" || status === "active" ? "" : status === "pending" || status === "draft" ? "warn" : status === "refunded" || status === "failed" ? "bad" : "grey";
  return `<span class="badge ${cls}">${esc(status)}</span>`;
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
}

admin.get("/admin/products", async (c) => {
  const products = await c.env.DB.prepare(
    "SELECT * FROM products ORDER BY created_at DESC",
  ).all<ProductRow>();
  return c.html(
    adminPage({
      title: "Products",
      active: "products",
      body: `<p><a class="btn" href="/admin/products/new">+ New product</a></p>
      <div class="card"><table><tr><th scope="col">Title</th><th scope="col">Slug</th><th scope="col">Price</th><th scope="col">Status</th><th scope="col"></th></tr>
      ${products.results.map((p) => `<tr><td><strong>${esc(p.title)}</strong></td><td>/p/${esc(p.slug)}</td><td>${fmtMoney(p.price_minor, p.currency)}</td><td>${statusBadge(p.status)}</td><td><a href="/admin/products/${p.id}">Edit</a> · <a href="/p/${esc(p.slug)}" target="_blank">View</a></td></tr>`).join("") || '<tr><td colspan="5" class="muted">No products yet.</td></tr>'}
      </table></div>`,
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
    "SELECT id, title FROM products WHERE id != ? AND status != 'archived' ORDER BY title",
  )
    .bind(p?.id ?? "")
    .all<{ id: string; title: string }>();
  const isNew = !p?.id;
  return `<form method="post" action="${isNew ? "/admin/products" : `/admin/products/${p!.id}`}" enctype="multipart/form-data">
    <div class="card">
      <label for="title">Title</label><input id="title" name="title" required value="${esc(p?.title ?? "")}">
      <label for="slug">Slug (URL)</label><input id="slug" name="slug" value="${esc(p?.slug ?? "")}" placeholder="auto from title">
      <label for="description">Description</label><textarea id="description" name="description" rows="5">${esc(p?.description ?? "")}</textarea>
      <label for="benefits">Benefits (one per line)</label><textarea id="benefits" name="benefits" rows="4">${esc(p?.benefits ?? "")}</textarea>
      <label for="faq">FAQ (one per line: Question | Answer)</label><textarea id="faq" name="faq" rows="4">${esc(faqToLines(p?.faq_json ?? "[]"))}</textarea>
      <label for="guarantee_text">Guarantee text</label><textarea id="guarantee_text" name="guarantee_text" rows="2">${esc(p?.guarantee_text ?? "")}</textarea>
      <div class="grid cols2">
        <div><label for="price">Price</label><input id="price" name="price" required value="${p ? (p.price_minor! / 100).toFixed(2) : ""}" placeholder="14.99"></div>
        <div><label for="compare_at">Compare-at price (optional)</label><input id="compare_at" name="compare_at" value="${p?.compare_at_minor ? (p.compare_at_minor / 100).toFixed(2) : ""}" placeholder="19.99"></div>
        <div><label for="currency">Currency</label><select id="currency" name="currency">
          ${["USD", "INR", "EUR", "GBP"].map((cur) => `<option value="${cur}" ${p?.currency === cur ? "selected" : ""}>${cur}</option>`).join("")}
        </select></div>
        <div><label for="status">Status</label><select id="status" name="status">
          ${["draft", "active", "archived"].map((s) => `<option value="${s}" ${p?.status === s ? "selected" : ""}>${s}</option>`).join("")}
        </select></div>
      </div>
      <label for="image">Product image (upload)</label><input id="image" type="file" name="image" accept="image/*">
      ${p?.image_key ? `<p class="muted">Current image: ${esc(p.image_key)}</p>` : ""}
      <label for="image_alt">Image alt text (for screen readers; blank uses the title)</label>
      <input id="image_alt" name="image_alt" value="${esc(p?.image_alt ?? "")}" placeholder="Cover of the cookbook showing a bowl of lentil soup">
    </div>
    <div class="card" style="margin-top:18px">
      <h2 style="margin-top:0">Order bump</h2>
      <p class="muted">Offered as a checkbox at checkout, charged in the same payment.</p>
      <label for="bump_product_id">Bump product</label><select id="bump_product_id" name="bump_product_id">
        <option value="">No bump</option>
        ${others.results.map((o) => `<option value="${o.id}" ${p?.bump_product_id === o.id ? "selected" : ""}>${esc(o.title)}</option>`).join("")}
      </select>
      <label for="bump_price">Bump price (blank = bump product's own price)</label>
      <input id="bump_price" name="bump_price" value="${p?.bump_price_minor ? (p.bump_price_minor / 100).toFixed(2) : ""}" placeholder="7.99">
      <label for="bump_headline">Bump headline</label><input id="bump_headline" name="bump_headline" value="${esc(p?.bump_headline ?? "")}" placeholder="Yes, add the companion guide">
    </div>
    <div class="card" style="margin-top:18px">
      <h2 style="margin-top:0">Deliverable files</h2>
      ${files.length ? `<table><tr><th scope="col">File</th><th scope="col">Size</th></tr>${files.map((f) => `<tr><td>${esc(f.filename)}</td><td>${(f.size_bytes / 1024).toFixed(1)} KB</td></tr>`).join("")}</table>` : "<p class='muted'>No files yet. Buyers receive these as signed download links.</p>"}
      <label for="deliverable">Add file (PDF, zip, audio…)</label><input id="deliverable" type="file" name="deliverable">
    </div>
    <p style="margin-top:22px"><button class="btn" type="submit">${isNew ? "Create product" : "Save product"}</button>
    <a class="btn secondary" href="/admin/products">Back</a></p>
  </form>`;
}

admin.get("/admin/products/new", async (c) => {
  return c.html(
    adminPage({ title: "New product", active: "products", body: await productForm(c, null, []) }),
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
      body: await productForm(c, p, files.results),
    }),
  );
});

async function saveProductUploads(
  env: AppEnv["Bindings"],
  productId: string,
  form: FormData,
): Promise<void> {
  const image = form.get("image") as File | string | null;
  if (image && typeof image === "object" && image.size > 0) {
    const key = `images/${productId}/${crypto.randomUUID()}-${image.name.replace(/[^A-Za-z0-9._-]/g, "_")}`;
    await env.FILES.put(key, await image.arrayBuffer(), {
      httpMetadata: { contentType: image.type || "application/octet-stream" },
    });
    await env.DB.prepare("UPDATE products SET image_key = ? WHERE id = ?")
      .bind(key, productId)
      .run();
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
  return {
    title,
    slug,
    description: String(form.get("description") ?? ""),
    benefits: String(form.get("benefits") ?? ""),
    faq_json: linesToFaq(String(form.get("faq") ?? "")),
    guarantee_text: String(form.get("guarantee_text") ?? ""),
    price_minor: price,
    compare_at_minor: compareRaw ? parseMoneyToMinor(compareRaw) : null,
    currency: String(form.get("currency") ?? "USD"),
    status: String(form.get("status") ?? "draft"),
    bump_product_id: String(form.get("bump_product_id") ?? "") || null,
    bump_price_minor: bumpPriceRaw ? parseMoneyToMinor(bumpPriceRaw) : null,
    bump_headline: String(form.get("bump_headline") ?? ""),
    image_alt: String(form.get("image_alt") ?? "").trim().slice(0, 300),
  };
}

admin.post("/admin/products", async (c) => {
  const form = await c.req.formData();
  const f = productFieldsFromForm(form);
  if (!f.title || f.price_minor === null) {
    return c.html(adminPage({ title: "New product", active: "products", body: "<p>Title and a valid price are required.</p>" }), 400);
  }
  const id = crypto.randomUUID();
  try {
    await c.env.DB.prepare(
      `INSERT INTO products (id, slug, title, description, benefits, faq_json, guarantee_text,
         price_minor, compare_at_minor, currency, status, bump_product_id, bump_price_minor, bump_headline, image_alt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(id, f.slug, f.title, f.description, f.benefits, f.faq_json, f.guarantee_text,
        f.price_minor, f.compare_at_minor, f.currency, f.status, f.bump_product_id,
        f.bump_price_minor, f.bump_headline, f.image_alt)
      .run();
  } catch {
    return c.html(adminPage({ title: "New product", active: "products", body: "<p>That slug is already used by another product. Change the slug and try again.</p>" }), 400);
  }
  await saveProductUploads(c.env, id, form);
  return c.redirect(`/admin/products/${id}`);
});

admin.post("/admin/products/:id", async (c) => {
  const id = c.req.param("id");
  const form = await c.req.formData();
  const f = productFieldsFromForm(form);
  if (!f.title || f.price_minor === null) {
    return c.html(adminPage({ title: "Edit product", active: "products", body: "<p>Title and a valid price are required.</p>" }), 400);
  }
  try {
    await c.env.DB.prepare(
      `UPDATE products SET slug = ?, title = ?, description = ?, benefits = ?, faq_json = ?,
         guarantee_text = ?, price_minor = ?, compare_at_minor = ?, currency = ?, status = ?,
         bump_product_id = ?, bump_price_minor = ?, bump_headline = ?, image_alt = ?, updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(f.slug, f.title, f.description, f.benefits, f.faq_json, f.guarantee_text,
        f.price_minor, f.compare_at_minor, f.currency, f.status, f.bump_product_id,
        f.bump_price_minor, f.bump_headline, f.image_alt, id)
      .run();
  } catch {
    return c.html(adminPage({ title: "Edit product", active: "products", body: "<p>That slug is already used by another product.</p>" }), 400);
  }
  await saveProductUploads(c.env, id, form);
  return c.redirect(`/admin/products/${id}`);
});

// ---------- orders ----------

admin.get("/admin/orders", async (c) => {
  const orders = await c.env.DB.prepare(
    "SELECT * FROM orders ORDER BY created_at DESC LIMIT 200",
  ).all<Record<string, string | number>>();
  return c.html(
    adminPage({
      title: "Orders",
      active: "orders",
      body: `<div class="card"><table><tr><th scope="col">Order</th><th scope="col">Email</th><th scope="col">Status</th><th scope="col">Total</th><th scope="col">Gateway</th><th scope="col">Ref / UTM</th><th scope="col">Date</th></tr>
      ${orders.results.map((o) => `<tr><td><a href="/admin/orders/${o.id}">${esc(String(o.order_number))}</a></td><td>${esc(String(o.email))}</td><td>${statusBadge(String(o.status))}</td><td>${fmtMoney(Number(o.total_minor), String(o.currency))}</td><td>${esc(String(o.gateway))}</td><td>${esc(String(o.ref || o.utm_source || "—"))}</td><td>${esc(String(o.created_at))}</td></tr>`).join("") || '<tr><td colspan="7" class="muted">No orders yet.</td></tr>'}
      </table></div>`,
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
  const emails = await c.env.DB.prepare(
    "SELECT status, provider, attempts, last_error, created_at FROM email_outbox WHERE order_id = ? ORDER BY created_at DESC",
  )
    .bind(order.id)
    .all<{ status: string; provider: string; attempts: number; last_error: string; created_at: string }>();
  return c.html(
    adminPage({
      title: `Order ${order.order_number}`,
      active: "orders",
      body: `<div class="card">
        <p><strong>Email:</strong> ${esc(order.email)} · <strong>Status:</strong> ${statusBadge(order.status)} ·
        <strong>Total:</strong> ${fmtMoney(order.total_minor, order.currency)}
        ${order.discount_minor ? `(discount ${fmtMoney(order.discount_minor, order.currency)}${order.coupon_code ? `, coupon ${esc(order.coupon_code)}` : ""})` : ""}</p>
        <p class="muted">${order.tax_minor ? `${esc(order.tax_label || "Tax")} (${order.tax_rate_percent}%${order.prices_include_tax ? ", included in prices" : ", added at checkout"}): ${fmtMoney(order.tax_minor, order.currency)} · ` : ""}Terms: ${order.terms_accepted_at ? `accepted ${esc(order.terms_accepted_at)} UTC (policy v${order.terms_policy_version ?? "?"}, hash ${esc((order.terms_policy_hash || "").slice(0, 12))}…)` : "not recorded (legacy order)"} · Analytics consent: ${order.consent_given === 1 ? "accepted" : order.consent_given === 0 ? "declined" : "unknown"}</p>
        <p class="muted">Gateway: ${esc(order.gateway)} · Ref: ${esc(order.ref || "—")} · UTM: ${esc([order.utm_source, order.utm_medium, order.utm_campaign].filter(Boolean).join(" / ") || "—")} · ${esc(order.created_at)}</p>
        <table><tr><th scope="col">Item</th><th scope="col">Price</th><th scope="col"></th></tr>
        ${items.results.map((i) => `<tr><td>${esc(i.title_snapshot)}</td><td>${fmtMoney(i.price_minor, order.currency)}</td><td>${i.is_bump ? '<span class="badge warn">bump</span>' : ""}</td></tr>`).join("")}
        </table>
        <div style="display:flex;gap:10px;margin-top:20px;flex-wrap:wrap">
          ${order.status === "paid" ? `<form method="post" action="/admin/orders/${order.id}/resend"><button class="btn" type="submit">Resend delivery email</button></form>
          <form method="post" action="/admin/orders/${order.id}/refund" onsubmit="return confirm('Mark this order refunded? Download links stop working. Gateway refund itself must be done in PayPal/Razorpay.')">
            <button class="btn danger" type="submit">Mark refunded</button></form>` : ""}
        </div>
        <p class="muted">Marking refunded here stops downloads and fixes analytics. The money refund itself is done in your PayPal/Razorpay dashboard (gateway refund API is Phase 2).</p>
      </div>
      <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Emails</h2>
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
  return c.redirect(`/admin/orders/${order.id}`);
});

admin.post("/admin/orders/:id/refund", async (c) => {
  const order = await getOrder(c.env, c.req.param("id"));
  if (!order) return c.redirect("/admin/orders");
  await c.env.DB.prepare(
    "UPDATE orders SET status = 'refunded', refunded_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND status = 'paid'",
  )
    .bind(order.id)
    .run();
  return c.redirect(`/admin/orders/${order.id}`);
});

// ---------- customers & coupons ----------

admin.get("/admin/customers", async (c) => {
  const customers = await c.env.DB.prepare(
    "SELECT * FROM customers ORDER BY total_spent_minor DESC LIMIT 200",
  ).all<{ id: string; email: string; name: string; orders_count: number; total_spent_minor: number; created_at: string }>();
  const anonymised = c.req.query("anonymised");
  return c.html(
    adminPage({
      title: "Customers",
      active: "customers",
      body: `${anonymised ? '<p class="badge">Customer anonymised. Orders retained without personal data.</p>' : ""}
      <p class="muted">Privacy tools: export everything held about a customer as JSON, or anonymise them (email/name scrubbed everywhere; order totals retained for accounting). Use these for GDPR/CCPA access and deletion requests.</p>
      <div class="card"><table><tr><th scope="col">Email</th><th scope="col">Orders</th><th scope="col">Total spent (minor units, mixed currencies)</th><th scope="col">Since</th><th scope="col">Privacy</th></tr>
      ${customers.results.map((cu) => `<tr><td>${esc(cu.email)}</td><td>${cu.orders_count}</td><td>${cu.total_spent_minor}</td><td>${esc(cu.created_at)}</td>
        <td><a href="/admin/customers/${cu.id}/export" aria-label="Export data for ${esc(cu.email)}">Export JSON</a>
        <form method="post" action="/admin/customers/${cu.id}/anonymise" style="display:inline;margin-left:10px" onsubmit="return confirm('Anonymise ${esc(cu.email)}? Email and name are scrubbed from the customer, orders, checkout sessions and emails. Order totals stay for accounting. This cannot be undone.')">
          <button class="btn danger small" type="submit" aria-label="Anonymise ${esc(cu.email)}">Anonymise</button></form></td></tr>`).join("") || '<tr><td colspan="5" class="muted">No customers yet.</td></tr>'}
      </table></div>`,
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
  const suppression = await env.DB.prepare(
    "SELECT * FROM suppressions WHERE email = ?",
  ).bind(email).first<Record<string, unknown>>();
  return {
    exported_at: new Date().toISOString(),
    customer,
    orders: orders.results,
    order_items: items.results,
    analytics_events_linked_to_orders: events.results,
    checkout_sessions: checkoutSessions.results,
    emails_sent: emails.results,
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
    c.env.DB.prepare("UPDATE customers SET email = ?, name = '', updated_at = datetime('now') WHERE id = ?").bind(scrubbed, customer.id),
    c.env.DB.prepare("UPDATE orders SET email = ?, updated_at = datetime('now') WHERE customer_id = ? OR email = ?").bind(scrubbed, customer.id, customer.email),
    c.env.DB.prepare("UPDATE checkout_sessions SET email = ?, updated_at = datetime('now') WHERE email = ?").bind(scrubbed, customer.email),
    c.env.DB.prepare("UPDATE email_outbox SET to_email = ?, subject = '[removed]', html_body = '[removed]', text_body = '[removed]' WHERE to_email = ?").bind(scrubbed, customer.email),
    c.env.DB.prepare("UPDATE email_events SET email = ?, detail_json = '{}' WHERE email = ?").bind(scrubbed, customer.email),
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
      title: "Coupons",
      active: "coupons",
      body: `<div class="card"><h2 style="margin-top:0">New coupon</h2>
        <form method="post" action="/admin/coupons">
          <div class="grid cols2">
            <div><label for="code">Code</label><input id="code" name="code" required placeholder="SAVE10"></div>
            <div><label for="kind">Type</label><select id="kind" name="kind"><option value="percent">Percent off</option><option value="fixed">Fixed amount off</option></select></div>
            <div><label for="value">Value (percent, or amount like 5.00)</label><input id="value" name="value" required placeholder="10"></div>
            <div><label for="currency">Currency (fixed only)</label><select id="currency" name="currency"><option>USD</option><option>INR</option><option>EUR</option><option>GBP</option></select></div>
            <div><label for="max_redemptions">Max redemptions (blank = unlimited)</label><input id="max_redemptions" name="max_redemptions" type="number" min="1"></div>
            <div><label for="expires_at">Expires (YYYY-MM-DD, optional)</label><input id="expires_at" name="expires_at" placeholder="2027-01-31"></div>
          </div>
          <p style="margin-top:18px"><button class="btn" type="submit">Create coupon</button></p>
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
  if (!code || !value || value <= 0) return c.redirect("/admin/coupons");
  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO coupons (id, code, kind, value, currency, max_redemptions, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      code,
      kind,
      value,
      String(form.get("currency") ?? "USD"),
      maxRaw ? Number(maxRaw) : null,
      expiresRaw ? `${expiresRaw} 23:59:59` : null,
    )
    .run();
  return c.redirect("/admin/coupons");
});

admin.post("/admin/coupons/:id/toggle", async (c) => {
  await c.env.DB.prepare(
    "UPDATE coupons SET active = CASE WHEN active = 1 THEN 0 ELSE 1 END WHERE id = ?",
  )
    .bind(c.req.param("id"))
    .run();
  return c.redirect("/admin/coupons");
});

// ---------- analytics ----------

admin.get("/admin/analytics", async (c) => {
  const funnel = await c.env.DB.prepare(
    "SELECT event_type, COUNT(*) AS n FROM events GROUP BY event_type ORDER BY n DESC",
  ).all<{ event_type: string; n: number }>();
  const byRef = await c.env.DB.prepare(
    `SELECT COALESCE(NULLIF(ref,''), NULLIF(utm_source,''), '(direct)') AS source,
       COUNT(*) AS orders, SUM(total_minor) AS revenue, currency
     FROM orders WHERE status = 'paid' GROUP BY source, currency ORDER BY revenue DESC LIMIT 30`,
  ).all<{ source: string; orders: number; revenue: number; currency: string }>();
  const topProducts = await c.env.DB.prepare(
    `SELECT i.title_snapshot AS title, COUNT(*) AS sales, SUM(i.price_minor) AS revenue, o.currency AS currency
     FROM order_items i JOIN orders o ON o.id = i.order_id
     WHERE o.status = 'paid' GROUP BY i.title_snapshot, o.currency ORDER BY revenue DESC LIMIT 20`,
  ).all<{ title: string; sales: number; revenue: number; currency: string }>();
  const bumpStats = await c.env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM events WHERE event_type = 'bump_shown') AS shown,
       (SELECT COUNT(*) FROM events WHERE event_type = 'bump_taken') AS taken,
       (SELECT COUNT(*) FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.is_bump = 1 AND o.status = 'paid') AS sold`,
  ).first<{ shown: number; taken: number; sold: number }>();

  const compliance = await getComplianceSettings(c.env);
  const purged = c.req.query("purged");
  return c.html(
    adminPage({
      title: "Analytics",
      active: "analytics",
      body: `${purged !== null && purged !== undefined ? `<p class="badge">Purged ${esc(purged)} analytics event(s).</p>` : ""}
      <div class="card" style="margin-bottom:18px"><h2 style="margin-top:0">Data retention</h2>
        <p class="muted">Analytics events older than <strong>${compliance.analyticsRetentionDays} days</strong> are purged automatically by cron (change it in Settings → Privacy; 0 keeps events forever). You can also purge manually now:</p>
        <form method="post" action="/admin/analytics/purge" onsubmit="return confirm('Delete analytics events older than the chosen age? Orders and revenue are not affected.')">
          <label for="older_than_days">Delete events older than (days; 0 = all events up to now)</label>
          <div style="display:flex;gap:10px;max-width:420px"><input id="older_than_days" name="older_than_days" type="number" min="0" step="any" value="${compliance.analyticsRetentionDays}">
          <button class="btn secondary" type="submit">Purge now</button></div>
        </form>
      </div>
      <div class="grid cols2">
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
      <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Top products</h2>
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
  return c.html(
    adminPage({
      title: "Policies",
      active: "policies",
      body: `${saved ? `<p class="badge">Saved ${esc(saved)}. Its version was bumped.</p>` : ""}
      <p class="muted">These pages are linked in the storefront footer and at checkout. The starter text is a <strong>template, not legal advice</strong> — review and adapt each policy for your business and jurisdiction, then remove the template notice. Saving bumps the version; the Terms version and content hash each buyer accepts are recorded on their order.</p>
      ${policies.map((pol) => `<div class="card" style="margin-top:18px">
        <h2 style="margin-top:0">${esc(pol.title)} <span class="badge grey">v${pol.version}</span></h2>
        <p class="muted">Public page: <a href="/policies/${esc(pol.slug)}" target="_blank" rel="noopener">/policies/${esc(pol.slug)}</a> · Last updated ${esc(pol.updated_at)} UTC. Blank line = new paragraph; a line starting with ## is a heading; lines starting with - form a list.</p>
        <form method="post" action="/admin/policies/${esc(pol.slug)}">
          <label for="title-${esc(pol.slug)}">Title</label>
          <input id="title-${esc(pol.slug)}" name="title" required value="${esc(pol.title)}">
          <label for="body-${esc(pol.slug)}">${esc(pol.title)} text</label>
          <textarea id="body-${esc(pol.slug)}" name="body" rows="14" required>${esc(pol.body)}</textarea>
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
  const body = String(form.get("body") ?? "").trim();
  if (!title || !body) return c.redirect("/admin/policies");
  await listPolicies(c.env); // ensure seeded before update
  await c.env.DB.prepare(
    "UPDATE policies SET title = ?, body = ?, version = version + 1, updated_at = datetime('now') WHERE slug = ?",
  ).bind(title, body, slug).run();
  return c.redirect(`/admin/policies?saved=${encodeURIComponent(slug)}`);
});

// ---------- settings ----------

const SETTINGS_FORM_KEYS = [
  "store_name",
  "currency",
  ...EMAIL_SETTING_KEYS,
  ...PAYMENT_SETTING_KEYS,
  ...COMPLIANCE_SETTING_KEYS,
];

const CHECKBOX_SETTING_KEYS = new Set([
  "test_mode",
  "paypal_enabled",
  "razorpay_enabled",
  "consent_banner_enabled",
  "tax_prices_include_tax",
]);

admin.get("/admin/settings", async (c) => {
  const s = await getSettings(c.env, SETTINGS_FORM_KEYS);
  const secretField = (key: string, label: string) => `
    <label for="${key}">${label}</label>
    <input id="${key}" name="${key}" type="password" autocomplete="off"
      placeholder="${s[key] ? `Saved: ${esc(maskSecret(s[key]))} — leave blank to keep` : "Not set"}">`;
  const textField = (key: string, label: string, placeholder = "", fallback = "") => `
    <label for="${key}">${label}</label><input id="${key}" name="${key}" value="${esc(s[key] || fallback)}" placeholder="${esc(placeholder)}">`;
  const selectField = (key: string, label: string, options: Array<[string, string]>) => `
    <label for="${key}">${label}</label><select id="${key}" name="${key}">
      ${options.map(([v, l]) => `<option value="${v}" ${s[key] === v ? "selected" : ""}>${l}</option>`).join("")}
    </select>`;
  // Hidden marker lets the POST handler tell "checkbox present but
  // unchecked" apart from "field not in this form submission".
  const checkField = (key: string, label: string, defaultOn = false) => `
    <div style="margin:14px 0"><input type="hidden" name="_checkbox_${key}" value="1">
    <input type="checkbox" id="${key}" name="${key}" value="1" ${(defaultOn ? s[key] !== "0" : s[key] === "1") ? "checked" : ""} style="width:auto">
    <label for="${key}" style="display:inline;font-weight:500;margin:0">${label}</label></div>`;

  return c.html(
    adminPage({
      title: "Settings",
      active: "settings",
      body: `<form method="post" action="/admin/settings">
      <div class="card"><h2 style="margin-top:0">Store</h2>
        ${textField("store_name", "Store name")}
        ${selectField("currency", "Default currency", [["USD", "USD"], ["INR", "INR"], ["EUR", "EUR"], ["GBP", "GBP"]])}
        ${checkField("test_mode", "<strong>TEST MODE</strong> — enables the simulated TEST gateway at checkout. Turn OFF before selling for real.")}
      </div>

      <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Email</h2>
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
        <label for="email_template_body">Delivery email body — variables: {{store_name}} {{customer_name}} {{order_number}} {{download_links}} {{business_name}} {{business_tax_id}} {{business_address}} {{tax_label}} {{tax_amount}} {{order_total}}</label>
        <textarea id="email_template_body" name="email_template_body" rows="9">${esc(s.email_template_body || DEFAULT_TEMPLATE_BODY)}</textarea>
      </div>

      <div class="card" style="margin-top:18px"><h2 style="margin-top:0">PayPal</h2>
        ${checkField("paypal_enabled", "Enable PayPal")}
        ${selectField("paypal_mode", "Mode", [["sandbox", "Sandbox (testing)"], ["live", "Live (real money)"]])}
        ${textField("paypal_client_id", "Client ID")}
        ${secretField("paypal_client_secret", "Client secret")}
        ${textField("paypal_webhook_id", "Webhook ID (for verified webhooks)")}
        <p class="muted">Webhook URL: <code>${esc(new URL(c.req.url).origin)}/webhooks/paypal</code> — subscribe to PAYMENT.CAPTURE.COMPLETED.</p>
      </div>

      <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Razorpay (INR)</h2>
        ${checkField("razorpay_enabled", "Enable Razorpay")}
        ${textField("razorpay_key_id", "Key ID", "rzp_test_…")}
        ${secretField("razorpay_key_secret", "Key secret")}
        ${secretField("razorpay_webhook_secret", "Webhook secret")}
        <p class="muted">Webhook URL: <code>${esc(new URL(c.req.url).origin)}/webhooks/razorpay</code> — subscribe to payment.captured.</p>
      </div>

      <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Meta (Facebook) tracking</h2>
        ${textField("meta_pixel_id", "Pixel ID")}
        ${secretField("meta_capi_token", "Conversions API access token")}
        <p class="muted">Browser Pixel + server Conversions API purchase events, deduplicated by order ID.</p>
      </div>

      <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Tax &amp; business details</h2>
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

      <div class="card" style="margin-top:18px"><h2 style="margin-top:0">Privacy &amp; consent</h2>
        ${checkField("consent_banner_enabled", "<strong>Cookie consent banner</strong> — analytics events and the Meta Pixel (browser and server-side purchase) only run after the visitor accepts. Recommended on.", true)}
        <label for="analytics_retention_days">Analytics retention (days; older events purged by cron; 0 = keep forever)</label>
        <input id="analytics_retention_days" name="analytics_retention_days" type="number" min="0" step="1" value="${esc(s.analytics_retention_days || "365")}" style="max-width:220px">
        <p class="muted">Policy pages (privacy, terms, refunds, delivery, cookies) are edited under <a href="/admin/policies">Admin → Policies</a>. Customer data export and anonymisation live under <a href="/admin/customers">Admin → Customers</a>.</p>
      </div>

      <p style="margin-top:22px"><button class="btn" type="submit">Save settings</button></p>
      </form>
      <script>
        async function call(path, btn) {
          var box = document.getElementById('emailTestResult');
          box.innerHTML = '<p class="muted">Working… (save settings first if you just changed them)</p>';
          try {
            var res = await fetch(path, {method:'POST', headers:{'content-type':'application/json'}, body:'{}'});
            var data = await res.json();
            if (data.results) {
              box.innerHTML = data.results.map(function(r){
                return '<p>' + (r.ok ? '✅' : '❌') + ' <strong>' + r.check + '</strong> — ' + r.detail + '</p>';
              }).join('');
            } else {
              box.innerHTML = '<p>' + (data.ok ? '✅ ' : '❌ ') + (data.detail || data.error || 'Done') + '</p>';
            }
          } catch (e) { box.innerHTML = '<p>❌ ' + e.message + '</p>'; }
        }
        document.getElementById('testConn').addEventListener('click', function(){ call('/admin/api/email/test-connection'); });
        document.getElementById('testSend').addEventListener('click', function(){ call('/admin/api/email/test-send'); });
        document.getElementById('dnsCheck').addEventListener('click', function(){ call('/admin/api/email/dns-check'); });
      </script>`,
    }),
  );
});

admin.post("/admin/settings", async (c) => {
  const form = await c.req.formData();
  for (const key of SETTINGS_FORM_KEYS) {
    if (CHECKBOX_SETTING_KEYS.has(key)) {
      // Only touch checkboxes that were part of this submission (marker),
      // so partial form posts never silently flip unrelated toggles.
      if (!form.has(`_checkbox_${key}`) && !form.has(key)) continue;
      await setSetting(c.env, key, form.get(key) === "1" ? "1" : "0");
      continue;
    }
    if (!form.has(key)) continue; // partial save: leave other settings alone
    const value = String(form.get(key) ?? "").trim();
    if (SECRET_SETTING_KEYS.has(key) && value === "") continue; // keep existing
    await setSetting(c.env, key, value);
  }
  return c.redirect("/admin/settings");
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

// Masked settings API (never returns plaintext secrets).
admin.get("/admin/api/settings", async (c) => {
  const s = await getSettings(c.env, SETTINGS_FORM_KEYS);
  const out: Record<string, string> = {};
  for (const key of SETTINGS_FORM_KEYS) {
    out[key] = SECRET_SETTING_KEYS.has(key) ? maskSecret(s[key] ?? "") : (s[key] ?? "");
  }
  return c.json(out);
});
