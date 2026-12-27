// PhonePe Payment Gateway adapter (INR only).
//
// Current PhonePe PG integrations use Standard Checkout v2: OAuth
// client credentials (client_id / client_secret / client_version
// from Developer Settings), POST /checkout/v2/pay, Order Status API
// /checkout/v2/order/{merchantOrderId}/status, refunds via
// /payments/v2/refund, and webhooks authenticated by an Authorization
// header equal to SHA256(username:password) for the username/password
// configured in the dashboard. That header does not sign the body, so
// webhook handling always confirms via the Status API before
// completing an order.
//
// The legacy v1 salt-key flow (base64 payload + X-VERIFY checksum) is
// deprecated by PhonePe and new merchants cannot get salt credentials,
// but existing merchants may still hold them, so it is supported as a
// fallback when only merchant id + salt key are configured. If both
// credential sets are present, v2 wins.
//
// Hosts:
//   v2 sandbox  https://api-preprod.phonepe.com/apis/pg-sandbox
//   v2 prod     https://api.phonepe.com/apis/pg
//   v2 token    sandbox .../pg-sandbox/v1/oauth/token
//               prod https://api.phonepe.com/apis/identity-manager/v1/oauth/token
//   v1 sandbox  https://api-preprod.phonepe.com/apis/pg-sandbox
//   v1 prod     https://api.phonepe.com/apis/hermes
//
// Amounts are paise (our minor units for INR). merchantOrderId /
// merchantTransactionId is our order number (unique, <= 35 chars for
// v1). Implemented from PhonePe's developer documentation; not
// live-tested with real PhonePe credentials in this build.

import {
  Env,
  getSettings,
  sha256Hex,
  timingSafeEqual,
} from "./core";

export const PHONEPE_SETTING_KEYS = [
  "phonepe_enabled",
  "phonepe_env", // sandbox | production
  "phonepe_merchant_id",
  // v2 OAuth credentials (current)
  "phonepe_client_id",
  "phonepe_client_secret",
  "phonepe_client_version",
  "phonepe_webhook_username",
  "phonepe_webhook_password",
  // v1 legacy salt credentials (deprecated by PhonePe)
  "phonepe_salt_key",
  "phonepe_salt_index",
];

export function phonepeMode(s: Record<string, string>): "v2" | "v1" | null {
  if (s.phonepe_client_id && s.phonepe_client_secret) return "v2";
  if (s.phonepe_merchant_id && s.phonepe_salt_key) return "v1";
  return null;
}

export function phonepeConfigured(s: Record<string, string>): boolean {
  return s.phonepe_enabled === "1" && phonepeMode(s) !== null;
}

function isProd(s: Record<string, string>): boolean {
  return s.phonepe_env === "production" || s.phonepe_env === "prod";
}

function v2Base(s: Record<string, string>): string {
  return isProd(s)
    ? "https://api.phonepe.com/apis/pg"
    : "https://api-preprod.phonepe.com/apis/pg-sandbox";
}

function v2TokenUrl(s: Record<string, string>): string {
  return isProd(s)
    ? "https://api.phonepe.com/apis/identity-manager/v1/oauth/token"
    : "https://api-preprod.phonepe.com/apis/pg-sandbox/v1/oauth/token";
}

function v1Base(s: Record<string, string>): string {
  return isProd(s)
    ? "https://api.phonepe.com/apis/hermes"
    : "https://api-preprod.phonepe.com/apis/pg-sandbox";
}

// ---------- v1 checksum helpers (exported for tests) ----------

export function base64EncodeUtf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function base64DecodeUtf8(input: string): string {
  const binary = atob(input);
  const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

// X-VERIFY for POST /pg/v1/pay and /pg/v1/refund:
// SHA256(base64Payload + apiPath + saltKey) + "###" + saltIndex
export async function phonepeV1Checksum(
  base64Payload: string,
  apiPath: string,
  saltKey: string,
  saltIndex: string,
): Promise<string> {
  return `${await sha256Hex(base64Payload + apiPath + saltKey)}###${saltIndex || "1"}`;
}

// X-VERIFY for GET /pg/v1/status/{merchantId}/{txnId}:
// SHA256(statusPath + saltKey) + "###" + saltIndex
export async function phonepeV1StatusChecksum(
  merchantId: string,
  merchantTransactionId: string,
  saltKey: string,
  saltIndex: string,
): Promise<string> {
  const path = `/pg/v1/status/${merchantId}/${merchantTransactionId}`;
  return `${await sha256Hex(path + saltKey)}###${saltIndex || "1"}`;
}

// X-VERIFY on the v1 server-to-server callback:
// SHA256(base64Response + saltKey) + "###" + saltIndex (no API path).
export async function phonepeV1CallbackChecksum(
  base64Response: string,
  saltKey: string,
  saltIndex: string,
): Promise<string> {
  return `${await sha256Hex(base64Response + saltKey)}###${saltIndex || "1"}`;
}

export async function phonepeVerifyV1Callback(
  env: Env,
  base64Response: string,
  xVerify: string,
): Promise<boolean> {
  const s = await getSettings(env, PHONEPE_SETTING_KEYS);
  if (!s.phonepe_salt_key || !base64Response || !xVerify) return false;
  const expected = await phonepeV1CallbackChecksum(
    base64Response,
    s.phonepe_salt_key,
    s.phonepe_salt_index || "1",
  );
  return timingSafeEqual(expected, xVerify.trim());
}

// v2 webhook Authorization header: SHA256(username:password).
export async function phonepeVerifyV2Webhook(
  env: Env,
  headers: Headers,
): Promise<boolean> {
  const s = await getSettings(env, PHONEPE_SETTING_KEYS);
  if (!s.phonepe_webhook_username || !s.phonepe_webhook_password) return false;
  const sent = (headers.get("authorization") ?? "").trim();
  if (!sent) return false;
  const expected = await sha256Hex(
    `${s.phonepe_webhook_username}:${s.phonepe_webhook_password}`,
  );
  return timingSafeEqual(expected, sent);
}

// ---------- v2 OAuth token (cached in KV, refreshed early) ----------

async function phonepeAccessToken(
  env: Env,
  s: Record<string, string>,
): Promise<string> {
  const cacheKey = `phonepe_token:${isProd(s) ? "prod" : "sandbox"}:${await sha256Hex(s.phonepe_client_id)}`;
  try {
    const cached = await env.CACHE.get(cacheKey, "json") as
      | { token: string; expiresAt: number }
      | null;
    // Refresh at least 5 minutes before expiry (PhonePe guidance).
    if (cached?.token && cached.expiresAt > Date.now() / 1000 + 300) {
      return cached.token;
    }
  } catch {
    // KV unavailable: fetch a fresh token below.
  }
  const body = new URLSearchParams({
    client_id: s.phonepe_client_id,
    client_secret: s.phonepe_client_secret,
    client_version: s.phonepe_client_version || "1",
    grant_type: "client_credentials",
  });
  const res = await fetch(v2TokenUrl(s), {
    method: "POST",
    signal: AbortSignal.timeout(15000),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const data = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    expires_at?: number;
    message?: string;
  };
  if (!res.ok || !data.access_token) {
    throw new Error(
      `PhonePe auth failed (HTTP ${res.status})${data.message ? `: ${data.message}` : ""}. Check client ID/secret/version and sandbox/production environment.`,
    );
  }
  const expiresAt = data.expires_at ?? Math.floor(Date.now() / 1000) + 3600;
  try {
    await env.CACHE.put(
      cacheKey,
      JSON.stringify({ token: data.access_token, expiresAt }),
      { expirationTtl: Math.max(60, expiresAt - Math.floor(Date.now() / 1000)) },
    );
  } catch {
    // Caching is best-effort.
  }
  return data.access_token;
}

async function phonepeV2Api(
  env: Env,
  s: Record<string, string>,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const token = await phonepeAccessToken(env, s);
  const res = await fetch(`${v2Base(s)}${path}`, {
    method,
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `O-Bearer ${token}`,
      "Content-Type": "application/json",
      ...(s.phonepe_merchant_id
        ? { "X-MERCHANT-ID": s.phonepe_merchant_id }
        : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

function phonepeError(data: Record<string, unknown>, status: number): string {
  return (
    (data.message as string) ??
    (data.code as string) ??
    `HTTP ${status}`
  );
}

export interface PhonepeOrderLike {
  id: string;
  order_number: string;
  email: string;
  currency: string;
  total_minor: number;
}

export async function phonepeCreatePayment(
  env: Env,
  order: PhonepeOrderLike,
  origin: string,
): Promise<{ gatewayOrderId: string; redirectUrl: string }> {
  const s = await getSettings(env, PHONEPE_SETTING_KEYS);
  const mode = phonepeMode(s);
  const redirectUrl = `${origin}/checkout/phonepe/return?order=${order.id}`;
  if (mode === "v2") {
    const { status, data } = await phonepeV2Api(env, s, "POST", "/checkout/v2/pay", {
      merchantOrderId: order.order_number,
      amount: order.total_minor,
      expireAfter: 1200,
      metaInfo: { udf1: order.id },
      paymentFlow: {
        type: "PG_CHECKOUT",
        merchantUrls: { redirectUrl },
      },
    });
    if (status >= 300 || !data.redirectUrl) {
      throw new Error(`PhonePe create payment failed: ${phonepeError(data, status)}`);
    }
    return {
      gatewayOrderId: order.order_number,
      redirectUrl: String(data.redirectUrl),
    };
  }
  if (mode === "v1") {
    const payload = {
      merchantId: s.phonepe_merchant_id,
      merchantTransactionId: order.order_number,
      merchantUserId: (await sha256Hex(order.email)).slice(0, 32),
      amount: order.total_minor,
      redirectUrl,
      redirectMode: "REDIRECT",
      callbackUrl: `${origin}/webhooks/phonepe`,
      paymentInstrument: { type: "PAY_PAGE" },
    };
    const base64Payload = base64EncodeUtf8(JSON.stringify(payload));
    const checksum = await phonepeV1Checksum(
      base64Payload,
      "/pg/v1/pay",
      s.phonepe_salt_key,
      s.phonepe_salt_index || "1",
    );
    const res = await fetch(`${v1Base(s)}/pg/v1/pay`, {
      method: "POST",
      signal: AbortSignal.timeout(15000),
      headers: {
        "Content-Type": "application/json",
        "X-VERIFY": checksum,
      },
      body: JSON.stringify({ request: base64Payload }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      message?: string;
      data?: {
        instrumentResponse?: { redirectInfo?: { url?: string } };
      };
    };
    const url = data.data?.instrumentResponse?.redirectInfo?.url;
    if (!res.ok || !data.success || !url) {
      throw new Error(
        `PhonePe create payment failed: ${data.message ?? `HTTP ${res.status}`}`,
      );
    }
    return { gatewayOrderId: order.order_number, redirectUrl: url };
  }
  throw new Error("PhonePe is not configured (add v2 client credentials or legacy salt credentials).");
}

export interface PhonepeStatus {
  state: "COMPLETED" | "FAILED" | "PENDING";
  transactionId: string;
  amountMinor: number | null;
  merchantOrderId: string;
}

export async function phonepeCheckStatus(
  env: Env,
  merchantOrderId: string,
): Promise<PhonepeStatus> {
  const s = await getSettings(env, PHONEPE_SETTING_KEYS);
  const mode = phonepeMode(s);
  if (mode === "v2") {
    const { status, data } = await phonepeV2Api(
      env,
      s,
      "GET",
      `/checkout/v2/order/${encodeURIComponent(merchantOrderId)}/status`,
    );
    if (status >= 300) {
      throw new Error(`PhonePe status check failed: ${phonepeError(data, status)}`);
    }
    // Root-level state is the source of truth.
    const state = String(data.state ?? "PENDING").toUpperCase();
    const details = data.paymentDetails as
      | Array<{ transactionId?: string; amount?: number }>
      | undefined;
    return {
      state: state === "COMPLETED" ? "COMPLETED" : state === "FAILED" ? "FAILED" : "PENDING",
      transactionId: details?.[0]?.transactionId ?? String(data.orderId ?? ""),
      amountMinor: typeof data.amount === "number" ? data.amount : null,
      merchantOrderId,
    };
  }
  if (mode === "v1") {
    const checksum = await phonepeV1StatusChecksum(
      s.phonepe_merchant_id,
      merchantOrderId,
      s.phonepe_salt_key,
      s.phonepe_salt_index || "1",
    );
    const res = await fetch(
      `${v1Base(s)}/pg/v1/status/${encodeURIComponent(s.phonepe_merchant_id)}/${encodeURIComponent(merchantOrderId)}`,
      {
        signal: AbortSignal.timeout(15000),
        headers: {
          "Content-Type": "application/json",
          "X-VERIFY": checksum,
          "X-MERCHANT-ID": s.phonepe_merchant_id,
        },
      },
    );
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      code?: string;
      message?: string;
      data?: { transactionId?: string; amount?: number };
    };
    if (!res.ok) {
      throw new Error(`PhonePe status check failed: ${data.message ?? `HTTP ${res.status}`}`);
    }
    const code = data.code ?? "";
    return {
      state:
        code === "PAYMENT_SUCCESS"
          ? "COMPLETED"
          : code === "PAYMENT_PENDING"
            ? "PENDING"
            : "FAILED",
      transactionId: data.data?.transactionId ?? "",
      amountMinor: typeof data.data?.amount === "number" ? data.data.amount : null,
      merchantOrderId,
    };
  }
  throw new Error("PhonePe is not configured.");
}

export async function phonepeRefund(
  env: Env,
  order: PhonepeOrderLike,
  amountMinor: number,
  merchantRefundId: string,
  origin: string,
): Promise<{ refundId: string; status: string }> {
  const s = await getSettings(env, PHONEPE_SETTING_KEYS);
  const mode = phonepeMode(s);
  if (mode === "v2") {
    const { status, data } = await phonepeV2Api(env, s, "POST", "/payments/v2/refund", {
      merchantRefundId,
      originalMerchantOrderId: order.order_number,
      amount: amountMinor,
    });
    if (status >= 300 || !data.refundId) {
      throw new Error(`PhonePe refund failed: ${phonepeError(data, status)}`);
    }
    return {
      refundId: String(data.refundId),
      status: String(data.state ?? "PENDING"),
    };
  }
  if (mode === "v1") {
    const payload = {
      merchantId: s.phonepe_merchant_id,
      merchantUserId: (await sha256Hex(order.email)).slice(0, 32),
      originalTransactionId: order.order_number,
      merchantTransactionId: merchantRefundId.slice(0, 35),
      amount: amountMinor,
      callbackUrl: `${origin}/webhooks/phonepe`,
    };
    const base64Payload = base64EncodeUtf8(JSON.stringify(payload));
    const checksum = await phonepeV1Checksum(
      base64Payload,
      "/pg/v1/refund",
      s.phonepe_salt_key,
      s.phonepe_salt_index || "1",
    );
    const res = await fetch(`${v1Base(s)}/pg/v1/refund`, {
      method: "POST",
      signal: AbortSignal.timeout(15000),
      headers: {
        "Content-Type": "application/json",
        "X-VERIFY": checksum,
      },
      body: JSON.stringify({ request: base64Payload }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      code?: string;
      message?: string;
      data?: { transactionId?: string };
    };
    if (!res.ok || !data.success) {
      throw new Error(`PhonePe refund failed: ${data.message ?? `HTTP ${res.status}`}`);
    }
    return {
      refundId: data.data?.transactionId ?? merchantRefundId,
      status: data.code ?? "PENDING",
    };
  }
  throw new Error("PhonePe is not configured.");
}
