// Stripe adapter: hosted Checkout Sessions (simpler and more robust
// than embedding Payment Element), saved-card one-click funnel
// charges, refunds, and manual Stripe-Signature webhook verification.
//
// Card saving: the Checkout Session is created with a Customer and
// payment_intent_data.setup_future_usage = off_session (toggleable in
// Settings), so Stripe saves the card to the customer and shows the
// buyer the required notice. After payment we store the customer and
// payment-method IDs on the order/customer. A funnel accept then
// creates a PaymentIntent with off_session + confirm against the
// saved card. If the bank demands authentication (SCA) or declines,
// the funnel falls back to a fresh Checkout Session for that offer.
//
// Amounts: Shelfstack stores hundredths. Stripe expects the currency's
// minor unit, which for zero-decimal currencies (JPY, KRW, ...) is
// the whole unit, so stripeAmount() divides those by 100. Product
// currencies in the admin are USD/INR/EUR/GBP today; the conversion
// keeps any future zero-decimal currency correct at the boundary.
//
// This adapter is implemented against Stripe's documented REST API
// (form-encoded) and signature scheme; it has not been live-tested
// with real Stripe keys in this build.

import {
  Env,
  ZERO_DECIMAL_CURRENCIES,
  getSettings,
  hmacSha256Hex,
  timingSafeEqual,
} from "./core";

export const STRIPE_SETTING_KEYS = [
  "stripe_enabled",
  "stripe_publishable_key",
  "stripe_secret_key",
  "stripe_webhook_secret",
  "stripe_save_card",
];

export function stripeConfigured(s: Record<string, string>): boolean {
  return Boolean(
    s.stripe_enabled === "1" && s.stripe_publishable_key && s.stripe_secret_key,
  );
}

export function stripeAmount(minorHundredths: number, currency: string): number {
  return ZERO_DECIMAL_CURRENCIES.has(currency.toUpperCase())
    ? Math.round(minorHundredths / 100)
    : Math.round(minorHundredths);
}

// Inverse of stripeAmount for amounts read back from Stripe.
export function fromStripeAmount(amount: number, currency: string): number {
  return ZERO_DECIMAL_CURRENCIES.has(currency.toUpperCase())
    ? amount * 100
    : amount;
}

// Stripe's API is form-encoded with bracketed nested keys:
// line_items[0][price_data][unit_amount]=1999
export function stripeFormEncode(
  params: Record<string, unknown>,
  prefix = "",
  out: string[] = [],
): string {
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    const name = prefix ? `${prefix}[${key}]` : key;
    if (Array.isArray(value)) {
      value.forEach((item, i) => {
        if (item !== null && typeof item === "object") {
          stripeFormEncode(item as Record<string, unknown>, `${name}[${i}]`, out);
        } else {
          out.push(`${encodeURIComponent(`${name}[${i}]`)}=${encodeURIComponent(String(item))}`);
        }
      });
    } else if (typeof value === "object") {
      stripeFormEncode(value as Record<string, unknown>, name, out);
    } else {
      out.push(`${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`);
    }
  }
  return out.join("&");
}

interface StripeResult {
  status: number;
  data: Record<string, unknown>;
}

async function stripeApi(
  env: Env,
  method: string,
  path: string,
  params?: Record<string, unknown>,
  idempotencyKey?: string,
): Promise<StripeResult> {
  const s = await getSettings(env, STRIPE_SETTING_KEYS);
  if (!s.stripe_secret_key) throw new Error("Stripe secret key is not configured.");
  const res = await fetch(`https://api.stripe.com${path}`, {
    method,
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${s.stripe_secret_key}`,
      "Content-Type": "application/x-www-form-urlencoded",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    body: params ? stripeFormEncode(params) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

function stripeError(data: Record<string, unknown>, status: number): string {
  const err = data.error as { message?: string; code?: string } | undefined;
  return err?.message ?? `HTTP ${status}`;
}

export interface StripeOrderLike {
  id: string;
  order_number: string;
  email: string;
  currency: string;
  total_minor: number;
}

// Reuse the Stripe customer saved on the customer record when we have
// one; otherwise find by email, else create. Keeping one customer per
// buyer is what makes the saved card reusable across orders.
export async function stripeFindOrCreateCustomer(
  env: Env,
  email: string,
): Promise<string> {
  const existing = await env.DB.prepare(
    "SELECT stripe_customer_id FROM customers WHERE email = ?",
  )
    .bind(email)
    .first<{ stripe_customer_id: string }>();
  if (existing?.stripe_customer_id) return existing.stripe_customer_id;
  const listed = await stripeApi(
    env,
    "GET",
    `/v1/customers?email=${encodeURIComponent(email)}&limit=1`,
  );
  const rows = listed.data.data as Array<{ id: string }> | undefined;
  if (listed.status < 300 && rows?.[0]?.id) return rows[0].id;
  const created = await stripeApi(env, "POST", "/v1/customers", {
    email,
    metadata: { source: "shelfstack" },
  });
  if (created.status >= 300 || !created.data.id) {
    throw new Error(`Stripe create customer failed: ${stripeError(created.data, created.status)}`);
  }
  return String(created.data.id);
}

export async function stripeCreateCheckoutSession(
  env: Env,
  order: StripeOrderLike,
  origin: string,
  itemName: string,
): Promise<{ sessionId: string; url: string }> {
  const s = await getSettings(env, STRIPE_SETTING_KEYS);
  const customerId = await stripeFindOrCreateCustomer(env, order.email);
  const saveCard = s.stripe_save_card !== "0";
  const { status, data } = await stripeApi(
    env,
    "POST",
    "/v1/checkout/sessions",
    {
      mode: "payment",
      customer: customerId,
      client_reference_id: order.id,
      success_url: `${origin}/checkout/stripe/return?order=${order.id}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/checkout-cancelled?order=${order.id}`,
      metadata: { order_id: order.id, order_number: order.order_number },
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: order.currency.toLowerCase(),
            unit_amount: stripeAmount(order.total_minor, order.currency),
            product_data: {
              name: itemName.slice(0, 200) || `Order ${order.order_number}`,
              description: `Order ${order.order_number}`,
            },
          },
        },
      ],
      payment_intent_data: {
        metadata: { order_id: order.id, order_number: order.order_number },
        ...(saveCard ? { setup_future_usage: "off_session" } : {}),
      },
    },
    `checkout:${order.id}`,
  );
  if (status >= 300 || !data.id || !data.url) {
    throw new Error(`Stripe create checkout session failed: ${stripeError(data, status)}`);
  }
  await env.DB.prepare(
    "UPDATE orders SET stripe_customer_id = ? WHERE id = ?",
  )
    .bind(customerId, order.id)
    .run()
    .catch(() => undefined);
  return { sessionId: String(data.id), url: String(data.url) };
}

export interface StripeSessionInfo {
  id: string;
  status: string;
  paymentStatus: string;
  customerId: string;
  paymentIntentId: string;
  paymentMethodId: string;
  orderId: string;
  amountMinor: number | null;
  currency: string;
}

export async function stripeRetrieveSession(
  env: Env,
  sessionId: string,
): Promise<StripeSessionInfo> {
  const { status, data } = await stripeApi(
    env,
    "GET",
    `/v1/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=payment_intent`,
  );
  if (status >= 300) {
    throw new Error(`Stripe retrieve session failed: ${stripeError(data, status)}`);
  }
  const pi = data.payment_intent as
    | string
    | { id?: string; customer?: string; payment_method?: string | { id?: string } }
    | undefined;
  const metadata = data.metadata as { order_id?: string } | undefined;
  return {
    id: String(data.id ?? sessionId),
    status: String(data.status ?? ""),
    paymentStatus: String(data.payment_status ?? ""),
    customerId:
      (typeof data.customer === "string" ? data.customer : "") ||
      (typeof pi === "object" ? (pi?.customer ?? "") : ""),
    paymentIntentId: typeof pi === "string" ? pi : (pi?.id ?? ""),
    paymentMethodId:
      typeof pi === "object"
        ? typeof pi?.payment_method === "string"
          ? pi.payment_method
          : (pi?.payment_method?.id ?? "")
        : "",
    orderId: metadata?.order_id ?? String(data.client_reference_id ?? ""),
    amountMinor:
      typeof data.amount_total === "number"
        ? fromStripeAmount(
            data.amount_total,
            String(data.currency ?? "").toUpperCase(),
          )
        : null,
    currency: String(data.currency ?? "").toUpperCase(),
  };
}

// Persist saved-card references on the order and the customer record.
export async function stripeSavePaymentMethod(
  env: Env,
  orderId: string,
  email: string,
  customerId: string,
  paymentMethodId: string,
): Promise<void> {
  if (!customerId && !paymentMethodId) return;
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE orders SET
         stripe_customer_id = CASE WHEN ? != '' THEN ? ELSE stripe_customer_id END,
         stripe_payment_method_id = CASE WHEN ? != '' THEN ? ELSE stripe_payment_method_id END
       WHERE id = ?`,
    ).bind(customerId, customerId, paymentMethodId, paymentMethodId, orderId),
    env.DB.prepare(
      `UPDATE customers SET
         stripe_customer_id = CASE WHEN ? != '' THEN ? ELSE stripe_customer_id END,
         stripe_payment_method_id = CASE WHEN ? != '' THEN ? ELSE stripe_payment_method_id END,
         updated_at = datetime('now')
       WHERE email = ?`,
    ).bind(customerId, customerId, paymentMethodId, paymentMethodId, email),
  ]);
}

// One-click off-session charge of the saved card. The idempotency key
// is the funnel child order id, so double-clicks charge once. Throws
// with a buyer-readable message on decline / authentication_required;
// the caller falls back to a hosted Checkout Session.
export async function stripeChargeSavedCard(
  env: Env,
  order: StripeOrderLike,
  customerId: string,
  paymentMethodId: string,
): Promise<{
  paymentIntentId: string;
  amountMinor: number | null;
  currency: string;
  orderReference: string;
}> {
  const { status, data } = await stripeApi(
    env,
    "POST",
    "/v1/payment_intents",
    {
      amount: stripeAmount(order.total_minor, order.currency),
      currency: order.currency.toLowerCase(),
      customer: customerId,
      payment_method: paymentMethodId,
      off_session: "true",
      confirm: "true",
      description: `Order ${order.order_number}`,
      metadata: { order_id: order.id, order_number: order.order_number },
    },
    `funnel:${order.id}`,
  );
  if (status >= 300) {
    throw new Error(stripeError(data, status));
  }
  if (data.status !== "succeeded") {
    throw new Error(
      `Card payment needs another step (status: ${String(data.status ?? "unknown")}).`,
    );
  }
  const metadata = data.metadata as { order_id?: string } | undefined;
  return {
    paymentIntentId: String(data.id),
    amountMinor:
      typeof data.amount_received === "number"
        ? fromStripeAmount(
            data.amount_received,
            String(data.currency ?? "").toUpperCase(),
          )
        : typeof data.amount === "number"
          ? fromStripeAmount(data.amount, String(data.currency ?? "").toUpperCase())
          : null,
    currency: String(data.currency ?? "").toUpperCase(),
    orderReference: metadata?.order_id ?? "",
  };
}

export async function stripeRefundPaymentIntent(
  env: Env,
  paymentIntentId: string,
  amountMinor: number | null,
  currency: string,
  idempotencyKey: string,
): Promise<{ refundId: string; status: string }> {
  const params: Record<string, unknown> = {
    payment_intent: paymentIntentId,
    reason: "requested_by_customer",
  };
  if (amountMinor !== null) params.amount = stripeAmount(amountMinor, currency);
  const { status, data } = await stripeApi(
    env,
    "POST",
    "/v1/refunds",
    params,
    idempotencyKey,
  );
  if (status >= 300 || !data.id) {
    throw new Error(`Stripe refund failed: ${stripeError(data, status)}`);
  }
  return { refundId: String(data.id), status: String(data.status ?? "") };
}

// Manual Stripe-Signature verification (no SDK in the Worker):
// header "t=<unix>,v1=<hex>[,v1=<hex>...]" where each v1 is
// HMAC-SHA256("<t>.<raw body>", webhook secret). Any v1 may match
// (secret rotation). Timestamps outside the tolerance (default
// 300s, Stripe's own default) are rejected to block replays.
export async function verifyStripeSignature(
  rawBody: string,
  signatureHeader: string,
  secret: string,
  toleranceSeconds = 300,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!secret || !signatureHeader) return false;
  let timestamp = "";
  const signatures: string[] = [];
  for (const part of signatureHeader.split(",")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key === "t") timestamp = value;
    else if (key === "v1") signatures.push(value);
  }
  const ts = Number(timestamp);
  if (!timestamp || !Number.isFinite(ts) || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - ts) > toleranceSeconds) return false;
  const expected = await hmacSha256Hex(secret, `${timestamp}.${rawBody}`);
  return signatures.some((sig) => timingSafeEqual(expected, sig));
}

export async function stripeVerifyWebhook(
  env: Env,
  headers: Headers,
  rawBody: string,
): Promise<boolean> {
  const s = await getSettings(env, STRIPE_SETTING_KEYS);
  return verifyStripeSignature(
    rawBody,
    headers.get("stripe-signature") ?? "",
    s.stripe_webhook_secret,
  );
}
