// Cashfree Payment Gateway adapter (INR only).
//
// Implemented from Cashfree's documented PG API (pinned
// x-api-version 2025-01-01):
//   POST /pg/orders            create order -> payment_session_id
//   GET  /pg/orders/{order_id} fetch order (order_status PAID/...)
//   GET  /pg/orders/{order_id}/payments  payment attempts
//   POST /pg/orders/{order_id}/refunds   create refund
// Hosts: sandbox https://sandbox.cashfree.com/pg,
//        production https://api.cashfree.com/pg.
// Auth headers on every call: x-client-id (App ID),
// x-client-secret (Secret key), x-api-version.
//
// Browser checkout uses the Cashfree.js v3 drop-in
// (https://sdk.cashfree.com/js/v3/cashfree.js) with the
// payment_session_id and redirectTarget "_self"; Cashfree then
// redirects to order_meta.return_url (appending ?order_id=...).
// The return redirect alone never proves payment: the return
// handler re-fetches the order + payments server-side before
// completing, and completion goes through the central
// amount-binding check in lib/payments.ts.
//
// Webhooks: PAYMENT_SUCCESS_WEBHOOK / PAYMENT_FAILED_WEBHOOK /
// PAYMENT_USER_DROPPED_WEBHOOK / REFUND_STATUS_WEBHOOK, signed with
// x-webhook-signature = base64(HMAC-SHA256(secret,
// x-webhook-timestamp + rawBody)) — timestamp first, NO separator.
// Amounts in the API are decimal rupees (499.00), not paise; our
// minor units are paise, converted at this boundary only.
//
// Cashfree requires customer_details.customer_phone (10-digit
// Indian number) to create an order, so checkout collects a phone
// number when Cashfree is the chosen gateway. Not live-tested with
// real Cashfree credentials in this build; sandbox verification is
// still required before taking real money.

import { Env, getSettings, sha256Hex, timingSafeEqual } from "./core";

export const CASHFREE_SETTING_KEYS = [
  "cashfree_enabled",
  "cashfree_env", // sandbox | production
  "cashfree_app_id",
  "cashfree_secret_key",
];

export const CASHFREE_API_VERSION = "2025-01-01";

export function cashfreeConfigured(s: Record<string, string>): boolean {
  return Boolean(
    s.cashfree_enabled === "1" && s.cashfree_app_id && s.cashfree_secret_key,
  );
}

export function cashfreeMode(s: Record<string, string>): "sandbox" | "production" {
  return s.cashfree_env === "production" ? "production" : "sandbox";
}

function cashfreeBase(s: Record<string, string>): string {
  return cashfreeMode(s) === "production"
    ? "https://api.cashfree.com/pg"
    : "https://sandbox.cashfree.com/pg";
}

// Decimal rupees -> paise, exact for 2-decimal API amounts.
// Returns null for anything non-finite so amount binding fails
// closed instead of completing on a guessed amount.
export function cashfreeAmountToMinor(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

export function minorToCashfreeAmount(minor: number): number {
  return Math.round(minor) / 100;
}

// Normalise an Indian phone number to the 10 digits Cashfree
// expects: strips spaces/punctuation, +91 / 91 / 0 prefixes.
// Returns "" when the result is not a plausible 10-digit number.
export function normaliseIndianPhone(raw: string): string {
  let digits = (raw ?? "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? digits : "";
}

async function cashfreeApi(
  s: Record<string, string>,
  method: string,
  path: string,
  body?: unknown,
  idempotencyKey?: string,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${cashfreeBase(s)}${path}`, {
    method,
    signal: AbortSignal.timeout(15000),
    headers: {
      "x-client-id": s.cashfree_app_id,
      "x-client-secret": s.cashfree_secret_key,
      "x-api-version": CASHFREE_API_VERSION,
      "Content-Type": "application/json",
      ...(idempotencyKey ? { "x-idempotency-key": idempotencyKey } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

function cashfreeError(data: Record<string, unknown>, status: number): string {
  return (
    (data.message as string) ??
    (data.code as string) ??
    `HTTP ${status}`
  );
}

export interface CashfreeOrderLike {
  id: string;
  order_number: string;
  email: string;
  currency: string;
  total_minor: number;
  customer_phone?: string;
}

// Create a Cashfree order. Our order_number is the Cashfree
// order_id (unique, alphanumeric + '-'/'_', within Cashfree's
// 3-45 char limit); the internal order UUID travels in order_tags
// so webhooks can be matched even if order numbers ever change.
export async function cashfreeCreateOrder(
  env: Env,
  order: CashfreeOrderLike,
  origin: string,
): Promise<{
  gatewayOrderId: string;
  paymentSessionId: string;
  mode: "sandbox" | "production";
}> {
  const s = await getSettings(env, CASHFREE_SETTING_KEYS);
  if (!cashfreeConfigured(s)) {
    throw new Error("Cashfree is not configured (add App ID + Secret key in Settings).");
  }
  const phone = normaliseIndianPhone(order.customer_phone ?? "");
  if (!phone) {
    throw new Error(
      "Cashfree needs a valid 10-digit Indian mobile number to start payment. Please add your phone number and try again.",
    );
  }
  const { status, data } = await cashfreeApi(s, "POST", "/orders", {
    order_id: order.order_number,
    order_amount: minorToCashfreeAmount(order.total_minor),
    order_currency: "INR",
    customer_details: {
      customer_id: (await sha256Hex(order.email)).slice(0, 32),
      customer_email: order.email,
      customer_phone: phone,
    },
    order_meta: {
      return_url: `${origin}/checkout/cashfree/return?order=${order.id}`,
      notify_url: `${origin}/webhooks/cashfree`,
    },
    order_note: `Shelfstack order ${order.order_number}`,
    order_tags: { shelfstack_order_id: order.id },
  });
  if (status >= 300 || !data.payment_session_id) {
    throw new Error(`Cashfree create order failed: ${cashfreeError(data, status)}`);
  }
  return {
    gatewayOrderId: String(data.order_id ?? order.order_number),
    paymentSessionId: String(data.payment_session_id),
    mode: cashfreeMode(s),
  };
}

export interface CashfreeOrderStatus {
  // PAID | ACTIVE | EXPIRED | TERMINATED | ...
  orderStatus: string;
  amountMinor: number | null;
  currency: string;
  // cf_payment_id of the successful payment, when found.
  paymentId: string;
  paymentStatus: string;
  orderReference: string;
}

// Server-side verification for the return redirect: fetch the
// order, and when it is PAID also fetch its payments to bind the
// successful cf_payment_id + paid amount.
export async function cashfreeFetchOrder(
  env: Env,
  cashfreeOrderId: string,
): Promise<CashfreeOrderStatus> {
  const s = await getSettings(env, CASHFREE_SETTING_KEYS);
  const { status, data } = await cashfreeApi(
    s,
    "GET",
    `/orders/${encodeURIComponent(cashfreeOrderId)}`,
  );
  if (status >= 300) {
    throw new Error(`Cashfree status check failed: ${cashfreeError(data, status)}`);
  }
  const orderStatus = String(data.order_status ?? "").toUpperCase();
  const tags = (data.order_tags ?? {}) as Record<string, unknown>;
  let paymentId = "";
  let paymentStatus = "";
  let amountMinor = cashfreeAmountToMinor(data.order_amount);
  if (orderStatus === "PAID") {
    const payments = await cashfreeApi(
      s,
      "GET",
      `/orders/${encodeURIComponent(cashfreeOrderId)}/payments`,
    ).catch(() => null);
    const list = Array.isArray(payments?.data)
      ? (payments.data as unknown as Array<Record<string, unknown>>)
      : [];
    const success = list.find(
      (p) => String(p.payment_status ?? "").toUpperCase() === "SUCCESS",
    );
    if (success) {
      paymentId = String(success.cf_payment_id ?? "");
      paymentStatus = "SUCCESS";
      amountMinor = cashfreeAmountToMinor(success.payment_amount) ?? amountMinor;
    }
  }
  return {
    orderStatus,
    amountMinor,
    currency: String(data.order_currency ?? "INR").toUpperCase(),
    paymentId,
    paymentStatus,
    orderReference: String(tags.shelfstack_order_id ?? cashfreeOrderId),
  };
}

export async function cashfreeRefund(
  env: Env,
  order: CashfreeOrderLike,
  amountMinor: number,
  refundId: string,
  idempotencyKey: string,
): Promise<{ refundId: string; status: string }> {
  const s = await getSettings(env, CASHFREE_SETTING_KEYS);
  if (!cashfreeConfigured(s)) {
    throw new Error("Cashfree is not configured (add App ID + Secret key in Settings).");
  }
  // refund_id: unique, alphanumeric, 3-40 chars.
  const cleanRefundId = refundId.replace(/[^A-Za-z0-9]/g, "").slice(0, 40);
  const { status, data } = await cashfreeApi(
    s,
    "POST",
    `/orders/${encodeURIComponent(order.order_number)}/refunds`,
    {
      refund_amount: minorToCashfreeAmount(amountMinor),
      refund_id: cleanRefundId,
      refund_note: `Refund for ${order.order_number}`,
      refund_speed: "STANDARD",
    },
    idempotencyKey,
  );
  if (status >= 300 || !(data.refund_id || data.cf_refund_id)) {
    throw new Error(`Cashfree refund failed: ${cashfreeError(data, status)}`);
  }
  return {
    refundId: String(data.refund_id ?? cleanRefundId),
    status: String(data.refund_status ?? "PENDING"),
  };
}

// Webhook signature: base64(HMAC-SHA256(secret, timestamp + rawBody)).
// Timestamp first, no separator (unlike Stripe's "t.body").
export async function cashfreeWebhookSignature(
  secret: string,
  timestamp: string,
  rawBody: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(timestamp + rawBody),
  );
  let binary = "";
  for (const b of new Uint8Array(mac)) binary += String.fromCharCode(b);
  return btoa(binary);
}

export async function cashfreeVerifyWebhook(
  env: Env,
  headers: Headers,
  rawBody: string,
): Promise<boolean> {
  const s = await getSettings(env, CASHFREE_SETTING_KEYS);
  if (!s.cashfree_secret_key) return false;
  const timestamp = headers.get("x-webhook-timestamp") ?? "";
  const signature = headers.get("x-webhook-signature") ?? "";
  if (!timestamp || !signature) return false;
  const expected = await cashfreeWebhookSignature(
    s.cashfree_secret_key,
    timestamp,
    rawBody,
  );
  return timingSafeEqual(expected, signature.trim());
}
