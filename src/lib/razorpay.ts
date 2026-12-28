// Razorpay adapter (INR): order creation for Checkout.js, payment +
// webhook signature verification (HMAC-SHA256), and payment refunds.
// Razorpay has no reusable saved-instrument one-click for this flow,
// so funnel accepts fall back to a prefilled second Checkout.js
// payment linked to the parent order.

import { Env, getSettings, hmacSha256Hex, timingSafeEqual } from "./core";

export const RAZORPAY_SETTING_KEYS = [
  "razorpay_enabled",
  "razorpay_key_id",
  "razorpay_key_secret",
  "razorpay_webhook_secret",
];

export function razorpayConfigured(s: Record<string, string>): boolean {
  return Boolean(
    s.razorpay_enabled === "1" && s.razorpay_key_id && s.razorpay_key_secret,
  );
}

async function razorpayApi(
  s: Record<string, string>,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`https://api.razorpay.com${path}`, {
    method,
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Basic ${btoa(`${s.razorpay_key_id}:${s.razorpay_key_secret}`)}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

function razorpayError(data: Record<string, unknown>, status: number): string {
  const err = data.error as { description?: string } | undefined;
  return err?.description ?? `HTTP ${status}`;
}

export async function razorpayCreateOrder(
  env: Env,
  order: { id: string; order_number: string; currency: string; total_minor: number },
): Promise<{ gatewayOrderId: string; keyId: string }> {
  const s = await getSettings(env, RAZORPAY_SETTING_KEYS);
  const { status, data } = await razorpayApi(s, "POST", "/v1/orders", {
    amount: order.total_minor,
    currency: order.currency,
    receipt: order.order_number,
    notes: { order_id: order.id },
  });
  if (status >= 300 || !data.id) {
    throw new Error(`Razorpay create order failed: ${razorpayError(data, status)}`);
  }
  return { gatewayOrderId: String(data.id), keyId: s.razorpay_key_id };
}

export async function razorpayVerifyPaymentSignature(
  env: Env,
  razorpayOrderId: string,
  razorpayPaymentId: string,
  signature: string,
): Promise<boolean> {
  const s = await getSettings(env, RAZORPAY_SETTING_KEYS);
  if (!s.razorpay_key_secret) return false;
  const expected = await hmacSha256Hex(
    s.razorpay_key_secret,
    `${razorpayOrderId}|${razorpayPaymentId}`,
  );
  return timingSafeEqual(expected, signature);
}

// Server-side payment fetch: the checkout signature only proves the
// payment belongs to a Razorpay order, not how much was paid. The
// verify return binds amount/currency/order from this response.
export async function razorpayFetchPayment(
  env: Env,
  paymentId: string,
): Promise<{
  status: string;
  amountMinor: number | null;
  currency: string;
  gatewayOrderId: string;
  orderReference: string;
}> {
  const s = await getSettings(env, RAZORPAY_SETTING_KEYS);
  const { status, data } = await razorpayApi(
    s,
    "GET",
    `/v1/payments/${encodeURIComponent(paymentId)}`,
  );
  if (status >= 300) {
    throw new Error(`Razorpay payment fetch failed: ${razorpayError(data, status)}`);
  }
  const notes = data.notes as { order_id?: string } | undefined;
  return {
    status: String(data.status ?? ""),
    amountMinor: typeof data.amount === "number" ? data.amount : null,
    currency: String(data.currency ?? "").toUpperCase(),
    gatewayOrderId: String(data.order_id ?? ""),
    orderReference: notes?.order_id ?? "",
  };
}

export async function razorpayVerifyWebhook(
  env: Env,
  rawBody: string,
  signature: string,
): Promise<boolean> {
  const s = await getSettings(env, RAZORPAY_SETTING_KEYS);
  if (!s.razorpay_webhook_secret) return false;
  const expected = await hmacSha256Hex(s.razorpay_webhook_secret, rawBody);
  return timingSafeEqual(expected, signature);
}

// Refund a payment (full when amountMinor is null, else partial).
// Razorpay refunds are asynchronous at the bank; the API response
// status is typically "pending" then "processed" via webhook.
export async function razorpayRefundPayment(
  env: Env,
  paymentId: string,
  amountMinor: number | null,
  orderNumber: string,
): Promise<{ refundId: string; status: string }> {
  const s = await getSettings(env, RAZORPAY_SETTING_KEYS);
  const body: Record<string, unknown> = {
    speed: "normal",
    notes: { order_number: orderNumber },
  };
  if (amountMinor !== null) body.amount = amountMinor;
  const { status, data } = await razorpayApi(
    s,
    "POST",
    `/v1/payments/${encodeURIComponent(paymentId)}/refund`,
    body,
  );
  if (status >= 300 || !data.id) {
    throw new Error(`Razorpay refund failed: ${razorpayError(data, status)}`);
  }
  return { refundId: String(data.id), status: String(data.status ?? "") };
}
