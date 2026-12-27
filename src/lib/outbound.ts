// Outbound webhooks (Increment I): owner-configured subscriptions that
// receive signed HTTP POSTs when store events happen. This is the
// opposite direction from lib/webhooks.ts, which receives gateway
// webhooks (PayPal/Razorpay/Stripe/PhonePe).
//
// Delivery model:
// - emitWebhookEvent() is called from the real event points (order
//   creation/completion, refunds, lead signup/confirm, license
//   activation, abandoned-checkout marking). It is idempotent: the
//   dedupe key (event type + entity, or a caller-supplied key for
//   repeatable events like partial refunds) is unique in
//   webhook_events, so retries of the caller never double-deliver.
// - One delivery row per matching enabled subscription is queued on
//   the existing EMAIL_QUEUE binding (message type 'webhook'; renaming
//   the binding would break existing deploys). Each delivery retries
//   independently with exponential backoff, max 5 attempts, then lands
//   in 'failed' where the owner can replay it from admin.
// - Signing: X-Shelfstack-Signature: sha256=<hex> where the HMAC is
//   SHA-256 over "<unix-seconds>.<raw JSON body>" with the subscription
//   secret. X-Shelfstack-Timestamp carries the seconds. Receivers
//   should verify the signature and reject stale timestamps (>5 min).
// - Payloads never contain secrets: no gateway payment IDs, no license
//   keys, no download tokens, no password/session material.

import {
  Env,
  decryptSecret,
  encryptSecret,
  getSettings,
  hmacSha256Hex,
  randomToken,
} from "./core";

export const WEBHOOK_EVENT_TYPES = [
  "order.created",
  "order.paid",
  "order.refunded",
  "lead.created",
  "lead.confirmed",
  "license.activated",
  "checkout.abandoned",
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

export const WEBHOOK_EVENT_LABELS: Record<string, string> = {
  "order.created": "Order created (pending checkout)",
  "order.paid": "Order paid",
  "order.refunded": "Order refunded (full or partial)",
  "lead.created": "Lead created (double opt-in pending)",
  "lead.confirmed": "Lead confirmed (double opt-in complete)",
  "license.activated": "License key activated on a device",
  "checkout.abandoned": "Checkout abandoned",
  ping: "Test ping",
};

export const MAX_WEBHOOK_ATTEMPTS = 5;

// Backoff before attempt N+1, seconds: 60, 120, 240, 480 (capped 900).
export function webhookRetryDelaySeconds(attemptsSoFar: number): number {
  return Math.min(900, 60 * 2 ** Math.max(0, attemptsSoFar - 1));
}

export interface WebhookSubscription {
  id: string;
  name: string;
  url: string;
  events_json: string;
  secret_enc: string;
  secret_prefix: string;
  enabled: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export function parseSubscriptionEvents(json: string): string[] {
  try {
    const parsed = JSON.parse(json || "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is string =>
        typeof e === "string" &&
        (WEBHOOK_EVENT_TYPES as readonly string[]).includes(e),
    );
  } catch {
    return [];
  }
}

// Subscription URL rules: https only, except http to localhost /
// 127.0.0.1 / [::1] while test mode is on (local development and the
// smoke suite's capture server). Credentials in the URL and cloud
// metadata hosts are always rejected.
export function validateWebhookUrl(
  raw: string,
  testMode: boolean,
): { ok: true; url: string } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return { ok: false, error: "Enter a valid URL, e.g. https://example.com/hooks/shelfstack" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Webhook URLs must not contain a username or password." };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "169.254.169.254" ||
    host === "metadata.google.internal" ||
    host.endsWith(".internal")
  ) {
    return { ok: false, error: "That host is not allowed for webhook delivery." };
  }
  const isLocalhost =
    host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  if (parsed.protocol === "https:") return { ok: true, url: parsed.toString() };
  if (parsed.protocol === "http:" && isLocalhost && testMode) {
    return { ok: true, url: parsed.toString() };
  }
  if (parsed.protocol === "http:" && isLocalhost) {
    return {
      ok: false,
      error: "http://localhost webhook URLs are only allowed while test mode is on. Use https for live endpoints.",
    };
  }
  return { ok: false, error: "Webhook URLs must use https." };
}

export async function generateWebhookSecret(
  env: Env,
): Promise<{ secret: string; secretEnc: string; secretPrefix: string }> {
  const secret = `whsec_${randomToken(24)}`;
  return {
    secret,
    secretEnc: await encryptSecret(env.MASTER_ENCRYPTION_KEY, secret),
    secretPrefix: secret.slice(0, 14),
  };
}

// ---------- payload builders (secret-free snapshots) ----------

interface OrderSnapshotRow {
  id: string;
  order_number: string;
  email: string;
  status: string;
  currency: string;
  subtotal_minor: number;
  discount_minor: number;
  tax_minor: number;
  total_minor: number;
  refunded_minor: number;
  coupon_code: string | null;
  gateway: string;
  parent_order_id: string | null;
  funnel_step: string;
  buyer_country: string;
  paid_at: string | null;
  refunded_at: string | null;
  created_at: string;
}

export async function orderWebhookData(
  env: Env,
  orderId: string,
  extra: Record<string, unknown> = {},
): Promise<Record<string, unknown> | null> {
  const order = await env.DB.prepare(
    `SELECT id, order_number, email, status, currency, subtotal_minor,
            discount_minor, tax_minor, total_minor, refunded_minor,
            coupon_code, gateway, parent_order_id, funnel_step,
            buyer_country, paid_at, refunded_at, created_at
     FROM orders WHERE id = ?`,
  )
    .bind(orderId)
    .first<OrderSnapshotRow>();
  if (!order) return null;
  const items = await env.DB.prepare(
    `SELECT product_id, title_snapshot, price_minor, is_bump
     FROM order_items WHERE order_id = ? ORDER BY rowid`,
  )
    .bind(orderId)
    .all<{
      product_id: string | null;
      title_snapshot: string;
      price_minor: number;
      is_bump: number;
    }>();
  return {
    order: {
      id: order.id,
      order_number: order.order_number,
      email: order.email,
      status: order.status,
      currency: order.currency,
      subtotal_minor: order.subtotal_minor,
      discount_minor: order.discount_minor,
      tax_minor: order.tax_minor ?? 0,
      total_minor: order.total_minor,
      refunded_minor: order.refunded_minor ?? 0,
      coupon_code: order.coupon_code,
      gateway: order.gateway,
      parent_order_id: order.parent_order_id,
      funnel_step: order.funnel_step || null,
      buyer_country: order.buyer_country || null,
      paid_at: order.paid_at,
      refunded_at: order.refunded_at,
      created_at: order.created_at,
      items: items.results.map((i) => ({
        product_id: i.product_id,
        title: i.title_snapshot,
        price_minor: i.price_minor,
        is_bump: i.is_bump === 1,
      })),
    },
    ...extra,
  };
}

export async function leadWebhookData(
  env: Env,
  leadId: string,
): Promise<Record<string, unknown> | null> {
  const lead = await env.DB.prepare(
    `SELECT l.id, l.email, l.name, l.status, l.product_id, l.source,
            l.confirmed_at, l.created_at, p.slug AS product_slug,
            p.title AS product_title
     FROM leads l LEFT JOIN products p ON p.id = l.product_id
     WHERE l.id = ?`,
  )
    .bind(leadId)
    .first<Record<string, unknown>>();
  if (!lead) return null;
  return {
    lead: {
      id: lead.id,
      email: lead.email,
      name: lead.name,
      status: lead.status,
      product_id: lead.product_id,
      product_slug: lead.product_slug,
      product_title: lead.product_title,
      source: lead.source,
      confirmed_at: lead.confirmed_at,
      created_at: lead.created_at,
    },
  };
}

// ---------- emit ----------

function sqlTime(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").slice(0, 19);
}

// Records the event once (dedupe) and queues one delivery per matching
// enabled subscription. Never throws into the caller's flow: webhook
// plumbing must not break checkout, refunds or signups. Returns the
// number of deliveries queued (0 when deduped or no subscribers).
export async function emitWebhookEvent(
  env: Env,
  eventType: WebhookEventType,
  entityId: string,
  data: Record<string, unknown>,
  dedupeKey?: string,
): Promise<number> {
  try {
    const eventId = crypto.randomUUID();
    const payload = {
      id: eventId,
      type: eventType,
      created_at: new Date().toISOString(),
      data,
    };
    const inserted = await env.DB.prepare(
      `INSERT OR IGNORE INTO webhook_events
         (id, event_type, entity_id, dedupe_key, payload_json)
       VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(
        eventId,
        eventType,
        entityId,
        dedupeKey ?? `${eventType}:${entityId}`,
        JSON.stringify(payload),
      )
      .run();
    if ((inserted.meta.changes ?? 0) === 0) return 0; // already emitted

    const subs = await env.DB.prepare(
      "SELECT * FROM webhook_subscriptions WHERE enabled = 1",
    ).all<WebhookSubscription>();
    let queued = 0;
    for (const sub of subs.results) {
      if (!parseSubscriptionEvents(sub.events_json).includes(eventType)) {
        continue;
      }
      const deliveryId = crypto.randomUUID();
      await env.DB.prepare(
        `INSERT INTO webhook_deliveries
           (id, subscription_id, event_id, event_type, status)
         VALUES (?, ?, ?, ?, 'queued')`,
      )
        .bind(deliveryId, sub.id, eventId, eventType)
        .run();
      await env.EMAIL_QUEUE.send({ type: "webhook", deliveryId }).catch(
        () => undefined,
      );
      queued++;
    }
    return queued;
  } catch {
    return 0;
  }
}

// Convenience wrappers for the order lifecycle points.
export async function emitOrderEvent(
  env: Env,
  eventType: "order.created" | "order.paid",
  orderId: string,
): Promise<void> {
  const data = await orderWebhookData(env, orderId).catch(() => null);
  if (data) await emitWebhookEvent(env, eventType, orderId, data);
}

export async function emitOrderRefunded(
  env: Env,
  orderId: string,
  refund: {
    refundId: string;
    amountMinor: number;
    full: boolean;
    gatewayRefundId: string;
  },
): Promise<void> {
  const data = await orderWebhookData(env, orderId, {
    refund: {
      id: refund.refundId,
      amount_minor: refund.amountMinor,
      full: refund.full,
      gateway_refund_id: refund.gatewayRefundId,
    },
  }).catch(() => null);
  if (!data) return;
  // Partial refunds repeat, so the dedupe key is per refund row, not
  // per order.
  await emitWebhookEvent(
    env,
    "order.refunded",
    orderId,
    data,
    `order.refunded:${refund.refundId}`,
  );
}

export async function emitLeadEvent(
  env: Env,
  eventType: "lead.created" | "lead.confirmed",
  leadId: string,
): Promise<void> {
  const data = await leadWebhookData(env, leadId).catch(() => null);
  if (data) await emitWebhookEvent(env, eventType, leadId, data);
}

// Test ping: a one-off event delivered only to this subscription
// (works while the subscription is disabled, so owners can verify an
// endpoint before enabling it). Fresh dedupe key every time.
export async function sendWebhookPing(
  env: Env,
  subscriptionId: string,
): Promise<string | null> {
  const sub = await env.DB.prepare(
    "SELECT id FROM webhook_subscriptions WHERE id = ?",
  )
    .bind(subscriptionId)
    .first<{ id: string }>();
  if (!sub) return null;
  const eventId = crypto.randomUUID();
  const payload = {
    id: eventId,
    type: "ping",
    created_at: new Date().toISOString(),
    data: {
      message:
        "Shelfstack webhook test ping. If you can read this, the endpoint and signature verification work.",
      subscription_id: subscriptionId,
    },
  };
  const deliveryId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO webhook_events (id, event_type, entity_id, dedupe_key, payload_json)
       VALUES (?, 'ping', ?, ?, ?)`,
    ).bind(
      eventId,
      subscriptionId,
      `ping:${eventId}`,
      JSON.stringify(payload),
    ),
    env.DB.prepare(
      `INSERT INTO webhook_deliveries
         (id, subscription_id, event_id, event_type, status)
       VALUES (?, ?, ?, 'ping', 'queued')`,
    ).bind(deliveryId, subscriptionId, eventId),
  ]);
  await env.EMAIL_QUEUE.send({ type: "webhook", deliveryId }).catch(
    () => undefined,
  );
  return deliveryId;
}

// Replay a delivery: fresh attempt budget, same event payload (same
// event id, so receivers can dedupe), replay counter recorded.
export async function replayWebhookDelivery(
  env: Env,
  deliveryId: string,
): Promise<boolean> {
  const result = await env.DB.prepare(
    `UPDATE webhook_deliveries
     SET status = 'queued', attempts = 0, next_attempt_at = NULL,
         replay_count = replay_count + 1, updated_at = datetime('now')
     WHERE id = ? AND status IN ('delivered', 'failed', 'retrying', 'cancelled')`,
  )
    .bind(deliveryId)
    .run();
  if ((result.meta.changes ?? 0) === 0) return false;
  await env.EMAIL_QUEUE.send({ type: "webhook", deliveryId }).catch(
    () => undefined,
  );
  return true;
}

// ---------- delivery worker ----------

interface DeliveryJoinRow {
  id: string;
  subscription_id: string;
  event_id: string;
  event_type: string;
  status: string;
  attempts: number;
  payload_json: string;
  url: string;
  secret_enc: string;
  enabled: number;
}

// One delivery attempt. Returns 'retry' when the queue should redeliver
// after backoff, 'done' otherwise. The row is claimed first so two
// queue messages for the same delivery cannot send twice concurrently.
export async function processWebhookDelivery(
  env: Env,
  deliveryId: string,
): Promise<{ outcome: "retry" | "done"; delaySeconds: number }> {
  const done = { outcome: "done" as const, delaySeconds: 0 };
  const claim = await env.DB.prepare(
    `UPDATE webhook_deliveries
     SET status = 'delivering', attempts = attempts + 1,
         last_attempt_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ? AND status IN ('queued', 'retrying')`,
  )
    .bind(deliveryId)
    .run();
  if ((claim.meta.changes ?? 0) === 0) return done;

  const row = await env.DB.prepare(
    `SELECT d.id, d.subscription_id, d.event_id, d.event_type, d.status,
            d.attempts, e.payload_json, s.url, s.secret_enc, s.enabled
     FROM webhook_deliveries d
     JOIN webhook_events e ON e.id = d.event_id
     JOIN webhook_subscriptions s ON s.id = d.subscription_id
     WHERE d.id = ?`,
  )
    .bind(deliveryId)
    .first<DeliveryJoinRow>();
  if (!row) return done;

  // A subscription disabled after queueing cancels pending deliveries
  // (pings are exempt: they are explicit owner tests).
  if (!row.enabled && row.event_type !== "ping") {
    await env.DB.prepare(
      `UPDATE webhook_deliveries SET status = 'cancelled',
         error = 'Subscription disabled before delivery.',
         updated_at = datetime('now') WHERE id = ?`,
    )
      .bind(deliveryId)
      .run();
    return done;
  }

  // Re-validate the URL at delivery time: a localhost endpoint created
  // in test mode must stop receiving once test mode is off.
  const settings = await getSettings(env, ["test_mode"]);
  const valid = validateWebhookUrl(row.url, settings.test_mode === "1");
  if (!valid.ok) {
    await env.DB.prepare(
      `UPDATE webhook_deliveries SET status = 'failed', error = ?,
         updated_at = datetime('now') WHERE id = ?`,
    )
      .bind(valid.error, deliveryId)
      .run();
    return done;
  }

  let secret = "";
  try {
    secret = await decryptSecret(env.MASTER_ENCRYPTION_KEY, row.secret_enc);
  } catch {
    secret = "";
  }
  const body = row.payload_json;
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = secret
    ? await hmacSha256Hex(secret, `${timestamp}.${body}`)
    : "";

  let responseCode: number | null = null;
  let snippet = "";
  let error = "";
  try {
    const res = await fetch(row.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "Shelfstack-Webhooks/1.0",
        "x-shelfstack-event": row.event_type,
        "x-shelfstack-delivery": row.id,
        "x-shelfstack-timestamp": String(timestamp),
        "x-shelfstack-signature": `sha256=${signature}`,
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    responseCode = res.status;
    snippet = (await res.text().catch(() => "")).slice(0, 500);
    if (res.status >= 200 && res.status < 300) {
      await env.DB.prepare(
        `UPDATE webhook_deliveries
         SET status = 'delivered', response_code = ?, response_snippet = ?,
             error = '', next_attempt_at = NULL,
             delivered_at = datetime('now'), updated_at = datetime('now')
         WHERE id = ?`,
      )
        .bind(responseCode, snippet, deliveryId)
        .run();
      return done;
    }
    error = `Endpoint returned HTTP ${res.status}.`;
  } catch (err) {
    error = `Delivery failed: ${String(err).replace(/^Error:\s*/, "").slice(0, 300)}`;
  }

  if (row.attempts >= MAX_WEBHOOK_ATTEMPTS) {
    await env.DB.prepare(
      `UPDATE webhook_deliveries
       SET status = 'failed', response_code = ?, response_snippet = ?,
           error = ?, next_attempt_at = NULL, updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(responseCode, snippet, error, deliveryId)
      .run();
    return done;
  }
  const delay = webhookRetryDelaySeconds(row.attempts);
  await env.DB.prepare(
    `UPDATE webhook_deliveries
     SET status = 'retrying', response_code = ?, response_snippet = ?,
         error = ?, next_attempt_at = ?, updated_at = datetime('now')
     WHERE id = ?`,
  )
    .bind(
      responseCode,
      snippet,
      error,
      sqlTime(Date.now() + delay * 1000),
      deliveryId,
    )
    .run();
  return { outcome: "retry", delaySeconds: delay };
}

// Cron sweep: re-queue deliveries whose queue message was lost
// (queued/retrying past their next attempt) and deliveries stuck in
// 'delivering' by a crashed worker.
export async function runWebhookSweep(env: Env): Promise<void> {
  await env.DB.prepare(
    `UPDATE webhook_deliveries SET status = 'queued',
       updated_at = datetime('now')
     WHERE status = 'delivering'
       AND updated_at < datetime('now', '-10 minutes')`,
  )
    .run()
    .catch(() => undefined);
  const due = await env.DB.prepare(
    `SELECT id FROM webhook_deliveries
     WHERE status IN ('queued', 'retrying')
       AND (next_attempt_at IS NULL OR next_attempt_at <= datetime('now'))
       AND updated_at < datetime('now', '-2 minutes')
     ORDER BY created_at LIMIT 50`,
  )
    .all<{ id: string }>()
    .catch(() => ({ results: [] as Array<{ id: string }> }));
  for (const row of due.results) {
    await env.EMAIL_QUEUE.send({ type: "webhook", deliveryId: row.id }).catch(
      () => undefined,
    );
  }
}
