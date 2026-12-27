// Increment G: lead magnet funnel.
//
// A lead magnet is a product (product_type = 'lead_magnet', mirrored
// by lead_magnet_enabled) whose deliverable files are given away for
// an email address. Signup is double opt-in: a hashed, expiring
// confirm token is emailed; only after confirmation are signed
// download grants issued and the automated sequence started.
// Sequence mail goes through the marketing provider route
// (enqueueEmail kind 'marketing'), so the signed unsubscribe link and
// the suppression list always apply. Stopping rules: unsubscribe
// always stops; purchase stops per magnet config (any / related /
// never). Conversion is tracked on the lead whenever its email buys,
// whatever the stop rule. Analytics events respect cookie consent:
// landing views use the consent-gated client beacon, server events
// only fire with consent (or when the banner is disabled).

import {
  Env,
  esc,
  getSettings,
  hmacSha256Hex,
  randomToken,
  recordEvent,
  sha256Hex,
  timingSafeEqual,
} from "./core";
import { getComplianceSettings } from "./compliance";
import { enqueueEmail, renderTemplate } from "./email";
import { emitLeadEvent } from "./outbound";

export const LEAD_CONFIRM_HOURS = 48;
export const LEAD_DOWNLOAD_HOURS = 72;
export const LEAD_MAX_DOWNLOADS = 5;

export interface MagnetRow {
  id: string;
  slug: string;
  title: string;
  description: string;
  benefits: string;
  image_key: string | null;
  image_alt: string;
  status: string;
  product_type: string;
  template: string;
  lead_magnet_enabled: number;
  lead_headline: string;
  lead_button_text: string;
  lead_stop_mode: string;
  lead_related_product_id: string | null;
}

export interface LeadRow {
  id: string;
  product_id: string;
  email: string;
  name: string;
  status: string;
  source: string;
  ref: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  consent_given: number | null;
  confirm_token_hash: string | null;
  confirm_expires_at: string | null;
  confirm_sent_at: string | null;
  confirmed_at: string | null;
  unsubscribed_at: string | null;
  converted_at: string | null;
  converted_order_id: string | null;
  created_at: string;
  updated_at: string;
}

export function isLeadMagnet(p: {
  product_type?: string;
  lead_magnet_enabled?: number;
}): boolean {
  return p.product_type === "lead_magnet" || p.lead_magnet_enabled === 1;
}

export async function getMagnetBySlug(
  env: Env,
  slug: string,
): Promise<MagnetRow | null> {
  const row = await env.DB.prepare(
    "SELECT * FROM products WHERE slug = ? AND status = 'active'",
  )
    .bind(slug)
    .first<MagnetRow>()
    .catch(() => null);
  return row && isLeadMagnet(row) ? row : null;
}

function sqlTime(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").slice(0, 19);
}

async function analyticsAllowed(
  env: Env,
  consentGiven: number | null,
): Promise<boolean> {
  const compliance = await getComplianceSettings(env);
  return !compliance.consentBannerEnabled || consentGiven === 1;
}

async function leadEvent(
  env: Env,
  lead: LeadRow,
  eventType: string,
  meta: Record<string, unknown> = {},
): Promise<void> {
  if (!(await analyticsAllowed(env, lead.consent_given))) return;
  await recordEvent(env, {
    event_type: eventType,
    product_id: lead.product_id,
    attribution: {
      ref: lead.ref,
      utm_source: lead.utm_source,
      utm_medium: lead.utm_medium,
      utm_campaign: lead.utm_campaign,
    },
    meta: { lead_id: lead.id, ...meta },
  }).catch(() => undefined);
}

export interface SignupInput {
  email: string;
  name?: string;
  source?: string;
  ref?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  consent?: boolean | string | null;
  // Test-mode probe only (mirrors the TEST gateway): lets the smoke
  // suite mint an already-expired confirm token. Ignored unless the
  // test_mode setting is on.
  testExpiresInSeconds?: number;
}

export interface SignupResult {
  status: "pending" | "already_confirmed" | "already_pending";
  leadId: string;
  // Only populated in test mode so the smoke suite can follow the
  // confirm link without a mailbox. Never returned in production.
  testConfirmUrl?: string;
}

async function sendConfirmEmail(
  env: Env,
  magnet: MagnetRow,
  lead: LeadRow,
  origin: string,
  expiresInSeconds?: number,
): Promise<string> {
  const token = randomToken(32);
  const settings = await getSettings(env, ["store_name", "test_mode"]);
  const testProbe =
    settings.test_mode === "1" && typeof expiresInSeconds === "number";
  const ttlMs = testProbe
    ? expiresInSeconds * 1000
    : LEAD_CONFIRM_HOURS * 3600_000;
  await env.DB.prepare(
    `UPDATE leads SET confirm_token_hash = ?, confirm_expires_at = ?,
       confirm_sent_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ?`,
  )
    .bind(await sha256Hex(token), sqlTime(Date.now() + ttlMs), lead.id)
    .run();
  const confirmUrl = `${origin}/free/confirm/${token}`;
  const storeName = settings.store_name || "My Store";
  await enqueueEmail(env, {
    // Unique per send so a resend really sends; the token rotation
    // above invalidates every earlier link.
    idempotencyKey: `lead-confirm:${lead.id}:${await sha256Hex(token)}`,
    to: lead.email,
    subject: `Confirm your free download: ${magnet.title}`,
    textBody: `Hi ${lead.name || lead.email.split("@")[0]},

You asked for "${magnet.title}" from ${storeName}. Confirm your email to get the free download:

${confirmUrl}

The link is valid for ${LEAD_CONFIRM_HOURS} hours. If you did not ask for this, ignore this email and nothing will be sent.

— ${storeName}`,
    kind: "transactional",
  });
  return confirmUrl;
}

// Idempotent per (magnet, email): a duplicate signup never creates a
// second lead. Pending duplicates get a fresh confirm email (token
// rotated); confirmed duplicates are told they are already in;
// unsubscribed leads re-enter as pending and must confirm again
// (fresh double opt-in before any marketing resumes).
export async function signupLead(
  env: Env,
  magnet: MagnetRow,
  input: SignupInput,
  origin: string,
): Promise<SignupResult> {
  const email = input.email.trim().toLowerCase();
  const consent =
    input.consent === true || input.consent === "accepted" || input.consent === "1"
      ? 1
      : input.consent === false || input.consent === "declined" || input.consent === "0"
        ? 0
        : null;
  const clean = (v: string | undefined, max = 120) =>
    String(v ?? "").trim().slice(0, max);
  const existing = await env.DB.prepare(
    "SELECT * FROM leads WHERE product_id = ? AND email = ?",
  )
    .bind(magnet.id, email)
    .first<LeadRow>();

  if (existing && existing.confirmed_at && existing.status !== "unsubscribed") {
    return { status: "already_confirmed", leadId: existing.id };
  }

  let lead: LeadRow;
  let status: SignupResult["status"] = "pending";
  if (existing) {
    status = existing.status === "pending" ? "already_pending" : "pending";
    await env.DB.prepare(
      `UPDATE leads SET status = 'pending', name = CASE WHEN ? != '' THEN ? ELSE name END,
         source = CASE WHEN ? != '' THEN ? ELSE source END,
         ref = CASE WHEN ? != '' THEN ? ELSE ref END,
         utm_source = CASE WHEN ? != '' THEN ? ELSE utm_source END,
         utm_medium = CASE WHEN ? != '' THEN ? ELSE utm_medium END,
         utm_campaign = CASE WHEN ? != '' THEN ? ELSE utm_campaign END,
         consent_given = COALESCE(?, consent_given),
         unsubscribed_at = NULL, updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(
        clean(input.name), clean(input.name),
        clean(input.source), clean(input.source),
        clean(input.ref), clean(input.ref),
        clean(input.utm_source), clean(input.utm_source),
        clean(input.utm_medium), clean(input.utm_medium),
        clean(input.utm_campaign), clean(input.utm_campaign),
        consent,
        existing.id,
      )
      .run();
    lead = (await env.DB.prepare("SELECT * FROM leads WHERE id = ?")
      .bind(existing.id)
      .first<LeadRow>())!;
  } else {
    const id = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO leads (id, product_id, email, name, status, source, ref,
         utm_source, utm_medium, utm_campaign, consent_given)
       VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id, magnet.id, email, clean(input.name), clean(input.source),
        clean(input.ref), clean(input.utm_source), clean(input.utm_medium),
        clean(input.utm_campaign), consent,
      )
      .run();
    lead = (await env.DB.prepare("SELECT * FROM leads WHERE id = ?")
      .bind(id)
      .first<LeadRow>())!;
    await leadEvent(env, lead, "lead_optin", { source: lead.source });
    // Outbound webhook (Increment I): brand-new leads only, deduped.
    await emitLeadEvent(env, "lead.created", lead.id).catch(() => undefined);
  }
  const confirmUrl = await sendConfirmEmail(
    env, magnet, lead, origin, input.testExpiresInSeconds,
  );
  const settings = await getSettings(env, ["test_mode"]);
  return {
    status,
    leadId: lead.id,
    ...(settings.test_mode === "1" ? { testConfirmUrl: confirmUrl } : {}),
  };
}

export async function resendConfirm(
  env: Env,
  magnet: MagnetRow,
  emailRaw: string,
  origin: string,
): Promise<{ ok: boolean; status: string; testConfirmUrl?: string }> {
  const email = emailRaw.trim().toLowerCase();
  const lead = await env.DB.prepare(
    "SELECT * FROM leads WHERE product_id = ? AND email = ?",
  )
    .bind(magnet.id, email)
    .first<LeadRow>();
  // Same answer whether or not the lead exists (no email enumeration).
  if (!lead || lead.confirmed_at) return { ok: true, status: "sent" };
  const confirmUrl = await sendConfirmEmail(env, magnet, lead, origin);
  const settings = await getSettings(env, ["test_mode"]);
  return {
    ok: true,
    status: "sent",
    ...(settings.test_mode === "1" ? { testConfirmUrl: confirmUrl } : {}),
  };
}

// Fresh signed grants for every deliverable file of the magnet plus
// the delivery email. Called on confirmation; safe to call again for
// a resend (new grants, new idempotency suffix).
export async function deliverLeadMagnet(
  env: Env,
  magnet: MagnetRow,
  lead: LeadRow,
  origin: string,
  suffix: string,
): Promise<Array<{ filename: string; url: string }>> {
  const files = await env.DB.prepare(
    "SELECT id, filename FROM product_files WHERE product_id = ? ORDER BY created_at",
  )
    .bind(magnet.id)
    .all<{ id: string; filename: string }>();
  const links: Array<{ filename: string; url: string }> = [];
  const expires = sqlTime(Date.now() + LEAD_DOWNLOAD_HOURS * 3600_000);
  for (const file of files.results) {
    const token = randomToken(32);
    await env.DB.prepare(
      `INSERT INTO lead_download_grants
         (id, lead_id, product_file_id, token_hash, max_downloads, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        crypto.randomUUID(), lead.id, file.id, await sha256Hex(token),
        LEAD_MAX_DOWNLOADS, expires,
      )
      .run();
    links.push({ filename: file.filename, url: `${origin}/free/download/${token}` });
  }
  const settings = await getSettings(env, ["store_name"]);
  const storeName = settings.store_name || "My Store";
  await enqueueEmail(env, {
    idempotencyKey: `lead-delivery:${lead.id}:${suffix}`,
    to: lead.email,
    subject: `Your free download: ${magnet.title}`,
    textBody: `Hi ${lead.name || lead.email.split("@")[0]},

Here is your free download from ${storeName}:

${links.length ? links.map((l) => `${l.filename}: ${l.url}`).join("\n") : "Your file is being prepared — reply to this email and we will send it."}

Links are valid for ${LEAD_DOWNLOAD_HOURS} hours, up to ${LEAD_MAX_DOWNLOADS} downloads each.

— ${storeName}`,
    kind: "transactional",
  });
  return links;
}

export type ConfirmResult =
  | { ok: true; magnet: MagnetRow; lead: LeadRow; links: Array<{ filename: string; url: string }> }
  | { ok: false; reason: "invalid" | "expired"; magnetSlug?: string };

export async function confirmLead(
  env: Env,
  token: string,
  origin: string,
): Promise<ConfirmResult> {
  if (!/^[a-f0-9]{32,}$/i.test(token)) return { ok: false, reason: "invalid" };
  const lead = await env.DB.prepare(
    "SELECT * FROM leads WHERE confirm_token_hash = ?",
  )
    .bind(await sha256Hex(token))
    .first<LeadRow>();
  if (!lead) return { ok: false, reason: "invalid" };
  if (
    !lead.confirm_expires_at ||
    lead.confirm_expires_at < sqlTime(Date.now())
  ) {
    const m = await env.DB.prepare("SELECT slug FROM products WHERE id = ?")
      .bind(lead.product_id)
      .first<{ slug: string }>();
    return { ok: false, reason: "expired", magnetSlug: m?.slug };
  }
  const magnet = await env.DB.prepare("SELECT * FROM products WHERE id = ?")
    .bind(lead.product_id)
    .first<MagnetRow>();
  if (!magnet) return { ok: false, reason: "invalid" };
  // Single-use: clear the token. A lead that already bought keeps
  // 'converted'; everyone else becomes 'confirmed'. Confirming is a
  // fresh marketing consent, so an earlier unsubscribe suppression
  // for this address is lifted.
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE leads SET confirmed_at = COALESCE(confirmed_at, datetime('now')),
         status = CASE WHEN status = 'converted' THEN 'converted' ELSE 'confirmed' END,
         confirm_token_hash = NULL, confirm_expires_at = NULL,
         unsubscribed_at = NULL, updated_at = datetime('now')
       WHERE id = ?`,
    ).bind(lead.id),
    env.DB.prepare(
      "DELETE FROM suppressions WHERE email = ? AND reason = 'unsubscribe'",
    ).bind(lead.email),
  ]);
  const fresh = (await env.DB.prepare("SELECT * FROM leads WHERE id = ?")
    .bind(lead.id)
    .first<LeadRow>())!;
  const links = await deliverLeadMagnet(
    env, magnet, fresh, origin, `confirm:${fresh.confirmed_at}`,
  );
  await leadEvent(env, fresh, "lead_confirmed");
  await emitLeadEvent(env, "lead.confirmed", fresh.id).catch(() => undefined);
  return { ok: true, magnet, lead: fresh, links };
}

// Unsubscribe hook: every lead for the address stops immediately.
// Conversion fields are kept for reporting.
export async function markLeadsUnsubscribed(
  env: Env,
  email: string,
): Promise<void> {
  await env.DB.prepare(
    `UPDATE leads SET status = 'unsubscribed',
       unsubscribed_at = COALESCE(unsubscribed_at, datetime('now')),
       confirm_token_hash = NULL, confirm_expires_at = NULL,
       updated_at = datetime('now')
     WHERE email = ? AND status != 'unsubscribed'`,
  )
    .bind(email.trim().toLowerCase())
    .run()
    .catch(() => undefined);
}

// Lead-to-customer conversion: first paid order from a lead email
// stamps converted_at/order and moves confirmed/pending leads to
// 'converted' (unsubscribed leads keep their status — they opted
// out — but still record the conversion). Idempotent; called from
// completeOrder including its already-paid retry path.
export async function convertLeadsForOrder(
  env: Env,
  order: { id: string; email: string },
): Promise<number> {
  const leads = await env.DB.prepare(
    "SELECT * FROM leads WHERE email = ? AND converted_order_id IS NULL",
  )
    .bind(order.email.trim().toLowerCase())
    .all<LeadRow>()
    .catch(() => ({ results: [] as LeadRow[] }));
  for (const lead of leads.results) {
    await env.DB.prepare(
      `UPDATE leads SET converted_at = COALESCE(converted_at, datetime('now')),
         converted_order_id = ?,
         status = CASE WHEN status IN ('pending', 'confirmed')
           THEN 'converted' ELSE status END,
         updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(order.id, lead.id)
      .run();
    await leadEvent(env, lead, "lead_converted", { order_id: order.id });
  }
  return leads.results.length;
}

// ---------- sequence ----------

export interface SequenceStep {
  id: string;
  product_id: string;
  delay_days: number;
  subject: string;
  body: string;
  active: number;
  sort_order: number;
}

export async function clickUrl(
  env: Env,
  origin: string,
  sendId: string,
  target: string,
): Promise<string> {
  const sig = await hmacSha256Hex(
    env.MASTER_ENCRYPTION_KEY,
    `leadclick:${sendId}.${target}`,
  );
  return `${origin}/r/lead/${sendId}?u=${encodeURIComponent(target)}&sig=${sig}`;
}

export async function verifyClick(
  env: Env,
  sendId: string,
  target: string,
  sig: string,
): Promise<boolean> {
  if (!/^https?:\/\//i.test(target) || !sig) return false;
  const expected = await hmacSha256Hex(
    env.MASTER_ENCRYPTION_KEY,
    `leadclick:${sendId}.${target}`,
  );
  return timingSafeEqual(expected, sig);
}

// Rewrites http(s) URLs in the rendered body to signed click-tracking
// redirects. The unsubscribe link is appended later by enqueueEmail
// and is never rewritten.
async function trackLinks(
  env: Env,
  origin: string,
  sendId: string,
  text: string,
): Promise<string> {
  const urls = [...new Set(text.match(/https?:\/\/[^\s<>"')]+/g) ?? [])];
  let out = text;
  for (const url of urls) {
    out = out.split(url).join(await clickUrl(env, origin, sendId, url));
  }
  return out;
}

interface DueRow {
  lead_id: string;
  step_id: string;
  delay_days: number;
  subject: string;
  body: string;
  email: string;
  name: string;
  status: string;
  consent_given: number | null;
  confirmed_at: string;
  converted_at: string | null;
  product_id: string;
  magnet_title: string;
  magnet_slug: string;
  lead_stop_mode: string;
  lead_related_product_id: string | null;
  related_slug: string | null;
  related_title: string | null;
}

// Due = confirmed (or converted, subject to the stop rule below),
// step active, confirmed_at + delay_days reached, never sent before,
// not suppressed. Purchase stop is evaluated per lead in the runner
// because 'related' needs the order items.
export async function findDueSequenceSteps(
  env: Env,
  nowMs: number,
  limit = 100,
): Promise<DueRow[]> {
  const rows = await env.DB.prepare(
    `SELECT l.id AS lead_id, s.id AS step_id, s.delay_days, s.subject, s.body,
            l.email, l.name, l.status, l.consent_given, l.confirmed_at,
            l.converted_at, l.product_id,
            p.title AS magnet_title, p.slug AS magnet_slug,
            p.lead_stop_mode, p.lead_related_product_id,
            rp.slug AS related_slug, rp.title AS related_title
     FROM leads l
     JOIN products p ON p.id = l.product_id
       AND p.lead_magnet_enabled = 1 AND p.status = 'active'
     JOIN lead_sequence_steps s ON s.product_id = l.product_id AND s.active = 1
     LEFT JOIN products rp ON rp.id = p.lead_related_product_id
     WHERE l.confirmed_at IS NOT NULL
       AND l.status IN ('confirmed', 'converted')
       AND datetime(l.confirmed_at, '+' || s.delay_days || ' days') <= ?
       AND NOT EXISTS (
         SELECT 1 FROM lead_sequence_sends sent
         WHERE sent.lead_id = l.id AND sent.step_id = s.id
       )
       AND NOT EXISTS (
         SELECT 1 FROM suppressions sup WHERE sup.email = l.email
       )
     ORDER BY l.confirmed_at, s.delay_days, s.sort_order
     LIMIT ?`,
  )
    .bind(sqlTime(nowMs), limit)
    .all<DueRow>();
  return rows.results;
}

async function purchaseStopsSequence(
  env: Env,
  row: DueRow,
): Promise<boolean> {
  if (row.lead_stop_mode === "never") return false;
  if (row.lead_stop_mode === "any") return Boolean(row.converted_at);
  // related: only a paid order containing the related product stops
  // the sequence. No related product configured = any purchase.
  if (!row.lead_related_product_id) return Boolean(row.converted_at);
  const hit = await env.DB.prepare(
    `SELECT o.id FROM orders o
     JOIN order_items i ON i.order_id = o.id
     WHERE o.email = ? AND o.status = 'paid' AND i.product_id = ?
     LIMIT 1`,
  )
    .bind(row.email, row.lead_related_product_id)
    .first();
  return Boolean(hit);
}

export interface SequenceRunResult {
  sent: number;
  skipped: number;
  leadIds: string[];
  links: Array<{ leadId: string; stepId: string; sendId: string; clickUrl: string }>;
  note: string;
}

// Cron + admin-triggered runner. Each due (lead, step) gets a send
// row first (unique constraint = no double-send across overlapping
// runs), then the marketing email is enqueued through the provider
// route with click-tracked links.
export async function runLeadSequences(
  env: Env,
  origin: string,
  nowMs: number = Date.now(),
): Promise<SequenceRunResult> {
  const settings = await getSettings(env, ["store_name", "site_url"]);
  const base = (origin || settings.site_url || "").replace(/\/+$/, "");
  if (!base) {
    return {
      sent: 0, skipped: 0, leadIds: [], links: [],
      note: "Set Site URL in Settings so sequence links can be built from cron.",
    };
  }
  const storeName = settings.store_name || "My Store";
  const due = await findDueSequenceSteps(env, nowMs);
  const leadIds: string[] = [];
  const links: SequenceRunResult["links"] = [];
  let sent = 0;
  let skipped = 0;
  for (const row of due) {
    if (await purchaseStopsSequence(env, row)) {
      // Record the skip so the step is never reconsidered.
      await env.DB.prepare(
        `INSERT OR IGNORE INTO lead_sequence_sends
           (id, lead_id, step_id, product_id, status, scheduled_for)
         VALUES (?, ?, ?, ?, 'skipped', ?)`,
      )
        .bind(crypto.randomUUID(), row.lead_id, row.step_id, row.product_id, sqlTime(nowMs))
        .run();
      skipped++;
      continue;
    }
    const sendId = crypto.randomUUID();
    const inserted = await env.DB.prepare(
      `INSERT OR IGNORE INTO lead_sequence_sends
         (id, lead_id, step_id, product_id, status, scheduled_for)
       VALUES (?, ?, ?, ?, 'queued', ?)`,
    )
      .bind(sendId, row.lead_id, row.step_id, row.product_id, sqlTime(nowMs))
      .run();
    if ((inserted.meta.changes ?? 0) === 0) continue; // raced run won
    const vars: Record<string, string> = {
      store_name: storeName,
      name: row.name || row.email.split("@")[0],
      first_name: (row.name || row.email.split("@")[0]).split(" ")[0],
      email: row.email,
      magnet_title: row.magnet_title,
      magnet_url: `${base}/free/${row.magnet_slug}`,
      product_title: row.related_title ?? "",
      product_url: row.related_slug ? `${base}/p/${row.related_slug}` : `${base}/`,
      store_url: `${base}/`,
    };
    const subject = renderTemplate(row.subject, vars);
    const body = await trackLinks(
      env, base, sendId, renderTemplate(row.body, vars),
    );
    const outboxId = await enqueueEmail(env, {
      idempotencyKey: `lead-seq:${row.lead_id}:${row.step_id}`,
      to: row.email,
      subject,
      textBody: body,
      kind: "marketing",
      origin: base,
    });
    const outbox = await env.DB.prepare(
      "SELECT status FROM email_outbox WHERE id = ?",
    )
      .bind(outboxId)
      .first<{ status: string }>();
    const suppressed = outbox?.status === "suppressed";
    await env.DB.prepare(
      `UPDATE lead_sequence_sends SET status = ?, outbox_id = ?,
         sent_at = CASE WHEN ? THEN NULL ELSE datetime('now') END
       WHERE id = ?`,
    )
      .bind(suppressed ? "suppressed" : "sent", outboxId, suppressed ? 1 : 0, sendId)
      .run();
    if (!suppressed) {
      sent++;
      leadIds.push(row.lead_id);
links.push({
        leadId: row.lead_id, stepId: row.step_id, sendId,
        clickUrl: await clickUrl(env, base, sendId, vars.product_url),
      });
      const lead = await env.DB.prepare("SELECT * FROM leads WHERE id = ?")
        .bind(row.lead_id)
        .first<LeadRow>();
      if (lead) {
        await leadEvent(env, lead, "lead_sequence_sent", {
          step_id: row.step_id,
          delay_days: row.delay_days,
        });
      }
    } else {
      skipped++;
    }
  }
  return {
    sent,
    skipped,
    leadIds,
    links,
    note: sent
      ? `Sent ${sent} sequence email(s)${skipped ? `, skipped ${skipped}` : ""}.`
      : "No sequence emails due.",
  };
}

// ---------- analytics + export ----------

export interface MagnetStats {
  productId: string;
  slug: string;
  title: string;
  views: number;
  optins: number;
  confirmed: number;
  unsubscribed: number;
  conversions: number;
  sequenceSent: number;
  sequenceClicks: number;
  optinRate: number | null;
  confirmRate: number | null;
}

export async function magnetStats(env: Env): Promise<MagnetStats[]> {
  const magnets = await env.DB.prepare(
    `SELECT id, slug, title FROM products
     WHERE lead_magnet_enabled = 1 AND status != 'archived'
     ORDER BY title`,
  )
    .all<{ id: string; slug: string; title: string }>()
    .catch(() => ({ results: [] as Array<{ id: string; slug: string; title: string }> }));
  const out: MagnetStats[] = [];
  for (const m of magnets.results) {
    const [views, leads, sends] = await Promise.all([
      env.DB.prepare(
        "SELECT COUNT(*) AS n FROM events WHERE event_type = 'lead_magnet_view' AND product_id = ?",
      ).bind(m.id).first<{ n: number }>(),
      env.DB.prepare(
        `SELECT COUNT(*) AS optins,
           SUM(CASE WHEN confirmed_at IS NOT NULL THEN 1 ELSE 0 END) AS confirmed,
           SUM(CASE WHEN status = 'unsubscribed' THEN 1 ELSE 0 END) AS unsubscribed,
           SUM(CASE WHEN converted_at IS NOT NULL THEN 1 ELSE 0 END) AS conversions
         FROM leads WHERE product_id = ?`,
      ).bind(m.id).first<{ optins: number; confirmed: number; unsubscribed: number; conversions: number }>(),
      env.DB.prepare(
        `SELECT SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent,
           COALESCE(SUM(click_count), 0) AS clicks
         FROM lead_sequence_sends WHERE product_id = ?`,
      ).bind(m.id).first<{ sent: number; clicks: number }>(),
    ]);
    const viewCount = views?.n ?? 0;
    const optins = leads?.optins ?? 0;
    const confirmed = leads?.confirmed ?? 0;
    out.push({
      productId: m.id,
      slug: m.slug,
      title: m.title,
      views: viewCount,
      optins,
      confirmed,
      unsubscribed: leads?.unsubscribed ?? 0,
      conversions: leads?.conversions ?? 0,
      sequenceSent: sends?.sent ?? 0,
      sequenceClicks: sends?.clicks ?? 0,
      optinRate: viewCount ? (optins / viewCount) * 100 : null,
      confirmRate: optins ? (confirmed / optins) * 100 : null,
    });
  }
  return out;
}

export function leadsCsv(
  rows: Array<Record<string, string | number | null>>,
): string {
  const cols = [
    "email", "name", "magnet", "status", "source", "ref",
    "utm_source", "utm_medium", "utm_campaign",
    "created_at", "confirmed_at", "unsubscribed_at", "converted_at",
  ];
  const cell = (v: string | number | null) => {
    const s = String(v ?? "");
    // Neutralise spreadsheet formula injection, then quote.
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  return [
    cols.join(","),
    ...rows.map((r) => cols.map((col) => cell(r[col] ?? "")).join(",")),
  ].join("\n") + "\n";
}

// Copy-paste embed for any website: plain HTML form + small script
// posting JSON to the subscribe endpoint (CORS-open, no cookies).
// Honeypot included; UTM/ref are read from the host page URL.
export function embedSnippet(
  origin: string,
  magnet: { slug: string; title: string; lead_button_text: string },
  turnstileSiteKey = "",
): string {
  const endpoint = `${origin}/api/free/${magnet.slug}/subscribe`;
  const turnstile = turnstileSiteKey
    ? `\n  <div class="cf-turnstile" data-sitekey="${esc(turnstileSiteKey)}"></div>\n  <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`
    : "";
  return `<!-- Lead magnet: ${esc(magnet.title)} -->
<form class="shelfstack-lead-form" data-endpoint="${esc(endpoint)}" method="post" action="${esc(endpoint)}">
  <label>Email address
    <input type="email" name="email" required placeholder="you@example.com">
  </label>
  <input type="text" name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">
  <input type="hidden" name="source" value="embed">${turnstile}
  <button type="submit">${esc(magnet.lead_button_text || "Send me the free download")}</button>
  <p class="shelfstack-lead-msg" role="status"></p>
</form>
<script>
document.querySelectorAll('.shelfstack-lead-form').forEach(function (form) {
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var msg = form.querySelector('.shelfstack-lead-msg');
    var q = new URLSearchParams(location.search);
    var data = {
      email: form.email.value,
      website: form.website.value,
      source: 'embed',
      ref: q.get('ref') || '',
      utm_source: q.get('utm_source') || '',
      utm_medium: q.get('utm_medium') || '',
      utm_campaign: q.get('utm_campaign') || ''
    };
    var ts = form.querySelector('[name="cf-turnstile-response"]');
    if (ts) data.turnstileToken = ts.value;
    fetch(form.dataset.endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data)
    }).then(function (r) { return r.json(); }).then(function (d) {
      msg.textContent = d.message || (d.ok ? 'Check your inbox to confirm.' : 'Something went wrong. Please try again.');
      if (d.ok) form.reset();
    }).catch(function () { msg.textContent = 'Something went wrong. Please try again.'; });
  });
});
</script>`;
}
