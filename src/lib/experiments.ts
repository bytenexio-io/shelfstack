// Per-product A/B testing: variant B headline and/or price, sticky
// 50/50 assignment via a first-party cookie, variant carried on
// events, checkout sessions and orders, stats + manual winner
// selection in admin. The variant price is the real price charged —
// there is no fake urgency or decoy pricing anywhere in this flow.
//
// Note: assignment is cookie-based, so a determined visitor can flip
// their own cookie. That is inherent to sticky client assignment and
// only affects which real price they are offered.

import { Env, parseCookies } from "./core";

export interface AbProduct {
  id: string;
  title: string;
  price_minor: number;
  ab_enabled: number;
  ab_headline: string;
  ab_price_minor: number | null;
}

export function abCookieName(productId: string): string {
  return `ss_ab_${productId.replaceAll("-", "").slice(0, 12)}`;
}

export interface VariantAssignment {
  variant: "" | "A" | "B";
  setCookie: string | null;
}

// Resolve (and if needed assign) the visitor's variant for a product.
// Assignment happens on the product page; checkout reads the cookie.
export function assignVariant(
  product: AbProduct,
  cookieHeader: string | undefined,
  secure: boolean,
  assignIfMissing = true,
): VariantAssignment {
  if (!product.ab_enabled) return { variant: "", setCookie: null };
  const existing = parseCookies(cookieHeader)[abCookieName(product.id)];
  if (existing === "A" || existing === "B") {
    return { variant: existing, setCookie: null };
  }
  if (!assignIfMissing) return { variant: "A", setCookie: null };
  const variant = crypto.getRandomValues(new Uint8Array(1))[0] % 2 === 0 ? "A" : "B";
  return {
    variant,
    setCookie:
      `${abCookieName(product.id)}=${variant}; Path=/; SameSite=Lax; ` +
      `Max-Age=${30 * 86400}${secure ? "; Secure" : ""}`,
  };
}

export function variantPriceMinor(product: AbProduct, variant: string): number {
  return variant === "B" && product.ab_price_minor !== null
    ? product.ab_price_minor
    : product.price_minor;
}

export function variantHeadline(product: AbProduct, variant: string): string {
  return variant === "B" && product.ab_headline.trim()
    ? product.ab_headline.trim()
    : product.title;
}

export interface VariantStats {
  variant: string;
  views: number;
  checkouts: number;
  purchases: number;
  revenueMinor: number;
  currency: string;
}

export async function abStatsForProduct(
  env: Env,
  productId: string,
  currency: string,
): Promise<VariantStats[]> {
  const out: VariantStats[] = [];
  for (const variant of ["A", "B"]) {
    const events = await env.DB.prepare(
      `SELECT event_type, COUNT(*) AS n FROM events
       WHERE product_id = ? AND variant = ?
         AND event_type IN ('view_product', 'checkout_start')
       GROUP BY event_type`,
    )
      .bind(productId, variant)
      .all<{ event_type: string; n: number }>();
    const orders = await env.DB.prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(o.total_minor), 0) AS revenue
       FROM orders o
       JOIN order_items i ON i.order_id = o.id AND i.is_bump = 0
       WHERE i.product_id = ? AND o.variant = ? AND o.status = 'paid'`,
    )
      .bind(productId, variant)
      .first<{ n: number; revenue: number }>();
    const byType = Object.fromEntries(events.results.map((r) => [r.event_type, r.n]));
    out.push({
      variant,
      views: byType.view_product ?? 0,
      checkouts: byType.checkout_start ?? 0,
      purchases: orders?.n ?? 0,
      revenueMinor: orders?.revenue ?? 0,
      currency,
    });
  }
  return out;
}
