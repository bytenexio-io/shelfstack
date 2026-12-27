// PayPal Orders API v2 adapter: create/capture, webhook verification,
// capture refunds, and optional vaulting (saved PayPal wallet) for
// one-click funnel charges.
//
// Vaulting notes: saving a buyer's PayPal wallet during purchase
// (attributes.vault.store_in_vault = ON_SUCCESS) requires the Vault
// feature enabled on the PayPal app/account and PayPal approval for
// reference transactions. It is therefore OFF by default
// (paypal_vault_enabled). When on, after capture we read the vault
// token id from the order (payment_source.paypal.attributes.vault.id)
// and store it on the order/customer. A one-click charge then creates
// an order with payment_source.token = { id, type:
// "PAYMENT_METHOD_TOKEN" } and captures it immediately. This path is
// implemented per PayPal's Payment Method Tokens documentation but
// has not been live-tested against a vault-approved account.

import { Env, getSettings } from "./core";

export const PAYPAL_SETTING_KEYS = [
  "paypal_enabled",
  "paypal_mode", // sandbox | live
  "paypal_client_id",
  "paypal_client_secret",
  "paypal_webhook_id",
  "paypal_vault_enabled",
];

export interface PaypalOrderLike {
  id: string;
  order_number: string;
  email: string;
  currency: string;
  total_minor: number;
}

export function paypalConfigured(s: Record<string, string>): boolean {
  return Boolean(
    s.paypal_enabled === "1" && s.paypal_client_id && s.paypal_client_secret,
  );
}

function paypalBase(mode: string): string {
  return mode === "live"
    ? "https://api-m.paypal.com"
    : "https://api-m.sandbox.paypal.com";
}

async function paypalAccessToken(s: Record<string, string>): Promise<string> {
  const res = await fetch(`${paypalBase(s.paypal_mode)}/v1/oauth2/token`, {
    method: "POST",
    signal: AbortSignal.timeout(15000),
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

async function paypalApi(
  s: Record<string, string>,
  method: string,
  path: string,
  body?: unknown,
  requestId?: string,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const token = await paypalAccessToken(s);
  const res = await fetch(`${paypalBase(s.paypal_mode)}${path}`, {
    method,
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(requestId ? { "PayPal-Request-Id": requestId } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

function paypalError(data: Record<string, unknown>, status: number): string {
  const details = data.details as Array<{ description?: string }> | undefined;
  return (
    details?.[0]?.description ??
    (data.message as string) ??
    `HTTP ${status}`
  );
}

export async function paypalCreateOrder(
  env: Env,
  order: PaypalOrderLike,
  origin: string,
): Promise<{ gatewayOrderId: string; approveUrl: string }> {
  const s = await getSettings(env, PAYPAL_SETTING_KEYS);
  const vault = s.paypal_vault_enabled === "1";
  const { status, data } = await paypalApi(
    s,
    "POST",
    "/v2/checkout/orders",
    {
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
            cancel_url: `${origin}/checkout-cancelled?order=${order.id}`,
            user_action: "PAY_NOW",
            shipping_preference: "NO_SHIPPING",
          },
          ...(vault
            ? {
                attributes: {
                  vault: {
                    store_in_vault: "ON_SUCCESS",
                    usage_type: "MERCHANT",
                    customer_type: "CONSUMER",
                  },
                },
              }
            : {}),
        },
      },
    },
    order.id,
  );
  const links = data.links as Array<{ rel: string; href: string }> | undefined;
  const approveUrl = links?.find((l) => l.rel === "approve" || l.rel === "payer-action")?.href;
  if (status >= 300 || !data.id || !approveUrl) {
    throw new Error(`PayPal create order failed: ${paypalError(data, status)}`);
  }
  return { gatewayOrderId: String(data.id), approveUrl };
}

export async function paypalCaptureOrder(
  env: Env,
  gatewayOrderId: string,
): Promise<{
  status: string;
  captureId: string;
  customId: string;
  vaultId: string;
  amountMinor: number | null;
  currency: string;
}> {
  const s = await getSettings(env, PAYPAL_SETTING_KEYS);
  const { data } = await paypalApi(
    s,
    "POST",
    `/v2/checkout/orders/${encodeURIComponent(gatewayOrderId)}/capture`,
  );
  const units = data.purchase_units as
    | Array<{
        custom_id?: string;
        amount?: { currency_code?: string; value?: string };
        payments?: {
          captures?: Array<{
            id: string;
            status: string;
            amount?: { currency_code?: string; value?: string };
          }>;
        };
      }>
    | undefined;
  const unit = units?.[0];
  const capture = unit?.payments?.captures?.[0];
  const paidAmount = capture?.amount ?? unit?.amount;
  const amountMinor =
    paidAmount?.value !== undefined && Number.isFinite(Number(paidAmount.value))
      ? Math.round(Number(paidAmount.value) * 100)
      : null;
  let vaultId = vaultIdFromOrder(data);
  if (!vaultId && s.paypal_vault_enabled === "1" && capture?.status === "COMPLETED") {
    // The vault token is reliably present on a fresh GET of the order.
    vaultId = await paypalGetVaultId(env, gatewayOrderId).catch(() => "");
  }
  return {
    status: capture?.status ?? String(data.status ?? "UNKNOWN"),
    captureId: capture?.id ?? "",
    customId: unit?.custom_id ?? "",
    vaultId,
    amountMinor,
    currency: (paidAmount?.currency_code ?? "").toUpperCase(),
  };
}

function vaultIdFromOrder(data: Record<string, unknown>): string {
  const source = data.payment_source as
    | { paypal?: { attributes?: { vault?: { id?: string } } } }
    | undefined;
  return source?.paypal?.attributes?.vault?.id ?? "";
}

export async function paypalGetVaultId(
  env: Env,
  gatewayOrderId: string,
): Promise<string> {
  const s = await getSettings(env, PAYPAL_SETTING_KEYS);
  const { status, data } = await paypalApi(
    s,
    "GET",
    `/v2/checkout/orders/${encodeURIComponent(gatewayOrderId)}`,
  );
  if (status >= 300) return "";
  return vaultIdFromOrder(data);
}

// One-click charge against a vaulted PayPal wallet: create + capture
// an order whose payment source is the payment method token. The
// PayPal-Request-Id is the funnel child order id, so a double-click
// cannot create two charges.
export async function paypalChargeVault(
  env: Env,
  order: PaypalOrderLike,
  vaultId: string,
): Promise<{
  captureId: string;
  amountMinor: number | null;
  currency: string;
  customId: string;
  gatewayOrderId: string;
}> {
  const s = await getSettings(env, PAYPAL_SETTING_KEYS);
  const created = await paypalApi(
    s,
    "POST",
    "/v2/checkout/orders",
    {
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
        token: { id: vaultId, type: "PAYMENT_METHOD_TOKEN" },
      },
    },
    order.id,
  );
  if (created.status >= 300 || !created.data.id) {
    throw new Error(
      `PayPal one-click charge failed: ${paypalError(created.data, created.status)}`,
    );
  }
  const capture = await paypalCaptureOrder(env, String(created.data.id));
  if (capture.status !== "COMPLETED" || !capture.captureId) {
    throw new Error(`PayPal one-click capture status: ${capture.status}`);
  }
  return {
    captureId: capture.captureId,
    amountMinor: capture.amountMinor,
    currency: capture.currency,
    customId: capture.customId,
    gatewayOrderId: String(created.data.id),
  };
}

// Refund a capture. amountMinor null = full remaining refund (PayPal
// refunds the whole capture when no amount is sent; for partial
// refunds of an already-partially-refunded capture the caller passes
// the exact amount).
export async function paypalRefundCapture(
  env: Env,
  captureId: string,
  amountMinor: number | null,
  currency: string,
  idempotencyKey: string,
): Promise<{ refundId: string; status: string }> {
  const s = await getSettings(env, PAYPAL_SETTING_KEYS);
  const body: Record<string, unknown> = {
    note_to_payer: "Refund from store",
  };
  if (amountMinor !== null) {
    body.amount = {
      value: (amountMinor / 100).toFixed(2),
      currency_code: currency,
    };
  }
  const { status, data } = await paypalApi(
    s,
    "POST",
    `/v2/payments/captures/${encodeURIComponent(captureId)}/refund`,
    body,
    idempotencyKey,
  );
  if (status >= 300 || !data.id) {
    throw new Error(`PayPal refund failed: ${paypalError(data, status)}`);
  }
  return { refundId: String(data.id), status: String(data.status ?? "") };
}

export async function paypalVerifyWebhook(
  env: Env,
  headers: Headers,
  rawBody: string,
): Promise<boolean> {
  const s = await getSettings(env, PAYPAL_SETTING_KEYS);
  if (!s.paypal_webhook_id) return false;
  try {
    const token = await paypalAccessToken(s);
    const res = await fetch(
      `${paypalBase(s.paypal_mode)}/v1/notifications/verify-webhook-signature`,
      {
        method: "POST",
        signal: AbortSignal.timeout(15000),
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
