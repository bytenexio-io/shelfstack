// Abandoned-checkout recovery: cron (or an admin-triggered run)
// finds checkout sessions with an email that never converted, older
// than the configured delay, and sends a marketing recovery email
// with a signed link that resumes checkout prefilled. Max reminders
// and spacing are configurable; converted, anonymised and suppressed
// addresses are never emailed, and buyers who later bought the same
// product are left alone. Recovery orders are attributed back to the
// session (abandoned_recovered event in completeOrder).
//
// Cron has no request origin, so recovery links use the site_url
// setting. The admin run endpoint uses the request origin and, in
// test mode only, accepts a simulated clock offset so the finder /
// sender logic is deterministically smoke-testable.

import {
  Env,
  getSettings,
  hmacSha256Hex,
  recordEvent,
  timingSafeEqual,
} from "./core";
import { getComplianceSettings } from "./compliance";
import { enqueueEmail, renderTemplate } from "./email";
import { emitWebhookEvent } from "./outbound";

export const ABANDONED_SETTING_KEYS = [
  "site_url",
  "abandoned_enabled",
  "abandoned_delay_hours",
  "abandoned_max_reminders",
  "abandoned_spacing_hours",
  "abandoned_email_subject",
  "abandoned_email_body",
];

export const DEFAULT_ABANDONED_SUBJECT =
  "You left {{product_title}} behind — {{store_name}}";
export const DEFAULT_ABANDONED_BODY = `Hi {{customer_name}},

You started checkout for {{product_title}} at {{store_name}} but did not finish. Your checkout is saved — pick up where you left off:

{{recovery_url}}

The link is valid for 7 days. If you already bought it, ignore this email.

— {{store_name}}`;

export interface AbandonedSettings {
  enabled: boolean;
  delayHours: number;
  maxReminders: number;
  spacingHours: number;
  siteUrl: string;
  subject: string;
  body: string;
}

export async function getAbandonedSettings(env: Env): Promise<AbandonedSettings> {
  const s = await getSettings(env, ABANDONED_SETTING_KEYS);
  const num = (raw: string, fallback: number) => {
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  return {
    enabled: s.abandoned_enabled === "1",
    delayHours: num(s.abandoned_delay_hours, 1),
    maxReminders: Math.min(5, Math.floor(num(s.abandoned_max_reminders, 2))),
    spacingHours: num(s.abandoned_spacing_hours, 24),
    siteUrl: (s.site_url || "").replace(/\/+$/, ""),
    subject: s.abandoned_email_subject || DEFAULT_ABANDONED_SUBJECT,
    body: s.abandoned_email_body || DEFAULT_ABANDONED_BODY,
  };
}

function sqlTime(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").slice(0, 19);
}

export interface AbandonedCandidate {
  id: string;
  product_id: string;
  email: string;
  consent_given: number | null;
  recovery_count: number;
  product_title: string;
  product_slug: string;
  pending_order_id: string | null;
}

export async function findAbandonedSessions(
  env: Env,
  settings: AbandonedSettings,
  nowMs: number,
  limit = 50,
): Promise<AbandonedCandidate[]> {
  const createdBefore = sqlTime(nowMs - settings.delayHours * 3600_000);
  const lastSentBefore = sqlTime(nowMs - settings.spacingHours * 3600_000);
  const rows = await env.DB.prepare(
    `SELECT cs.id, cs.product_id, cs.email, cs.consent_given, cs.recovery_count,
            p.title AS product_title, p.slug AS product_slug,
            (SELECT o.id FROM orders o WHERE o.checkout_session_id = cs.id
             ORDER BY o.created_at DESC LIMIT 1) AS pending_order_id
     FROM checkout_sessions cs
     JOIN products p ON p.id = cs.product_id AND p.status = 'active'
     WHERE cs.status IN ('open', 'abandoned')
       AND cs.email != ''
       AND cs.email NOT LIKE '%@anonymised.invalid'
       AND cs.recovery_count < ?
       AND cs.created_at < ?
       AND (cs.recovery_last_sent_at IS NULL OR cs.recovery_last_sent_at < ?)
       AND cs.recovered_order_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM suppressions sup WHERE sup.email = cs.email)
       AND NOT EXISTS (
         SELECT 1 FROM orders o
         JOIN order_items i ON i.order_id = o.id
         WHERE o.email = cs.email AND o.status = 'paid'
           AND i.product_id = cs.product_id AND o.created_at >= cs.created_at
       )
     ORDER BY cs.created_at
     LIMIT ?`,
  )
    .bind(settings.maxReminders, createdBefore, lastSentBefore, limit)
    .all<AbandonedCandidate>();
  return rows.results;
}

export async function recoveryUrl(
  env: Env,
  origin: string,
  sessionId: string,
): Promise<string> {
  const exp = Date.now() + 7 * 86400_000;
  const sig = await hmacSha256Hex(
    env.MASTER_ENCRYPTION_KEY,
    `recover:${sessionId}.${exp}`,
  );
  return `${origin}/recover/${sessionId}?exp=${exp}&sig=${sig}`;
}

export async function verifyRecoveryLink(
  env: Env,
  sessionId: string,
  expRaw: string,
  sig: string,
): Promise<boolean> {
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp < Date.now() || !sig) return false;
  const expected = await hmacSha256Hex(
    env.MASTER_ENCRYPTION_KEY,
    `recover:${sessionId}.${exp}`,
  );
  return timingSafeEqual(expected, sig);
}

export interface AbandonedRunResult {
  enabled: boolean;
  sent: number;
  sessionIds: string[];
  links: Array<{ sessionId: string; url: string }>;
  note: string;
}

export async function runAbandonedRecovery(
  env: Env,
  origin: string,
  nowMs: number = Date.now(),
): Promise<AbandonedRunResult> {
  const settings = await getAbandonedSettings(env);
  if (!settings.enabled) {
    return { enabled: false, sent: 0, sessionIds: [], links: [], note: "Abandoned recovery is disabled in Settings." };
  }
  const base = origin || settings.siteUrl;
  if (!base) {
    return {
      enabled: true,
      sent: 0,
      sessionIds: [],
      links: [],
      note: "Set Site URL in Settings so recovery links can be built from cron.",
    };
  }
  const store = await getSettings(env, ["store_name"]);
  const compliance = await getComplianceSettings(env);
  const candidates = await findAbandonedSessions(env, settings, nowMs);
  const sessionIds: string[] = [];
  const links: Array<{ sessionId: string; url: string }> = [];
  for (const candidate of candidates) {
    const url = await recoveryUrl(env, base, candidate.id);
    const vars: Record<string, string> = {
      store_name: store.store_name || "My Store",
      customer_name: candidate.email.split("@")[0],
      product_title: candidate.product_title,
      recovery_url: url,
    };
    await enqueueEmail(env, {
      idempotencyKey: `abandoned:${candidate.id}:${candidate.recovery_count + 1}`,
      to: candidate.email,
      subject: renderTemplate(settings.subject, vars),
      textBody: renderTemplate(settings.body, vars),
      kind: "marketing",
      orderId: candidate.pending_order_id,
      origin: base,
    });
    await env.DB.prepare(
      `UPDATE checkout_sessions
       SET recovery_count = recovery_count + 1,
           recovery_last_sent_at = datetime('now'),
           status = 'abandoned', updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(candidate.id)
      .run();
    if (!compliance.consentBannerEnabled || candidate.consent_given === 1) {
      await recordEvent(env, {
        event_type: "abandoned_email_sent",
        product_id: candidate.product_id,
        meta: {
          checkout_session_id: candidate.id,
          reminder: candidate.recovery_count + 1,
        },
      });
    }
    // Outbound webhook (Increment I): deduped per checkout session,
    // shared with the cron abandonment marking in index.ts.
    await emitWebhookEvent(env, "checkout.abandoned", candidate.id, {
      checkout_session: {
        id: candidate.id,
        email: candidate.email,
        product_id: candidate.product_id,
        product_title: candidate.product_title,
        product_slug: candidate.product_slug,
        pending_order_id: candidate.pending_order_id,
      },
    }).catch(() => undefined);
    sessionIds.push(candidate.id);
    links.push({ sessionId: candidate.id, url });
  }
  return {
    enabled: true,
    sent: sessionIds.length,
    sessionIds,
    links,
    note: sessionIds.length
      ? `Sent ${sessionIds.length} recovery email(s).`
      : "No abandoned checkouts due for a reminder.",
  };
}
