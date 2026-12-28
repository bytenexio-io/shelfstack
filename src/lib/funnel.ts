// Funnel engine: post-purchase one-click upsell -> downsell (on
// decline) -> second upsell -> thank-you cross-sell.
//
// Flow state lives in funnel_sessions (one per paid parent order),
// reached through a signed, expiring link. Each accepted offer is its
// own order linked via parent_order_id + funnel_step, with a partial
// unique index so double-clicks cannot create (or charge) twice.
// Delivery grants + email for accepted offers come from the normal
// order-completion path.
//
// Charging: Stripe saved card (off-session) and PayPal vault token
// charge in one click; the TEST gateway simulates it. Razorpay,
// PhonePe, and saved-instrument misses fall back to a prefilled
// second checkout for the child order, still linked to the parent.
// Offers are priced in the parent order's currency: the configured
// offer price (in the offer product's base currency) goes through the
// same geo resolution as a normal purchase, with the parent order's
// country and currency forced, so a PPP buyer sees PPP funnel prices
// and a currency switcher buyer sees converted ones. Offers that
// cannot be priced in the order currency (no rule, no exchange rate)
// or are inactive are skipped rather than charged wrong.

import {
  Env,
  getSetting,
  getSettings,
  hmacSha256Hex,
  recordEvent,
  timingSafeEqual,
} from "./core";
import { computeTax, getComplianceSettings } from "./compliance";
import { emitOrderEvent } from "./outbound";
import { releaseStock, reserveStock } from "./inventory";
import { paypalChargeVault, paypalCreateOrder } from "./paypal";
import { razorpayCreateOrder } from "./razorpay";
import {
  stripeChargeSavedCard,
  stripeCreateCheckoutSession,
} from "./stripe";
import { phonepeCreatePayment } from "./phonepe";
import { cashfreeCreateOrder } from "./cashfree";
import {
  CountryGroup,
  GeoContext,
  getGeoSettings,
  resolvePrice,
} from "./geo";

export type FunnelStep = "upsell" | "downsell" | "upsell2" | "cross_sell";

export interface FunnelProduct {
  id: string;
  slug: string;
  title: string;
  description: string;
  price_minor: number;
  currency: string;
  status: string;
  image_key: string | null;
  image_alt: string;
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
}

export interface FunnelOffer {
  step: FunnelStep;
  product: FunnelProduct;
  priceMinor: number;
  headline: string;
  pricingRuleId?: string | null;
  pricingSource?: string;
}

export interface FunnelSession {
  id: string;
  parent_order_id: string;
  root_product_id: string | null;
  email: string;
  gateway: string;
  upsell_status: string;
  downsell_status: string;
  upsell2_status: string;
  cross_sell_status: string;
  expires_at: string;
  created_at: string;
}

export interface ParentOrder {
  id: string;
  order_number: string;
  email: string;
  status: string;
  currency: string;
  total_minor: number;
  gateway: string;
  consent_given: number | null;
  terms_accepted_at: string | null;
  terms_policy_version: number | null;
  terms_policy_hash: string;
  ref: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  parent_order_id: string | null;
  funnel_step: string;
  stripe_customer_id: string;
  stripe_payment_method_id: string;
  paypal_vault_id: string;
  customer_phone?: string;
  buyer_country?: string;
  country_group?: string;
  pricing_rule_id?: string | null;
  pricing_source?: string;
}

const STEP_COLUMNS: Record<FunnelStep, string> = {
  upsell: "upsell_status",
  downsell: "downsell_status",
  upsell2: "upsell2_status",
  cross_sell: "cross_sell_status",
};

export function stepStatus(session: FunnelSession, step: FunnelStep): string {
  return session[STEP_COLUMNS[step] as keyof FunnelSession] as string;
}

async function loadProduct(env: Env, id: string | null): Promise<FunnelProduct | null> {
  if (!id) return null;
  return env.DB.prepare("SELECT * FROM products WHERE id = ?")
    .bind(id)
    .first<FunnelProduct>();
}

export async function rootProductForOrder(
  env: Env,
  orderId: string,
): Promise<FunnelProduct | null> {
  const item = await env.DB.prepare(
    `SELECT product_id FROM order_items
     WHERE order_id = ? AND is_bump = 0 ORDER BY created_at LIMIT 1`,
  )
    .bind(orderId)
    .first<{ product_id: string }>();
  return loadProduct(env, item?.product_id ?? null);
}

// Resolve the configured offers for a root product. Inactive,
// self-referencing or currency-mismatched offers are dropped.
export async function resolveOffers(
  env: Env,
  root: FunnelProduct,
  currency: string,
  geo?: { country: string; group: CountryGroup },
): Promise<Partial<Record<FunnelStep, FunnelOffer>>> {
  const settings = await getGeoSettings(env);
  const geoCtx: GeoContext = {
    country: geo?.country ?? "",
    group: geo?.group ?? "UNKNOWN",
    chosenCurrency: "",
    source: geo?.country ? "cf" : "unknown",
  };
  const defs: Array<{
    step: FunnelStep;
    productId: string | null;
    price: number | null;
    headline: string;
  }> = [
    { step: "upsell", productId: root.upsell_product_id, price: root.upsell_price_minor, headline: root.upsell_headline },
    { step: "downsell", productId: root.downsell_product_id, price: root.downsell_price_minor, headline: root.downsell_headline },
    { step: "upsell2", productId: root.upsell2_product_id, price: root.upsell2_price_minor, headline: root.upsell2_headline },
    { step: "cross_sell", productId: root.cross_sell_product_id, price: root.cross_sell_price_minor, headline: root.cross_sell_headline },
  ];
  const out: Partial<Record<FunnelStep, FunnelOffer>> = {};
  for (const def of defs) {
    if (!def.productId || def.productId === root.id) continue;
    const product = await loadProduct(env, def.productId);
    if (!product || product.status !== "active") continue;
    const configured = def.price ?? product.price_minor;
    // Same-currency fast path keeps pre-geo behaviour byte-identical
    // when no rule applies to this buyer; resolvePrice decides.
    const resolved = await resolvePrice(env, settings, geoCtx, product, configured, {
      forceCurrency: currency,
    });
    if (resolved.priceMinor < 0 || resolved.currency !== currency) continue;
    out[def.step] = {
      step: def.step,
      product,
      priceMinor: resolved.priceMinor,
      headline: def.headline.trim(),
      pricingRuleId: resolved.ruleId,
      pricingSource: resolved.source,
    };
  }
  // A downsell only makes sense after an upsell decline.
  if (!out.upsell) delete out.downsell;
  return out;
}

export function hasFunnelOffers(
  offers: Partial<Record<FunnelStep, FunnelOffer>>,
): boolean {
  return Boolean(offers.upsell || offers.upsell2 || offers.cross_sell);
}

// Next offer page to show, or "thank_you" when the funnel is done.
// Cross-sell is shown on the thank-you page itself, not as a step page.
export function nextStep(
  session: FunnelSession,
  offers: Partial<Record<FunnelStep, FunnelOffer>>,
): FunnelStep | "thank_you" {
  const upsell = stepStatus(session, "upsell");
  if (offers.upsell && (upsell === "" || upsell === "shown")) return "upsell";
  const downsell = stepStatus(session, "downsell");
  if (
    offers.downsell &&
    upsell === "declined" &&
    (downsell === "" || downsell === "shown")
  ) {
    return "downsell";
  }
  const upsell2 = stepStatus(session, "upsell2");
  const downsellResolved =
    !offers.downsell || upsell === "accepted" || downsell === "accepted" || downsell === "declined";
  if (offers.upsell2 && downsellResolved && (upsell2 === "" || upsell2 === "shown")) {
    return "upsell2";
  }
  return "thank_you";
}

// ---------- signed links ----------

export async function thankYouUrl(
  env: Env,
  origin: string,
  orderId: string,
): Promise<string> {
  const exp = Date.now() + 72 * 3600_000;
  const sig = await hmacSha256Hex(env.MASTER_ENCRYPTION_KEY, `${orderId}.${exp}`);
  return `${origin}/thank-you/${orderId}?exp=${exp}&sig=${sig}`;
}

export async function funnelUrl(
  env: Env,
  origin: string,
  session: FunnelSession,
): Promise<string> {
  const exp = new Date(session.expires_at.replace(" ", "T") + "Z").getTime();
  const sig = await hmacSha256Hex(
    env.MASTER_ENCRYPTION_KEY,
    `funnel:${session.id}.${exp}`,
  );
  return `${origin}/funnel/${session.id}?exp=${exp}&sig=${sig}`;
}

export async function verifyFunnelLink(
  env: Env,
  sessionId: string,
  expRaw: string,
  sig: string,
): Promise<FunnelSession | null> {
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp < Date.now() || !sig) return null;
  const expected = await hmacSha256Hex(
    env.MASTER_ENCRYPTION_KEY,
    `funnel:${sessionId}.${exp}`,
  );
  if (!timingSafeEqual(expected, sig)) return null;
  const session = await env.DB.prepare(
    "SELECT * FROM funnel_sessions WHERE id = ?",
  )
    .bind(sessionId)
    .first<FunnelSession>();
  if (!session) return null;
  if (session.expires_at < new Date().toISOString().slice(0, 19).replace("T", " ")) {
    return null;
  }
  return session;
}

export async function getFunnelSessionForOrder(
  env: Env,
  parentOrderId: string,
): Promise<FunnelSession | null> {
  return env.DB.prepare(
    "SELECT * FROM funnel_sessions WHERE parent_order_id = ?",
  )
    .bind(parentOrderId)
    .first<FunnelSession>();
}

// Create (or reuse) the funnel session for a paid root order. Returns
// null when the root product has no funnel offers configured.
export async function ensureFunnelSession(
  env: Env,
  parent: ParentOrder,
): Promise<FunnelSession | null> {
  if (parent.parent_order_id || parent.funnel_step) return null;
  const existing = await getFunnelSessionForOrder(env, parent.id);
  if (existing) return existing;
  const root = await rootProductForOrder(env, parent.id);
  if (!root) return null;
  const offers = await resolveOffers(env, root, parent.currency, {
    country: parent.buyer_country ?? "",
    group: (parent.country_group || "UNKNOWN") as CountryGroup,
  });
  if (!hasFunnelOffers(offers)) return null;
  const hoursRaw = Number(await getSetting(env, "funnel_link_hours"));
  const hours = Number.isFinite(hoursRaw) && hoursRaw > 0 ? hoursRaw : 72;
  const expires = new Date(Date.now() + hours * 3600_000)
    .toISOString()
    .replace("T", " ")
    .slice(0, 19);
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare(
      `INSERT INTO funnel_sessions (id, parent_order_id, root_product_id, email, gateway, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(id, parent.id, root.id, parent.email, parent.gateway, expires)
      .run();
  } catch {
    // Concurrent creation: the unique parent index won, reuse theirs.
    return getFunnelSessionForOrder(env, parent.id);
  }
  return getFunnelSessionForOrder(env, parent.id);
}

// Where a buyer goes after paying: into the funnel when offers remain,
// back into the funnel after a funnel child payment, else thank-you.
export async function postPaymentUrl(
  env: Env,
  origin: string,
  order: ParentOrder,
): Promise<string> {
  if (order.parent_order_id && order.funnel_step) {
    const session = await getFunnelSessionForOrder(env, order.parent_order_id);
    if (session) {
      await syncSessionFromChildren(env, session);
      const fresh = await getFunnelSessionForOrder(env, order.parent_order_id);
      if (fresh) return funnelUrl(env, origin, fresh);
    }
    return thankYouUrl(env, origin, order.parent_order_id);
  }
  const session = await ensureFunnelSession(env, order);
  if (session) {
    const root = session.root_product_id
      ? await loadProduct(env, session.root_product_id)
      : null;
    if (root) {
      const offers = await resolveOffers(env, root, order.currency, {
        country: order.buyer_country ?? "",
        group: (order.country_group || "UNKNOWN") as CountryGroup,
      });
      if (nextStep(session, offers) !== "thank_you") {
        return funnelUrl(env, origin, session);
      }
    }
  }
  return thankYouUrl(env, origin, order.id);
}

// Mark steps accepted when their child order is paid (covers second-
// checkout returns and webhook completion while the buyer was away).
export async function syncSessionFromChildren(
  env: Env,
  session: FunnelSession,
): Promise<void> {
  const children = await env.DB.prepare(
    `SELECT funnel_step, status FROM orders
     WHERE parent_order_id = ? AND funnel_step != ''`,
  )
    .bind(session.parent_order_id)
    .all<{ funnel_step: string; status: string }>();
  for (const child of children.results) {
    if (child.status !== "paid") continue;
    const column = STEP_COLUMNS[child.funnel_step as FunnelStep];
    if (!column) continue;
    await env.DB.prepare(
      `UPDATE funnel_sessions SET ${column} = 'accepted', updated_at = datetime('now')
       WHERE id = ? AND ${column} != 'accepted'`,
    )
      .bind(session.id)
      .run();
  }
}

export async function setStepStatus(
  env: Env,
  sessionId: string,
  step: FunnelStep,
  status: string,
): Promise<void> {
  const column = STEP_COLUMNS[step];
  await env.DB.prepare(
    `UPDATE funnel_sessions SET ${column} = ?, updated_at = datetime('now') WHERE id = ?`,
  )
    .bind(status, sessionId)
    .run();
}

// Funnel analytics, respecting the buyer's consent choice the same
// way purchase events do.
export async function recordFunnelEvent(
  env: Env,
  parent: ParentOrder,
  step: FunnelStep,
  action: "shown" | "accepted" | "declined",
  offer: FunnelOffer,
): Promise<void> {
  const compliance = await getComplianceSettings(env);
  if (compliance.consentBannerEnabled && parent.consent_given !== 1) return;
  await recordEvent(env, {
    event_type: `${step}_${action}`,
    product_id: offer.product.id,
    order_id: parent.id,
    value_minor: offer.priceMinor,
    currency: parent.currency,
    attribution: {
      ref: parent.ref,
      utm_source: parent.utm_source,
      utm_medium: parent.utm_medium,
      utm_campaign: parent.utm_campaign,
    },
    meta: { step, gateway: parent.gateway },
  });
}

// ---------- child orders + charging ----------

export interface ChildOrder {
  id: string;
  order_number: string;
  email: string;
  status: string;
  currency: string;
  total_minor: number;
  gateway: string;
  customer_phone?: string;
}

export async function getChildOrder(
  env: Env,
  parentOrderId: string,
  step: FunnelStep,
): Promise<ChildOrder | null> {
  return env.DB.prepare(
    "SELECT * FROM orders WHERE parent_order_id = ? AND funnel_step = ?",
  )
    .bind(parentOrderId, step)
    .first<ChildOrder>();
}

// Idempotent: the (parent, step) unique index guarantees one child
// order per offer, however many times accept is clicked.
export async function createChildOrder(
  env: Env,
  parent: ParentOrder,
  offer: FunnelOffer,
): Promise<ChildOrder> {
  const existing = await getChildOrder(env, parent.id, offer.step);
  if (existing) {
    // Retry of a pending child (e.g. after the 30-minute stock
    // reservation expired): re-reserve independently before the
    // caller charges. Sold out here means no charge is attempted.
    if (existing.status === "pending") {
      const item = await env.DB.prepare(
        "SELECT id, product_id FROM order_items WHERE order_id = ? LIMIT 1",
      ).bind(existing.id).first<{ id: string; product_id: string }>()
        .catch(() => null);
      if (item?.product_id) {
        const reserved = await reserveStock(env, existing.id, [
          { orderItemId: item.id, productId: item.product_id, quantity: 1 },
        ]);
        if (!reserved.ok) throw new Error("This add-on is sold out.");
      }
    }
    return existing;
  }
  const compliance = await getComplianceSettings(env);
  const { taxMinor, totalMinor } = computeTax(
    offer.priceMinor,
    compliance.taxRatePercent,
    compliance.taxPricesIncludeTax,
  );
  const orderId = crypto.randomUUID();
  const itemId = crypto.randomUUID();
  const orderNumber = `SS-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;
  const stockFields = await env.DB.prepare(
    "SELECT sku, gtin FROM products WHERE id = ?",
  ).bind(offer.product.id).first<{ sku: string | null; gtin: string | null }>()
    .catch(() => null);
  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO orders (id, order_number, email, status, currency, subtotal_minor,
           discount_minor, total_minor, tax_minor, tax_rate_percent, tax_label,
           prices_include_tax, terms_accepted_at, terms_policy_version,
           terms_policy_hash, consent_given, gateway, ref, utm_source, utm_medium,
           utm_campaign, parent_order_id, funnel_step,
           stripe_customer_id, stripe_payment_method_id, paypal_vault_id,
           buyer_country, country_group, pricing_rule_id, pricing_source,
           customer_phone)
         VALUES (?, ?, ?, 'pending', ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        orderId,
        orderNumber,
        parent.email,
        parent.currency,
        offer.priceMinor,
        totalMinor,
        taxMinor,
        compliance.taxRatePercent,
        compliance.taxLabel,
        compliance.taxPricesIncludeTax ? 1 : 0,
        parent.terms_accepted_at,
        parent.terms_policy_version,
        parent.terms_policy_hash,
        parent.consent_given,
        parent.gateway,
        parent.ref,
        parent.utm_source,
        parent.utm_medium,
        parent.utm_campaign,
        parent.id,
        offer.step,
        parent.stripe_customer_id ?? "",
        parent.stripe_payment_method_id ?? "",
        parent.paypal_vault_id ?? "",
        parent.buyer_country ?? "",
        parent.country_group ?? "",
        offer.pricingRuleId ?? null,
        offer.pricingSource ?? "base",
        parent.customer_phone ?? "",
      ),
      env.DB.prepare(
        `INSERT INTO order_items (id, order_id, product_id, title_snapshot, price_minor, is_bump,
           sku_snapshot, gtin_snapshot)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
      ).bind(
        itemId,
        orderId,
        offer.product.id,
        offer.product.title,
        offer.priceMinor,
        stockFields?.sku ?? "",
        stockFields?.gtin ?? "",
      ),
    ]);
  } catch {
    const raced = await getChildOrder(env, parent.id, offer.step);
    if (raced) return raced;
    throw new Error("Could not create funnel order.");
  }
  // Funnel offers reserve tracked stock independently, before any
  // charge. Sold out fails the child order; no payment is created.
  const reserved = await reserveStock(env, orderId, [
    { orderItemId: itemId, productId: offer.product.id, quantity: 1 },
  ]);
  if (!reserved.ok) {
    await env.DB.prepare(
      "UPDATE orders SET status = 'failed', updated_at = datetime('now') WHERE id = ? AND status = 'pending'",
    ).bind(orderId).run().catch(() => undefined);
    throw new Error("This add-on is sold out.");
  }
  // Outbound webhook (Increment I): funnel child orders are orders too.
  await emitOrderEvent(env, "order.created", orderId).catch(() => undefined);
  return (await getChildOrder(env, parent.id, offer.step))!;
}

export type ChargeOutcome =
  | {
      kind: "paid";
      gateway: string;
      paymentId: string;
      // Amount binding for completeOrder (shape mirrors
      // VerifiedPayment in lib/payments.ts; duplicated to avoid a
      // circular import).
      verified?: {
        amountMinor: number | null;
        currency: string;
        gatewayOrderId?: string;
        orderReference?: string;
      };
    }
  | { kind: "redirect"; url: string }
  | {
      kind: "razorpay";
      keyId: string;
      gatewayOrderId: string;
      amount: number;
      currency: string;
      email: string;
    }
  | {
      kind: "cashfree";
      paymentSessionId: string;
      mode: "sandbox" | "production";
    };

// Charge a funnel child order. One-click where a saved instrument
// exists; otherwise a prefilled second checkout on the same gateway
// (or the parent's gateway). The caller completes the order on
// "paid" and redirects on the other outcomes.
export async function chargeChildOrder(
  env: Env,
  parent: ParentOrder,
  child: ChildOrder,
  offer: FunnelOffer,
  origin: string,
): Promise<ChargeOutcome> {
  if (child.total_minor === 0) {
    return { kind: "paid", gateway: "coupon", paymentId: "free" };
  }
  const gateway = parent.gateway;
  const settings = await getSettings(env, ["test_mode"]);

  if (gateway === "test" && settings.test_mode === "1") {
    return { kind: "paid", gateway: "test", paymentId: `test_${crypto.randomUUID()}` };
  }

  if (gateway === "stripe") {
    if (parent.stripe_customer_id && parent.stripe_payment_method_id) {
      try {
        const charge = await stripeChargeSavedCard(
          env,
          child,
          parent.stripe_customer_id,
          parent.stripe_payment_method_id,
        );
        return {
          kind: "paid",
          gateway: "stripe",
          paymentId: charge.paymentIntentId,
          verified: {
            amountMinor: charge.amountMinor,
            currency: charge.currency,
            orderReference: charge.orderReference || child.id,
          },
        };
      } catch {
        // Decline / SCA: fall through to hosted checkout below.
      }
    }
    const session = await stripeCreateCheckoutSession(
      env,
      child,
      origin,
      offer.product.title,
    );
    await env.DB.prepare("UPDATE orders SET gateway_order_id = ? WHERE id = ?")
      .bind(session.sessionId, child.id)
      .run();
    return { kind: "redirect", url: session.url };
  }

  if (gateway === "paypal") {
    if (parent.paypal_vault_id) {
      try {
        const charge = await paypalChargeVault(env, child, parent.paypal_vault_id);
        return {
          kind: "paid",
          gateway: "paypal",
          paymentId: charge.captureId,
          verified: {
            amountMinor: charge.amountMinor,
            currency: charge.currency,
            gatewayOrderId: charge.gatewayOrderId,
            orderReference: charge.customId || child.id,
          },
        };
      } catch {
        // Vault charge refused: fall through to normal PayPal checkout.
      }
    }
    const { gatewayOrderId, approveUrl } = await paypalCreateOrder(env, child, origin);
    await env.DB.prepare("UPDATE orders SET gateway_order_id = ? WHERE id = ?")
      .bind(gatewayOrderId, child.id)
      .run();
    return { kind: "redirect", url: approveUrl };
  }

  if (gateway === "razorpay") {
    const { gatewayOrderId, keyId } = await razorpayCreateOrder(env, child);
    await env.DB.prepare("UPDATE orders SET gateway_order_id = ? WHERE id = ?")
      .bind(gatewayOrderId, child.id)
      .run();
    return {
      kind: "razorpay",
      keyId,
      gatewayOrderId,
      amount: child.total_minor,
      currency: child.currency,
      email: child.email,
    };
  }

  if (gateway === "phonepe") {
    const { gatewayOrderId, redirectUrl } = await phonepeCreatePayment(env, child, origin);
    await env.DB.prepare("UPDATE orders SET gateway_order_id = ? WHERE id = ?")
      .bind(gatewayOrderId, child.id)
      .run();
    return { kind: "redirect", url: redirectUrl };
  }

  if (gateway === "cashfree") {
    // No saved-instrument one-click: prefilled second checkout via
    // the Cashfree.js drop-in, reusing the phone captured on the
    // parent order. Return verification binds amount + reference.
    const { gatewayOrderId, paymentSessionId, mode } = await cashfreeCreateOrder(
      env,
      { ...child, customer_phone: child.customer_phone ?? parent.customer_phone ?? "" },
      origin,
    );
    await env.DB.prepare("UPDATE orders SET gateway_order_id = ? WHERE id = ?")
      .bind(gatewayOrderId, child.id)
      .run();
    return { kind: "cashfree", paymentSessionId, mode };
  }

  throw new Error(
    "This offer cannot be charged automatically. Contact support with your order number.",
  );
}
