// Payment adapters behind one interface + idempotent order completion.
// Gateways: PayPal Orders API v2, Razorpay, and a clearly-labelled TEST
// gateway that only works when the test_mode setting is explicitly on.

import {
  Env,
  getSettings,
  hmacSha256Hex,
  randomToken,
  recordEvent,
  sha256Hex,
  timingSafeEqual,
} from "./core";
import { getComplianceSettings } from "./compliance";
import {
  DEFAULT_TEMPLATE_BODY,
  DEFAULT_TEMPLATE_SUBJECT,
  enqueueEmail,
  renderTemplate,
} from "./email";

export const PAYMENT_SETTING_KEYS = [
  "test_mode",
  "paypal_enabled",
  "paypal_mode", // sandbox | live
  "paypal_client_id",
  "paypal_client_secret",
  "paypal_webhook_id",
  "razorpay_enabled",
  "razorpay_key_id",
  "razorpay_key_secret",
  "razorpay_webhook_secret",
  "meta_pixel_id",
  "meta_capi_token",
];

export interface OrderRow {
  id: string;
  order_number: string;
  email: string;
  status: string;
  currency: string;
  subtotal_minor: number;
  discount_minor: number;
  total_minor: number;
  coupon_code: string | null;
  gateway: string;
  gateway_order_id: string | null;
  checkout_session_id: string | null;
  tax_minor: number;
  tax_rate_percent: number;
  tax_label: string;
  prices_include_tax: number;
  terms_accepted_at: string | null;
  terms_policy_version: number | null;
  terms_policy_hash: string;
  consent_given: number | null;
  ref: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  created_at: string;
}

export async function getOrder(env: Env, id: string): Promise<OrderRow | null> {
  return env.DB.prepare("SELECT * FROM orders WHERE id = ?")
    .bind(id)
    .first<OrderRow>();
}

export async function availableGateways(
  env: Env,
  currency: string,
): Promise<Array<{ id: string; label: string }>> {
  const s = await getSettings(env, PAYMENT_SETTING_KEYS);
  const out: Array<{ id: string; label: string }> = [];
  if (s.paypal_enabled === "1" && s.paypal_client_id && s.paypal_client_secret) {
    out.push({ id: "paypal", label: "PayPal / Card" });
  }
  if (
    s.razorpay_enabled === "1" &&
    s.razorpay_key_id &&
    s.razorpay_key_secret &&
    currency === "INR"
  ) {
    out.push({ id: "razorpay", label: "UPI / Card / Netbanking (Razorpay)" });
  }
  if (s.test_mode === "1") {
    out.push({ id: "test", label: "TEST gateway (no real money)" });
  }
  return out;
}

// ---------- delivery grants + email ----------

export async function createGrantsAndEmail(
  env: Env,
  order: OrderRow,
  origin: string,
  idempotencySuffix: string,
): Promise<Array<{ filename: string; url: string }>> {
  const items = await env.DB.prepare(
    "SELECT id, product_id, title_snapshot FROM order_items WHERE order_id = ?",
  )
    .bind(order.id)
    .all<{ id: string; product_id: string; title_snapshot: string }>();
  const links: Array<{ filename: string; url: string }> = [];
  const expires = new Date(Date.now() + 72 * 3600_000)
    .toISOString()
    .replace("T", " ")
    .slice(0, 19);
  for (const item of items.results) {
    const files = await env.DB.prepare(
      "SELECT id, filename FROM product_files WHERE product_id = ?",
    )
      .bind(item.product_id)
      .all<{ id: string; filename: string }>();
    for (const file of files.results) {
      const token = randomToken(32);
      await env.DB.prepare(
        `INSERT INTO download_grants
           (id, order_id, order_item_id, product_file_id, token_hash, max_downloads, expires_at)
         VALUES (?, ?, ?, ?, ?, 5, ?)`,
      )
        .bind(
          crypto.randomUUID(),
          order.id,
          item.id,
          file.id,
          await sha256Hex(token),
          expires,
        )
        .run();
      links.push({ filename: file.filename, url: `${origin}/download/${token}` });
    }
  }

  const s = await getSettings(env, [
    "store_name",
    "email_template_subject",
    "email_template_body",
  ]);
  const biz = await getComplianceSettings(env);
  const fmt = (minor: number) =>
    `${order.currency} ${(minor / 100).toFixed(2)}`;
  const vars: Record<string, string> = {
    store_name: s.store_name || "My Store",
    customer_name: order.email.split("@")[0],
    customer_email: order.email,
    order_number: order.order_number,
    download_links: links.map((l) => `${l.filename}: ${l.url}`).join("\n"),
    business_name: biz.businessName,
    business_tax_id: biz.businessTaxId,
    business_address: biz.businessAddress,
    tax_label: order.tax_label || biz.taxLabel,
    tax_amount: fmt(order.tax_minor ?? 0),
    order_total: fmt(order.total_minor),
  };
  let textBody = renderTemplate(
    s.email_template_body || DEFAULT_TEMPLATE_BODY,
    vars,
  );
  // Invoice/business details footer, unless the seller's template already
  // includes them via variables.
  if (
    (biz.businessName || biz.businessTaxId || biz.businessAddress) &&
    !(s.email_template_body || "").includes("{{business_")
  ) {
    const lines = [
      "",
      "---",
      biz.businessName ? `Seller: ${biz.businessName}` : "",
      biz.businessAddress ? biz.businessAddress : "",
      biz.businessTaxId ? `Tax ID: ${biz.businessTaxId}` : "",
      `Order ${order.order_number} total: ${fmt(order.total_minor)}` +
        (order.tax_minor
          ? ` (${order.prices_include_tax ? "includes" : "plus"} ${order.tax_label || biz.taxLabel} ${fmt(order.tax_minor)} at ${order.tax_rate_percent}%)`
          : ""),
    ].filter(Boolean);
    textBody += `\n${lines.join("\n")}`;
  }
  await enqueueEmail(env, {
    idempotencyKey: `delivery:${order.id}:${idempotencySuffix}`,
    to: order.email,
    subject: renderTemplate(s.email_template_subject || DEFAULT_TEMPLATE_SUBJECT, vars),
    textBody,
    kind: "transactional",
    orderId: order.id,
  });
  return links;
}

async function sendMetaCapiPurchase(env: Env, order: OrderRow): Promise<void> {
  // Consent: when the banner is enabled, server-side Purchase measurement
  // only fires if the buyer accepted at checkout (consent_given = 1).
  // Declined or unknown consent means no CAPI event. When the seller has
  // disabled the banner, CAPI fires as before.
  const compliance = await getComplianceSettings(env);
  if (compliance.consentBannerEnabled && order.consent_given !== 1) return;
  const s = await getSettings(env, ["meta_pixel_id", "meta_capi_token"]);
  if (!s.meta_pixel_id || !s.meta_capi_token) return;
  try {
    await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(s.meta_pixel_id)}/events?access_token=${encodeURIComponent(s.meta_capi_token)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          data: [
            {
              event_name: "Purchase",
              event_time: Math.floor(Date.now() / 1000),
              event_id: order.id,
              action_source: "website",
              user_data: { em: [await sha256Hex(order.email.toLowerCase())] },
              custom_data: {
                currency: order.currency,
                value: order.total_minor / 100,
                order_id: order.order_number,
              },
            },
          ],
        }),
      },
    );
  } catch {
    // Analytics must never break order completion.
  }
}

// Idempotent: safe to call from return URL, webhook, and retries.
export async function completeOrder(
  env: Env,
  orderId: string,
  gateway: string,
  gatewayPaymentId: string,
  origin: string,
): Promise<{ alreadyPaid: boolean; order: OrderRow | null }> {
  const order = await getOrder(env, orderId);
  if (!order) return { alreadyPaid: false, order: null };
  if (order.status === "paid") return { alreadyPaid: true, order };

  const now = new Date().toISOString().replace("T", " ").slice(0, 19);
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE orders SET status = 'paid', gateway = ?, gateway_payment_id = ?,
         paid_at = ?, updated_at = datetime('now') WHERE id = ? AND status != 'paid'`,
    ).bind(gateway, gatewayPaymentId, now, order.id),
    env.DB.prepare(
      `INSERT INTO payments (id, order_id, gateway, gateway_payment_id, status, amount_minor, currency)
       VALUES (?, ?, ?, ?, 'paid', ?, ?)`,
    ).bind(
      crypto.randomUUID(),
      order.id,
      gateway,
      gatewayPaymentId,
      order.total_minor,
      order.currency,
    ),
  ]);

  // Customer upsert + totals.
  const existing = await env.DB.prepare(
    "SELECT id FROM customers WHERE email = ?",
  )
    .bind(order.email)
    .first<{ id: string }>();
  if (existing) {
    await env.DB.prepare(
      `UPDATE customers SET orders_count = orders_count + 1,
         total_spent_minor = total_spent_minor + ?, updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(order.total_minor, existing.id)
      .run();
    await env.DB.prepare("UPDATE orders SET customer_id = ? WHERE id = ?")
      .bind(existing.id, order.id)
      .run();
  } else {
    const customerId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO customers (id, email, orders_count, total_spent_minor) VALUES (?, ?, 1, ?)",
      ).bind(customerId, order.email, order.total_minor),
      env.DB.prepare("UPDATE orders SET customer_id = ? WHERE id = ?").bind(
        customerId,
        order.id,
      ),
    ]);
  }

  if (order.coupon_code) {
    await env.DB.prepare(
      "UPDATE coupons SET redemptions = redemptions + 1 WHERE code = ?",
    )
      .bind(order.coupon_code)
      .run();
  }
  if (order.checkout_session_id) {
    await env.DB.prepare(
      "UPDATE checkout_sessions SET status = 'converted', updated_at = datetime('now') WHERE id = ?",
    )
      .bind(order.checkout_session_id)
      .run();
  }

  const paidOrder = (await getOrder(env, order.id)) ?? order;
  await createGrantsAndEmail(env, paidOrder, origin, "initial");
  const compliance = await getComplianceSettings(env);
  if (!compliance.consentBannerEnabled || paidOrder.consent_given === 1) {
    await recordEvent(env, {
    event_type: "purchase",
    order_id: order.id,
    value_minor: order.total_minor,
    currency: order.currency,
    attribution: {
      ref: order.ref,
      utm_source: order.utm_source,
      utm_medium: order.utm_medium,
      utm_campaign: order.utm_campaign,
    },
    meta: { gateway, order_number: order.order_number },
    });
  }
  await sendMetaCapiPurchase(env, paidOrder);
  return { alreadyPaid: false, order: paidOrder };
}

// ---------- PayPal ----------

function paypalBase(mode: string): string {
  return mode === "live"
    ? "https://api-m.paypal.com"
    : "https://api-m.sandbox.paypal.com";
}

async function paypalAccessToken(s: Record<string, string>): Promise<string> {
  const res = await fetch(`${paypalBase(s.paypal_mode)}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${s.paypal_client_id}:${s.paypal_client_secret}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string };
  if (!res.ok || !data.access_token) {
    throw new Error(`PayPal auth failed (HTTP ${res.status}). Check client ID/secret and sandbox/live mode.`);
  }
  return data.access_token;
}

export async function paypalCreateOrder(
  env: Env,
  order: OrderRow,
  origin: string,
): Promise<{ gatewayOrderId: string; approveUrl: string }> {
  const s = await getSettings(env, PAYMENT_SETTING_KEYS);
  const token = await paypalAccessToken(s);
  const res = await fetch(`${paypalBase(s.paypal_mode)}/v2/checkout/orders`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "PayPal-Request-Id": order.id,
    },
    body: JSON.stringify({
      intent: "CAPTURE",
      purchase_units: [
        {
          custom_id: order.id,
          invoice_id: order.order_number,
          amount: {
            currency_code: order.currency,
            value: (order.total_minor / 100).toFixed(2),
          },
        },
      ],
      payment_source: {
        paypal: {
          experience_context: {
            return_url: `${origin}/checkout/paypal/return?order=${order.id}`,
            cancel_url: `${origin}/checkout/cancelled?order=${order.id}`,
            user_action: "PAY_NOW",
            shipping_preference: "NO_SHIPPING",
          },
        },
      },
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    id?: string;
    links?: Array<{ rel: string; href: string }>;
    message?: string;
  };
  const approveUrl = data.links?.find((l) => l.rel === "approve")?.href;
  if (!res.ok || !data.id || !approveUrl) {
    throw new Error(`PayPal create order failed: ${data.message ?? res.status}`);
  }
  return { gatewayOrderId: data.id, approveUrl };
}

export async function paypalCaptureOrder(
  env: Env,
  gatewayOrderId: string,
): Promise<{ status: string; captureId: string; customId: string }> {
  const s = await getSettings(env, PAYMENT_SETTING_KEYS);
  const token = await paypalAccessToken(s);
  const res = await fetch(
    `${paypalBase(s.paypal_mode)}/v2/checkout/orders/${encodeURIComponent(gatewayOrderId)}/capture`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    },
  );
  const data = (await res.json().catch(() => ({}))) as {
    status?: string;
    purchase_units?: Array<{
      custom_id?: string;
      payments?: { captures?: Array<{ id: string; status: string }> };
    }>;
    message?: string;
  };
  const unit = data.purchase_units?.[0];
  const capture = unit?.payments?.captures?.[0];
  return {
    status: capture?.status ?? data.status ?? "UNKNOWN",
    captureId: capture?.id ?? "",
    customId: unit?.custom_id ?? "",
  };
}

export async function paypalVerifyWebhook(
  env: Env,
  headers: Headers,
  rawBody: string,
): Promise<boolean> {
  const s = await getSettings(env, PAYMENT_SETTING_KEYS);
  if (!s.paypal_webhook_id) return false;
  try {
    const token = await paypalAccessToken(s);
    const res = await fetch(
      `${paypalBase(s.paypal_mode)}/v1/notifications/verify-webhook-signature`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          auth_algo: headers.get("paypal-auth-algo"),
          cert_url: headers.get("paypal-cert-url"),
          transmission_id: headers.get("paypal-transmission-id"),
          transmission_sig: headers.get("paypal-transmission-sig"),
          transmission_time: headers.get("paypal-transmission-time"),
          webhook_id: s.paypal_webhook_id,
          webhook_event: JSON.parse(rawBody),
        }),
      },
    );
    const data = (await res.json().catch(() => ({}))) as {
      verification_status?: string;
    };
    return data.verification_status === "SUCCESS";
  } catch {
    return false;
  }
}

// ---------- Razorpay ----------

export async function razorpayCreateOrder(
  env: Env,
  order: OrderRow,
): Promise<{ gatewayOrderId: string; keyId: string }> {
  const s = await getSettings(env, PAYMENT_SETTING_KEYS);
  const res = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${s.razorpay_key_id}:${s.razorpay_key_secret}`)}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: order.total_minor,
      currency: order.currency,
      receipt: order.order_number,
      notes: { order_id: order.id },
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    id?: string;
    error?: { description?: string };
  };
  if (!res.ok || !data.id) {
    throw new Error(
      `Razorpay create order failed: ${data.error?.description ?? res.status}`,
    );
  }
  return { gatewayOrderId: data.id, keyId: s.razorpay_key_id };
}

export async function razorpayVerifyPaymentSignature(
  env: Env,
  razorpayOrderId: string,
  razorpayPaymentId: string,
  signature: string,
): Promise<boolean> {
  const s = await getSettings(env, PAYMENT_SETTING_KEYS);
  if (!s.razorpay_key_secret) return false;
  const expected = await hmacSha256Hex(
    s.razorpay_key_secret,
    `${razorpayOrderId}|${razorpayPaymentId}`,
  );
  return timingSafeEqual(expected, signature);
}

export async function razorpayVerifyWebhook(
  env: Env,
  rawBody: string,
  signature: string,
): Promise<boolean> {
  const s = await getSettings(env, PAYMENT_SETTING_KEYS);
  if (!s.razorpay_webhook_secret) return false;
  const expected = await hmacSha256Hex(s.razorpay_webhook_secret, rawBody);
  return timingSafeEqual(expected, signature);
}
