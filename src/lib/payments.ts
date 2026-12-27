// Order completion + delivery, and the gateway registry.
// Adapters live in lib/paypal.ts, lib/razorpay.ts, lib/stripe.ts and
// lib/phonepe.ts; the TEST gateway only works when the test_mode
// setting is explicitly on. Completion is idempotent: safe to call
// from return URLs, webhooks, funnel accepts and retries.

import {
  Env,
  getSettings,
  randomToken,
  recordEvent,
  sha256Hex,
} from "./core";
import { getComplianceSettings } from "./compliance";
import {
  DEFAULT_TEMPLATE_BODY,
  DEFAULT_TEMPLATE_SUBJECT,
  enqueueEmail,
  renderEmailTemplate,
  renderTemplate,
} from "./email";
import { dispatchServerPurchase } from "./integrations";
import { esc } from "./core";
import { PAYPAL_SETTING_KEYS, paypalConfigured } from "./paypal";
import { RAZORPAY_SETTING_KEYS, razorpayConfigured } from "./razorpay";
import { STRIPE_SETTING_KEYS, stripeConfigured } from "./stripe";
import { PHONEPE_SETTING_KEYS, phonepeConfigured } from "./phonepe";
import { reorderUrl } from "./customize";
import { gatewaySupportsCurrency } from "./geo";
import {
  ensureLicenseAssignments,
  listOrderLicenseKeys,
} from "./licenses";
import { convertLeadsForOrder } from "./leads";
import { ensureWatermarkJobs } from "./watermark";
import { emitOrderEvent } from "./outbound";
import {
  ensureFunnelSession,
  funnelUrl,
  nextStep,
  resolveOffers,
  rootProductForOrder,
} from "./funnel";

export {
  paypalCaptureOrder,
  paypalCreateOrder,
  paypalVerifyWebhook,
} from "./paypal";
export {
  razorpayCreateOrder,
  razorpayVerifyPaymentSignature,
  razorpayVerifyWebhook,
} from "./razorpay";
export { postPaymentUrl, thankYouUrl } from "./funnel";

export const PAYMENT_SETTING_KEYS = [
  "test_mode",
  ...PAYPAL_SETTING_KEYS,
  ...RAZORPAY_SETTING_KEYS,
  ...STRIPE_SETTING_KEYS,
  ...PHONEPE_SETTING_KEYS,
  "funnel_link_hours",
  "meta_pixel_id",
  "meta_capi_token",
];

export interface OrderRow {
  id: string;
  order_number: string;
  customer_id: string | null;
  email: string;
  status: string;
  currency: string;
  subtotal_minor: number;
  discount_minor: number;
  total_minor: number;
  coupon_code: string | null;
  gateway: string;
  gateway_order_id: string | null;
  gateway_payment_id: string | null;
  checkout_session_id: string | null;
  tax_minor: number;
  tax_rate_percent: number;
  tax_label: string;
  prices_include_tax: number;
  terms_accepted_at: string | null;
  terms_policy_version: number | null;
  terms_policy_hash: string;
  consent_given: number | null;
  ga_client_id: string;
  buyer_country: string;
  country_group: string;
  pricing_rule_id: string | null;
  pricing_source: string;
  ref: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  parent_order_id: string | null;
  funnel_step: string;
  variant: string;
  refunded_minor: number;
  stripe_customer_id: string;
  stripe_payment_method_id: string;
  paypal_vault_id: string;
  recovered_from_session_id: string | null;
  paid_at: string | null;
  refunded_at: string | null;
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
  if (stripeConfigured(s)) {
    out.push({ id: "stripe", label: "Card (Stripe)" });
  }
  if (paypalConfigured(s)) {
    out.push({ id: "paypal", label: "PayPal / Card" });
  }
  if (razorpayConfigured(s) && gatewaySupportsCurrency("razorpay", currency)) {
    out.push({ id: "razorpay", label: "UPI / Card / Netbanking (Razorpay)" });
  }
  if (phonepeConfigured(s) && gatewaySupportsCurrency("phonepe", currency)) {
    out.push({ id: "phonepe", label: "UPI / Card (PhonePe)" });
  }
  if (s.test_mode === "1") {
    out.push({ id: "test", label: "TEST gateway (no real money)" });
  }
  return out;
}

// ---------- delivery grants + email ----------

// Files delivered for one order item. Bundles deliver their own files
// plus every included product's files (one level only — bundle-in-
// bundle is prevented in admin, and nested expansion is refused here
// too so legacy data can never loop).
export interface DeliverableFile {
  id: string;
  filename: string;
  contentType: string;
  // Product that owns the file (an included product, for bundles).
  ownerProductId: string;
  // PDF watermarking applies when the file's owning product OR the
  // purchased product (e.g. a bundle) has the toggle on.
  watermarkEnabled: boolean;
}

export async function deliverableFilesForItem(
  env: Env,
  productId: string,
): Promise<DeliverableFile[]> {
  const product = await env.DB.prepare(
    "SELECT id, product_type, bundle_product_ids, pdf_watermark_enabled FROM products WHERE id = ?",
  )
    .bind(productId)
    .first<{
      id: string;
      product_type: string;
      bundle_product_ids: string;
      pdf_watermark_enabled: number;
    }>();
  const productIds = [productId];
  if (product?.product_type === "bundle") {
    try {
      const included = JSON.parse(product.bundle_product_ids || "[]") as unknown;
      if (Array.isArray(included)) {
        for (const id of included) {
          if (typeof id === "string" && id !== productId) productIds.push(id);
        }
      }
    } catch {
      // Malformed bundle list: deliver the bundle's own files only.
    }
  }
  const seen = new Set<string>();
  const files: DeliverableFile[] = [];
  for (const pid of productIds) {
    const rows = await env.DB.prepare(
      `SELECT f.id, f.filename, f.content_type, p.pdf_watermark_enabled
       FROM product_files f JOIN products p ON p.id = f.product_id
       WHERE f.product_id = ? ORDER BY f.created_at`,
    )
      .bind(pid)
      .all<{
        id: string;
        filename: string;
        content_type: string;
        pdf_watermark_enabled: number;
      }>();
    for (const file of rows.results) {
      if (seen.has(file.id)) continue;
      seen.add(file.id);
      files.push({
        id: file.id,
        filename: file.filename,
        contentType: file.content_type,
        ownerProductId: pid,
        watermarkEnabled:
          file.pdf_watermark_enabled === 1 ||
          product?.pdf_watermark_enabled === 1,
      });
    }
  }
  return files;
}

// Watermark job inputs for a whole order (all items, deduped by
// order item + file). Used on completion retries; the initial path
// collects the same list while creating download grants.
export async function watermarkFilesForOrder(
  env: Env,
  orderId: string,
): Promise<Array<{
  orderItemId: string;
  productId: string | null;
  productFileId: string;
  filename: string;
  contentType: string;
  watermarkEnabled: boolean;
}>> {
  const items = await env.DB.prepare(
    "SELECT id, product_id FROM order_items WHERE order_id = ?",
  )
    .bind(orderId)
    .all<{ id: string; product_id: string }>();
  const out = [];
  const seen = new Set<string>();
  for (const item of items.results) {
    if (!item.product_id) continue;
    for (const file of await deliverableFilesForItem(env, item.product_id)) {
      const key = `${item.id}:${file.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        orderItemId: item.id,
        productId: file.ownerProductId,
        productFileId: file.id,
        filename: file.filename,
        contentType: file.contentType,
        watermarkEnabled: file.watermarkEnabled,
      });
    }
  }
  return out;
}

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
  const grantedFileIds = new Set<string>();
  const watermarkFiles: Awaited<ReturnType<typeof watermarkFilesForOrder>> = [];
  const expires = new Date(Date.now() + 72 * 3600_000)
    .toISOString()
    .replace("T", " ")
    .slice(0, 19);
  for (const item of items.results) {
    const files = await deliverableFilesForItem(env, item.product_id);
    for (const file of files) {
      if (grantedFileIds.has(file.id)) continue;
      grantedFileIds.add(file.id);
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
      watermarkFiles.push({
        orderItemId: item.id,
        productId: file.ownerProductId,
        productFileId: file.id,
        filename: file.filename,
        contentType: file.contentType,
        watermarkEnabled: file.watermarkEnabled,
      });
    }
  }

  // License keys assigned to this order (ensureLicenseAssignments ran
  // at completion; pending slots are reported honestly, never faked).
  const licenseKeys = await listOrderLicenseKeys(env, order.id).catch(() => []);
  const licenseText = licenseKeys
    .map((k) =>
      k.key
        ? `${k.productTitle}: ${k.key}${k.expiresAt ? ` (expires ${k.expiresAt.slice(0, 10)})` : ""}`
        : k.status === "pending"
          ? `${k.productTitle}: license key pending — we will email it shortly.`
          : `${k.productTitle}: license ${k.status}.`,
    )
    .join("\n");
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
    reorder_url: await reorderUrl(env, origin, order.id),
    license_keys: licenseText,
  };
  const rendered = renderEmailTemplate(
    s.email_template_body || DEFAULT_TEMPLATE_BODY,
    vars,
    links,
  );
  let textBody = rendered.text;
  let htmlBody = rendered.html;
  const appendExtra = (text: string) => {
    textBody += text;
    if (htmlBody) {
      htmlBody = htmlBody.replace(
        /<\/div>$/,
        `<p>${esc(text.trim()).replaceAll("\n", "<br>")}</p></div>`,
      );
    }
  };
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
    appendExtra(`\n${lines.join("\n")}`);
  }
  if (licenseText && !(s.email_template_body || "").includes("{{license_keys}}")) {
    appendExtra(`\n\n---\nYour license key(s):\n${licenseText}`);
  }
  // PDF watermarking: queue buyer-stamped copies now; the same
  // download links serve the stamped copy once ready and the
  // original until then, so the buyer is never blocked.
  const watermarkJobs = await ensureWatermarkJobs(env, order, watermarkFiles)
    .catch(() => []);
  if (watermarkJobs.some((j) => j.status === "ready")) {
    appendExtra("\n\nYour PDF download is personalised with your email and order number.");
  } else if (
    watermarkJobs.some((j) => j.status === "pending" || j.status === "processing")
  ) {
    appendExtra("\n\nYour personalised PDF copy (stamped with your email and order number) is being prepared. You can download right away; the same link will serve the stamped copy once it is ready.");
  }
  // Funnel offers also travel by email, so buyers who closed the tab
  // (webhook-completed orders) still see them. Optional, expiring.
  if (!order.parent_order_id && !order.funnel_step) {
    try {
      const session = await ensureFunnelSession(env, order);
      if (session) {
        const root = session.root_product_id
          ? await rootProductForOrder(env, order.id)
          : null;
        const offers = root
          ? await resolveOffers(env, root, order.currency, {
              country: order.buyer_country ?? "",
              group: (order.country_group || "UNKNOWN") as never,
            })
          : {};
        if (nextStep(session, offers) !== "thank_you" || offers.cross_sell) {
          const link = await funnelUrl(env, origin, session);
          appendExtra(`\n\n---\nOptional add-ons picked for your order (link expires ${session.expires_at} UTC): ${link}`);
        }
      }
    } catch {
      // Funnel link is best-effort; delivery email must still send.
    }
  }
  // One-click reorder link (signed, 90 days): back to a prefilled
  // checkout for the same product. Appended unless the seller's
  // template already places {{reorder_url}} itself.
  if (!(s.email_template_body || "").includes("{{reorder_url}}")) {
    appendExtra(`\n\n---\nWant another copy or buying as a gift? Reorder in one click (link valid 90 days): ${vars.reorder_url}`);
  }
  await enqueueEmail(env, {
    idempotencyKey: `delivery:${order.id}:${idempotencySuffix}`,
    to: order.email,
    subject: renderTemplate(s.email_template_subject || DEFAULT_TEMPLATE_SUBJECT, vars),
    textBody,
    htmlBody,
    kind: "transactional",
    orderId: order.id,
  });
  return links;
}

export interface SavedInstrument {
  stripeCustomerId?: string;
  stripePaymentMethodId?: string;
  paypalVaultId?: string;
}

// Idempotent: safe to call from return URL, webhook, funnel and retries.
export async function completeOrder(
  env: Env,
  orderId: string,
  gateway: string,
  gatewayPaymentId: string,
  origin: string,
  saved: SavedInstrument = {},
): Promise<{ alreadyPaid: boolean; order: OrderRow | null }> {
  const order = await getOrder(env, orderId);
  if (!order) return { alreadyPaid: false, order: null };
  if (order.status === "paid") {
    // Still record saved-instrument IDs learned late (e.g. webhook
    // after return URL) so one-click stays available.
    await saveInstrumentIds(env, order, saved);
    // License assignment is idempotent; a retry after a crash between
    // payment and assignment fills any missing slots.
    await ensureLicenseAssignments(env, order).catch(() => undefined);
    await convertLeadsForOrder(env, order).catch(() => undefined);
    await ensureWatermarkJobs(env, order, await watermarkFilesForOrder(env, order.id))
      .catch(() => undefined);
    return { alreadyPaid: true, order: (await getOrder(env, orderId)) ?? order };
  }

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
  await saveInstrumentIds(env, order, saved);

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
  // Assign license keys before the delivery email so the keys travel
  // with the download links. Failure here must not lose the order:
  // pending slots surface in admin and fill on retry/resend.
  await ensureLicenseAssignments(env, paidOrder).catch(() => undefined);
  await createGrantsAndEmail(env, paidOrder, origin, "initial");
  const compliance = await getComplianceSettings(env);
  const analyticsAllowed =
    !compliance.consentBannerEnabled || paidOrder.consent_given === 1;
  if (analyticsAllowed) {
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
      meta: {
        gateway,
        order_number: order.order_number,
        funnel_step: order.funnel_step || undefined,
        parent_order_id: order.parent_order_id ?? undefined,
        buyer_country: order.buyer_country || undefined,
        country_group: order.country_group || undefined,
      },
      variant: order.variant,
    });
  }
  // Abandoned-checkout recovery attribution.
  if (order.recovered_from_session_id) {
    const recovered = await env.DB.prepare(
      `UPDATE checkout_sessions
       SET status = 'converted', recovered_order_id = ?, updated_at = datetime('now')
       WHERE id = ? AND recovered_order_id IS NULL`,
    )
      .bind(order.id, order.recovered_from_session_id)
      .run();
    if ((recovered.meta.changes ?? 0) > 0 && analyticsAllowed) {
      await recordEvent(env, {
        event_type: "abandoned_recovered",
        order_id: order.id,
        value_minor: order.total_minor,
        currency: order.currency,
        meta: { checkout_session_id: order.recovered_from_session_id },
      });
    }
  }
  // Server-side Purchase: Meta CAPI + GA4 Measurement Protocol,
  // consent-gated, deduped, health-logged (lib/integrations.ts).
  await convertLeadsForOrder(env, paidOrder).catch(() => undefined);
  await dispatchServerPurchase(env, paidOrder).catch(() => undefined);
  // Outbound webhook (Increment I): fresh transition only; the emit
  // itself is deduped per order, so caller retries cannot double-send.
  await emitOrderEvent(env, "order.paid", order.id).catch(() => undefined);
  return { alreadyPaid: false, order: paidOrder };
}

async function saveInstrumentIds(
  env: Env,
  order: OrderRow,
  saved: SavedInstrument,
): Promise<void> {
  const stripeCustomerId = saved.stripeCustomerId ?? "";
  const stripePaymentMethodId = saved.stripePaymentMethodId ?? "";
  const paypalVaultId = saved.paypalVaultId ?? "";
  if (!stripeCustomerId && !stripePaymentMethodId && !paypalVaultId) return;
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE orders SET
         stripe_customer_id = CASE WHEN ? != '' THEN ? ELSE stripe_customer_id END,
         stripe_payment_method_id = CASE WHEN ? != '' THEN ? ELSE stripe_payment_method_id END,
         paypal_vault_id = CASE WHEN ? != '' THEN ? ELSE paypal_vault_id END
       WHERE id = ?`,
    ).bind(
      stripeCustomerId, stripeCustomerId,
      stripePaymentMethodId, stripePaymentMethodId,
      paypalVaultId, paypalVaultId,
      order.id,
    ),
    env.DB.prepare(
      `UPDATE customers SET
         stripe_customer_id = CASE WHEN ? != '' THEN ? ELSE stripe_customer_id END,
         stripe_payment_method_id = CASE WHEN ? != '' THEN ? ELSE stripe_payment_method_id END,
         paypal_vault_id = CASE WHEN ? != '' THEN ? ELSE paypal_vault_id END,
         updated_at = datetime('now')
       WHERE email = ?`,
    ).bind(
      stripeCustomerId, stripeCustomerId,
      stripePaymentMethodId, stripePaymentMethodId,
      paypalVaultId, paypalVaultId,
      order.email,
    ),
  ]);
}
