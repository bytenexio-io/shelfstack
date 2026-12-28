// Gateway refunds from admin: PayPal capture refund, Razorpay
// payment refund, Stripe PaymentIntent refund, PhonePe refund,
// Cashfree order refund, and a
// simulated TEST-gateway refund. Partial refunds keep the order paid
// (downloads and license keys stay live) and track the cumulative
// refunded amount; a full refund flips the order to refunded and
// revokes download grants and license keys (with their device
// activations). Every refund lands in the refunds ledger + audit log.

import { Env, getSettings, recordEvent } from "./core";
import { getComplianceSettings } from "./compliance";
import { OrderRow, getOrder } from "./payments";
import { paypalRefundCapture } from "./paypal";
import { razorpayRefundPayment } from "./razorpay";
import { stripeRefundPaymentIntent } from "./stripe";
import { phonepeRefund } from "./phonepe";
import { cashfreeRefund } from "./cashfree";
import { audit } from "./security";
import { revokeOrderLicenses } from "./licenses";
import { emitOrderRefunded } from "./outbound";

export interface RefundResult {
  refundId: string;
  gatewayRefundId: string;
  amountMinor: number;
  full: boolean;
  status: string;
}

export async function refundOrder(
  env: Env,
  orderId: string,
  amountMinor: number | null,
  actor: string,
  origin: string,
): Promise<RefundResult> {
  const order = await getOrder(env, orderId);
  if (!order) throw new Error("Order not found.");
  if (order.status !== "paid") {
    throw new Error(`Only paid orders can be refunded (this order is ${order.status}).`);
  }
  const remaining = order.total_minor - (order.refunded_minor ?? 0);
  if (remaining <= 0) throw new Error("This order has already been fully refunded.");
  const amount = amountMinor === null ? remaining : Math.round(amountMinor);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Enter a refund amount greater than zero.");
  }
  if (amount > remaining) {
    throw new Error(
      `Refund amount exceeds the refundable remainder (${remaining} minor units).`,
    );
  }
  const full = amount === remaining;
  const refundRowId = crypto.randomUUID();
  // Idempotency keys derive from the refund row, so an admin retry of
  // the same submission cannot double-refund at the gateway, while a
  // deliberate second partial refund gets its own key.
  const idempotencyKey = `refund:${refundRowId}`;

  let gatewayRefundId = "";
  let gatewayStatus = "completed";
  const paymentId = order.gateway_payment_id ?? "";
  switch (order.gateway) {
    case "test":
    case "coupon": {
      const s = await getSettings(env, ["test_mode"]);
      if (order.gateway === "test" && s.test_mode !== "1") {
        throw new Error("TEST gateway refund requires test mode to be on.");
      }
      gatewayRefundId = `test_refund_${refundRowId}`;
      break;
    }
    case "paypal": {
      if (!paymentId) throw new Error("No PayPal capture ID stored for this order.");
      const r = await paypalRefundCapture(
        env,
        paymentId,
        full && (order.refunded_minor ?? 0) === 0 ? null : amount,
        order.currency,
        idempotencyKey,
      );
      gatewayRefundId = r.refundId;
      gatewayStatus = r.status || "completed";
      break;
    }
    case "razorpay": {
      if (!paymentId) throw new Error("No Razorpay payment ID stored for this order.");
      const r = await razorpayRefundPayment(
        env,
        paymentId,
        full && (order.refunded_minor ?? 0) === 0 ? null : amount,
        order.order_number,
      );
      gatewayRefundId = r.refundId;
      gatewayStatus = r.status || "pending";
      break;
    }
    case "stripe": {
      if (!paymentId) throw new Error("No Stripe PaymentIntent ID stored for this order.");
      const r = await stripeRefundPaymentIntent(
        env,
        paymentId,
        full && (order.refunded_minor ?? 0) === 0 ? null : amount,
        order.currency,
        idempotencyKey,
      );
      gatewayRefundId = r.refundId;
      gatewayStatus = r.status || "completed";
      break;
    }
    case "phonepe": {
      const merchantRefundId = `RF-${order.order_number}-${refundRowId.slice(0, 8)}`.slice(0, 63);
      const r = await phonepeRefund(env, order, amount, merchantRefundId, origin);
      gatewayRefundId = r.refundId;
      gatewayStatus = r.status || "pending";
      break;
    }
    case "cashfree": {
      const refundId = `RF${order.order_number.replace(/[^A-Za-z0-9]/g, "")}${refundRowId.replace(/[^A-Za-z0-9]/g, "").slice(0, 8)}`;
      const r = await cashfreeRefund(env, order, amount, refundId, idempotencyKey);
      gatewayRefundId = r.refundId;
      gatewayStatus = r.status || "PENDING";
      break;
    }
    default:
      throw new Error(
        `Gateway "${order.gateway || "unknown"}" has no refund API here. Refund in the gateway dashboard, then use "Mark refunded only".`,
      );
  }

  await applyRefund(env, order, {
    refundRowId,
    gatewayRefundId,
    amountMinor: amount,
    actor,
    status: gatewayStatus,
  });
  return {
    refundId: refundRowId,
    gatewayRefundId,
    amountMinor: amount,
    full,
    status: gatewayStatus,
  };
}

// Shared bookkeeping for API refunds and webhook-synced refunds.
export async function applyRefund(
  env: Env,
  order: OrderRow,
  refund: {
    refundRowId: string;
    gatewayRefundId: string;
    amountMinor: number;
    actor: string;
    status: string;
  },
): Promise<void> {
  const newRefunded = (order.refunded_minor ?? 0) + refund.amountMinor;
  const full = newRefunded >= order.total_minor;
  const statements = [
    env.DB.prepare(
      `INSERT INTO refunds (id, order_id, gateway, gateway_refund_id, amount_minor, currency, status, actor)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      refund.refundRowId,
      order.id,
      order.gateway,
      refund.gatewayRefundId,
      refund.amountMinor,
      order.currency,
      refund.status,
      refund.actor,
    ),
    env.DB.prepare(
      `UPDATE orders SET refunded_minor = ?,
         status = CASE WHEN ? THEN 'refunded' ELSE status END,
         refunded_at = CASE WHEN ? THEN datetime('now') ELSE refunded_at END,
         updated_at = datetime('now')
       WHERE id = ?`,
    ).bind(newRefunded, full ? 1 : 0, full ? 1 : 0, order.id),
    env.DB.prepare(
      `INSERT INTO payments (id, order_id, gateway, gateway_payment_id, status, amount_minor, currency)
       VALUES (?, ?, ?, ?, 'refunded', ?, ?)`,
    ).bind(
      crypto.randomUUID(),
      order.id,
      order.gateway,
      refund.gatewayRefundId,
      -refund.amountMinor,
      order.currency,
    ),
  ];
  if (full) {
    statements.push(
      env.DB.prepare(
        "UPDATE download_grants SET revoked_at = datetime('now') WHERE order_id = ? AND revoked_at IS NULL",
      ).bind(order.id),
    );
  }
  await env.DB.batch(statements);
  if (full) {
    await revokeOrderLicenses(env, order.id, "order refunded").catch(
      () => undefined,
    );
  }
  await audit(
    env,
    refund.actor,
    "refund_issued",
    `${order.order_number} ${order.currency} ${(refund.amountMinor / 100).toFixed(2)} via ${order.gateway}${full ? " (full)" : " (partial)"} ${refund.gatewayRefundId}`,
  );
  const compliance = await getComplianceSettings(env);
  if (!compliance.consentBannerEnabled || order.consent_given === 1) {
    await recordEvent(env, {
      event_type: "refund",
      order_id: order.id,
      value_minor: -refund.amountMinor,
      currency: order.currency,
      attribution: {
        ref: order.ref,
        utm_source: order.utm_source,
        utm_medium: order.utm_medium,
        utm_campaign: order.utm_campaign,
      },
      meta: { gateway: order.gateway, full, funnel_step: order.funnel_step || undefined },
      variant: order.variant,
    });
  }
  // Outbound webhook (Increment I), deduped per refund row so partial
  // refunds each emit once.
  await emitOrderRefunded(env, order.id, {
    refundId: refund.refundRowId,
    amountMinor: refund.amountMinor,
    full,
    gatewayRefundId: refund.gatewayRefundId,
  }).catch(() => undefined);
}
