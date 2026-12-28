// REST API v1 (Increment I): Bearer API-key access to products,
// orders, customers and coupons for the owner's own integrations
// (scripts, Zapier-style tools, accounting sync). Keys are created in
// Admin -> API keys (lib/api_keys.ts).
//
// Conventions (documented in site/api-webhooks.html):
// - Auth: Authorization: Bearer ss_live_... on every request.
// - Scopes: 'read' for GET, 'write' for POST. Missing scope = 403.
// - Lists: { data: [...], pagination: { limit, offset, total } } with
//   ?limit (1-100, default 50) and ?offset (default 0).
// - Single/create: { data: {...} } (201 on create).
// - Errors: { error: { code, message } } with 400/401/403/404/409/429.
// - Rate limit: 120 requests/minute per key (429 + Retry-After).
// - Responses never contain secrets: no key hashes, no gateway payment
//   IDs, no saved-instrument IDs, no file storage keys.

import { Context, Hono } from "hono";
import { AppEnv, getSettings, slugify } from "../lib/core";
import { authenticateApiKey } from "../lib/api_keys";
import { rateLimit } from "../lib/security";
import { bumpCacheVersion } from "../lib/customize";
import { audit } from "../lib/security";
import { syncCouponPromotion } from "../lib/promotions";

export const apiV1 = new Hono<AppEnv>();

const RATE_LIMIT_PER_MINUTE = 120;

function apiError(
  c: Context<AppEnv>,
  status: 400 | 401 | 403 | 404 | 409 | 429,
  code: string,
  message: string,
): Response {
  return c.json({ error: { code, message } }, status);
}

interface Pagination {
  limit: number;
  offset: number;
}

function parsePagination(
  c: Context<AppEnv>,
): Pagination | { error: Response } {
  const limitRaw = c.req.query("limit");
  const offsetRaw = c.req.query("offset");
  const limit = limitRaw === undefined ? 50 : Number(limitRaw);
  const offset = offsetRaw === undefined ? 0 : Number(offsetRaw);
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    !Number.isInteger(offset) ||
    offset < 0
  ) {
    return {
      error: apiError(
        c,
        400,
        "invalid_pagination",
        "limit must be an integer 1-100 and offset an integer >= 0.",
      ),
    };
  }
  return { limit, offset };
}

// Auth + scope + rate-limit guard for every v1 route. The required
// scope is derived from the method: GET/HEAD need 'read', writes need
// 'write'.
apiV1.use("/api/v1/*", async (c, next) => {
  const auth = await authenticateApiKey(c.env, c.req.header("authorization"));
  if (!auth.ok) return apiError(c, auth.status, auth.code, auth.message);
  const rl = await rateLimit(
    c.env,
    "api_v1",
    auth.key.id,
    RATE_LIMIT_PER_MINUTE,
    60,
  );
  c.header("X-RateLimit-Limit", String(RATE_LIMIT_PER_MINUTE));
  c.header(
    "X-RateLimit-Remaining",
    String(Math.max(0, RATE_LIMIT_PER_MINUTE - rl.count)),
  );
  if (!rl.allowed) {
    c.header("Retry-After", String(rl.retryAfterSeconds));
    return apiError(
      c,
      429,
      "rate_limited",
      `Rate limit exceeded (${RATE_LIMIT_PER_MINUTE} requests/minute per key). Retry after ${rl.retryAfterSeconds}s.`,
    );
  }
  const required = ["GET", "HEAD"].includes(c.req.method) ? "read" : "write";
  if (!auth.scopes.includes(required)) {
    return apiError(
      c,
      403,
      "insufficient_scope",
      `This API key does not have the '${required}' scope.`,
    );
  }
  c.set("admin", { id: `api-key:${auth.key.id}`, email: `api-key:${auth.key.name}` });
  return next();
});

apiV1.get("/api/v1", (c) =>
  c.json({
    data: {
      name: "Shelfstack REST API",
      version: "v1",
      endpoints: [
        "GET /api/v1/products",
        "GET /api/v1/products/:id",
        "POST /api/v1/products",
        "GET /api/v1/orders",
        "GET /api/v1/orders/:id",
        "GET /api/v1/customers",
        "GET /api/v1/coupons",
        "POST /api/v1/coupons",
      ],
    },
  }),
);

// ---------- serializers (secret-free subsets) ----------

type Row = Record<string, unknown>;

function productJson(p: Row): Row {
  return {
    id: p.id,
    slug: p.slug,
    title: p.title,
    description: p.description,
    price_minor: p.price_minor,
    compare_at_minor: p.compare_at_minor,
    currency: p.currency,
    status: p.status,
    product_type: p.product_type,
    image_url: p.image_key ? `/media/${p.image_key}` : null,
    bump_product_id: p.bump_product_id,
    upsell_product_id: p.upsell_product_id,
    license_enabled: p.license_enabled === 1,
    lead_magnet_enabled: p.lead_magnet_enabled === 1,
    created_at: p.created_at,
    updated_at: p.updated_at,
  };
}

function orderJson(o: Row, items?: Row[]): Row {
  return {
    id: o.id,
    order_number: o.order_number,
    email: o.email,
    customer_id: o.customer_id,
    status: o.status,
    currency: o.currency,
    subtotal_minor: o.subtotal_minor,
    discount_minor: o.discount_minor,
    tax_minor: o.tax_minor ?? 0,
    total_minor: o.total_minor,
    refunded_minor: o.refunded_minor ?? 0,
    coupon_code: o.coupon_code,
    gateway: o.gateway,
    parent_order_id: o.parent_order_id ?? null,
    funnel_step: o.funnel_step || null,
    buyer_country: o.buyer_country || null,
    paid_at: o.paid_at,
    refunded_at: o.refunded_at,
    created_at: o.created_at,
    ...(items
      ? {
          items: items.map((i) => ({
            id: i.id,
            product_id: i.product_id,
            title: i.title_snapshot,
            price_minor: i.price_minor,
            is_bump: i.is_bump === 1,
          })),
        }
      : {}),
  };
}

function customerJson(cu: Row): Row {
  return {
    id: cu.id,
    email: cu.email,
    name: cu.name,
    orders_count: cu.orders_count,
    total_spent_minor: cu.total_spent_minor,
    created_at: cu.created_at,
    updated_at: cu.updated_at,
  };
}

function couponJson(cp: Row): Row {
  return {
    id: cp.id,
    code: cp.code,
    kind: cp.kind,
    value: cp.value,
    currency: cp.currency,
    active: cp.active === 1,
    max_redemptions: cp.max_redemptions,
    redemptions: cp.redemptions,
    expires_at: cp.expires_at,
    created_at: cp.created_at,
  };
}

async function listResponse(
  c: Context<AppEnv>,
  table: string,
  where: string,
  binds: unknown[],
  serialize: (row: Row) => Row,
): Promise<Response> {
  const page = parsePagination(c);
  if ("error" in page) return page.error;
  const totalRow = await c.env.DB.prepare(
    `SELECT COUNT(*) AS n FROM ${table} ${where}`,
  )
    .bind(...(binds as never[]))
    .first<{ n: number }>();
  const rows = await c.env.DB.prepare(
    `SELECT * FROM ${table} ${where}
     ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`,
  )
    .bind(...(binds as never[]), page.limit, page.offset)
    .all<Row>();
  return c.json({
    data: rows.results.map(serialize),
    pagination: {
      limit: page.limit,
      offset: page.offset,
      total: totalRow?.n ?? 0,
    },
  });
}

// ---------- products ----------

apiV1.get("/api/v1/products", async (c) => {
  const status = c.req.query("status") ?? "";
  if (status && !["draft", "active", "archived"].includes(status)) {
    return apiError(c, 400, "invalid_filter", "status must be draft, active or archived.");
  }
  return listResponse(
    c,
    "products",
    status ? "WHERE status = ?" : "",
    status ? [status] : [],
    productJson,
  );
});

apiV1.get("/api/v1/products/:id", async (c) => {
  const id = c.req.param("id");
  const row = await c.env.DB.prepare(
    "SELECT * FROM products WHERE id = ? OR slug = ?",
  )
    .bind(id, id)
    .first<Row>();
  if (!row) return apiError(c, 404, "not_found", "Product not found.");
  return c.json({ data: productJson(row) });
});

apiV1.post("/api/v1/products", async (c) => {
  const body = (await c.req.json().catch(() => null)) as Row | null;
  if (!body) return apiError(c, 400, "invalid_json", "Request body must be JSON.");
  const title = String(body.title ?? "").trim();
  if (!title || title.length > 200) {
    return apiError(c, 400, "validation_error", "title is required (max 200 characters).");
  }
  const slug = slugify(String(body.slug ?? title));
  if (!slug) {
    return apiError(c, 400, "validation_error", "slug could not be derived; provide a slug with letters or numbers.");
  }
  // price_minor (integer hundredths) is canonical; price (major units,
  // e.g. 19.99) is accepted as a convenience.
  let priceMinor: number | null = null;
  if (body.price_minor !== undefined) {
    priceMinor = Number(body.price_minor);
  } else if (body.price !== undefined) {
    priceMinor = Math.round(Number(body.price) * 100);
  }
  if (priceMinor === null || !Number.isInteger(priceMinor) || priceMinor < 0) {
    return apiError(c, 400, "validation_error", "Provide price_minor (integer >= 0) or price (number >= 0).");
  }
  const compareAt =
    body.compare_at_minor === undefined || body.compare_at_minor === null
      ? null
      : Number(body.compare_at_minor);
  if (compareAt !== null && (!Number.isInteger(compareAt) || compareAt < 0)) {
    return apiError(c, 400, "validation_error", "compare_at_minor must be an integer >= 0 or null.");
  }
  const status = String(body.status ?? "draft");
  if (!["draft", "active"].includes(status)) {
    return apiError(c, 400, "validation_error", "status must be draft or active.");
  }
  const settings = await getSettings(c.env, ["currency"]);
  const currency = String(body.currency ?? settings.currency ?? "USD")
    .trim()
    .toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    return apiError(c, 400, "validation_error", "currency must be a 3-letter code.");
  }
  const existing = await c.env.DB.prepare(
    "SELECT id FROM products WHERE slug = ?",
  )
    .bind(slug)
    .first<{ id: string }>();
  if (existing) {
    return apiError(c, 409, "slug_conflict", `A product with slug '${slug}' already exists.`);
  }
  const id = crypto.randomUUID();
  await c.env.DB.prepare(
    `INSERT INTO products
       (id, slug, title, description, benefits, price_minor,
        compare_at_minor, currency, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      slug,
      title,
      String(body.description ?? "").slice(0, 20000),
      String(body.benefits ?? "").slice(0, 5000),
      priceMinor,
      compareAt,
      currency,
      status,
    )
    .run();
  await bumpCacheVersion(c.env);
  await audit(c.env, c.get("admin")?.email ?? "api", "api_product_created", slug);
  const row = await c.env.DB.prepare("SELECT * FROM products WHERE id = ?")
    .bind(id)
    .first<Row>();
  return c.json({ data: productJson(row!) }, 201);
});

// ---------- orders / customers ----------

apiV1.get("/api/v1/orders", async (c) => {
  const status = c.req.query("status") ?? "";
  const email = (c.req.query("email") ?? "").trim().toLowerCase();
  if (
    status &&
    !["pending", "paid", "refunded", "failed", "cancelled"].includes(status)
  ) {
    return apiError(c, 400, "invalid_filter", "Unknown order status filter.");
  }
  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (status) {
    clauses.push("status = ?");
    binds.push(status);
  }
  if (email) {
    clauses.push("email = ?");
    binds.push(email);
  }
  return listResponse(
    c,
    "orders",
    clauses.length ? `WHERE ${clauses.join(" AND ")}` : "",
    binds,
    (row) => orderJson(row),
  );
});

apiV1.get("/api/v1/orders/:id", async (c) => {
  const id = c.req.param("id");
  const row = await c.env.DB.prepare(
    "SELECT * FROM orders WHERE id = ? OR order_number = ?",
  )
    .bind(id, id)
    .first<Row>();
  if (!row) return apiError(c, 404, "not_found", "Order not found.");
  const items = await c.env.DB.prepare(
    "SELECT * FROM order_items WHERE order_id = ? ORDER BY rowid",
  )
    .bind(String(row.id))
    .all<Row>();
  return c.json({ data: orderJson(row, items.results) });
});

apiV1.get("/api/v1/customers", async (c) => {
  const email = (c.req.query("email") ?? "").trim().toLowerCase();
  return listResponse(
    c,
    "customers",
    email ? "WHERE email = ?" : "",
    email ? [email] : [],
    customerJson,
  );
});

// ---------- coupons ----------

apiV1.get("/api/v1/coupons", async (c) =>
  listResponse(c, "coupons", "", [], couponJson),
);

apiV1.post("/api/v1/coupons", async (c) => {
  const body = (await c.req.json().catch(() => null)) as Row | null;
  if (!body) return apiError(c, 400, "invalid_json", "Request body must be JSON.");
  const code = String(body.code ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(code)) {
    return apiError(c, 400, "validation_error", "code must be 2-40 characters: letters, numbers, - or _.");
  }
  const kind = String(body.kind ?? "");
  if (kind !== "percent" && kind !== "fixed") {
    return apiError(c, 400, "validation_error", "kind must be 'percent' or 'fixed'.");
  }
  const value = Number(body.value);
  if (!Number.isInteger(value) || value <= 0) {
    return apiError(c, 400, "validation_error", "value must be a positive integer (percent 1-100, or fixed amount in minor units).");
  }
  if (kind === "percent" && value > 100) {
    return apiError(c, 400, "validation_error", "percent coupons cannot exceed 100.");
  }
  const settings = await getSettings(c.env, ["currency"]);
  const currency = String(body.currency ?? settings.currency ?? "USD")
    .trim()
    .toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    return apiError(c, 400, "validation_error", "currency must be a 3-letter code.");
  }
  const maxRedemptions =
    body.max_redemptions === undefined || body.max_redemptions === null
      ? null
      : Number(body.max_redemptions);
  if (
    maxRedemptions !== null &&
    (!Number.isInteger(maxRedemptions) || maxRedemptions < 1)
  ) {
    return apiError(c, 400, "validation_error", "max_redemptions must be a positive integer or null.");
  }
  let expiresAt: string | null = null;
  if (body.expires_at) {
    const parsed = new Date(String(body.expires_at));
    if (Number.isNaN(parsed.getTime())) {
      return apiError(c, 400, "validation_error", "expires_at must be an ISO date/time.");
    }
    expiresAt = parsed.toISOString().replace("T", " ").slice(0, 19);
  }
  const existing = await c.env.DB.prepare(
    "SELECT id FROM coupons WHERE code = ?",
  )
    .bind(code)
    .first<{ id: string }>();
  if (existing) {
    return apiError(c, 409, "code_conflict", `A coupon with code '${code}' already exists.`);
  }
  const id = crypto.randomUUID();
  await c.env.DB.prepare(
    `INSERT INTO coupons
       (id, code, kind, value, currency, active, max_redemptions, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      code,
      kind,
      value,
      currency,
      body.active === false ? 0 : 1,
      maxRedemptions,
      expiresAt,
    )
    .run();
  await syncCouponPromotion(c.env, id).catch(() => undefined);
  await audit(c.env, c.get("admin")?.email ?? "api", "api_coupon_created", code);
  const row = await c.env.DB.prepare("SELECT * FROM coupons WHERE id = ?")
    .bind(id)
    .first<Row>();
  return c.json({ data: couponJson(row!) }, 201);
});

// Unknown v1 routes keep the JSON error shape (after auth, so probing
// without a key still gets 401 rather than a route map).
apiV1.all("/api/v1/*", (c) =>
  apiError(c, 404, "not_found", "Unknown API endpoint. See GET /api/v1."),
);
