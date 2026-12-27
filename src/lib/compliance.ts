// Milestone A: policies, cookie consent, tax, privacy (GDPR/CCPA basics).
//
// Policy starter templates below are deliberately plain and clearly marked
// as templates. They are NOT legal advice: the seller must review and adapt
// them (and remove the template notice) for their business and jurisdiction.

import {
  Env,
  getSettings,
  hmacSha256Hex,
  sha256Hex,
  timingSafeEqual,
} from "./core";

export interface PolicyDef {
  slug: string;
  title: string;
  body: string;
}

const TEMPLATE_NOTICE =
  "TEMPLATE — REVIEW BEFORE USE: This is a starter template provided with the store software. It is not legal advice. Review and adapt it for your business, products and jurisdiction, then remove this notice.";

export const POLICY_DEFS: PolicyDef[] = [
  {
    slug: "privacy",
    title: "Privacy Policy",
    body: `${TEMPLATE_NOTICE}

## Who we are
[Store name] ("we", "us") sells digital products through this website. Contact us at [support email] for any privacy question.

## What we collect
- Order data: your email address, order details and payment status. Card details are handled by our payment provider and never reach us.
- Delivery data: download links issued to you and how many times they are used.
- Analytics data (only with your consent, where the consent banner is enabled): pages viewed, product views, checkout steps and purchase events, plus campaign tags (ref/UTM) from the link you arrived on. We do not use third-party advertising cookies unless you accept them.

## Why we use it
To deliver your purchase, send transactional email (receipts and download links), prevent fraud, keep accounting records, and understand which products and links perform well.

## Marketing email
We only send marketing email where we have a lawful basis to do so. Every marketing email contains an unsubscribe link, and unsubscribing suppresses your address for marketing.

## Retention
Analytics events are kept for the retention period configured by the store (see Cookie Policy) and then purged automatically. Order records are kept as long as accounting and tax law require.

## Your rights
Depending on where you live (for example GDPR in the EU/UK or CCPA/CPRA in California), you may request a copy of your personal data, correction, or deletion. Email [support email] and we will respond within the period the law requires. Deletion anonymises your orders (email and name are scrubbed) while totals are retained for accounting.

## Sharing
We share data only with the service providers needed to run the store: payment gateways, email delivery, and hosting. We do not sell personal data.`,
  },
  {
    slug: "terms",
    title: "Terms of Service",
    body: `${TEMPLATE_NOTICE}

## The contract
By placing an order on this website you agree to these terms. The seller is [legal business name, address]. Digital products are delivered electronically after payment.

## Licence
Purchases are for your personal use unless the product page says otherwise. You may not redistribute, resell or share the files or download links.

## Prices and tax
Prices are shown in the currency on the product page. Whether prices include tax, and the tax rate and label that apply, are shown at checkout. You are responsible for any tax that applies in your location beyond what we collect.

## Delivery
Download links are issued on the thank-you page and by email, valid for the period stated at checkout. Keep your email address accurate; delivery to the address you provide is delivery to you.

## Refunds
See our Refund Policy. Nothing in these terms limits rights you have under consumer law that cannot be excluded.

## Liability
To the extent permitted by law, our liability is limited to the amount you paid for the product concerned. We do not guarantee the products are fit for a particular purpose beyond what the product page states.

## Changes
We may update these terms; the version you accepted at checkout is recorded with your order.`,
  },
  {
    slug: "refund",
    title: "Refund Policy",
    body: `${TEMPLATE_NOTICE}

## Digital products
Because our products are digital and delivered instantly, refunds are handled as follows: [state your guarantee period, e.g. "If the product is not as described, contact us within 30 days of purchase for a full refund."]

## How to request a refund
Email [support email] with your order number. Approved refunds are returned to the original payment method; download links stop working once a refund is issued.

## Exceptions
[State any exceptions, e.g. bundles partly consumed, or abuse of the guarantee.] Nothing here limits statutory consumer rights, including any right of withdrawal that applies to digital content in your jurisdiction and whether you consented to immediate delivery.`,
  },
  {
    slug: "delivery",
    title: "Digital Delivery Policy",
    body: `${TEMPLATE_NOTICE}

## How delivery works
After payment confirms, your files are available immediately on the thank-you page and via download links emailed to the address you entered at checkout. Links are valid for 72 hours and up to 5 downloads each, unless stated otherwise on the product page.

## If delivery fails
Check spam/junk folders first. If a link expires or the download limit is reached, contact [support email] with your order number and we will resend fresh links to the purchase email address.

## Format
Product pages state the file format (for example PDF). Make sure your device can open that format before ordering; ask us if unsure.`,
  },
  {
    slug: "cookies",
    title: "Cookie Policy",
    body: `${TEMPLATE_NOTICE}

## What we store on your device
- Essential / functional (stored only on your device, never sent to us for tracking): your consent choice, a countdown timer's start time if the store runs one, products you recently viewed on this device, and whether an offer popup was already shown this session. Admin login uses a session cookie for the store owner only.
- With your consent: first-party analytics (a session identifier and campaign tags such as ref/UTM, stored in your browser) and, if the store has configured it, the Meta (Facebook) Pixel for measuring advertising.

## Consent
Where the consent banner is enabled, analytics events and the Meta Pixel only run after you click Accept. Declining keeps them off. Your choice is stored in your browser; clear site data to be asked again. Server-side purchase measurement is also skipped when you decline.

## Retention
Analytics events are automatically purged after the store's configured retention period.`,
  },
];

export const POLICY_SLUGS = POLICY_DEFS.map((p) => p.slug);

export interface PolicyRow {
  slug: string;
  title: string;
  body: string;
  version: number;
  updated_at: string;
}

// Idempotent seeding: safe on every relevant request and for existing
// installs upgrading via migration (the table comes from migration 0003,
// the starter content from here). Existing edited policies are untouched.
export async function ensurePolicies(env: Env): Promise<void> {
  await env.DB.batch(
    POLICY_DEFS.map((p) =>
      env.DB.prepare(
        "INSERT OR IGNORE INTO policies (slug, title, body, version) VALUES (?, ?, ?, 1)",
      ).bind(p.slug, p.title, p.body),
    ),
  );
}

export async function getPolicy(
  env: Env,
  slug: string,
): Promise<PolicyRow | null> {
  if (!POLICY_SLUGS.includes(slug)) return null;
  await ensurePolicies(env);
  return env.DB.prepare("SELECT * FROM policies WHERE slug = ?")
    .bind(slug)
    .first<PolicyRow>();
}

export async function listPolicies(env: Env): Promise<PolicyRow[]> {
  await ensurePolicies(env);
  const rows = await env.DB.prepare("SELECT * FROM policies").all<PolicyRow>();
  const bySlug = new Map(rows.results.map((r) => [r.slug, r]));
  return POLICY_DEFS.map((d) => bySlug.get(d.slug)!).filter(Boolean);
}

export async function policyHash(policy: PolicyRow): Promise<string> {
  return sha256Hex(`${policy.slug}\n${policy.version}\n${policy.title}\n${policy.body}`);
}

// ---------- compliance settings (with defaults for existing installs) ----------

export const COMPLIANCE_SETTING_KEYS = [
  "consent_banner_enabled", // default on ("1") when unset
  "analytics_retention_days", // default 365; 0 = keep forever (cron)
  "tax_prices_include_tax", // "1" prices include tax, else tax added on top
  "tax_rate_percent", // e.g. "18" or "7.5"; default 0
  "tax_label", // GST / VAT / Sales tax; default "Tax"
  "business_name",
  "business_tax_id", // GSTIN / VAT ID / EIN
  "business_address",
];

export interface ComplianceSettings {
  consentBannerEnabled: boolean;
  analyticsRetentionDays: number;
  taxPricesIncludeTax: boolean;
  taxRatePercent: number;
  taxLabel: string;
  businessName: string;
  businessTaxId: string;
  businessAddress: string;
}

export async function getComplianceSettings(
  env: Env,
): Promise<ComplianceSettings> {
  const s = await getSettings(env, COMPLIANCE_SETTING_KEYS);
  const rate = Number(s.tax_rate_percent);
  const retention = Number(s.analytics_retention_days);
  return {
    // Missing setting = enabled (privacy-safe default for upgrades).
    consentBannerEnabled: s.consent_banner_enabled !== "0",
    analyticsRetentionDays:
      s.analytics_retention_days === "" || !Number.isFinite(retention)
        ? 365
        : Math.max(0, retention),
    taxPricesIncludeTax: s.tax_prices_include_tax === "1",
    taxRatePercent:
      Number.isFinite(rate) && rate > 0 ? Math.min(rate, 100) : 0,
    taxLabel: (s.tax_label || "Tax").slice(0, 40),
    businessName: s.business_name || "",
    businessTaxId: s.business_tax_id || "",
    businessAddress: s.business_address || "",
  };
}

// ---------- tax math (integer minor units, exact rounding) ----------

export interface TaxBreakdown {
  taxMinor: number;
  totalMinor: number;
}

// discountedMinor = subtotal - discount (the amount tax is computed on).
// Prices exclude tax: tax = round(discounted * rate / 100), added on top.
// Prices include tax: total stays discounted; the tax portion inside it is
// round(total * rate / (100 + rate)).
export function computeTax(
  discountedMinor: number,
  ratePercent: number,
  pricesIncludeTax: boolean,
): TaxBreakdown {
  const base = Math.max(0, Math.round(discountedMinor));
  if (!(ratePercent > 0) || base === 0) return { taxMinor: 0, totalMinor: base };
  if (pricesIncludeTax) {
    return {
      taxMinor: Math.round((base * ratePercent) / (100 + ratePercent)),
      totalMinor: base,
    };
  }
  const taxMinor = Math.round((base * ratePercent) / 100);
  return { taxMinor, totalMinor: base + taxMinor };
}

// ---------- unsubscribe (signed token) ----------

export async function unsubscribeToken(
  env: Env,
  email: string,
): Promise<string> {
  return hmacSha256Hex(
    env.MASTER_ENCRYPTION_KEY,
    `unsubscribe:${email.trim().toLowerCase()}`,
  );
}

export async function verifyUnsubscribeToken(
  env: Env,
  email: string,
  token: string,
): Promise<boolean> {
  if (!email || !token) return false;
  return timingSafeEqual(await unsubscribeToken(env, email), token);
}

export async function unsubscribeUrl(
  env: Env,
  origin: string,
  email: string,
): Promise<string> {
  const token = await unsubscribeToken(env, email);
  return `${origin}/unsubscribe?email=${encodeURIComponent(email)}&token=${token}`;
}

// ---------- analytics retention purge ----------

// Deletes analytics events older than `days`. Returns rows deleted.
// days <= 0 here means "everything up to now" for the manual admin purge;
// the cron path treats a retention setting of 0 as keep-forever and does
// not call this.
export async function purgeOldEvents(env: Env, days: number): Promise<number> {
  const cutoff = new Date(Date.now() - Math.max(0, days) * 86400_000)
    .toISOString()
    .replace("T", " ")
    .slice(0, 19);
  const res = await env.DB.prepare(
    "DELETE FROM events WHERE created_at <= ?",
  )
    .bind(cutoff)
    .run();
  return res.meta.changes ?? 0;
}
