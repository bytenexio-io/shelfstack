// Webhook processing shared by the live webhook endpoints and the
// admin replay action. Processing is idempotent: order completion is
// already idempotent, suppression inserts ignore duplicates, and
// ZeptoMail email events are de-duplicated by provider message id.
// Replay only ever re-runs payloads that were signature-verified when
// first received (enforced by the admin endpoint).

import { Env, getSettings, timingSafeEqual } from "./core";
import { completeOrder, getOrder } from "./payments";
import { paypalVerifyWebhook } from "./paypal";
import { razorpayVerifyWebhook } from "./razorpay";
import {
  fromStripeAmount,
  stripeRetrieveSession,
  stripeVerifyWebhook,
} from "./stripe";
import {
  base64DecodeUtf8,
  phonepeCheckStatus,
  phonepeVerifyV1Callback,
  phonepeVerifyV2Webhook,
} from "./phonepe";
import {
  cashfreeAmountToMinor,
  cashfreeVerifyWebhook,
} from "./cashfree";
import { applyRefund } from "./refunds";

export async function logWebhook(
  env: Env,
  gateway: string,
  eventType: string,
  externalId: string,
  verified: boolean,
  processed: boolean,
  payload: string,
  error = "",
  dedupeKey = "",
): Promise<string> {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO webhook_log (id, gateway, event_type, external_id, verified, processed, payload_json, error, dedupe_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      gateway,
      eventType,
      externalId,
      verified ? 1 : 0,
      processed ? 1 : 0,
      payload.slice(0, 8000),
      error.slice(0, 500),
      dedupeKey,
    )
    .run();
  return id;
}

// Stable per-event dedupe key for verified deliveries (webhook inbox
// uniqueness, migration 0012). Empty when the payload carries no
// event id we trust; those deliveries rely on completeOrder's CAS +
// payment uniqueness instead.
export function webhookDedupeKey(
  gateway: string,
  headers: Headers,
  raw: string,
): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (gateway === "stripe" || gateway === "paypal") {
      return parsed.id ? `${gateway}:${String(parsed.id)}` : "";
    }
    if (gateway === "razorpay") {
      const eventId = headers.get("x-razorpay-event-id") ?? "";
      if (eventId) return `razorpay:${eventId}`;
      const entity = (
        parsed.payload as
          | { payment?: { entity?: { id?: string } } }
          | undefined
      )?.payment?.entity;
      return entity?.id
        ? `razorpay:${String(parsed.event ?? "")}:${entity.id}`
        : "";
    }
    if (gateway === "cashfree") {
      const data = (parsed.data ?? {}) as Record<string, unknown>;
      const payment = (data.payment ?? {}) as Record<string, unknown>;
      const refund = (data.refund ?? {}) as Record<string, unknown>;
      const ref = String(
        payment.cf_payment_id ?? refund.cf_refund_id ?? refund.refund_id ?? "",
      );
      return ref ? `cashfree:${String(parsed.type ?? "")}:${ref}` : "";
    }
    if (gateway === "phonepe") {
      if (typeof parsed.response === "string") {
        const decoded = JSON.parse(base64DecodeUtf8(parsed.response)) as {
          code?: string;
          data?: { transactionId?: string; merchantTransactionId?: string };
        };
        const txn = decoded.data?.transactionId ?? "";
        return txn ? `phonepe:${decoded.code ?? ""}:${txn}` : "";
      }
      const inner = (parsed.payload ?? {}) as Record<string, unknown>;
      const ref = String(inner.merchantOrderId ?? inner.orderId ?? "");
      return ref ? `phonepe:${String(parsed.event ?? "")}:${ref}` : "";
    }
  } catch {
    return "";
  }
  return "";
}

export async function webhookAlreadySeen(
  env: Env,
  dedupeKey: string,
): Promise<boolean> {
  if (!dedupeKey) return false;
  const row = await env.DB.prepare(
    "SELECT id FROM webhook_log WHERE dedupe_key = ?",
  )
    .bind(dedupeKey)
    .first<{ id: string }>()
    .catch(() => null);
  return Boolean(row);
}

export interface WebhookOutcome {
  eventType: string;
  externalId: string;
  processed: boolean;
  error: string;
}

// Runs one (already verified) payload through the gateway handler.
export async function processWebhookPayload(
  env: Env,
  gateway: string,
  raw: string,
  origin: string,
): Promise<WebhookOutcome> {
  if (gateway === "paypal") {
    let event: {
      event_type?: string;
      resource?: {
        id?: string;
        custom_id?: string;
        status?: string;
        amount?: { currency_code?: string; value?: string };
        supplementary_data?: { related_ids?: { order_id?: string } };
      };
    } = {};
    try {
      event = JSON.parse(raw);
    } catch {
      return { eventType: "", externalId: "", processed: false, error: "Invalid JSON payload" };
    }
    let processed = false;
    let error = "";
    if (event.event_type === "PAYMENT.CAPTURE.COMPLETED") {
      const orderId = event.resource?.custom_id ?? "";
      if (orderId) {
        const amount = event.resource?.amount;
        const { order, mismatch } = await completeOrder(
          env,
          orderId,
          "paypal",
          event.resource?.id ?? "",
          origin,
          {},
          {
            amountMinor:
              amount?.value !== undefined &&
              Number.isFinite(Number(amount.value))
                ? Math.round(Number(amount.value) * 100)
                : null,
            currency: (amount?.currency_code ?? "").toUpperCase(),
            gatewayOrderId:
              event.resource?.supplementary_data?.related_ids?.order_id ?? "",
            orderReference: orderId,
          },
        );
        processed = Boolean(order) && !mismatch;
        if (!order) error = `Order ${orderId} not found`;
        else if (mismatch) error = mismatch;
      } else {
        error = "No order id (custom_id) in payload";
      }
    } else {
      processed = true; // acknowledged, nothing to do for other events
    }
    return {
      eventType: event.event_type ?? "",
      externalId: event.resource?.id ?? "",
      processed,
      error,
    };
  }

  if (gateway === "razorpay") {
    let event: {
      event?: string;
      payload?: {
        payment?: {
          entity?: {
            id?: string;
            order_id?: string;
            amount?: number;
            currency?: string;
            status?: string;
            notes?: { order_id?: string };
          };
        };
      };
    } = {};
    try {
      event = JSON.parse(raw);
    } catch {
      return { eventType: "", externalId: "", processed: false, error: "Invalid JSON payload" };
    }
    let processed = false;
    let error = "";
    if (event.event === "payment.captured") {
      const entity = event.payload?.payment?.entity;
      let orderId = entity?.notes?.order_id ?? "";
      if (!orderId && entity?.order_id) {
        const row = await env.DB.prepare(
          "SELECT id FROM orders WHERE gateway = 'razorpay' AND gateway_order_id = ?",
        )
          .bind(entity.order_id)
          .first<{ id: string }>();
        orderId = row?.id ?? "";
      }
      if (orderId) {
        const { order, mismatch } = await completeOrder(
          env,
          orderId,
          "razorpay",
          entity?.id ?? "",
          origin,
          {},
          {
            amountMinor:
              typeof entity?.amount === "number" ? entity.amount : null,
            currency: (entity?.currency ?? "").toUpperCase(),
            gatewayOrderId: entity?.order_id ?? "",
            orderReference: entity?.notes?.order_id ?? orderId,
          },
        );
        processed = Boolean(order) && !mismatch;
        if (!order) error = `Order ${orderId} not found`;
        else if (mismatch) error = mismatch;
      } else {
        error = "No matching order for payment";
      }
    } else {
      processed = true;
    }
    return {
      eventType: event.event ?? "",
      externalId: event.payload?.payment?.entity?.id ?? "",
      processed,
      error,
    };
  }

  if (gateway === "stripe") {
    let event: {
      type?: string;
      data?: { object?: Record<string, unknown> };
    } = {};
    try {
      event = JSON.parse(raw);
    } catch {
      return { eventType: "", externalId: "", processed: false, error: "Invalid JSON payload" };
    }
    const obj = event.data?.object ?? {};
    const type = event.type ?? "";
    let processed = false;
    let error = "";
    try {
      if (type === "checkout.session.completed") {
        const metadata = obj.metadata as { order_id?: string } | undefined;
        const orderId = metadata?.order_id ?? String(obj.client_reference_id ?? "");
        const pi = obj.payment_intent as
          | string
          | { id?: string; customer?: string; payment_method?: string | { id?: string } }
          | undefined;
        let paymentIntentId = typeof pi === "string" ? pi : (pi?.id ?? "");
        let customerId = typeof obj.customer === "string" ? obj.customer : "";
        let paymentMethodId = "";
        if (typeof pi === "object" && pi) {
          customerId = customerId || (pi.customer ?? "");
          paymentMethodId =
            typeof pi.payment_method === "string"
              ? pi.payment_method
              : (pi.payment_method?.id ?? "");
        }
        if (obj.payment_status === "paid" && orderId) {
          // Best-effort: expand the session to learn the saved card.
          // Completion must not fail if this lookup does.
          if (!paymentMethodId && obj.id) {
            const info = await stripeRetrieveSession(env, String(obj.id)).catch(() => null);
            if (info) {
              paymentIntentId = paymentIntentId || info.paymentIntentId;
              customerId = customerId || info.customerId;
              paymentMethodId = info.paymentMethodId;
            }
          }
          const currency = String(obj.currency ?? "").toUpperCase();
          const { order, mismatch } = await completeOrder(
            env, orderId, "stripe", paymentIntentId, origin,
            {
              stripeCustomerId: customerId,
              stripePaymentMethodId: paymentMethodId,
            },
            {
              amountMinor:
                typeof obj.amount_total === "number"
                  ? fromStripeAmount(obj.amount_total, currency)
                  : null,
              currency,
              gatewayOrderId: String(obj.id ?? ""),
              orderReference: orderId,
            },
          );
          processed = Boolean(order) && !mismatch;
          if (!order) error = `Order ${orderId} not found`;
          else if (mismatch) error = mismatch;
        } else {
          processed = true; // unpaid/expired session: nothing to fulfil
        }
      } else if (type === "payment_intent.succeeded") {
        const metadata = obj.metadata as { order_id?: string } | undefined;
        const orderId = metadata?.order_id ?? "";
        if (orderId) {
          const pm = obj.payment_method as string | { id?: string } | undefined;
          const currency = String(obj.currency ?? "").toUpperCase();
          const received =
            typeof obj.amount_received === "number"
              ? obj.amount_received
              : typeof obj.amount === "number"
                ? obj.amount
                : null;
          const { order, mismatch } = await completeOrder(
            env,
            orderId,
            "stripe",
            String(obj.id ?? ""),
            origin,
            {
              stripeCustomerId: typeof obj.customer === "string" ? obj.customer : "",
              stripePaymentMethodId:
                typeof pm === "string" ? pm : (pm?.id ?? ""),
            },
            {
              amountMinor:
                received === null ? null : fromStripeAmount(received, currency),
              currency,
              orderReference: orderId,
            },
          );
          processed = Boolean(order) && !mismatch;
          if (!order) error = `Order ${orderId} not found`;
          else if (mismatch) error = mismatch;
        } else {
          processed = true;
        }
      } else if (type === "charge.refunded") {
        // Sync refunds issued from the Stripe dashboard.
        const paymentIntentId = String(obj.payment_intent ?? "");
        const amountRefunded = Number(obj.amount_refunded ?? 0);
        const row = paymentIntentId
          ? await env.DB.prepare(
              "SELECT id FROM orders WHERE gateway = 'stripe' AND gateway_payment_id = ?",
            )
              .bind(paymentIntentId)
              .first<{ id: string }>()
          : null;
        if (row) {
          const order = await getOrder(env, row.id);
          if (order) {
            const target = fromStripeAmount(
              amountRefunded,
              String(obj.currency ?? order.currency).toUpperCase(),
            );
            const delta = target - (order.refunded_minor ?? 0);
            if (delta > 0) {
              await applyRefund(env, order, {
                refundRowId: crypto.randomUUID(),
                gatewayRefundId: String(obj.id ?? ""),
                amountMinor: Math.min(delta, order.total_minor - (order.refunded_minor ?? 0)),
                actor: "stripe-webhook",
                status: "completed",
              });
            }
          }
          processed = true;
        } else {
          processed = true; // unknown charge: acknowledge
        }
      } else {
        processed = true;
      }
    } catch (err) {
      error = String(err).slice(0, 300);
    }
    return {
      eventType: type,
      externalId: String(obj.id ?? ""),
      processed,
      error,
    };
  }

  if (gateway === "phonepe") {
    // Two shapes: v2 JSON events ({event, payload:{merchantOrderId,
    // state,...}}) authenticated by the Authorization header, and v1
    // callbacks ({response: base64}) authenticated by X-VERIFY. The
    // v2 header does not sign the body, so completion always
    // confirms through the Status API first.
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(raw);
    } catch {
      return { eventType: "", externalId: "", processed: false, error: "Invalid JSON payload" };
    }
    let processed = false;
    let error = "";
    let eventType = String(payload.event ?? "");
    let externalId = "";
    try {
      if (typeof payload.response === "string") {
        // v1 callback (signature already verified by the endpoint).
        const decoded = JSON.parse(base64DecodeUtf8(payload.response)) as {
          success?: boolean;
          code?: string;
          data?: {
            merchantTransactionId?: string;
            transactionId?: string;
            amount?: number;
          };
        };
        eventType = decoded.code ?? "phonepe_callback";
        externalId = decoded.data?.transactionId ?? "";
        const merchantTxnId = decoded.data?.merchantTransactionId ?? "";
        if (decoded.code === "PAYMENT_SUCCESS" && merchantTxnId) {
          const row = await env.DB.prepare(
            "SELECT id, total_minor FROM orders WHERE order_number = ?",
          )
            .bind(merchantTxnId)
            .first<{ id: string; total_minor: number }>();
          if (!row) {
            error = `Order ${merchantTxnId} not found`;
          } else {
            const { order, mismatch } = await completeOrder(
              env,
              row.id,
              "phonepe",
              externalId,
              origin,
              {},
              {
                amountMinor:
                  typeof decoded.data?.amount === "number"
                    ? decoded.data.amount
                    : null,
                currency: "INR",
                orderReference: merchantTxnId,
              },
            );
            processed = Boolean(order) && !mismatch;
            if (mismatch) error = mismatch;
          }
        } else {
          processed = true;
        }
      } else {
        const inner = (payload.payload ?? {}) as Record<string, unknown>;
        const merchantOrderId = String(inner.merchantOrderId ?? "");
        externalId = String(inner.orderId ?? inner.refundId ?? "");
        if (eventType === "checkout.order.completed" && merchantOrderId) {
          const status = await phonepeCheckStatus(env, merchantOrderId);
          if (status.state === "COMPLETED") {
            const row = await env.DB.prepare(
              "SELECT id, total_minor FROM orders WHERE order_number = ?",
            )
              .bind(merchantOrderId)
              .first<{ id: string; total_minor: number }>();
            if (!row) {
              error = `Order ${merchantOrderId} not found`;
            } else {
              const { order, mismatch } = await completeOrder(
                env,
                row.id,
                "phonepe",
                status.transactionId,
                origin,
                {},
                {
                  amountMinor: status.amountMinor,
                  currency: "INR",
                  orderReference: merchantOrderId,
                },
              );
              processed = Boolean(order) && !mismatch;
              if (mismatch) error = mismatch;
            }
          } else {
            error = `Status API says ${status.state}; not completing`;
          }
        } else {
          processed = true; // failed/refund/other events: acknowledge
        }
      }
    } catch (err) {
      error = String(err).slice(0, 300);
    }
    return { eventType, externalId, processed, error };
  }

  if (gateway === "cashfree") {
    // PAYMENT_SUCCESS_WEBHOOK completes through central amount
    // binding: the signed payload's payment_amount (decimal
    // rupees), currency and order reference must match the pending
    // order exactly, or the order stays pending + needs-attention.
    // REFUND_STATUS_WEBHOOK syncs refunds issued in the Cashfree
    // dashboard; refunds we issued ourselves are recognised by
    // refund id and never double-counted.
    let payload: {
      type?: string;
      data?: {
        order?: {
          order_id?: string;
          order_amount?: number;
          order_currency?: string;
          order_tags?: { shelfstack_order_id?: string } | null;
        };
        payment?: {
          cf_payment_id?: string | number;
          payment_status?: string;
          payment_amount?: number;
          payment_currency?: string;
        };
        refund?: {
          refund_id?: string;
          cf_refund_id?: string | number;
          refund_amount?: number;
          refund_status?: string;
        };
      };
    } = {};
    try {
      payload = JSON.parse(raw);
    } catch {
      return { eventType: "", externalId: "", processed: false, error: "Invalid JSON payload" };
    }
    const type = payload.type ?? "";
    const orderBlock = payload.data?.order ?? {};
    const payment = payload.data?.payment ?? {};
    const refund = payload.data?.refund ?? {};
    let processed = false;
    let error = "";
    try {
      const findOrder = async () => {
        const tagId = orderBlock.order_tags?.shelfstack_order_id ?? "";
        if (tagId) {
          const byId = await getOrder(env, tagId);
          if (byId) return byId;
        }
        if (orderBlock.order_id) {
          const row = await env.DB.prepare(
            "SELECT id FROM orders WHERE order_number = ?",
          )
            .bind(orderBlock.order_id)
            .first<{ id: string }>();
          if (row) return getOrder(env, row.id);
        }
        return null;
      };
      if (
        type === "PAYMENT_SUCCESS_WEBHOOK" &&
        String(payment.payment_status ?? "").toUpperCase() === "SUCCESS"
      ) {
        const order = await findOrder();
        if (!order) {
          error = `Order ${orderBlock.order_id ?? "(none)"} not found`;
        } else {
          const { order: paid, mismatch } = await completeOrder(
            env,
            order.id,
            "cashfree",
            String(payment.cf_payment_id ?? ""),
            origin,
            {},
            {
              amountMinor: cashfreeAmountToMinor(
                payment.payment_amount ?? orderBlock.order_amount,
              ),
              currency: String(
                payment.payment_currency ?? orderBlock.order_currency ?? "",
              ).toUpperCase(),
              gatewayOrderId: orderBlock.order_id ?? "",
              orderReference:
                orderBlock.order_tags?.shelfstack_order_id ??
                orderBlock.order_id ??
                "",
            },
          );
          processed = Boolean(paid) && !mismatch;
          if (mismatch) error = mismatch;
        }
      } else if (type === "REFUND_STATUS_WEBHOOK") {
        const status = String(refund.refund_status ?? "").toUpperCase();
        if (status === "SUCCESS") {
          const order = await findOrder();
          if (!order) {
            processed = true; // unknown order: acknowledge
          } else {
            const gatewayRefundId = String(refund.refund_id ?? refund.cf_refund_id ?? "");
            const existing = gatewayRefundId
              ? await env.DB.prepare(
                  "SELECT id FROM refunds WHERE order_id = ? AND gateway_refund_id = ?",
                )
                  .bind(order.id, gatewayRefundId)
                  .first<{ id: string }>()
              : null;
            const amountMinor = cashfreeAmountToMinor(refund.refund_amount);
            const remaining = order.total_minor - (order.refunded_minor ?? 0);
            if (!existing && amountMinor !== null && amountMinor > 0 && remaining > 0) {
              await applyRefund(env, order, {
                refundRowId: crypto.randomUUID(),
                gatewayRefundId,
                amountMinor: Math.min(amountMinor, remaining),
                actor: "cashfree-webhook",
                status: "SUCCESS",
              });
            }
            processed = true;
          }
        } else {
          processed = true; // PENDING/CANCELLED/etc: nothing to book yet
        }
      } else {
        processed = true; // failed / user-dropped / other: acknowledge
      }
    } catch (err) {
      error = String(err).slice(0, 300);
    }
    return {
      eventType: type,
      externalId: String(
        payment.cf_payment_id ?? refund.cf_refund_id ?? refund.refund_id ?? "",
      ),
      processed,
      error,
    };
  }

  if (gateway === "zeptomail") {
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(raw);
    } catch {
      return { eventType: "", externalId: "", processed: false, error: "Invalid JSON payload" };
    }
    const eventsRaw = (payload.events ?? payload.event_data ?? [
      payload,
    ]) as Array<Record<string, unknown>>;
    let processed = false;
    for (const e of Array.isArray(eventsRaw) ? eventsRaw : [payload]) {
      const type = String(
        e.event_name ?? e.event ?? e.type ?? payload.event_name ?? "",
      ).toLowerCase();
      const email = String(
        (e.email_address as string) ??
          (e.to as string) ??
          ((e.email as Record<string, unknown>)?.address as string) ??
          "",
      ).toLowerCase();
      const messageId = String(e.message_id ?? e.request_id ?? "");
      // De-dupe so replays do not duplicate email events.
      const existing = messageId
        ? await env.DB.prepare(
            `SELECT id FROM email_events
             WHERE provider = 'zeptomail' AND provider_message_id = ? AND event_type = ? AND email = ?`,
          )
            .bind(messageId, type || "unknown", email)
            .first<{ id: string }>()
        : null;
      if (!existing) {
        await env.DB.prepare(
          "INSERT INTO email_events (id, email, event_type, provider, provider_message_id, detail_json) VALUES (?, ?, ?, 'zeptomail', ?, ?)",
        )
          .bind(
            crypto.randomUUID(),
            email,
            type || "unknown",
            messageId,
            JSON.stringify(e).slice(0, 2000),
          )
          .run();
      }
      if (
        email &&
        (type.includes("bounce") || type.includes("complaint") || type.includes("spam"))
      ) {
        await env.DB.prepare(
          "INSERT OR IGNORE INTO suppressions (email, reason) VALUES (?, ?)",
        )
          .bind(email, type)
          .run();
      }
      processed = true;
    }
    return {
      eventType: String(payload.event_name ?? ""),
      externalId: "",
      processed,
      error: "",
    };
  }

  return { eventType: "", externalId: "", processed: false, error: `Unknown gateway ${gateway}` };
}

// Live-endpoint verification, kept next to processing so replay rules
// stay obvious: replay skips this only for previously-verified rows.
export async function verifyWebhook(
  env: Env,
  gateway: string,
  headers: Headers,
  raw: string,
): Promise<boolean> {
  if (gateway === "paypal") return paypalVerifyWebhook(env, headers, raw);
  if (gateway === "razorpay") {
    return razorpayVerifyWebhook(env, raw, headers.get("x-razorpay-signature") ?? "");
  }
  if (gateway === "stripe") return stripeVerifyWebhook(env, headers, raw);
  if (gateway === "cashfree") return cashfreeVerifyWebhook(env, headers, raw);
  if (gateway === "phonepe") {
    if (await phonepeVerifyV2Webhook(env, headers)) return true;
    try {
      const parsed = JSON.parse(raw) as { response?: string };
      if (typeof parsed.response === "string") {
        return phonepeVerifyV1Callback(
          env,
          parsed.response,
          headers.get("x-verify") ?? "",
        );
      }
    } catch {
      return false;
    }
    return false;
  }
  if (gateway === "zeptomail") {
    const s = await getSettings(env, ["zeptomail_webhook_secret"]);
    if (!s.zeptomail_webhook_secret) return false;
    return timingSafeEqual(
      headers.get("x-zeptomail-secret") ?? "",
      s.zeptomail_webhook_secret,
    );
  }
  return false;
}
