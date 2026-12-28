import { Hono } from "hono";
import {
  AppEnv,
  Attribution,
  Env,
  esc,
  fmtMoney,
  getSetting,
  getSettings,
  hmacSha256Hex,
  recordEvent,
  sessionAdmin,
  sha256Hex,
  timingSafeEqual,
} from "../lib/core";
import { emptyState, icon, simplePage, storePage } from "../lib/html";
import { emitOrderEvent, emitWebhookEvent } from "../lib/outbound";
import {
  computeTax,
  getComplianceSettings,
  getPolicy,
  policyHash,
  verifyUnsubscribeToken,
} from "../lib/compliance";
import {
  availableGateways,
  completeOrder,
  createGrantsAndEmail,
  getOrder,
  paypalCaptureOrder,
  paypalCreateOrder,
  postPaymentUrl,
  razorpayCreateOrder,
  razorpayFetchPayment,
  razorpayVerifyPaymentSignature,
  thankYouUrl,
} from "../lib/payments";
import {
  FunnelOffer,
  FunnelStep,
  chargeChildOrder,
  createChildOrder,
  ensureFunnelSession,
  funnelUrl,
  getChildOrder,
  getFunnelSessionForOrder,
  nextStep,
  recordFunnelEvent,
  resolveOffers,
  rootProductForOrder,
  setStepStatus,
  stepStatus,
  syncSessionFromChildren,
  verifyFunnelLink,
} from "../lib/funnel";
import {
  assignVariant,
  variantHeadline,
  variantPriceMinor,
} from "../lib/experiments";
import { verifyRecoveryLink } from "../lib/abandoned";
import {
  confirmLead,
  getMagnetBySlug,
  isLeadMagnet,
  markLeadsUnsubscribed,
  resendConfirm,
  signupLead,
  verifyClick,
} from "../lib/leads";
import {
  phonepeCheckStatus,
  phonepeCreatePayment,
  phonepeV1Checksum,
  base64EncodeUtf8,
} from "../lib/phonepe";
import {
  cashfreeCreateOrder,
  cashfreeFetchOrder,
  normaliseIndianPhone,
} from "../lib/cashfree";
import {
  stripeCreateCheckoutSession,
  stripeRetrieveSession,
} from "../lib/stripe";
import {
  RATE_LIMITS,
  ipHash,
  rateLimit,
  turnstileConfig,
  turnstileWidgetHtml,
  verifyTurnstile,
} from "../lib/security";
import {
  logWebhook,
  processWebhookPayload,
  verifyWebhook,
  webhookAlreadySeen,
  webhookDedupeKey,
} from "../lib/webhooks";
import {
  COUNTDOWN_SCRIPT,
  CountdownRow,
  DEFAULT_ROBOTS_TXT,
  NO_STORE_CACHE_CONTROL,
  PAGE_CACHE_CONTROL,
  ThemeSettings,
  cacheVersion,
  countdownEndsAtMs,
  countdownHtml,
  edgeCacheGet,
  edgeCachePut,
  effectivePriceMinor,
  etagFor,
  getCountdownForProduct,
  getTheme,
  kvCatalogGet,
  kvCatalogPut,
  listVisibleTestimonials,
  productJsonLd,
  ratingSummary,
  seoHead,
  starsHtml,
  siteOrigin,
  testimonialsSectionHtml,
  verifyReorderLink,
} from "../lib/customize";
import { renderRichText, richTextPlain } from "../lib/richtext";
import {
  ensureWatermarkJobs,
  getWatermarkJob,
  isPdfFile,
  listOrderWatermarks,
} from "../lib/watermark";
import {
  firstImagesForProducts,
  galleryHtml,
  listProductImages,
  ogImageKey,
  productImageHtml,
} from "../lib/media";
import {
  getIntegrations,
  integrationPreconnect,
  integrationSnippets,
} from "../lib/integrations";
import { deviceFromUserAgent } from "../lib/analytics";
import {
  GeoContext,
  GeoSettings,
  clearCurrencyCookie,
  currencyCookie,
  currencySwitcherHtml,
  geoContextFor,
  resolvePrice,
  switcherCurrencies,
  validCurrency,
} from "../lib/geo";
import {
  GENERIC_CODE_ERROR,
  PromoLine,
  evaluatePromotions,
  expirePromotionReservations,
  loadPromotions,
  normaliseCode,
  paidOrderCountForEmail,
  promotionUsage,
  releaseOrderPromotions,
  reservePromotions,
  signQuote,
  snapshotOrderDiscounts,
  verifyQuote,
} from "../lib/promotions";
import {
  availableStock,
  expireStockReservations,
  isSoldOut,
  releaseStock,
  reserveStock,
} from "../lib/inventory";
import {
  activeActivationCount,
  deviceFingerprintHash,
  ensureLicenseAssignments,
  licenseState,
  listOrderLicenseKeys,
  lookupLicenseKey,
} from "../lib/licenses";

export const store = new Hono<AppEnv>();

interface ProductRow {
  id: string;
  slug: string;
  title: string;
  description: string;
  benefits: string;
  faq_json: string;
  guarantee_text: string;
  image_key: string | null;
  image_alt: string;
  price_minor: number;
  compare_at_minor: number | null;
  currency: string;
  status: string;
  bump_product_id: string | null;
  bump_price_minor: number | null;
  bump_headline: string;
  product_type: string;
  bundle_product_ids: string;
  ab_enabled: number;
  ab_headline: string;
  ab_price_minor: number | null;
  template: string;
  show_benefits: number;
  show_faq: number;
  show_guarantee: number;
  show_testimonials: number;
  meta_title: string;
  meta_description: string;
  availability_text: string;
  license_enabled: number;
  license_seats: number;
  lead_magnet_enabled: number;
  lead_headline: string;
  lead_button_text: string;
  lead_stop_mode: string;
  lead_related_product_id: string | null;
  sku: string | null;
  gtin: string | null;
  track_stock: number;
  stock_on_hand: number;
  stock_reserved: number;
  low_stock_threshold: number | null;
  allow_backorder: number;
  show_available_stock: number;
  updated_at: string;
}

async function storeName(env: Env): Promise<string> {
  return (await getSetting(env, "store_name")) ?? "My Store";
}

async function chrome(env: Env) {
  const [name, pixelId, compliance, turnstile, theme, gw, integrationsCfg, footerPages] = await Promise.all([
    storeName(env),
    getSetting(env, "meta_pixel_id"),
    getComplianceSettings(env),
    turnstileConfig(env),
    getTheme(env),
    getSettings(env, [
      "site_url",
      "razorpay_enabled", "razorpay_key_id",
      "paypal_enabled", "paypal_client_id", "paypal_mode",
      "stripe_enabled", "stripe_publishable_key",
      "phonepe_enabled", "phonepe_client_id", "phonepe_merchant_id", "phonepe_env",
      "cashfree_enabled", "cashfree_app_id",
    ]),
    getIntegrations(env).catch(() => null),
    env.DB.prepare(
      "SELECT slug, title FROM pages WHERE status = 'published' AND show_in_footer = 1 ORDER BY sort_order, title LIMIT 20",
    )
      .all<{ slug: string; title: string }>()
      .then((r) => r.results)
      .catch(() => [] as Array<{ slug: string; title: string }>),
  ]);
  // Preconnect/dns-prefetch only for pixel/gateway domains that are
  // actually configured — no third-party hints on a bare store.
  const preconnect: string[] = [];
  if (pixelId) preconnect.push("https://connect.facebook.net");
  if (gw.razorpay_enabled === "1" && gw.razorpay_key_id) {
    preconnect.push("https://checkout.razorpay.com");
  }
  if (gw.paypal_enabled === "1" && gw.paypal_client_id) {
    preconnect.push(
      gw.paypal_mode === "live"
        ? "https://www.paypal.com"
        : "https://www.sandbox.paypal.com",
    );
  }
  if (gw.stripe_enabled === "1" && gw.stripe_publishable_key) {
    preconnect.push("https://checkout.stripe.com");
  }
  if (
    gw.phonepe_enabled === "1" &&
    (gw.phonepe_client_id || gw.phonepe_merchant_id)
  ) {
    preconnect.push(
      gw.phonepe_env === "production"
        ? "https://mercury.phonepe.com"
        : "https://mercury-uat.phonepe.com",
    );
  }
  if (gw.cashfree_enabled === "1" && gw.cashfree_app_id) {
    preconnect.push("https://sdk.cashfree.com");
  }
  if (integrationsCfg) preconnect.push(...integrationPreconnect(integrationsCfg));
  return {
    name,
    pixelId: pixelId ?? "",
    consentEnabled: compliance.consentBannerEnabled,
    compliance,
    turnstile,
    theme,
    siteUrl: gw.site_url ?? "",
    preconnect: [...new Set(preconnect)],
    integrations: integrationsCfg
      ? integrationSnippets(integrationsCfg, compliance.consentBannerEnabled)
      : undefined,
    integrationsCfg,
    cfResizing: integrationsCfg?.cfImageResizing ?? false,
    footerPageLinks: footerPages,
  };
}

type Chrome = Awaited<ReturnType<typeof chrome>>;

// Shared storePage props from chrome (integrations, footer pages,
// image-resizing fallback) so every storefront surface is consistent.
function chromeProps(ch: Chrome) {
  return {
    integrations: ch.integrations,
    footerPageLinks: ch.footerPageLinks,
    imageFallback: ch.cfResizing,
  };
}

// Announcement-area countdown: the product's own config wins, else
// the global one (getCountdownForProduct already falls back).
async function announcementCountdown(
  env: Env,
  productId: string | null,
): Promise<string> {
  const cd = await getCountdownForProduct(env, productId);
  return cd ? countdownHtml(cd, "announcement") : "";
}

// Inline SVG icons (no emoji, no external assets) for trust signals.
const ICON_LOCK = icon("lock", 15);
const ICON_BOLT = icon("bolt", 15);
const ICON_CHECK = icon("check", 18);
const ICON_SHIELD = icon("shield", 20);

function trustBadgesHtml(
  gateways: Array<{ id: string; label: string }>,
): string {
  const labels: Record<string, string> = {
    stripe: "Card via Stripe",
    paypal: "PayPal",
    razorpay: "UPI / cards via Razorpay",
    phonepe: "UPI via PhonePe",
    cashfree: "UPI / cards via Cashfree",
  };
  // Only gateways actually configured for this currency; the TEST
  // gateway is never presented as a trust signal.
  const badges = gateways
    .filter((g) => labels[g.id])
    .map((g) => `<span>${labels[g.id]}</span>`)
    .join("");
  return `<div class="trust-badges" aria-label="Payment options"><span style="display:inline-flex;gap:6px;align-items:center">${ICON_LOCK}Secure checkout</span>${badges}<span style="display:inline-flex;gap:6px;align-items:center">${ICON_BOLT}Instant delivery</span></div>`;
}

// Rating summary shown beside the title when real testimonials exist.
function ratingHtml(rating: { count: number; average: number }): string {
  if (!rating.count) return "";
  return `<p class="rating-line">${starsHtml(Math.round(rating.average))} <strong>${rating.average.toFixed(1)} out of 5</strong> <span class="muted">from ${rating.count} review${rating.count === 1 ? "" : "s"}</span></p>`;
}

// Checkout progress: 1 = details/payment, 3 = done (thank-you).
function stepsHtml(current: 1 | 3): string {
  const step = (n: number, label: string) =>
    `<li class="${n < current ? "done" : n === current ? "active" : ""}"${n === current ? ' aria-current="step"' : ""}><span class="step-n" aria-hidden="true">${n < current ? icon("check", 14) : n}</span> ${label}</li>`;
  return `<ol class="steps" aria-label="Checkout progress">${step(1, "Details")}${step(2, "Payment")}${step(3, "Done")}</ol>`;
}

// Branded error page: store name, plain explanation, way back home.
async function brandedError(
  env: Env,
  title: string,
  heading: string,
  message: string,
): Promise<string> {
  const name = await storeName(env).catch(() => "My Store");
  return simplePage(
    `${title} · ${name}`,
    `<div class="empty-state" style="text-align:center;padding:12px 0">
      <p class="muted" style="margin:0 0 10px;font-weight:700">${esc(name)}</p>
      <h1 style="margin:0 0 10px">${esc(heading)}</h1>
      <p class="muted" style="line-height:1.6">${esc(message)}</p>
      <p style="margin-top:20px"><a class="btn" href="/">Back to store home</a></p>
    </div>`,
  );
}

async function paidOrderCount(
  env: Env,
  productId: string | null,
): Promise<number> {
  const row = productId
    ? await env.DB.prepare(
        `SELECT COUNT(DISTINCT o.id) AS n FROM orders o
         JOIN order_items i ON i.order_id = o.id AND i.is_bump = 0
         WHERE i.product_id = ? AND o.status = 'paid'`,
      )
        .bind(productId)
        .first<{ n: number }>()
    : await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM orders WHERE status = 'paid'",
      ).first<{ n: number }>();
  return row?.n ?? 0;
}

// Real social proof only: actual paid-order counts from the database,
// shown only when the owner enabled it and the count clears their
// threshold (so "2 orders" never displays).
async function socialProofHtml(
  env: Env,
  theme: ThemeSettings,
  productId: string | null,
): Promise<string> {
  if (!theme.socialProofEnabled) return "";
  const count = await paidOrderCount(env, productId);
  if (count < theme.socialProofThreshold) return "";
  return `<p style="text-align:center"><span class="badge">${count.toLocaleString("en-US")} order${count === 1 ? "" : "s"} delivered</span></p>`;
}

// Edge-cache wrapper for shared-cacheable pages (home/PDP/policy/
// sitemap/robots). See cache-safety rules in lib/customize.ts.
// ttlCapSeconds bounds both edge and browser freshness — used so a
// fixed countdown's sale price cannot be served from cache after the
// offer ends (checkout always recomputes server-side regardless).
async function cachedResponse(
  c: {
    env: Env;
    req: { header: (name: string) => string | undefined };
  },
  opts: {
    path: string;
    contentType?: string;
    bypass?: boolean;
    // Caller did no D1 work before this wrapper (KV mirrors only),
    // so a HIT is a genuine zero-D1 response.
    zeroD1Hit?: boolean;
    render: () => Promise<{
      body: string;
      ttlCapSeconds?: number;
      setCookie?: string | null;
    }>;
  },
): Promise<Response> {
  const contentType = opts.contentType ?? "text/html; charset=utf-8";
  if (opts.bypass) {
    const { body, setCookie } = await opts.render();
    return new Response(body, {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": NO_STORE_CACHE_CONTROL,
        "X-Shelfstack-Cache": "BYPASS",
        ...(setCookie ? { "Set-Cookie": setCookie } : {}),
      },
    });
  }
  const version = await cacheVersion(c.env);
  const hit = await edgeCacheGet(version, opts.path);
  if (hit) {
    // Never answer If-None-Match with 304 for HTML: the 304 would
    // carry a fresh CSP nonce header while the browser keeps the
    // cached body with the old nonce, blocking inline styles and
    // rendering the page unstyled. Always send the full body; the
    // middleware rewrites nonces to match this response's CSP.
    const etag = hit.headers.get("etag") ?? "";
    const body = await hit.text();
    return new Response(body, {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": PAGE_CACHE_CONTROL,
        ETag: etag,
        "X-Shelfstack-Cache": "HIT",
        ...(opts.zeroD1Hit ? { "X-Shelfstack-D1": "0" } : {}),
      },
    });
  }
  const { body, ttlCapSeconds, setCookie } = await opts.render();
  const etag = await etagFor(body);
  const browserMaxAge =
    ttlCapSeconds !== undefined
      ? Math.max(0, Math.min(60, Math.floor(ttlCapSeconds)))
      : 60;
  const cacheControl =
    browserMaxAge === 60
      ? PAGE_CACHE_CONTROL
      : `public, max-age=${browserMaxAge}, stale-while-revalidate=60`;
  const edgeTtl =
    ttlCapSeconds !== undefined
      ? Math.max(5, Math.min(3600, Math.floor(ttlCapSeconds)))
      : 3600;
  await edgeCachePut(version, opts.path, body, etag, edgeTtl);
  return new Response(body, {
    headers: {
      "Content-Type": contentType,
      "Cache-Control": cacheControl,
      ETag: etag,
      "X-Shelfstack-Cache": "MISS",
      ...(setCookie ? { "Set-Cookie": setCookie } : {}),
    },
  });
}

// Seconds until a fixed countdown ends (cache freshness cap), if any.
function countdownTtlCap(cd: CountdownRow | null): number | undefined {
  if (!cd || cd.mode !== "fixed") return undefined;
  const ends = countdownEndsAtMs(cd);
  if (ends === null) return undefined;
  const seconds = (ends - Date.now()) / 1000;
  return seconds > 0 ? seconds : undefined;
}

async function tooMany(
  c: { env: Env; req: { raw: { headers: Headers } }; header: (k: string, v: string) => void },
  bucket: keyof typeof RATE_LIMITS,
): Promise<boolean> {
  const cfg = RATE_LIMITS[bucket];
  const rl = await rateLimit(
    c.env, bucket, await ipHash(c.req.raw.headers), cfg.limit, cfg.windowSeconds,
  );
  if (!rl.allowed) c.header("Retry-After", String(rl.retryAfterSeconds));
  return !rl.allowed;
}

function taxNote(compliance: { taxRatePercent: number; taxLabel: string; taxPricesIncludeTax: boolean }): string {
  if (!(compliance.taxRatePercent > 0)) return "";
  return compliance.taxPricesIncludeTax
    ? ` <span class="muted">incl. ${esc(compliance.taxLabel)}</span>`
    : ` <span class="muted">+ ${esc(compliance.taxLabel)} at checkout</span>`;
}

function priceHtml(
  p: ProductRow,
  priceMinor?: number,
  compareOverride?: number | null,
  currency?: string,
): string {
  const price = priceMinor ?? p.price_minor;
  const compare = compareOverride ?? p.compare_at_minor;
  const cur = currency ?? p.currency;
  const sale =
    compare && compare > price
      ? `<span class="compare">${fmtMoney(compare, cur)}</span><span class="sale">Save ${Math.round((1 - price / compare) * 100)}%</span>`
      : "";
  return `<span class="price">${fmtMoney(price, cur)}</span>${sale}`;
}

// Compare-at price in the resolved currency: scaled by the same ratio
// the geo resolution applied to the selling price, so the SAVE %
// stays truthful in every region.
function scaledCompare(
  compareBase: number | null,
  effectiveBase: number,
  resolvedMinor: number,
): number | null {
  if (!compareBase || effectiveBase <= 0) return compareBase;
  return Math.round(compareBase * (resolvedMinor / effectiveBase));
}

async function bundleIncluded(
  env: Env,
  p: ProductRow,
): Promise<Array<{ title: string; description: string }>> {
  if (p.product_type !== "bundle") return [];
  let ids: string[] = [];
  try {
    const parsed = JSON.parse(p.bundle_product_ids || "[]") as unknown;
    if (Array.isArray(parsed)) ids = parsed.filter((x) => typeof x === "string");
  } catch {
    ids = [];
  }
  const out: Array<{ title: string; description: string }> = [];
  for (const id of ids) {
    const row = await env.DB.prepare(
      "SELECT title, description FROM products WHERE id = ?",
    )
      .bind(id)
      .first<{ title: string; description: string }>();
    if (row) out.push(row);
  }
  return out;
}

store.get("/", async (c) => {
  const { geo, settings: geoSettings } = await geoContextFor(c.env, c.req.raw);
  // Geo-personalised prices must never enter the shared edge cache:
  // bypass when a switcher currency is chosen or any active product
  // resolves to a regional/converted price for this visitor.
  let geoPersonalised = Boolean(geo.chosenCurrency);
  if (!geoPersonalised && geoSettings.enabled && geo.group !== "UNKNOWN") {
    if (geoSettings.activeRuleGroups) {
      // KV mirror: no D1 read on the cache HIT path.
      geoPersonalised = geoSettings.activeRuleGroups.includes(geo.group);
    } else {
      const rule = await c.env.DB.prepare(
        "SELECT id FROM geo_pricing_rules WHERE active = 1 AND country_group = ? LIMIT 1",
      )
        .bind(geo.group)
        .first<{ id: string }>()
        .catch(() => null);
      geoPersonalised = Boolean(rule);
    }
  }
  return cachedResponse(c, {
    path: "/",
    bypass: geoPersonalised,
    zeroD1Hit: true,
    render: async () => {
      const ch = await chrome(c.env);
      const { name, pixelId, consentEnabled, compliance, theme } = ch;
      const origin = siteOrigin(c.env, c.req.url, ch.siteUrl);
      // KV catalog cache keyed by cache version; any product/theme
      // change bumps the version and this misses cleanly.
      const version = await cacheVersion(c.env);
      let products = await kvCatalogGet<ProductRow[]>(c.env, version);
      if (!products) {
        const rows = await c.env.DB.prepare(
          "SELECT * FROM products WHERE status = 'active' AND lead_magnet_enabled = 0 ORDER BY created_at DESC",
        ).all<ProductRow>();
        products = rows.results;
        await kvCatalogPut(c.env, version, products);
      }
      products = products.filter((p) => !isLeadMagnet(p));
      const globalCd = await getCountdownForProduct(c.env, null);
      const firstImages = await firstImagesForProducts(c.env, products);
      // Currency switcher (header area): options/current derive from
      // the first product. Safe inside the shared cache because any
      // geo-personalised visitor already bypasses it above.
      const homeSwitcher = products.length
        ? currencySwitcherHtml({
            currencies: await switcherCurrencies(
              c.env, geoSettings, geo, products[0],
            ),
            current: (await resolvePrice(
              c.env, geoSettings, geo, products[0], products[0].price_minor,
            )).currency,
            nextPath: "/",
          })
        : "";
      const cards = (
        await Promise.all(
          products.map(async (p, index) => {
            const cd = await getCountdownForProduct(c.env, p.id);
            const price = effectivePriceMinor({
              basePriceMinor: p.price_minor,
              variantPriceMinor: p.price_minor,
              variant: "",
              countdown: cd,
              productId: p.id,
            });
            const resolved = await resolvePrice(c.env, geoSettings, geo, p, price);
            const compareBase =
              price < p.price_minor ? p.price_minor : p.compare_at_minor;
            const compare = scaledCompare(compareBase, price, resolved.priceMinor);
            const cover = firstImages.get(p.id);
            const pricePill = `<span class="price-pill">${priceHtml(p, resolved.priceMinor, compare, resolved.currency)}</span>${taxNote(compliance)}`;
            if (index === 0 && products.length > 1) {
              return `<a class="card featured-card" href="/p/${esc(p.slug)}" aria-label="Featured product: ${esc(p.title)}">
        <div class="fc-media">${cover ? productImageHtml(cover, { title: p.title, cfResizing: ch.cfResizing, sizes: "(max-width: 760px) 100vw, 620px", eager: true, style: "width:100%;height:100%;object-fit:cover;display:block" }) : ""}</div>
        <div class="fc-body">
        <span class="eyebrow">Featured</span>
        <h3 class="display" style="margin:0;font-size:clamp(24px,3.4vw,34px);line-height:1.18">${esc(p.title)}</h3>
        <p class="muted" style="line-height:1.65;margin:0">${esc(richTextPlain(p.description, 220))}</p>
        <div>${pricePill}</div>
        ${p.availability_text ? `<p class="muted" style="margin:0">${esc(p.availability_text)}</p>` : ""}
        <span class="card-cta">View product ${icon("arrow", 16)}</span>
        </div>
      </a>`;
            }
            return `<a class="product-card" href="/p/${esc(p.slug)}" aria-label="View product: ${esc(p.title)}">
        ${cover ? productImageHtml(cover, { title: p.title, cfResizing: ch.cfResizing, sizes: "(max-width: 760px) 100vw, 520px", eager: index === 0, style: "width:100%;height:auto;aspect-ratio:4/3;object-fit:cover;display:block" }) : ""}
        <div class="product-card-body">
        <h3>${esc(p.title)}</h3>
        <p class="muted" style="line-height:1.6;margin:0">${esc(richTextPlain(p.description, 140))}</p>
        <div style="margin-top:auto;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">${pricePill}<span class="card-cta">View ${icon("arrow", 16)}</span></div>
        ${p.availability_text ? `<p class="muted" style="margin:0">${esc(p.availability_text)}</p>` : ""}
        </div>
      </a>`;
          }),
        )
      ).join("");
      const testimonials = await listVisibleTestimonials(c.env, null, 6);
      const tagline = theme.tagline || "Digital products, delivered instantly.";
      const html = storePage({
        title: name,
        storeName: name,
        pixelId,
        consentEnabled,
        theme,
        ...chromeProps(ch),
        preconnect: ch.preconnect,
        announcementCountdownHtml: globalCd
          ? countdownHtml(globalCd, "announcement")
          : "",
        extraHead: seoHead({
          title: name,
          description: tagline,
          canonical: `${origin}/`,
          type: "website",
          jsonLd: {
            "@context": "https://schema.org",
            "@type": "WebSite",
            name,
            url: `${origin}/`,
          },
        }),
        body: `<main class="wrap" id="main" tabindex="-1" style="padding-bottom:48px">
        ${homeSwitcher ? `<div class="currency-switcher" style="display:flex;justify-content:flex-end;padding-top:10px">${homeSwitcher}</div>` : ""}
        <section class="creator-head home-hero">
          <div class="creator-avatar" aria-hidden="true">${theme.logoKey ? `<img src="/media/${esc(theme.logoKey)}" alt="">` : esc((name.trim().charAt(0) || "S").toUpperCase())}</div>
          <h1 class="creator-name">${esc(name)}</h1>
          <p class="creator-bio">${esc(tagline)}</p>
          ${await socialProofHtml(c.env, theme, null)}
          <div class="trust-badges" aria-label="Why buy here"><span style="display:inline-flex;gap:6px;align-items:center">${ICON_LOCK}Secure checkout</span><span style="display:inline-flex;gap:6px;align-items:center">${ICON_BOLT}Instant delivery</span></div>
        </section>
        <section class="section" aria-labelledby="home-products" style="padding-top:8px">
          <h2 id="home-products" class="display" style="margin:0 0 20px;font-size:28px">Products</h2>
          ${cards ? `<div class="product-grid">${cards}</div>` : `<div class="card">${emptyState({ icon: "box", title: "No products yet", why: "New products are on the way. Check back soon — everything here is delivered instantly after checkout." })}</div>`}
        </section>
        ${testimonialsSectionHtml(testimonials)}
        <script>window.__shelfstackTrack && __shelfstackTrack('page_view', {});</script>
      </main>
      ${globalCd && countdownHtml(globalCd, "announcement") ? COUNTDOWN_SCRIPT : ""}`,
      });
      return { body: html, ttlCapSeconds: countdownTtlCap(globalCd) };
    },
  });
});

store.get("/media/*", async (c) => {
  const key = decodeURIComponent(c.req.path.replace(/^\/media\//, ""));
  if (!key.startsWith("images/")) return c.notFound();
  const obj = await c.env.FILES.get(key);
  if (!obj) return c.notFound();
  // Media keys are UUID-unique per upload, so responses are immutable
  // and can be cached for a year; ETag/304 still applies.
  const etag = obj.httpEtag;
  if (etag && (c.req.header("if-none-match") ?? "").includes(etag)) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  }
  return new Response(obj.body, {
    headers: {
      "Content-Type": obj.httpMetadata?.contentType ?? "application/octet-stream",
      "Cache-Control": "public, max-age=31536000, immutable",
      ...(etag ? { ETag: etag } : {}),
    },
  });
});

// ---------- SEO: sitemap + robots ----------

store.get("/sitemap.xml", async (c) => {
  return cachedResponse(c, {
    path: "/sitemap.xml",
    contentType: "application/xml; charset=utf-8",
    render: async () => {
      const ch = await chrome(c.env);
      const origin = siteOrigin(c.env, c.req.url, ch.siteUrl);
      const products = await c.env.DB.prepare(
        "SELECT slug, updated_at, lead_magnet_enabled FROM products WHERE status = 'active' ORDER BY updated_at DESC",
      ).all<{ slug: string; updated_at: string; lead_magnet_enabled: number }>();
      const policies = await c.env.DB.prepare(
        "SELECT slug, updated_at FROM policies ORDER BY slug",
      )
        .all<{ slug: string; updated_at: string }>()
        .catch(() => ({ results: [] as Array<{ slug: string; updated_at: string }> }));
      const customPages = await c.env.DB.prepare(
        "SELECT slug, updated_at FROM pages WHERE status = 'published' ORDER BY slug",
      )
        .all<{ slug: string; updated_at: string }>()
        .catch(() => ({ results: [] as Array<{ slug: string; updated_at: string }> }));
      const lastmod = (ts: string) => esc((ts || "").slice(0, 10));
      const urls = [
        `<url><loc>${esc(origin)}/</loc></url>`,
        ...products.results.map(
          (p) =>
            `<url><loc>${esc(origin)}${p.lead_magnet_enabled ? "/free" : "/p"}/${esc(p.slug)}</loc><lastmod>${lastmod(p.updated_at)}</lastmod></url>`,
        ),
        ...policies.results.map(
          (p) =>
            `<url><loc>${esc(origin)}/policies/${esc(p.slug)}</loc><lastmod>${lastmod(p.updated_at)}</lastmod></url>`,
        ),
        ...customPages.results.map(
          (p) =>
            `<url><loc>${esc(origin)}/pages/${esc(p.slug)}</loc><lastmod>${lastmod(p.updated_at)}</lastmod></url>`,
        ),
      ];
      return {
        body: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`,
      };
    },
  });
});

store.get("/robots.txt", async (c) => {
  return cachedResponse(c, {
    path: "/robots.txt",
    contentType: "text/plain; charset=utf-8",
    render: async () => {
      const ch = await chrome(c.env);
      const origin = siteOrigin(c.env, c.req.url, ch.siteUrl);
      let body = ch.theme.robotsTxt.trim() || DEFAULT_ROBOTS_TXT;
      if (!/^Sitemap:/im.test(body)) {
        body += `\n\nSitemap: ${origin}/sitemap.xml`;
      }
      return { body: `${body}\n` };
    },
  });
});

store.get("/p/:slug", async (c) => {
  // Zero-D1 HIT fast path: when nothing personalises this request
  // (no preview, no currency cookie, no geo rule for the visitor's
  // group per the KV mirror), serve the edge-cached PDP before any
  // D1 read. A/B products never enter the shared cache (bypass at
  // render time), so a HIT can never be a variant page.
  if (!c.req.query("preview_template")) {
    const { geo, settings: geoSettings } = await geoContextFor(c.env, c.req.raw);
    const personalised =
      Boolean(geo.chosenCurrency) ||
      (geoSettings.enabled &&
        geo.group !== "UNKNOWN" &&
        (geoSettings.activeRuleGroups
          ? geoSettings.activeRuleGroups.includes(geo.group)
          : geoSettings.hasActiveRules === true));
    if (!personalised) {
      const version = await cacheVersion(c.env);
      const hit = await edgeCacheGet(version, `/p/${c.req.param("slug")}`);
      if (hit) {
        return new Response(await hit.text(), {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": PAGE_CACHE_CONTROL,
            ETag: hit.headers.get("etag") ?? "",
            "X-Shelfstack-Cache": "HIT",
            "X-Shelfstack-D1": "0",
          },
        });
      }
    }
  }
  const p = await c.env.DB.prepare("SELECT * FROM products WHERE slug = ?")
    .bind(c.req.param("slug"))
    .first<ProductRow>();
  if (!p) return c.html(await brandedError(c.env, "Not found", "Product not found", "This product may have been removed or the link is incorrect. Browse the store to find what you need."), 404);
  // Template preview links from admin: honoured only with a valid
  // admin session (also lets the owner preview a draft product).
  // Preview and A/B-variant pages are personalized, so they bypass
  // the shared edge cache entirely.
  const previewParam = c.req.query("preview_template") ?? "";
  const previewTemplate = ["classic", "minimal", "bold"].includes(previewParam)
    ? previewParam
    : "";
  let isPreview = false;
  if (previewTemplate || p.status !== "active") {
    isPreview = Boolean(
      previewTemplate &&
        (await sessionAdmin(c.env, c.req.header("cookie"))),
    );
  }
  if (p.status !== "active" && !isPreview) {
    return c.html(await brandedError(c.env, "Not found", "Product not found", "This product is not available right now. Browse the store to find what you need."), 404);
  }
  if (isLeadMagnet(p) && !isPreview) return c.redirect(`/free/${p.slug}`);
  const template = isPreview
    ? previewTemplate
    : ["classic", "minimal", "bold"].includes(p.template)
      ? p.template
      : "classic";
  const { geo, settings: geoSettings } = await geoContextFor(c.env, c.req.raw);
  const geoProbe = await resolvePrice(c.env, geoSettings, geo, p, p.price_minor);
  return cachedResponse(c, {
    path: `/p/${p.slug}`,
    // Geo-personalised PDPs bypass the shared cache like A/B pages.
    bypass: isPreview || p.ab_enabled === 1 || geoProbe.personalised,
    render: async () => {
      const ch = await chrome(c.env);
      const { name, pixelId, consentEnabled, compliance, theme } = ch;
      const origin = siteOrigin(c.env, c.req.url, ch.siteUrl);
      const assignment = assignVariant(
        p,
        c.req.header("cookie"),
        c.req.url.startsWith("https://"),
      );
      const variant = assignment.variant;
      const countdown = await getCountdownForProduct(c.env, p.id);
      const displayPrice = effectivePriceMinor({
        basePriceMinor: p.price_minor,
        variantPriceMinor: variantPriceMinor(p, variant),
        variant,
        countdown,
        productId: p.id,
      });
      const displayHeadline = variantHeadline(p, variant);
      const included = await bundleIncluded(c.env, p);
      let faq: Array<{ q: string; a: string }> = [];
      try {
        faq = JSON.parse(p.faq_json || "[]");
      } catch {
        faq = [];
      }
      const benefits = p.benefits
        .split("\n")
        .map((b) => b.trim())
        .filter(Boolean);
      const testimonials = p.show_testimonials
        ? await listVisibleTestimonials(c.env, p.id, 12)
        : [];
      const rating = ratingSummary(testimonials);
      // Geo/PPP resolution on top of variant/countdown effective price.
      const geoResolved = await resolvePrice(c.env, geoSettings, geo, p, displayPrice);
      const displayCurrency = geoResolved.currency;
      const gateways = await availableGateways(c.env, displayCurrency);
      const countryQs = geo.source === "test_override" && geo.country
        ? `?country=${geo.country}`
        : "";
      const checkoutUrl = `/checkout/${esc(p.slug)}${countryQs}`;
      const compareBase =
        displayPrice < p.price_minor &&
        !(variant === "B" && variantPriceMinor(p, variant) === displayPrice)
          ? p.price_minor
          : p.compare_at_minor;
      const compare = scaledCompare(compareBase, displayPrice, geoResolved.priceMinor);
      const switcherHtml = currencySwitcherHtml({
        currencies: await switcherCurrencies(c.env, geoSettings, geo, p),
        current: displayCurrency,
        nextPath: `/p/${p.slug}${countryQs}`,
      });

      // Shared sections — every template renders the same data, the
      // per-product toggles decide what appears.
      const benefitsHtml =
        p.show_benefits && benefits.length
          ? `<ul class="benefit-list" style="text-align:left">${benefits.map((b) => `<li><span>${esc(b)}</span></li>`).join("")}</ul>`
          : "";
      const faqHtml =
        p.show_faq && faq.length
          ? `<section class="section" aria-labelledby="pdp-faq" style="max-width:760px;margin:0 auto"><h2 id="pdp-faq">Frequently asked questions</h2>${faq.map((f) => `<details class="faq-item"><summary>${esc(f.q)}</summary><p class="faq-answer">${esc(f.a)}</p></details>`).join("")}</section>`
          : "";
      const guaranteeHtml =
        p.show_guarantee && p.guarantee_text
          ? `<div class="guarantee-box" id="pdp-guarantee" style="margin-top:18px;text-align:left">${ICON_SHIELD}<div><h3>Our guarantee</h3><p>${esc(p.guarantee_text)}</p></div></div>`
          : "";
      const includedHtml = included.length
        ? `<div class="card" style="margin-top:18px;text-align:left"><strong>What's included in this bundle</strong><ul style="line-height:1.8;padding-left:22px;margin:10px 0 0">${included.map((i) => `<li><strong>${esc(i.title)}</strong>${i.description ? ` — ${esc(richTextPlain(i.description, 120))}` : ""}</li>`).join("")}</ul></div>`
        : "";
      const galleryImages = await listProductImages(c.env, p);
      const imageHtml = galleryHtml(galleryImages, { title: p.title, cfResizing: ch.cfResizing });
      const guaranteeLine = p.show_guarantee && p.guarantee_text
        ? `<p class="guarantee-line">${ICON_SHIELD}<span>${esc(p.guarantee_text.split(/(?<=[.!?])\s/)[0])} <a href="#pdp-guarantee">Read the guarantee</a></span></p>`
        : "";
      const soldOut = isSoldOut(p);
      const available = availableStock(p);
      const stockLine = soldOut
        ? `<p class="flash warn" role="alert" style="margin:14px 0 0"><strong>Sold out.</strong> This product is currently out of stock.</p>`
        : p.track_stock && p.show_available_stock && available !== null
          ? `<p class="muted" style="margin:14px 0 0" data-available-stock>${available} available</p>`
          : p.track_stock && p.allow_backorder && available !== null && available <= 0
            ? `<p class="muted" style="margin:14px 0 0">Available on backorder.</p>`
            : "";
      const specRows = `<div class="spec-rows" aria-label="Product details">
        <div class="spec-row"><span class="k">Delivery</span><span class="v">Instant download by email</span></div>
        ${p.license_enabled ? `<div class="spec-row"><span class="k">License key</span><span class="v">Included${p.license_seats > 0 ? ` · ${p.license_seats} device${p.license_seats === 1 ? "" : "s"}` : ""}</span></div>` : ""}
        ${p.sku ? `<div class="spec-row"><span class="k">SKU</span><span class="v">${esc(p.sku)}</span></div>` : ""}
        ${p.availability_text ? `<div class="spec-row"><span class="k">Availability</span><span class="v">${esc(p.availability_text)}</span></div>` : soldOut ? `<div class="spec-row"><span class="k">Availability</span><span class="v">Sold out</span></div>` : ""}
        <div class="spec-row"><span class="k">Checkout</span><span class="v">Secure · no account needed</span></div>
      </div>`;
      const buyBlock = `
        ${countdown ? countdownHtml(countdown, "pdp") : ""}
        ${guaranteeLine}
        ${stockLine}
        <p style="margin:18px 0 0">${soldOut
          ? `<button class="btn" data-pdp-cta style="width:100%;font-size:18px;padding:16px" disabled aria-disabled="true">Sold out</button>`
          : `<a class="btn" data-pdp-cta style="width:100%;font-size:18px;padding:16px" href="${checkoutUrl}">Get instant access — ${fmtMoney(geoResolved.priceMinor, displayCurrency)}</a>`}</p>
        ${trustBadgesHtml(gateways)}
        ${specRows}
        ${await socialProofHtml(c.env, theme, p.id)}`;
      const subhead = richTextPlain(p.description, 160);
      const topBenefits = p.show_benefits && benefits.length
        ? `<ul class="benefit-list">${benefits.slice(0, 3).map((b) => `<li><span>${esc(b)}</span></li>`).join("")}</ul>`
        : "";
      const mobileHead = `<div class="pdp-mobile-head">
        <span class="eyebrow">${esc(name)}</span>
        <h1 class="display" style="font-size:32px;line-height:1.16;margin:8px 0 6px">${esc(displayHeadline)}</h1>
        ${subhead ? `<p class="pdp-subhead">${esc(subhead)}</p>` : ""}
        ${ratingHtml(rating)}
        <div aria-label="Price" style="margin:10px 0">${priceHtml(p, geoResolved.priceMinor, compare, displayCurrency)}${taxNote(compliance)}</div>
        ${topBenefits}
      </div>`;
      const deskHead = `<div class="pdp-desk-head">
        <span class="eyebrow">${esc(name)}</span>
        <h1 style="margin-top:8px">${esc(displayHeadline)}</h1>
        ${subhead ? `<p class="pdp-subhead">${esc(subhead)}</p>` : ""}
        ${ratingHtml(rating)}
      </div>`;
      const closingCta = `<section class="closing-cta" aria-label="Get ${esc(displayHeadline)}">
        <h2 class="display" style="margin:0 0 8px;font-size:27px">${esc(displayHeadline)}</h2>
        ${ratingHtml(rating)}
        <div style="margin:12px 0">${priceHtml(p, geoResolved.priceMinor, compare, displayCurrency)}${taxNote(compliance)}</div>
        <p style="margin:16px 0 0">${soldOut
          ? `<button class="btn" style="width:100%;font-size:18px;padding:16px" disabled aria-disabled="true">Sold out</button>`
          : `<a class="btn" style="width:100%;font-size:18px;padding:16px" href="${checkoutUrl}">Get instant access</a>`}</p>
        ${trustBadgesHtml(gateways)}
      </section>`;
      const priceBlock = `<div aria-label="Price" style="margin:10px 0">${priceHtml(p, geoResolved.priceMinor, compare, displayCurrency)}${taxNote(compliance)}</div>`;
      // Currency switcher sits in the header area (first in body,
      // under the store header) rather than buried in the buy box.
      const switcherRow = switcherHtml
        ? `<div class="wrap currency-switcher" style="display:flex;justify-content:flex-end;padding-top:8px">${switcherHtml}</div>`
        : "";
      const descriptionHtml = `<div class="ss-richtext" style="font-size:16px">${renderRichText(p.description)}</div>`;

      let mainHtml = "";
      if (template === "minimal") {
        mainHtml = `<main class="wrap tpl-minimal" id="main" tabindex="-1" data-pdp-template="minimal" style="padding-top:28px">
          <span class="eyebrow">${esc(name)}</span>
          <h1 class="display" style="font-size:34px;line-height:1.16;margin:8px 0 6px">${esc(displayHeadline)}</h1>
          ${subhead ? `<p class="pdp-subhead">${esc(subhead)}</p>` : ""}
          ${ratingHtml(rating)}
          ${priceBlock}
          ${topBenefits}
          <div class="buy-box" style="margin:20px 0">${buyBlock}</div>
          <div style="margin:20px 0">${imageHtml}</div>
          <section aria-label="About this product">${descriptionHtml}</section>
          ${includedHtml}
          ${benefits.length > 3 ? benefitsHtml : ""}
          ${guaranteeHtml}
          ${testimonialsSectionHtml(testimonials)}
          ${faqHtml}
          ${closingCta}
          <div style="height:30px"></div>
        </main>`;
      } else if (template === "bold") {
        mainHtml = `<main class="wrap" id="main" tabindex="-1" data-pdp-template="bold" style="padding-top:20px">
          <div class="tpl-bold-hero">
            <h1 style="font-size:clamp(34px,6vw,52px);line-height:1.12;margin:0 auto 8px;max-width:820px">${esc(displayHeadline)}</h1>
            ${ratingHtml(rating)}
            <div style="font-size:20px">${priceBlock}</div>
          </div>
          <div class="pdp-grid">
            <div class="pdp-media">${imageHtml}
              <section aria-label="About this product" style="margin-top:24px">${descriptionHtml}</section>
            </div>
            <div class="buy-box" style="align-self:start">
              ${includedHtml}
              ${buyBlock}
              ${guaranteeHtml}
            </div>
          </div>
          ${p.show_benefits && benefits.length ? `<section class="section" style="max-width:980px;margin:48px auto"><h2 style="text-align:center">What you get</h2><div class="grid cols2">${benefits.map((b) => `<div class="card" style="display:flex;gap:10px;align-items:flex-start;font-size:17px;line-height:1.6">${ICON_CHECK}<span>${esc(b)}</span></div>`).join("")}</div></section>` : ""}
          ${testimonialsSectionHtml(testimonials)}
          ${closingCta}
          ${faqHtml}
          <div style="height:30px"></div>
        </main>`;
      } else {
        mainHtml = `<main class="wrap" id="main" tabindex="-1" data-pdp-template="classic" style="padding-top:28px">
          ${mobileHead}
          <div class="pdp-grid">
            <div class="pdp-media">${imageHtml}
              <section aria-label="About this product" style="margin-top:28px">${descriptionHtml}</section>
              ${benefits.length > 3 ? benefitsHtml : ""}
              ${includedHtml}
              ${guaranteeHtml}
            </div>
            <div class="buy-box" style="align-self:start">
              ${deskHead}
              <div class="pdp-desk-only">${priceBlock}${topBenefits}</div>
              ${buyBlock}
            </div>
          </div>
          ${testimonialsSectionHtml(testimonials)}
          ${faqHtml}
          ${closingCta}
          <div style="height:30px"></div>
        </main>`;
      }

      // Exit-intent coupon modal: only when enabled AND the coupon
      // exists and is active right now.
      let exitHtml = "";
      if (theme.exitIntentEnabled && theme.exitIntentCoupon) {
        const coupon = await c.env.DB.prepare(
          "SELECT id FROM coupons WHERE code = ? AND active = 1",
        )
          .bind(theme.exitIntentCoupon)
          .first<{ id: string }>();
        if (coupon) {
          exitHtml = `<div class="exit-modal" id="shelfstack-exit" data-exit-intent hidden>
            <div class="card" role="dialog" aria-modal="true" aria-labelledby="exit-headline">
              <h2 id="exit-headline" style="margin-top:0">${esc(theme.exitIntentHeadline || "Wait — before you go")}</h2>
              ${theme.exitIntentText ? `<p style="line-height:1.6">${esc(theme.exitIntentText)}</p>` : ""}
              <div class="coupon-code">${esc(theme.exitIntentCoupon)}</div>
              <p><a class="btn" style="width:100%" href="${checkoutUrl}?coupon=${encodeURIComponent(theme.exitIntentCoupon)}">Use this coupon at checkout</a></p>
              <p><button class="btn secondary" type="button" id="shelfstack-exit-close" style="width:100%">No thanks</button></p>
            </div>
          </div>`;
        }
      }

      const metaTitle = p.meta_title || displayHeadline;
      const metaDescription =
        p.meta_description || richTextPlain(p.description, 200) || displayHeadline;
      const canonical = `${origin}/p/${p.slug}`;
      const ogKey = ogImageKey(galleryImages[0]);
      const imageUrl = ogKey ? `${origin}/media/${ogKey}` : undefined;
      const body = `${isPreview ? `<div class="announcement-bar">Previewing the “${esc(template)}” template${p.status !== "active" ? ` — this product is ${esc(p.status)} and not public` : ""}. <a href="/admin/products/${p.id}">Back to editor</a></div>` : ""}
      ${switcherRow}
      ${mainHtml}
      <section class="wrap" id="shelfstack-recent" data-current-slug="${esc(p.slug)}" hidden style="padding-bottom:36px">
        <h2>You recently viewed</h2>
        <div class="grid cols4" id="shelfstack-recent-list"></div>
      </section>
      <div class="stickybar" data-sticky-buy role="region" aria-label="Buy ${esc(displayHeadline)}">
        <div class="wrap" style="display:flex;justify-content:space-between;align-items:center;gap:16px">
          <div style="min-width:0"><strong style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(displayHeadline)}</strong><div>${fmtMoney(geoResolved.priceMinor, displayCurrency)}${compare && compare > geoResolved.priceMinor ? ` <span class="compare" style="font-size:15px;margin-left:4px">${fmtMoney(compare, displayCurrency)}</span>` : ""}</div></div>
          ${soldOut ? `<button class="btn" style="flex:none" disabled aria-disabled="true">Sold out</button>` : `<a class="btn" style="flex:none" href="${checkoutUrl}">Get instant access</a>`}
        </div>
      </div>
      <div aria-hidden="true" style="height:calc(72px + env(safe-area-inset-bottom))"></div>
      ${exitHtml}
      <script>
        window.__shelfstackTrack && __shelfstackTrack('page_view', {product_id: ${JSON.stringify(p.id)}, variant: ${JSON.stringify(variant)}});
        window.__shelfstackTrack && __shelfstackTrack('view_product', {product_id: ${JSON.stringify(p.id)}, value_minor: ${geoResolved.priceMinor}, currency: ${JSON.stringify(displayCurrency)}, variant: ${JSON.stringify(variant)}});
        window.__shelfstackEvent && __shelfstackEvent('view_item', {value:${geoResolved.priceMinor / 100},currency:${JSON.stringify(displayCurrency)},items:[{item_id:${JSON.stringify(p.id)},item_name:${JSON.stringify(displayHeadline)},price:${geoResolved.priceMinor / 100},quantity:1}]});
      </script>
      <script>
      (function(){
        // Recently viewed (this device only, localStorage): render
        // other products the visitor looked at, then record this one.
        var current = ${JSON.stringify({ slug: p.slug, title: displayHeadline, price: fmtMoney(geoResolved.priceMinor, displayCurrency) })};
        var list = [];
        try { list = JSON.parse(localStorage.getItem('shelfstack_recent') || '[]'); } catch(e) {}
        var others = list.filter(function(x){ return x && x.slug && x.slug !== current.slug; }).slice(0, 4);
        if (others.length) {
          var box = document.getElementById('shelfstack-recent');
          var target = document.getElementById('shelfstack-recent-list');
          if (box && target) {
            target.innerHTML = others.map(function(x){
              var a = document.createElement('a');
              a.href = '/p/' + encodeURIComponent(x.slug);
              a.className = 'card';
              a.style.textDecoration = 'none';
              a.style.color = 'inherit';
              var strong = document.createElement('strong');
              strong.textContent = x.title || x.slug;
              var div = document.createElement('div');
              div.textContent = x.price || '';
              a.appendChild(strong); a.appendChild(div);
              return a.outerHTML;
            }).join('');
            box.hidden = false;
          }
        }
        list = [current].concat(list.filter(function(x){ return x && x.slug !== current.slug; })).slice(0, 8);
        try { localStorage.setItem('shelfstack_recent', JSON.stringify(list)); } catch(e) {}

        // Sticky buy bar (mobile): only after the main CTA scrolls out.
        var stickyBar = document.querySelector('[data-sticky-buy]');
        var mainCta = document.querySelector('[data-pdp-cta]');
        if (stickyBar && mainCta && 'IntersectionObserver' in window) {
          new IntersectionObserver(function(entries){
            entries.forEach(function(en){
              stickyBar.classList.toggle('show', !en.isIntersecting && en.boundingClientRect.top < 0);
            });
          }, { threshold: 0 }).observe(mainCta);
        }
        // Exit intent: once per session. Desktop: mouse leaves toward
        // the top. Mobile: back-button heuristic + fast scroll-up
        // after scrolling deep into the page.
        var modal = document.getElementById('shelfstack-exit');
        if (!modal) return;
        var shown = false;
        try { shown = sessionStorage.getItem('shelfstack_exit_shown') === '1'; } catch(e) {}
        function show(){
          if (shown) return;
          shown = true;
          try { sessionStorage.setItem('shelfstack_exit_shown', '1'); } catch(e) {}
          modal.hidden = false;
          var close = document.getElementById('shelfstack-exit-close');
          if (close) close.focus();
        }
        function hide(){ modal.hidden = true; }
        var closeBtn = document.getElementById('shelfstack-exit-close');
        if (closeBtn) closeBtn.addEventListener('click', hide);
        modal.addEventListener('click', function(e){ if (e.target === modal) hide(); });
        document.addEventListener('keydown', function(e){ if (e.key === 'Escape') hide(); });
        document.addEventListener('mouseleave', function(e){
          if (e.clientY <= 0) show();
        });
        if (!shown && window.history && history.pushState) {
          history.pushState({ shelfstackExit: true }, '', location.href);
          window.addEventListener('popstate', function(){
            if (!shown) {
              show();
              history.pushState({ shelfstackExit: true }, '', location.href);
            }
          });
        }
        var maxY = 0, lastY = window.scrollY || 0, lastT = Date.now();
        window.addEventListener('scroll', function(){
          var y = window.scrollY || 0;
          var now = Date.now();
          if (y > maxY) maxY = y;
          // Fast upward flick after reading deep into the page.
          if (maxY > 700 && lastY - y > 260 && now - lastT < 350) show();
          lastY = y; lastT = now;
        }, { passive: true });
      })();
      </script>
      ${countdown && ["announcement", "pdp", "sticky"].some((pl) => countdownHtml(countdown, pl as never)) ? COUNTDOWN_SCRIPT : ""}`;
      const html = storePage({
        title: metaTitle,
        storeName: name,
        pixelId,
        consentEnabled,
        theme,
        ...chromeProps(ch),
        preconnect: ch.preconnect,
        announcementCountdownHtml: countdown && !countdownHtml(countdown, "pdp")
          ? countdownHtml(countdown, "announcement")
          : "",
        extraHead:
          (isPreview ? '<meta name="robots" content="noindex,nofollow">' : "") +
          seoHead({
            title: metaTitle,
            description: metaDescription,
            canonical,
            imageUrl,
            type: "product",
            priceMinor: geoResolved.priceMinor,
            currency: displayCurrency,
            jsonLd: productJsonLd({
              name: displayHeadline,
              description: metaDescription,
              url: canonical,
              imageUrl,
              sku: p.sku || p.slug,
              gtin: p.gtin || undefined,
              availability: soldOut ? "OutOfStock" : p.track_stock && p.allow_backorder && (available ?? 1) <= 0 ? "PreOrder" : "InStock",
              priceMinor: geoResolved.priceMinor,
              currency: displayCurrency,
              rating,
              aggregateRatingEnabled: theme.aggregateRatingEnabled,
            }),
          }),
        body,
      });
      return {
        body: html,
        ttlCapSeconds: countdownTtlCap(countdown),
        setCookie: assignment.setCookie,
      };
    },
  });
});

// ---------- checkout ----------

async function bumpProduct(env: Env, p: ProductRow): Promise<ProductRow | null> {
  if (!p.bump_product_id) return null;
  return env.DB.prepare("SELECT * FROM products WHERE id = ? AND status = 'active'")
    .bind(p.bump_product_id)
    .first<ProductRow>();
}

interface Quote {
  subtotal: number;
  discount: number;
  tax: number;
  taxRatePercent: number;
  taxLabel: string;
  pricesIncludeTax: boolean;
  total: number;
  couponError?: string;
  // Geo resolution (Increment F): every amount above is in `currency`.
  currency: string;
  country: string;
  countryGroup: string;
  pricingRuleId: string | null;
  pricingSource: string;
  mainPrice: number;
  bumpPrice: number;
  bumpAvailable: boolean;
  // Discount engine v1: applied rules (automatic, code, gateway),
  // per-line allocation, and the signed quote fingerprint checkout
  // verifies so a price change becomes a review, not a silent
  // requote.
  discounts: Array<{
    promotionId: string; name: string; code: string; stage: string;
    triggerType: string; stackingPolicy: string;
    amountMinor: number; explanation: string;
  }>;
  lineDiscounts: number[];
  quoteFingerprint: string;
  soldOut: boolean;
  bumpSoldOut: boolean;
}

interface QuoteOptions {
  gateway?: string;
  email?: string;
}

// Server-side quote: geo/PPP resolution happens here (and again at
// order creation), never from client-sent prices. The bump follows
// the same geo resolution as its own product, forced into the main
// product's resolved currency; a bump that cannot be priced in that
// currency (no rule, no exchange rate) is excluded, never charged in
// a mismatched currency. Discounts then run the deterministic
// promotion pipeline (automatic -> code -> gateway) on the
// geo-resolved lines; tax is computed on the discounted amount.
async function computeQuote(
  env: Env,
  p: ProductRow,
  bumpTaken: boolean,
  couponCode: string,
  effectiveBaseMinor: number,
  geo: GeoContext,
  geoSettings: GeoSettings,
  opts: QuoteOptions = {},
): Promise<Quote> {
  const main = await resolvePrice(env, geoSettings, geo, p, effectiveBaseMinor);
  const bump = bumpTaken ? await bumpProduct(env, p) : null;
  let bumpPrice = 0;
  let bumpAvailable = false;
  if (bump) {
    const configured = p.bump_price_minor ?? bump.price_minor;
    const resolvedBump = await resolvePrice(env, geoSettings, geo, bump, configured, {
      forceCurrency: main.currency,
    });
    if (resolvedBump.priceMinor >= 0 && resolvedBump.currency === main.currency) {
      bumpPrice = resolvedBump.priceMinor;
      bumpAvailable = true;
    }
  }
  const lines: PromoLine[] = [
    { productId: p.id, title: p.title, priceMinor: main.priceMinor, quantity: 1, isBump: false },
  ];
  if (bump && bumpAvailable) {
    lines.push({ productId: bump.id, title: bump.title, priceMinor: bumpPrice, quantity: 1, isBump: true });
  }
  const subtotal = lines.reduce((sum, l) => sum + l.priceMinor * l.quantity, 0);
  const code = normaliseCode(couponCode);
  // Lazy expiry sweep keeps limited-promotion slots and stock
  // honest between cron runs.
  await expirePromotionReservations(env).catch(() => undefined);
  await expireStockReservations(env).catch(() => undefined);
  const promotions = await loadPromotions(env);
  const email = (opts.email ?? "").trim().toLowerCase();
  const evaluation = evaluatePromotions(promotions, lines, {
    currency: main.currency,
    country: geo.country,
    countryGroup: geo.group,
    gateway: opts.gateway ?? "",
    email,
    paidOrderCount: email ? await paidOrderCountForEmail(env, email) : undefined,
    code,
  }, await promotionUsage(env, promotions, email));
  const discount = evaluation.totalDiscountMinor;
  // One generic error for every code failure (unknown, expired,
  // limited, wrong currency...): never reveal which check failed.
  const couponError = evaluation.codeRejected ? GENERIC_CODE_ERROR : undefined;
  const compliance = await getComplianceSettings(env);
  const discounted = Math.max(0, subtotal - discount);
  const { taxMinor, totalMinor } = computeTax(
    discounted,
    compliance.taxRatePercent,
    compliance.taxPricesIncludeTax,
  );
  const lineDiscounts = lines.map((_, i) =>
    evaluation.applied.reduce((sum, a) => sum + (a.lineAllocations[i] ?? 0), 0),
  );
  const quoteFingerprint = await signQuote(env, {
    lines: lines.map((l) => ({
      productId: l.productId, priceMinor: l.priceMinor,
      quantity: l.quantity, isBump: l.isBump,
    })),
    gateway: opts.gateway ?? "",
    code,
    currency: main.currency,
    country: geo.country,
    subtotalMinor: subtotal,
    discountMinor: discount,
    taxMinor,
    totalMinor,
    applied: evaluation.applied.map((a) => ({
      promotionId: a.promotionId, amountMinor: a.amountMinor,
    })),
  });
  return {
    subtotal,
    discount,
    tax: taxMinor,
    taxRatePercent: compliance.taxRatePercent,
    taxLabel: compliance.taxLabel,
    pricesIncludeTax: compliance.taxPricesIncludeTax,
    total: totalMinor,
    couponError,
    currency: main.currency,
    country: geo.country,
    countryGroup: geo.group,
    pricingRuleId: main.ruleId,
    pricingSource: main.source,
    mainPrice: main.priceMinor,
    bumpPrice,
    bumpAvailable,
    discounts: evaluation.applied.map((a) => ({
      promotionId: a.promotionId, name: a.name, code: a.code,
      stage: a.stage, triggerType: a.triggerType,
      stackingPolicy: a.stackingPolicy, amountMinor: a.amountMinor,
      explanation: a.explanation,
    })),
    lineDiscounts,
    quoteFingerprint,
    soldOut: isSoldOut(p),
    bumpSoldOut: bump ? isSoldOut(bump) : false,
  };
}

store.get("/checkout/:slug", async (c) => {
  const p = await c.env.DB.prepare(
    "SELECT * FROM products WHERE slug = ? AND status = 'active'",
  )
    .bind(c.req.param("slug"))
    .first<ProductRow>();
  if (!p) return c.html(await brandedError(c.env, "Not found", "Product not found", "This product may have been removed or the link is incorrect. Browse the store to find what you need."), 404);
  if (isLeadMagnet(p)) return c.redirect(`/free/${p.slug}`);
  c.header("Cache-Control", NO_STORE_CACHE_CONTROL);
  const ch = await chrome(c.env);
  const { name, pixelId, consentEnabled, turnstile, theme } = ch;
  const assignment = assignVariant(
    p,
    c.req.header("cookie"),
    c.req.url.startsWith("https://"),
  );
  if (assignment.setCookie) c.header("Set-Cookie", assignment.setCookie);
  const variant = assignment.variant;
  const countdown = await getCountdownForProduct(c.env, p.id);
  const displayPrice = effectivePriceMinor({
    basePriceMinor: p.price_minor,
    variantPriceMinor: variantPriceMinor(p, variant),
    variant,
    countdown,
    productId: p.id,
  });
  // Abandoned-checkout recovery: signed link resumes checkout with
  // the email prefilled. The token is re-verified at order creation.
  let recovery: { sessionId: string; exp: string; sig: string; email: string } | null = null;
  const recoverId = c.req.query("recover") ?? "";
  if (recoverId) {
    const exp = c.req.query("exp") ?? "";
    const sig = c.req.query("sig") ?? "";
    if (await verifyRecoveryLink(c.env, recoverId, exp, sig)) {
      const session = await c.env.DB.prepare(
        "SELECT id, email, product_id FROM checkout_sessions WHERE id = ?",
      )
        .bind(recoverId)
        .first<{ id: string; email: string; product_id: string }>();
      if (session && session.product_id === p.id) {
        recovery = { sessionId: session.id, exp, sig, email: session.email };
      }
    }
  }
  // One-click reorder: signed link from a delivery email prefills the
  // buyer's email. Verified server-side; payment still happens here.
  let reorderEmail = "";
  const reorderId = c.req.query("reorder") ?? "";
  if (
    reorderId &&
    (await verifyReorderLink(
      c.env,
      reorderId,
      c.req.query("exp") ?? "",
      c.req.query("sig") ?? "",
    ))
  ) {
    const prev = await getOrder(c.env, reorderId);
    if (prev && prev.status === "paid") reorderEmail = prev.email;
  }
  const couponPrefill = (c.req.query("coupon") ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "")
    .slice(0, 64);
  const { geo, settings: geoSettings } = await geoContextFor(c.env, c.req.raw);
  const geoResolved = await resolvePrice(c.env, geoSettings, geo, p, displayPrice);
  const displayCurrency = geoResolved.currency;
  const bumpQuote = await computeQuote(c.env, p, true, "", displayPrice, geo, geoSettings);
  const bump = bumpQuote.bumpAvailable ? await bumpProduct(c.env, p) : null;
  const bumpPrice = bumpQuote.bumpPrice;
  const gateways = await availableGateways(c.env, displayCurrency);
  const testMode = gateways.some((g) => g.id === "test");
  const switcherHtml = currencySwitcherHtml({
    currencies: await switcherCurrencies(c.env, geoSettings, geo, p),
    current: displayCurrency,
    nextPath: `/checkout/${p.slug}${geo.source === "test_override" && geo.country ? `?country=${geo.country}` : ""}`,
  });

  const initialQuote = await computeQuote(c.env, p, false, couponPrefill, displayPrice, geo, geoSettings, { gateway: gateways[0]?.id ?? "" });
  const totalsHtml = (q: Quote) => `
      <div class="summary-row"><span>Subtotal</span><strong>${fmtMoney(q.subtotal, q.currency)}</strong></div>
      ${q.discounts.map((d) => `<div class="summary-row"><span>${esc(d.name)}${d.code ? ` (${esc(d.code)})` : ""}</span><strong>-${fmtMoney(d.amountMinor, q.currency)}</strong></div>`).join("")}
      ${q.tax ? `<div class="summary-row"><span>${esc(q.taxLabel)} (${q.taxRatePercent}%${q.pricesIncludeTax ? ", included" : ""})</span><strong>${fmtMoney(q.tax, q.currency)}</strong></div>` : ""}
      ${q.couponError ? `<p class="field-error" role="alert">${esc(q.couponError)}</p>` : ""}
      <div class="summary-row total"><span>Total due</span><span data-total-due>${fmtMoney(q.total, q.currency)}</span></div>`;
  const gatewaySub: Record<string, string> = {
    test: "Simulated payment for testing — no real money moves.",
    paypal: "Pay with your PayPal balance or a card. You will confirm on PayPal.",
    stripe: "Cards via Stripe's secure hosted checkout. We never see your card.",
    razorpay: "UPI, cards and netbanking via Razorpay.",
    phonepe: "UPI and cards via PhonePe.",
    cashfree: "UPI, cards and netbanking via Cashfree. A mobile number is required.",
  };
  const gatewayCta: Record<string, string> = {
    test: "Complete test payment",
    paypal: "Continue with PayPal",
    stripe: "Continue to secure payment",
    razorpay: "Pay with Razorpay",
    phonepe: "Pay with PhonePe",
    cashfree: "Pay with Cashfree",
  };
  const body = `<main class="wrap" id="main" tabindex="-1" style="padding-top:28px;padding-bottom:56px">
    <p style="margin:0 0 14px"><a href="/p/${esc(p.slug)}">&larr; Back to product</a></p>
    ${stepsHtml(1)}
    <h1 style="margin:0 0 6px">Checkout</h1>
    <p class="muted" style="margin:0">${esc(variantHeadline(p, variant))} — ${fmtMoney(geoResolved.priceMinor, displayCurrency)}</p>
    ${switcherHtml ? `<div class="currency-switcher" style="display:flex;justify-content:flex-end">${switcherHtml}</div>` : ""}
    ${recovery ? `<div class="flash success">Welcome back — we saved your checkout. Your email is filled in below.</div>` : ""}
    ${reorderEmail ? `<div class="flash success">Welcome back — reordering is one step: confirm payment below. Your email is filled in.</div>` : ""}
    ${countdown ? countdownHtml(countdown, "checkout") : ""}
    ${initialQuote.soldOut ? `<div class="flash warn" role="alert"><strong>Sold out.</strong> This product is currently out of stock, so checkout is disabled. Please check back later.</div>` : ""}
    ${testMode ? `<div class="flash warn"><strong>TEST MODE is on.</strong> The TEST gateway simulates payment. No real money moves. Turn test mode off in admin settings before selling for real.</div>` : ""}
    <div class="mobile-summary">
      <details>
        <summary><span>Order summary</span><span data-total-due>${fmtMoney(initialQuote.total, displayCurrency)}</span></summary>
        <div class="summary-row"><span>${esc(variantHeadline(p, variant))}</span><strong>${fmtMoney(geoResolved.priceMinor, displayCurrency)}</strong></div>
        <div data-totals>${totalsHtml(initialQuote)}</div>
      </details>
    </div>
    <div class="checkout-grid">
    <div class="card">
    <form id="checkout-form" novalidate>
      <fieldset style="margin-top:0">
        <legend>Your details</legend>
        <label for="email">Email address (delivery goes here)</label>
        <input id="email" type="email" required autocomplete="email" inputmode="email" autocapitalize="none" spellcheck="false" placeholder="you@example.com" aria-describedby="email-help email-error" value="${esc(recovery?.email ?? reorderEmail)}">
        <p class="muted" id="email-help" style="margin:6px 0 0">Your download links and receipt are sent to this address. Double-check it before paying.</p>
        <p class="field-error" id="email-error" role="alert" hidden></p>
        ${gateways.some((g) => g.id === "cashfree") ? `<div id="phone-wrap" hidden>
        <label for="phone">Mobile number (required for Cashfree)</label>
        <input id="phone" type="tel" autocomplete="tel" inputmode="tel" placeholder="98765 43210" aria-describedby="phone-help">
        <p class="muted" id="phone-help" style="margin:6px 0 0">Cashfree needs a 10-digit Indian mobile number to start the payment. It is only used for this payment.</p>
        </div>` : ""}
      </fieldset>
      <fieldset>
        <legend>Extras and coupon</legend>
        ${bump ? `<div class="checkline" style="margin-top:4px"><input type="checkbox" id="bump" ${bumpQuote.bumpSoldOut ? "disabled" : ""}><div>
          <label for="bump" style="margin:0">${esc(p.bump_headline || `Add ${bump.title}`)} — ${fmtMoney(bumpPrice, displayCurrency)}${bumpQuote.bumpSoldOut ? " (sold out)" : ""}</label>
          <div class="muted">${esc(richTextPlain(bump.description, 160))}</div>
        </div></div>` : ""}
        <details class="coupon-box" ${couponPrefill ? "open" : ""}>
          <summary>Have a coupon code?</summary>
          <label for="coupon">Coupon code</label>
          <div style="display:flex;gap:10px"><input id="coupon" placeholder="SAVE10" autocomplete="off" autocapitalize="characters" aria-describedby="coupon-help" value="${esc(couponPrefill)}"><button class="btn secondary" id="applyCoupon" type="button">Apply</button></div>
          <p class="muted" id="coupon-help" style="margin:6px 0 12px">Enter it and press Apply — the order summary updates before you pay.</p>
        </details>
      </fieldset>
      <fieldset>
        <legend>Payment method</legend>
        ${gateways.length ? `<div class="pay-methods">${gateways.map((g, i) => `<label class="pay-method" for="gateway-${g.id}"><input type="radio" id="gateway-${g.id}" name="gateway" value="${g.id}" data-cta="${esc(gatewayCta[g.id] ?? "Pay now")}" ${i === 0 ? "checked" : ""}><span><span class="pm-title">${esc(g.label)}</span><span class="pm-sub">${esc(gatewaySub[g.id] ?? "Secure payment via this gateway.")}</span></span></label>`).join("")}</div>` : `<p class="muted">No payment gateway is available for ${esc(displayCurrency)} yet. Razorpay and PhonePe settle INR only; Stripe and PayPal cover most other currencies. The store owner can add a gateway in admin settings, or switch currency above.</p>`}
      </fieldset>
      <div class="checkline plain" style="margin-top:18px">
        <input type="checkbox" id="terms" required>
        <div><label for="terms" class="terms-line" style="margin:0;font-weight:500">I agree to the <a href="/policies/terms" target="_blank" rel="noopener">Terms</a>, <a href="/policies/refund" target="_blank" rel="noopener">Refund Policy</a> and <a href="/policies/delivery" target="_blank" rel="noopener">Delivery Policy</a>, and consent to immediate digital delivery.</label></div>
      </div>
      ${turnstileWidgetHtml(turnstile)}
      <div class="err" id="err" role="alert" aria-live="assertive" tabindex="-1"></div>
      <button class="btn" id="pay" type="submit" aria-describedby="secure-note" style="width:100%;margin-top:22px;font-size:18px;padding:16px" ${gateways.length && !initialQuote.soldOut ? "" : "disabled"}>${initialQuote.soldOut ? "Sold out" : gateways.length ? `${esc(gatewayCta[gateways[0].id] ?? "Pay")} · ${fmtMoney(initialQuote.total, displayCurrency)}` : "Pay now"}</button>
      <div class="trust-stack" id="secure-note">
        <span class="row">${ICON_LOCK}Payments are processed securely by the gateway — we never see your card details.</span>
        <span class="row">${ICON_BOLT}Instant delivery by email after payment.</span>
        <span class="row">See our <a href="/policies/privacy">Privacy Policy</a> and <a href="/policies/refund">Refund Policy</a>.</span>
      </div>
    </form>
    </div>
    <aside class="summary-card" aria-label="Order summary">
      <h2 style="margin:0 0 16px;font-size:20px">Order summary</h2>
      <div class="summary-row"><span>${esc(variantHeadline(p, variant))}</span><strong>${fmtMoney(geoResolved.priceMinor, displayCurrency)}</strong></div>
      ${bump ? `<div class="summary-row"><span class="muted">${esc(bump.title)} (optional add-on)</span><span class="muted">${fmtMoney(bumpPrice, displayCurrency)}</span></div>` : ""}
      <div id="totals" data-totals aria-live="polite" style="margin-top:8px">${totalsHtml(initialQuote)}</div>
      <p class="muted" style="margin:12px 0 0">Coupon discounts and any tax are included in the total above before you pay.</p>
      ${trustBadgesHtml(gateways)}
      <p class="muted" style="text-align:center;margin:0">${ICON_BOLT}Delivered instantly by email after payment.</p>
    </aside>
    </div>
    <div class="checkout-sticky-pay" aria-label="Total and pay">
      <div><div class="muted" style="font-size:12px">Total due</div><div class="total" data-total-due>${fmtMoney(initialQuote.total, displayCurrency)}</div></div>
      <button class="btn" type="submit" form="checkout-form" data-sticky-pay ${gateways.length && !initialQuote.soldOut ? "" : "disabled"}>${initialQuote.soldOut ? "Sold out" : `Pay ${fmtMoney(initialQuote.total, displayCurrency)}`}</button>
    </div>
  </main>
  <script src="https://checkout.razorpay.com/v1/checkout.js" defer></script>
  ${gateways.some((g) => g.id === "cashfree") ? '<script src="https://sdk.cashfree.com/js/v3/cashfree.js" defer></script>' : ""}
  ${countdown && (countdownHtml(countdown, "checkout") || countdownHtml(countdown, "announcement")) ? COUNTDOWN_SCRIPT : ""}
  <script>
    var slug = ${JSON.stringify(p.slug)};
    var quoteFingerprint = ${JSON.stringify(initialQuote.quoteFingerprint)};
    var productId = ${JSON.stringify(p.id)};
    // One idempotency key per checkout page load: double-clicks and
    // network retries return the same order instead of duplicating it.
    var idempotencyKey = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());
    __shelfstackTrack('checkout_start', {product_id: productId, variant: ${JSON.stringify(variant)}});
    if (window.__shelfstackEvent) __shelfstackEvent('begin_checkout', {value:${geoResolved.priceMinor / 100},currency:${JSON.stringify(displayCurrency)},items:[{item_id:productId,item_name:${JSON.stringify(p.title)},price:${geoResolved.priceMinor / 100},quantity:1}]});
    function gaClientId(){
      if (!window.__shelfstackConsent || __shelfstackConsent() !== 'accepted') return '';
      var m = document.cookie.match(/(?:^|; )_ga=GA\d+\.\d+\.([0-9.]+)/);
      return m ? m[1] : '';
    }
    ${bump ? `__shelfstackTrack('bump_shown', {product_id: productId});` : ""}
    function attr(){ return window.__shelfstackCheckoutAttr ? __shelfstackCheckoutAttr() : (window.__shelfstackAttr || {}); }
    var countryParam = new URLSearchParams(location.search).get('country');
    var countryQs = countryParam ? '?country=' + encodeURIComponent(countryParam) : '';
    function showErr(msg){ var e=document.getElementById('err'); e.textContent=msg; e.style.display='block'; e.focus(); }
    async function quote(){
      var bumpEl = document.getElementById('bump');
      var gwEl = document.querySelector('input[name=gateway]:checked');
      var res = await fetch('/api/checkout/quote' + countryQs, {method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({slug: slug, bump: !!(bumpEl && bumpEl.checked), coupon: document.getElementById('coupon').value.trim(), gateway: gwEl ? gwEl.value : '', email: document.getElementById('email').value.trim()})});
      var q = await res.json();
      var fmt = function(m){ return new Intl.NumberFormat('en-US',{style:'currency',currency:q.currency}).format(m/100); };
      var totalsHtml =
        '<div class="summary-row"><span>Subtotal</span><strong>' + fmt(q.subtotal) + '</strong></div>' +
        (q.discounts || []).map(function(d){ var name = String(d.name || 'Discount').replace(/[<>&"]/g, ''); return '<div class="summary-row"><span>' + name + (d.code ? ' (' + String(d.code).replace(/[<>&"]/g,'') + ')' : '') + '</span><strong>-' + fmt(d.amountMinor) + '</strong></div>'; }).join('') +
        (q.tax ? '<div class="summary-row"><span>' + q.taxLabel + ' (' + q.taxRatePercent + '%' + (q.pricesIncludeTax ? ', included' : '') + ')</span><strong>' + fmt(q.tax) + '</strong></div>' : '') +
        (q.couponError ? '<p class="field-error" role="alert">' + q.couponError + '</p>' : '') +
        '<div class="summary-row total"><span>Total due</span><span data-total-due>' + fmt(q.total) + '</span></div>';
      if (q.quoteFingerprint) quoteFingerprint = q.quoteFingerprint;
      document.querySelectorAll('[data-totals]').forEach(function(el){ el.innerHTML = totalsHtml; });
      document.querySelectorAll('[data-total-due]').forEach(function(el){ el.textContent = fmt(q.total); });
      var gw = document.querySelector('input[name=gateway]:checked');
      var cta = gw && gw.dataset.cta ? gw.dataset.cta : 'Pay';
      var payBtn = document.getElementById('pay');
      if (payBtn && !payBtn.disabled) { payBtn.textContent = cta + ' · ' + fmt(q.total); payBtn.dataset.label = payBtn.textContent; }
      var stickyBtn = document.querySelector('[data-sticky-pay]');
      if (stickyBtn && !stickyBtn.disabled) stickyBtn.textContent = 'Pay ' + fmt(q.total);
      return q;
    }
    document.body.classList.add('has-checkout-bar');
    // Email: blur validation + common-domain typo suggestion.
    var emailEl = document.getElementById('email');
    var emailErr = document.getElementById('email-error');
    var typoMap = {'gmial.com':'gmail.com','gamil.com':'gmail.com','gmail.co':'gmail.com','gmail.con':'gmail.com','yahooo.com':'yahoo.com','yaho.com':'yahoo.com','hotmial.com':'hotmail.com','outlok.com':'outlook.com','icloud.co':'icloud.com'};
    function validateEmail(show){
      var v = emailEl.value.trim();
      var msg = '';
      if (v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) msg = 'That email address does not look complete — check for a missing @ or domain.';
      else if (v) {
        var domain = v.split('@')[1].toLowerCase();
        if (typoMap[domain]) msg = 'Did you mean ' + v.split('@')[0] + '@' + typoMap[domain] + '? Delivery goes to this address.';
      }
      if (show || msg) {
        emailErr.textContent = msg;
        emailErr.hidden = !msg;
        emailEl.setAttribute('aria-invalid', msg && msg.indexOf('Did you mean') !== 0 ? 'true' : 'false');
      }
      return !msg || msg.indexOf('Did you mean') === 0;
    }
    emailEl.addEventListener('blur', function(){ validateEmail(true);
      // First-order / per-email rules depend on the email: re-quote so a
      // code entered before the email revalidates instead of staying
      // stuck on the generic invalid message.
      if (document.getElementById('coupon').value.trim()) quote(); });
    emailEl.addEventListener('input', function(){ if (!emailErr.hidden) validateEmail(true); });
    function syncPhoneWrap(){
      var wrap = document.getElementById('phone-wrap');
      if (!wrap) return;
      var gw = document.querySelector('input[name=gateway]:checked');
      wrap.hidden = !(gw && gw.value === 'cashfree');
    }
    document.querySelectorAll('input[name=gateway]').forEach(function(r){
      r.addEventListener('change', function(){ syncPhoneWrap(); quote(); });
    });
    syncPhoneWrap();
    document.getElementById('applyCoupon').addEventListener('click', quote);
    var bumpEl2 = document.getElementById('bump');
    if (bumpEl2) bumpEl2.addEventListener('change', function(){
      if (bumpEl2.checked) __shelfstackTrack('bump_taken', {product_id: productId});
      quote();
    });
    document.getElementById('checkout-form').addEventListener('submit', async function(ev){ ev.preventDefault();
      var email = document.getElementById('email').value.trim();
      if (!/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(email)) { showErr('Enter a valid email address.'); document.getElementById('email').focus(); return; }
      var gw = document.querySelector('input[name=gateway]:checked');
      if (!gw) { showErr('Choose a payment method.'); return; }
      var phoneEl = document.getElementById('phone');
      var phone = phoneEl ? phoneEl.value.trim() : '';
      if (gw.value === 'cashfree' && phone.replace(/\D/g,'').length < 10) {
        showErr('Cashfree needs your 10-digit Indian mobile number.'); if (phoneEl) phoneEl.focus(); return;
      }
      if (!document.getElementById('terms').checked) { showErr('Please agree to the Terms of Service to continue.'); document.getElementById('terms').focus(); return; }
      var btn = document.getElementById('pay'); btn.disabled = true; btn.setAttribute('aria-busy','true'); btn.textContent = 'Processing…';
      if (window.__shelfstackIdentify) __shelfstackIdentify(email);
      if (window.__shelfstackEvent) __shelfstackEvent('add_payment_info', {value:${geoResolved.priceMinor / 100},currency:${JSON.stringify(displayCurrency)},payment_type:gw.value,items:[{item_id:productId,item_name:${JSON.stringify(p.title)},price:${geoResolved.priceMinor / 100},quantity:1}]});
      try {
        var tsEl = document.querySelector('[name="cf-turnstile-response"]');
        var res = await fetch('/api/checkout/create' + countryQs, {method:'POST', headers:{'content-type':'application/json','idempotency-key':idempotencyKey},
          body: JSON.stringify({slug: slug, email: email, bump: !!(bumpEl2 && bumpEl2.checked),
            coupon: document.getElementById('coupon').value.trim(), gateway: gw.value, phone: phone, attribution: attr(),
            quoteFingerprint: quoteFingerprint,
            recovery: ${JSON.stringify(recovery)},
            idempotencyKey: idempotencyKey, turnstileToken: tsEl ? tsEl.value : '',
            termsAccepted: true, gaClientId: gaClientId(), consent: window.__shelfstackConsent ? __shelfstackConsent() : null})});
        var data = await res.json();
        if (res.status === 409 && data.review) {
          // Price changed since the quote: show the new total and
          // let the buyer confirm, never silently charge it.
          if (data.quote) { var q2 = data.quote; quoteFingerprint = q2.quoteFingerprint || quoteFingerprint;
            var fmt2 = function(m){ return new Intl.NumberFormat('en-US',{style:'currency',currency:q2.currency}).format(m/100); };
            document.querySelectorAll('[data-total-due]').forEach(function(el){ el.textContent = fmt2(q2.total); }); }
          btn.disabled = false; btn.removeAttribute('aria-busy'); btn.textContent = btn.dataset.label || 'Pay now';
          showErr(data.error || 'The total changed. Please review the updated total and try again.');
          quote();
          return;
        }
        if (!res.ok) throw new Error(data.error || 'Checkout failed.');
        if (data.redirectUrl) { location.href = data.redirectUrl; return; }
        if (data.cashfree) {
          var cf = Cashfree({ mode: data.cashfree.mode });
          var cfResult = await cf.checkout({ paymentSessionId: data.cashfree.paymentSessionId, redirectTarget: '_self' });
          if (cfResult && cfResult.error) throw new Error(cfResult.error.message || 'Cashfree checkout could not start.');
          return;
        }
        if (data.razorpay) {
          var rzp = new Razorpay({
            key: data.razorpay.keyId, amount: data.razorpay.amount, currency: data.razorpay.currency,
            order_id: data.razorpay.gatewayOrderId, name: ${JSON.stringify(name)},
            prefill: { email: email },
            handler: async function(resp){
              var v = await fetch('/api/checkout/razorpay/verify', {method:'POST', headers:{'content-type':'application/json'},
                body: JSON.stringify({orderId: data.orderId, razorpay_order_id: resp.razorpay_order_id,
                  razorpay_payment_id: resp.razorpay_payment_id, razorpay_signature: resp.razorpay_signature})});
              var vd = await v.json();
              if (v.ok && vd.redirectUrl) location.href = vd.redirectUrl;
              else showErr(vd.error || 'Payment verification failed. Contact support with your order number.');
            },
            modal: { ondismiss: function(){ btn.disabled=false; btn.removeAttribute('aria-busy'); btn.textContent=btn.dataset.label || 'Pay now'; } }
          });
          rzp.open();
          return;
        }
        throw new Error('Unexpected checkout response.');
      } catch (e) {
        showErr(e.message || 'Checkout failed.');
        btn.disabled = false; btn.removeAttribute('aria-busy'); btn.textContent = btn.dataset.label || 'Pay now';
      }
    });
  </script>`;
  return c.html(storePage({
    minimalChrome: true,
    sensitive: true,
    title: `Checkout · ${p.title}`,
    storeName: name,
    pixelId,
    consentEnabled,
    theme,
    ...chromeProps(ch),
    preconnect: ch.preconnect,
    announcementCountdownHtml: countdown && !countdownHtml(countdown, "checkout")
      ? countdownHtml(countdown, "announcement")
      : "",
    extraHead: '<meta name="robots" content="noindex,nofollow">',
    body,
  }));
});

store.post("/api/checkout/quote", async (c) => {
  if (await tooMany(c, "checkoutQuote")) {
    return c.json({ error: "Too many requests. Please slow down." }, 429);
  }
  const body = (await c.req.json().catch(() => ({}))) as {
    slug?: string;
    bump?: boolean;
    coupon?: string;
    gateway?: string;
    email?: string;
  };
  const p = await c.env.DB.prepare(
    "SELECT * FROM products WHERE slug = ? AND status = 'active'",
  )
    .bind(body.slug ?? "")
    .first<ProductRow>();
  if (!p) return c.json({ error: "Product not found." }, 404);
  if (isLeadMagnet(p)) {
    return c.json({ error: "This is a free lead magnet. Sign up on its download page instead of checking out." }, 400);
  }
  const assignment = assignVariant(p, c.req.header("cookie"), false, false);
  const countdown = await getCountdownForProduct(c.env, p.id);
  const { geo, settings: geoSettings } = await geoContextFor(c.env, c.req.raw);
  const q = await computeQuote(
    c.env,
    p,
    Boolean(body.bump),
    (body.coupon ?? "").trim(),
    effectivePriceMinor({
      basePriceMinor: p.price_minor,
      variantPriceMinor: variantPriceMinor(p, assignment.variant),
      variant: assignment.variant,
      countdown,
      productId: p.id,
    }),
    geo,
    geoSettings,
    {
      gateway: (body.gateway ?? "").trim().toLowerCase().slice(0, 20),
      email: (body.email ?? "").trim().toLowerCase().slice(0, 254),
    },
  );
  // Failed code attempts throttle separately (generic error, then
  // 429): guessing codes gets slow fast, normal quotes unaffected.
  if (q.couponError && (await tooMany(c, "couponAttempt"))) {
    return c.json({ error: "Too many code attempts. Please wait a few minutes and try again." }, 429);
  }
  return c.json({ ...q, variant: assignment.variant });
});

store.post("/api/checkout/create", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    slug?: string;
    email?: string;
    bump?: boolean;
    coupon?: string;
    gateway?: string;
    phone?: string;
    termsAccepted?: boolean;
    gaClientId?: string;
    consent?: string | boolean | null;
    idempotencyKey?: string;
    turnstileToken?: string;
    attribution?: Partial<Attribution> & { session_id?: string };
    recovery?: { sessionId?: string; exp?: string; sig?: string } | null;
    quoteFingerprint?: string;
  };
  if (await tooMany(c, "checkoutCreate")) {
    return c.json({ error: "Too many checkout attempts. Please wait a few minutes and try again." }, 429);
  }
  const email = (body.email ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return c.json({ error: "Enter a valid email address." }, 400);
  }
  const p = await c.env.DB.prepare(
    "SELECT * FROM products WHERE slug = ? AND status = 'active'",
  )
    .bind(body.slug ?? "")
    .first<ProductRow>();
  if (!p) return c.json({ error: "Product not found." }, 404);
  if (isLeadMagnet(p)) {
    return c.json({ error: "This is a free lead magnet. Sign up on its download page instead of checking out." }, 400);
  }
  const gateway = body.gateway ?? "";
  // Cashfree cannot create an order without a 10-digit Indian
  // mobile number; validate before any pending order exists.
  const customerPhone = gateway === "cashfree" ? normaliseIndianPhone(body.phone ?? "") : "";
  if (gateway === "cashfree" && !customerPhone) {
    return c.json(
      { error: "Cashfree needs a valid 10-digit Indian mobile number to start payment." },
      400,
    );
  }
  if (body.termsAccepted !== true) {
    return c.json(
      { error: "Please agree to the Terms of Service to continue." },
      400,
    );
  }
  const bump = body.bump ? await bumpProduct(c.env, p) : null;
  const couponCode = (body.coupon ?? "").trim().toUpperCase();
  const assignment = assignVariant(p, c.req.header("cookie"), false, false);
  const variant = assignment.variant;
  const countdown = await getCountdownForProduct(c.env, p.id);
  const effectivePrice = effectivePriceMinor({
    basePriceMinor: p.price_minor,
    variantPriceMinor: variantPriceMinor(p, variant),
    variant,
    countdown,
    productId: p.id,
  });
  const { geo, settings: geoSettings } = await geoContextFor(c.env, c.req.raw);
  const q = await computeQuote(c.env, p, Boolean(body.bump), couponCode, effectivePrice, geo, geoSettings, { gateway, email });
  // Gateway currency constraints on the RESOLVED currency: Razorpay
  // and PhonePe settle INR only, whatever the product base currency.
  const gateways = await availableGateways(c.env, q.currency);
  if (!gateways.some((g) => g.id === gateway)) {
    const inrOnly = gateway === "razorpay" || gateway === "phonepe" || gateway === "cashfree";
    return c.json(
      {
        error: inrOnly && q.currency !== "INR"
          ? `That payment method settles INR only and cannot charge ${q.currency}. Choose another payment method or switch currency.`
          : "That payment method is not available.",
      },
      400,
    );
  }
  // Recovery attribution only with a valid signed token for a session
  // on this product and the same email.
  let recoveredFromSessionId: string | null = null;
  if (body.recovery?.sessionId) {
    const ok = await verifyRecoveryLink(
      c.env,
      body.recovery.sessionId,
      body.recovery.exp ?? "",
      body.recovery.sig ?? "",
    );
    if (ok) {
      const session = await c.env.DB.prepare(
        "SELECT id, email, product_id FROM checkout_sessions WHERE id = ?",
      )
        .bind(body.recovery.sessionId)
        .first<{ id: string; email: string; product_id: string }>();
      if (session && session.product_id === p.id && session.email === email) {
        recoveredFromSessionId = session.id;
      }
    }
  }
  if (couponCode && q.couponError) {
    if (await tooMany(c, "couponAttempt")) {
      return c.json({ error: "Too many code attempts. Please wait a few minutes and try again." }, 429);
    }
    return c.json({ error: q.couponError }, 400);
  }
  if (q.soldOut) {
    return c.json({ error: "This product is sold out.", soldOut: true }, 409);
  }
  if (body.bump && q.bumpSoldOut) {
    return c.json({ error: "The add-on is sold out. Uncheck it to continue.", soldOut: true }, 409);
  }

  const turnstile = await verifyTurnstile(
    c.env, body.turnstileToken ?? "", c.req.raw.headers,
  );
  if (!turnstile.ok) return c.json({ error: turnstile.detail }, 400);

  // Idempotency: a client-supplied key (header or body) makes retries
  // and double-clicks return the original order/response. Reusing a
  // key for a different checkout is a 409.
  const rawKey = (c.req.header("idempotency-key") ?? body.idempotencyKey ?? "").trim();
  const idempotencyKey = rawKey.length >= 8 && rawKey.length <= 128 ? rawKey : "";
  const keyHash = idempotencyKey ? await sha256Hex(`checkout:${idempotencyKey}`) : "";
  const fingerprint = await sha256Hex(
    JSON.stringify([p.slug, email, Boolean(body.bump), couponCode, gateway, q.total, variant, q.currency, q.country, q.pricingRuleId]),
  );
  const sessionId = crypto.randomUUID();
  const orderId = crypto.randomUUID();
  if (keyHash) {
    const existing = await c.env.DB.prepare(
      "SELECT fingerprint, order_id, response_json FROM checkout_idempotency WHERE key_hash = ?",
    ).bind(keyHash).first<{ fingerprint: string; order_id: string; response_json: string }>();
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        return c.json(
          { error: "This idempotency key was already used for a different checkout." },
          409,
        );
      }
      if (existing.response_json) {
        return c.json(JSON.parse(existing.response_json));
      }
      return c.json(
        { error: "This checkout is already being processed. Please wait a moment.", orderId: existing.order_id },
        409,
      );
    }
    try {
      await c.env.DB.prepare(
        "INSERT INTO checkout_idempotency (key_hash, fingerprint, order_id) VALUES (?, ?, ?)",
      ).bind(keyHash, fingerprint, orderId).run();
    } catch {
      return c.json({ error: "This checkout is already being processed. Please wait a moment." }, 409);
    }
  }
  const respond = async (payload: Record<string, unknown>) => {
    if (keyHash) {
      await c.env.DB.prepare(
        "UPDATE checkout_idempotency SET response_json = ? WHERE key_hash = ?",
      ).bind(JSON.stringify(payload), keyHash).run().catch(() => undefined);
    }
    return c.json(payload);
  };

  // Signed quote check: when the buyer submits the fingerprint
  // from their last quote, a price/rule/total change since then is
  // a review response with the new quote, never a silent requote
  // at a different total. Clients that send no fingerprint (older
  // integrations) keep the previous behaviour.
  if (body.quoteFingerprint) {
    const verdict = await verifyQuote(c.env, body.quoteFingerprint, {
      lines: [
        { productId: p.id, priceMinor: q.mainPrice, quantity: 1, isBump: false },
        ...(bump && q.bumpAvailable
          ? [{ productId: bump.id, priceMinor: q.bumpPrice, quantity: 1, isBump: true }]
          : []),
      ],
      gateway,
      code: couponCode,
      currency: q.currency,
      country: q.country,
      subtotalMinor: q.subtotal,
      discountMinor: q.discount,
      taxMinor: q.tax,
      totalMinor: q.total,
      applied: q.discounts.map((d) => ({
        promotionId: d.promotionId, amountMinor: d.amountMinor,
      })),
    });
    if (verdict !== "ok") {
      if (keyHash) {
        await c.env.DB.prepare("DELETE FROM checkout_idempotency WHERE key_hash = ?")
          .bind(keyHash).run().catch(() => undefined);
      }
      return c.json(
        {
          error: verdict === "expired"
            ? "Your quote expired. Please review the updated total and try again."
            : "The total changed since your quote. Please review the updated total and try again.",
          review: true,
          quote: q,
        },
        409,
      );
    }
  }

  const terms = await getPolicy(c.env, "terms");
  const termsHash = terms ? await policyHash(terms) : "";
  const consentGiven =
    body.consent === "accepted" || body.consent === true
      ? 1
      : body.consent === "declined" || body.consent === false
        ? 0
        : null;
  const attr = consentGiven === 1 ? (body.attribution ?? {}) : {};
  const gaClientId =
    consentGiven === 1 && /^[0-9.]{3,40}$/.test(body.gaClientId ?? "")
      ? (body.gaClientId as string)
      : "";
  const orderNumber = `SS-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;
  const mainItemId = crypto.randomUUID();
  const bumpItemId = crypto.randomUUID();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO checkout_sessions (id, product_id, email, bump_taken, coupon_code, ref, utm_source, utm_medium, utm_campaign, consent_given, terms_accepted, variant, buyer_country, country_group, currency, pricing_rule_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
    ).bind(
      sessionId,
      p.id,
      email,
      bump && q.bumpAvailable ? 1 : 0,
      couponCode || null,
      attr.ref ?? "",
      attr.utm_source ?? "",
      attr.utm_medium ?? "",
      attr.utm_campaign ?? "",
      consentGiven,
      variant,
      q.country,
      q.countryGroup,
      q.currency,
      q.pricingRuleId,
    ),
    c.env.DB.prepare(
      `INSERT INTO orders (id, order_number, email, status, currency, subtotal_minor, discount_minor,
         total_minor, tax_minor, tax_rate_percent, tax_label, prices_include_tax,
         terms_accepted_at, terms_policy_version, terms_policy_hash, consent_given,
         coupon_code, gateway, checkout_session_id, ref, utm_source, utm_medium, utm_campaign,
         variant, recovered_from_session_id, ga_client_id,
         buyer_country, country_group, pricing_rule_id, pricing_source,
         customer_phone)
       VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      orderId,
      orderNumber,
      email,
      q.currency,
      q.subtotal,
      q.discount,
      q.total,
      q.tax,
      q.taxRatePercent,
      q.taxLabel,
      q.pricesIncludeTax ? 1 : 0,
      terms?.version ?? null,
      termsHash,
      consentGiven,
      couponCode || null,
      gateway,
      sessionId,
      attr.ref ?? "",
      attr.utm_source ?? "",
      attr.utm_medium ?? "",
      attr.utm_campaign ?? "",
      variant,
      recoveredFromSessionId,
      gaClientId,
      q.country,
      q.countryGroup,
      q.pricingRuleId,
      q.pricingSource,
      customerPhone,
    ),
    c.env.DB.prepare(
      `INSERT INTO order_items (id, order_id, product_id, title_snapshot, price_minor, is_bump,
         sku_snapshot, gtin_snapshot, discount_minor)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    ).bind(mainItemId, orderId, p.id, p.title, q.mainPrice, p.sku ?? "", p.gtin ?? "", q.lineDiscounts[0] ?? 0),
  ]);
  if (bump && q.bumpAvailable) {
    await c.env.DB.prepare(
      `INSERT INTO order_items (id, order_id, product_id, title_snapshot, price_minor, is_bump,
         sku_snapshot, gtin_snapshot, discount_minor)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    )
      .bind(
        bumpItemId,
        orderId,
        bump.id,
        bump.title,
        q.bumpPrice,
        bump.sku ?? "",
        bump.gtin ?? "",
        q.lineDiscounts[1] ?? 0,
      )
      .run();
  }

  // Reserve limited promotions and tracked stock atomically,
  // before any gateway session exists. Failure fails the pending
  // order, releases whatever was claimed, frees the idempotency
  // key, and answers sold-out / generic code error with no payment
  // created. Bumps reserve independently as their own line.
  const failReservation = async (error: string, status: 409) => {
    await releaseOrderPromotions(c.env, orderId).catch(() => undefined);
    await releaseStock(c.env, orderId).catch(() => undefined);
    await c.env.DB.prepare(
      "UPDATE orders SET status = 'failed', updated_at = datetime('now') WHERE id = ? AND status = 'pending'",
    ).bind(orderId).run().catch(() => undefined);
    if (keyHash) {
      await c.env.DB.prepare("DELETE FROM checkout_idempotency WHERE key_hash = ?")
        .bind(keyHash).run().catch(() => undefined);
    }
    return c.json({ error, soldOut: error.includes("sold out") }, status);
  };
  const promoReserve = await reservePromotions(
    c.env, orderId, email, q.currency,
    q.discounts.map((d) => ({
      promotionId: d.promotionId, name: d.name, code: d.code,
      triggerType: d.triggerType, stackingPolicy: d.stackingPolicy,
      stage: d.stage as "automatic" | "code" | "gateway",
      amountMinor: d.amountMinor, lineAllocations: [],
      explanation: d.explanation,
    })),
  );
  if (!promoReserve.ok) {
    return failReservation(
      couponCode ? GENERIC_CODE_ERROR : "This offer is no longer available. Please review your order and try again.",
      409,
    );
  }
  const stockReserve = await reserveStock(c.env, orderId, [
    { orderItemId: mainItemId, productId: p.id, quantity: 1 },
    ...(bump && q.bumpAvailable
      ? [{ orderItemId: bumpItemId, productId: bump.id, quantity: 1 }]
      : []),
  ]);
  if (!stockReserve.ok) {
    return failReservation("This product just sold out.", 409);
  }
  await snapshotOrderDiscounts(c.env, orderId, q.currency, q.discounts.map((d) => ({
    promotionId: d.promotionId, name: d.name, code: d.code,
    triggerType: d.triggerType, stackingPolicy: d.stackingPolicy,
    stage: d.stage as "automatic" | "code" | "gateway",
    amountMinor: d.amountMinor, lineAllocations: q.lineDiscounts,
    explanation: d.explanation,
  })));

  const origin = new URL(c.req.url).origin;
  const order = (await getOrder(c.env, orderId))!;
  // Outbound webhook (Increment I): pending order exists (with items).
  await emitOrderEvent(c.env, "order.created", orderId).catch(() => undefined);

  if (q.total === 0) {
    const { order: paid } = await completeOrder(c.env, orderId, "coupon", "free", origin);
    return respond({
      orderId,
      checkoutSessionId: sessionId,
      redirectUrl: await postPaymentUrl(c.env, origin, paid ?? order),
    });
  }
  try {
    if (gateway === "test") {
      return respond({ orderId, checkoutSessionId: sessionId, redirectUrl: `/test-checkout?order=${orderId}` });
    }
    if (gateway === "stripe") {
      const session = await stripeCreateCheckoutSession(c.env, order, origin, p.title);
      await c.env.DB.prepare("UPDATE orders SET gateway_order_id = ? WHERE id = ?")
        .bind(session.sessionId, orderId)
        .run();
      return respond({ orderId, checkoutSessionId: sessionId, redirectUrl: session.url });
    }
    if (gateway === "phonepe") {
      const payment = await phonepeCreatePayment(c.env, order, origin);
      await c.env.DB.prepare("UPDATE orders SET gateway_order_id = ? WHERE id = ?")
        .bind(payment.gatewayOrderId, orderId)
        .run();
      return respond({ orderId, checkoutSessionId: sessionId, redirectUrl: payment.redirectUrl });
    }
    if (gateway === "cashfree") {
      const payment = await cashfreeCreateOrder(c.env, order, origin);
      await c.env.DB.prepare("UPDATE orders SET gateway_order_id = ? WHERE id = ?")
        .bind(payment.gatewayOrderId, orderId)
        .run();
      return respond({
        orderId,
        checkoutSessionId: sessionId,
        cashfree: {
          paymentSessionId: payment.paymentSessionId,
          mode: payment.mode,
        },
      });
    }
    if (gateway === "paypal") {
      const { gatewayOrderId, approveUrl } = await paypalCreateOrder(c.env, order, origin);
      await c.env.DB.prepare("UPDATE orders SET gateway_order_id = ? WHERE id = ?")
        .bind(gatewayOrderId, orderId)
        .run();
      return respond({ orderId, checkoutSessionId: sessionId, redirectUrl: approveUrl });
    }
    if (gateway === "razorpay") {
      const { gatewayOrderId, keyId } = await razorpayCreateOrder(c.env, order);
      await c.env.DB.prepare("UPDATE orders SET gateway_order_id = ? WHERE id = ?")
        .bind(gatewayOrderId, orderId)
        .run();
      return respond({
        orderId,
        checkoutSessionId: sessionId,
        razorpay: {
          keyId,
          gatewayOrderId,
          amount: order.total_minor,
          currency: order.currency,
        },
      });
    }
  } catch (err) {
    // Gateway failed before payment: fail the pending order, release
    // promotion/stock reservations and free the idempotency key so
    // the buyer can retry cleanly.
    await releaseOrderPromotions(c.env, orderId).catch(() => undefined);
    await releaseStock(c.env, orderId).catch(() => undefined);
    await c.env.DB.prepare(
      "UPDATE orders SET status = 'failed', updated_at = datetime('now') WHERE id = ? AND status = 'pending'",
    ).bind(orderId).run().catch(() => undefined);
    if (keyHash) {
      await c.env.DB.prepare("DELETE FROM checkout_idempotency WHERE key_hash = ?")
        .bind(keyHash).run().catch(() => undefined);
    }
    return c.json({ error: String(err).replace(/^Error:\s*/, "").slice(0, 300) }, 502);
  }
  return c.json({ error: "Unknown gateway." }, 400);
});

store.get("/test-checkout", async (c) => {
  const s = await getSettings(c.env, ["test_mode"]);
  if (s.test_mode !== "1") return c.html(simplePage("Not available", "<h1>Test gateway is off</h1>"), 404);
  const order = await getOrder(c.env, c.req.query("order") ?? "");
  if (!order) return c.html(simplePage("Not found", "<h1>Order not found</h1>"), 404);
  return c.html(
    simplePage(
      "TEST payment",
      `<span class="badge bad">TEST GATEWAY — NO REAL MONEY</span>
       <h1>Simulate payment</h1>
       <p>Order ${esc(order.order_number)} · ${fmtMoney(order.total_minor, order.currency)} · ${esc(order.email)}</p>
       <form method="post" action="/api/checkout/test-complete">
         <input type="hidden" name="orderId" value="${esc(order.id)}">
         <button class="btn" style="width:100%" type="submit">Simulate successful payment</button>
       </form>`,
    ),
  );
});

store.post("/api/checkout/test-complete", async (c) => {
  const s = await getSettings(c.env, ["test_mode"]);
  if (s.test_mode !== "1") return c.json({ error: "Test mode is off." }, 403);
  const form = await c.req.formData().catch(() => null);
  const orderId = String(form?.get("orderId") ?? "");
  const origin = new URL(c.req.url).origin;
  // The TEST gateway completes only test-mode, pending, TEST-gateway
  // orders — never a real-gateway order that happens to be pending.
  const existing = await getOrder(c.env, orderId);
  if (!existing) return c.json({ error: "Order not found." }, 404);
  if (existing.gateway !== "test") {
    return c.json({ error: "Test gateway cannot complete this order." }, 403);
  }
  if (existing.status !== "pending" && existing.status !== "paid") {
    return c.json({ error: "Order is not pending." }, 409);
  }
  const { order, mismatch } = await completeOrder(c.env, orderId, "test", `test_${crypto.randomUUID()}`, origin);
  if (!order) return c.json({ error: "Order not found." }, 404);
  if (mismatch) return c.json({ error: "Test gateway cannot complete this order." }, 403);
  return c.redirect(await postPaymentUrl(c.env, origin, order));
});

store.get("/checkout/paypal/return", async (c) => {
  const orderId = c.req.query("order") ?? "";
  const paypalOrderId = c.req.query("token") ?? "";
  const order = await getOrder(c.env, orderId);
  if (!order || !paypalOrderId) {
    return c.html(simplePage("Payment issue", "<h1>We could not find that payment.</h1><p>Contact support with your order number.</p>"), 400);
  }
  const origin = new URL(c.req.url).origin;
  try {
    const capture = await paypalCaptureOrder(c.env, paypalOrderId);
    if (capture.status === "COMPLETED") {
      const { order: paid, mismatch } = await completeOrder(
        c.env,
        orderId,
        "paypal",
        capture.captureId,
        origin,
        { paypalVaultId: capture.vaultId },
        {
          amountMinor: capture.amountMinor,
          currency: capture.currency,
          gatewayOrderId: paypalOrderId,
          orderReference: capture.customId,
        },
      );
      if (mismatch) {
        return c.html(simplePage("Payment issue", `<h1>Payment does not match this order.</h1><p>Contact support with order ${esc(order.order_number)}. No download was issued.</p>`), 400);
      }
      return c.redirect(await postPaymentUrl(c.env, origin, paid ?? order));
    }
    return c.html(
      simplePage("Payment pending", `<h1>Payment status: ${esc(capture.status)}</h1><p>If money left your account, your download email will arrive once PayPal confirms. Order ${esc(order.order_number)}.</p>`),
    );
  } catch (err) {
    return c.html(
      simplePage("Payment issue", `<h1>PayPal capture failed</h1><p>${esc(String(err).slice(0, 300))}</p><p>Order ${esc(order.order_number)}. No download was issued yet.</p>`),
      502,
    );
  }
});

store.post("/api/checkout/razorpay/verify", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    orderId?: string;
    razorpay_order_id?: string;
    razorpay_payment_id?: string;
    razorpay_signature?: string;
  };
  const order = await getOrder(c.env, body.orderId ?? "");
  if (!order) return c.json({ error: "Order not found." }, 404);
  const ok = await razorpayVerifyPaymentSignature(
    c.env,
    body.razorpay_order_id ?? "",
    body.razorpay_payment_id ?? "",
    body.razorpay_signature ?? "",
  );
  if (!ok) return c.json({ error: "Payment signature verification failed." }, 400);
  const origin = new URL(c.req.url).origin;
  // Signature proves the payment belongs to that Razorpay order; the
  // amount binding comes from a server-side payment fetch. Fail
  // closed: the signed webhook can still complete the order.
  let payment;
  try {
    payment = await razorpayFetchPayment(c.env, body.razorpay_payment_id ?? "");
  } catch {
    return c.json(
      { error: "Payment confirmation is still pending. Your download email will arrive once Razorpay confirms — please do not pay again." },
      502,
    );
  }
  if (payment.status !== "captured" && payment.status !== "authorized") {
    return c.json({ error: `Payment status: ${payment.status || "unknown"}.` }, 400);
  }
  const { order: paid, mismatch } = await completeOrder(
    c.env, order.id, "razorpay", body.razorpay_payment_id ?? "", origin, {},
    {
      amountMinor: payment.amountMinor,
      currency: payment.currency,
      gatewayOrderId: payment.gatewayOrderId || (body.razorpay_order_id ?? ""),
      orderReference: payment.orderReference || order.id,
    },
  );
  if (mismatch) {
    return c.json({ error: "Payment does not match this order. Contact support with your order number." }, 400);
  }
  return c.json({ ok: true, redirectUrl: await postPaymentUrl(c.env, origin, paid ?? order) });
});

store.get("/checkout/stripe/return", async (c) => {
  const orderId = c.req.query("order") ?? "";
  const sessionId = c.req.query("session_id") ?? "";
  const order = await getOrder(c.env, orderId);
  if (!order || !sessionId) {
    return c.html(simplePage("Payment issue", "<h1>We could not find that payment.</h1><p>Contact support with your order number.</p>"), 400);
  }
  const origin = new URL(c.req.url).origin;
  try {
    const info = await stripeRetrieveSession(c.env, sessionId);
    if (info.orderId && info.orderId !== orderId) {
      return c.html(simplePage("Payment issue", "<h1>Payment does not match this order.</h1><p>Contact support with your order number.</p>"), 400);
    }
    if (info.paymentStatus === "paid") {
      const { order: paid, mismatch } = await completeOrder(
        c.env,
        orderId,
        "stripe",
        info.paymentIntentId,
        origin,
        {
          stripeCustomerId: info.customerId,
          stripePaymentMethodId: info.paymentMethodId,
        },
        {
          amountMinor: info.amountMinor,
          currency: info.currency,
          gatewayOrderId: info.id,
          orderReference: info.orderId,
        },
      );
      if (mismatch) {
        return c.html(simplePage("Payment issue", `<h1>Payment does not match this order.</h1><p>Contact support with order ${esc(order.order_number)}. No download was issued.</p>`), 400);
      }
      return c.redirect(await postPaymentUrl(c.env, origin, paid ?? order));
    }
    return c.html(
      simplePage("Payment pending", `<h1>Payment status: ${esc(info.paymentStatus || info.status)}</h1><p>If money left your account, your download email will arrive once Stripe confirms. Order ${esc(order.order_number)}.</p>`),
    );
  } catch (err) {
    return c.html(
      simplePage("Payment issue", `<h1>Stripe confirmation failed</h1><p>${esc(String(err).replace(/^Error:\s*/, "").slice(0, 300))}</p><p>Order ${esc(order.order_number)}. No download was issued yet.</p>`),
      502,
    );
  }
});

store.get("/checkout/phonepe/return", async (c) => {
  const orderId = c.req.query("order") ?? "";
  const order = await getOrder(c.env, orderId);
  if (!order) {
    return c.html(simplePage("Payment issue", "<h1>We could not find that payment.</h1><p>Contact support with your order number.</p>"), 400);
  }
  const origin = new URL(c.req.url).origin;
  try {
    // The redirect alone never proves payment: always ask PhonePe.
    const status = await phonepeCheckStatus(c.env, order.order_number);
    if (status.state === "COMPLETED") {
      const { order: paid, mismatch } = await completeOrder(
        c.env, orderId, "phonepe", status.transactionId, origin, {},
        {
          amountMinor: status.amountMinor,
          currency: "INR",
          orderReference: order.order_number,
        },
      );
      if (mismatch) {
        return c.html(simplePage("Payment issue", `<h1>Payment amount does not match this order.</h1><p>Contact support with order ${esc(order.order_number)}.</p>`), 400);
      }
      return c.redirect(await postPaymentUrl(c.env, origin, paid ?? order));
    }
    if (status.state === "FAILED") {
      return c.html(
        simplePage("Payment failed", `<h1>Payment failed</h1><p>No money was taken for order ${esc(order.order_number)}. You can go back and try again.</p>`),
      );
    }
    return c.html(
      simplePage("Payment pending", `<h1>Payment is still confirming</h1><p>PhonePe has not confirmed order ${esc(order.order_number)} yet. Your download email will arrive as soon as it does — please do not pay again.</p>`),
    );
  } catch (err) {
    return c.html(
      simplePage("Payment issue", `<h1>PhonePe confirmation failed</h1><p>${esc(String(err).replace(/^Error:\s*/, "").slice(0, 300))}</p><p>Order ${esc(order.order_number)}. If money left your account, contact support.</p>`),
      502,
    );
  }
});

store.get("/checkout/cashfree/return", async (c) => {
  const orderId = c.req.query("order") ?? "";
  const order = await getOrder(c.env, orderId);
  if (!order) {
    return c.html(simplePage("Payment issue", "<h1>We could not find that payment.</h1><p>Contact support with your order number.</p>"), 400);
  }
  const origin = new URL(c.req.url).origin;
  try {
    // The redirect alone never proves payment: always ask Cashfree.
    const status = await cashfreeFetchOrder(c.env, order.order_number);
    if (status.orderStatus === "PAID") {
      const { order: paid, mismatch } = await completeOrder(
        c.env, orderId, "cashfree", status.paymentId, origin, {},
        {
          amountMinor: status.amountMinor,
          currency: status.currency,
          gatewayOrderId: order.order_number,
          orderReference: status.orderReference,
        },
      );
      if (mismatch) {
        return c.html(simplePage("Payment issue", `<h1>Payment amount does not match this order.</h1><p>Contact support with order ${esc(order.order_number)}. No download was issued.</p>`), 400);
      }
      return c.redirect(await postPaymentUrl(c.env, origin, paid ?? order));
    }
    if (status.orderStatus === "EXPIRED" || status.orderStatus === "TERMINATED") {
      return c.html(
        simplePage("Payment not completed", `<h1>Payment was not completed</h1><p>No money was taken for order ${esc(order.order_number)}. You can go back and try again.</p>`),
      );
    }
    return c.html(
      simplePage("Payment pending", `<h1>Payment is still confirming</h1><p>Cashfree has not confirmed order ${esc(order.order_number)} yet. Your download email will arrive as soon as it does — please do not pay again.</p>`),
    );
  } catch (err) {
    return c.html(
      simplePage("Payment issue", `<h1>Cashfree confirmation failed</h1><p>${esc(String(err).replace(/^Error:\\s*/, "").slice(0, 300))}</p><p>Order ${esc(order.order_number)}. If money left your account, contact support.</p>`),
      502,
    );
  }
});

store.get("/checkout-cancelled", async (c) => {
  return c.html(
    await brandedError(c.env, "Checkout cancelled", "Checkout cancelled", "No payment was taken. You can go back and try again whenever you are ready."),
  );
});

store.get("/thank-you/:orderId", async (c) => {
  const orderId = c.req.param("orderId");
  const exp = Number(c.req.query("exp") ?? 0);
  const sig = c.req.query("sig") ?? "";
  const expected = await hmacSha256Hex(c.env.MASTER_ENCRYPTION_KEY, `${orderId}.${exp}`);
  if (!timingSafeEqual(expected, sig) || exp < Date.now() || exp > Date.now() + 73 * 3600_000) {
    return c.html(simplePage("Link expired", "<h1>This link has expired</h1><p>Use the download links in your email, or contact support.</p>"), 403);
  }
  const order = await getOrder(c.env, orderId);
  if (!order || order.status !== "paid") {
    return c.html(simplePage("Order pending", "<h1>Payment is still confirming</h1><p>Your download email will arrive as soon as payment confirms.</p>"));
  }
  const origin = new URL(c.req.url).origin;
  // Fresh grants for the thank-you page; email already carries its own set.
  await ensureLicenseAssignments(c.env, order).catch(() => undefined);
  const links = await createGrantsAndEmail(c.env, order, origin, `thankyou:${exp}`);
  const licenseKeys = await listOrderLicenseKeys(c.env, order.id).catch(() => []);
  const watermarkJobs = await listOrderWatermarks(c.env, order.id).catch(() => []);
  const watermarkNote = watermarkJobs.some((j) => j.status === "ready")
    ? `<p class="muted">Your PDF download is personalised with your email and order number.</p>`
    : watermarkJobs.some((j) => j.status === "pending" || j.status === "processing")
      ? `<p class="muted">Your personalised PDF copy (stamped with your email and order number) is being prepared. You can download right away; the same link will serve the stamped copy once it is ready.</p>`
      : "";
  const licenseHtml = licenseKeys.length
    ? `<section aria-labelledby="license-heading" style="text-align:left;margin-top:24px;border-top:1px solid #e7e5e4;padding-top:20px">
        <h2 id="license-heading" style="font-size:18px;margin:0 0 6px">Your license key${licenseKeys.length === 1 ? "" : "s"}</h2>
        <p class="muted" style="margin:0 0 12px">Copy each key exactly as shown and enter it in the product to activate.</p>
        ${licenseKeys.map((k) => k.key
          ? `<div style="margin:12px 0"><span class="muted">${esc(k.productTitle)}</span><br><span class="license-key-box"><code id="license-key-${esc(k.last4 || "key")}" data-license-key>${esc(k.key)}</code><button type="button" class="btn secondary" data-copy-key="#license-key-${esc(k.last4 || "key")}" aria-label="Copy license key">${icon("copy", 16)} Copy</button></span>${k.expiresAt ? `<span class="muted">Expires ${esc(k.expiresAt.slice(0, 10))}</span>` : ""}</div>`
          : `<p style="margin:8px 0"><span class="muted">${esc(k.productTitle)}: license ${esc(k.status)}${k.status === "pending" ? " — we will email your key shortly" : ""}.</span></p>`).join("")}
        <p class="muted">Keep your key safe — it is also in your delivery email.</p>
      </section>`
    : "";
  // Thank-you cross-sell (final funnel step), shown once until the
  // buyer accepts or declines it.
  let crossSellHtml = "";
  try {
    const session = await ensureFunnelSession(c.env, order);
    if (session) {
      await syncSessionFromChildren(c.env, session);
      const fresh = await getFunnelSessionForOrder(c.env, order.id);
      const root = await rootProductForOrder(c.env, order.id);
      const offers = root
        ? await resolveOffers(c.env, root, order.currency, {
            country: order.buyer_country ?? "",
            group: (order.country_group || "UNKNOWN") as never,
          })
        : {};
      const offer = offers.cross_sell;
      if (fresh && offer && nextStep(fresh, offers) === "thank_you") {
        const status = stepStatus(fresh, "cross_sell");
        if (status === "" || status === "shown") {
          if (status === "") {
            await setStepStatus(c.env, fresh.id, "cross_sell", "shown");
            await recordFunnelEvent(c.env, order, "cross_sell", "shown", offer);
          }
          const link = await funnelUrl(c.env, origin, fresh);
          const linkParams = new URL(link).searchParams;
          crossSellHtml = `<div class="card" style="margin-top:22px;text-align:left">
            <span class="badge">One more thing</span>
            <h2 style="margin:12px 0 6px">${esc(offer.headline || offer.product.title)}</h2>
            <p class="muted">${esc(richTextPlain(offer.product.description, 220))}</p>
            <p><strong style="font-size:22px">${fmtMoney(offer.priceMinor, order.currency)}</strong></p>
            <form method="post" action="/funnel/${fresh.id}/accept?exp=${linkParams.get("exp")}&sig=${linkParams.get("sig")}">
              <input type="hidden" name="step" value="cross_sell">
              <button class="btn" style="width:100%" type="submit">Yes, add ${esc(offer.product.title)} — ${fmtMoney(offer.priceMinor, order.currency)}</button>
            </form>
            <form method="post" action="/funnel/${fresh.id}/decline?exp=${linkParams.get("exp")}&sig=${linkParams.get("sig")}" style="margin-top:10px">
              <input type="hidden" name="step" value="cross_sell">
              <button class="btn secondary" style="width:100%" type="submit">No thanks</button>
            </form>
          </div>`;
        }
      }
    }
  } catch {
    crossSellHtml = "";
  }
  const ch = await chrome(c.env);
  const { name, pixelId, consentEnabled, compliance, theme } = ch;
  const orderItems = await c.env.DB.prepare(
    "SELECT product_id, title_snapshot, price_minor, quantity FROM order_items WHERE order_id = ?",
  )
    .bind(order.id)
    .all<{ product_id: string | null; title_snapshot: string; price_minor: number; quantity: number }>()
    .catch(() => ({ results: [] as Array<{ product_id: string | null; title_snapshot: string; price_minor: number; quantity: number }> }));
  const purchaseItems = orderItems.results.map((i) => ({
    item_id: i.product_id ?? i.title_snapshot,
    item_name: i.title_snapshot,
    price: i.price_minor / 100,
    quantity: i.quantity,
  }));
  const invoice =
    compliance.businessName || compliance.businessTaxId || compliance.businessAddress
      ? `<div style="text-align:left;margin-top:20px;border-top:1px solid #e7e5e4;padding-top:16px">
          <h2 style="font-size:17px;margin:0 0 8px">Invoice details</h2>
          ${compliance.businessName ? `<div><strong>${esc(compliance.businessName)}</strong></div>` : ""}
          ${compliance.businessAddress ? `<div class="muted">${esc(compliance.businessAddress).replaceAll("\n", "<br>")}</div>` : ""}
          ${compliance.businessTaxId ? `<div class="muted">Tax ID: ${esc(compliance.businessTaxId)}</div>` : ""}
          <div style="margin-top:10px;line-height:1.8">
            Subtotal: ${fmtMoney(order.subtotal_minor, order.currency)}<br>
            ${order.discount_minor ? `Discount: -${fmtMoney(order.discount_minor, order.currency)}<br>` : ""}
            ${order.tax_minor ? `${esc(order.tax_label || compliance.taxLabel)} (${order.tax_rate_percent}%${order.prices_include_tax ? ", included" : ""}): ${fmtMoney(order.tax_minor, order.currency)}<br>` : ""}
            <strong>Total paid: ${fmtMoney(order.total_minor, order.currency)}</strong>
          </div>
        </div>`
      : "";
  return c.html(
    storePage({
      sensitive: true,
      title: "Thank you",
      storeName: name,
      pixelId,
      consentEnabled,
      theme,
      ...chromeProps(ch),
      metaEmailHash: ch.integrationsCfg?.metaAdvancedMatching
        ? await sha256Hex(order.email.trim().toLowerCase())
        : undefined,
      preconnect: ch.preconnect,
      extraHead: '<meta name="robots" content="noindex,nofollow">',
      body: `<main class="wrap" id="main" tabindex="-1" style="max-width:720px;padding-top:32px;padding-bottom:56px">
        ${stepsHtml(3)}
        <div class="card" style="text-align:center">
          <div aria-hidden="true" style="color:#065f46"><svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" focusable="false"><circle cx="12" cy="12" r="10" stroke-opacity=".4"/><path d="m7.5 12.5 3 3 6-6.5"/></svg></div>
          <h1 style="margin:14px 0 8px">Thank you! Your order is complete.</h1>
          <p class="muted" style="line-height:1.65;margin:0">Order ${esc(order.order_number)}${invoice ? "" : ` · Total paid: <strong>${fmtMoney(order.total_minor, order.currency)}</strong>`}<br>Receipt and download links sent to ${esc(order.email)}</p>
          <section aria-labelledby="download-heading" style="margin-top:26px">
            <h2 id="download-heading" style="font-size:20px;margin:0 0 14px">Download your files</h2>
            ${links.length ? links.map((l) => `<p style="margin:10px 0"><a class="btn" style="width:100%;font-size:17px;padding:16px" href="${esc(l.url)}">${icon("download", 19)} Download ${esc(l.filename)}</a></p>`).join("") : "<p>Your files will arrive by email shortly.</p>"}
            <p class="muted">Links are valid for 72 hours, up to 5 downloads each. Save your files somewhere safe.</p>
            ${watermarkNote}
          </section>
          <div class="thankyou-trio" aria-label="Your order actions">
            <div class="trio-card"><div class="trio-icon">${icon("download", 20)}</div>
              <h3>Download</h3><p>Save your files now — links last 72 hours, up to 5 downloads each.</p>
              ${links.length ? `<a class="btn secondary" href="${esc(links[0].url)}">Download files</a>` : `<span class="muted">Arriving by email</span>`}</div>
            <div class="trio-card"><div class="trio-icon">${icon("key", 20)}</div>
              <h3>${licenseKeys.length ? "Copy your key" : "Receipt"}</h3>
              <p>${licenseKeys.length ? "Your license key is below and in your delivery email." : `Order ${esc(order.order_number)} — receipt sent to ${esc(order.email)}.`}</p>
              ${licenseKeys.length ? `<a class="btn secondary" href="#license-heading">Go to key</a>` : `<a class="btn secondary" href="/">Back to store</a>`}</div>
            <div class="trio-card"><div class="trio-icon">${icon("mail", 20)}</div>
              <h3>Resend email</h3><p>Lost the delivery email? Send fresh download links to ${esc(order.email)}.</p>
              <form method="post" action="/thank-you/${esc(order.id)}/resend?exp=${exp}&sig=${esc(sig)}" style="margin:0"><button class="btn secondary" type="submit">Resend delivery email</button></form></div>
          </div>
          ${c.req.query("resent") ? `<p class="flash success" role="status" style="margin-top:18px;text-align:left">Delivery email resent to ${esc(order.email)} with fresh download links.</p>` : ""}
          ${licenseHtml}
          <section aria-labelledby="next-steps-heading" style="text-align:left;margin-top:24px;border-top:1px solid #e7e5e4;padding-top:20px">
            <h2 id="next-steps-heading" style="font-size:18px;margin:0 0 10px">What to do next</h2>
            <ol style="line-height:1.8;margin:0;padding-left:22px">
              <li>Download and save your files using the buttons above.</li>
              <li>Check your email for the receipt and backup download links.</li>
              ${licenseKeys.length ? "<li>Activate the product with your license key above.</li>" : ""}
              <li>Need help? Reply to your receipt email with order ${esc(order.order_number)}.</li>
            </ol>
          </section>
          ${invoice}
        </div>
        ${crossSellHtml}
      </main>
<script>
document.querySelectorAll('[data-copy-key]').forEach(function(btn){
  btn.addEventListener('click', function(){
    var el = document.querySelector(btn.getAttribute('data-copy-key'));
    if (!el) return;
    function done(){ var t = btn.textContent; btn.textContent = 'Copied'; setTimeout(function(){ btn.textContent = t; }, 1600); }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(el.textContent.trim()).then(done, function(){});
  });
});
</script>
<script>window.__shelfstackEvent && __shelfstackEvent('purchase',{value:${order.total_minor / 100},currency:${JSON.stringify(order.currency)},transaction_id:${JSON.stringify(order.order_number)},event_id:${JSON.stringify(order.id)},items:${JSON.stringify(purchaseItems)}});</script>`
    }),
  );
});

// Buyer resend: same signed link that guards the thank-you page,
// rate-limited, fresh grants + delivery email to the order address.
store.post("/thank-you/:orderId/resend", async (c) => {
  const orderId = c.req.param("orderId");
  const exp = Number(c.req.query("exp") ?? 0);
  const sig = c.req.query("sig") ?? "";
  const expected = await hmacSha256Hex(c.env.MASTER_ENCRYPTION_KEY, `${orderId}.${exp}`);
  if (!timingSafeEqual(expected, sig) || exp < Date.now() || exp > Date.now() + 73 * 3600_000) {
    return c.html(simplePage("Link expired", "<h1>This link has expired</h1><p>Use the download links in your email, or contact support.</p>"), 403);
  }
  if (await tooMany(c, "download")) {
    return c.html(simplePage("Too many requests", "<h1>Too many resend attempts</h1><p>Please wait a few minutes and try again.</p>"), 429);
  }
  const order = await getOrder(c.env, orderId);
  if (!order || order.status !== "paid") {
    return c.html(simplePage("Order pending", "<h1>Payment is still confirming</h1><p>Your download email will arrive as soon as payment confirms.</p>"));
  }
  await createGrantsAndEmail(c.env, order, new URL(c.req.url).origin, `buyer-resend:${Date.now()}`);
  return c.redirect(`/thank-you/${orderId}?exp=${exp}&sig=${encodeURIComponent(sig)}&resent=1`);
});

store.get("/download/:token", async (c) => {
  if (await tooMany(c, "download")) {
    return c.html(simplePage("Too many requests", "<h1>Too many download attempts</h1><p>Please wait and try your link again.</p>"), 429);
  }
  const tokenHash = await sha256Hex(c.req.param("token"));
  const grant = await c.env.DB.prepare(
    `SELECT g.id, g.max_downloads, g.download_count, g.expires_at, g.revoked_at,
            g.order_id, g.order_item_id, g.product_file_id,
            f.r2_key, f.filename, f.content_type, f.product_id AS file_product_id,
            o.status AS order_status, o.email AS buyer_email, o.order_number,
            fp.pdf_watermark_enabled AS file_watermark_enabled,
            ip.pdf_watermark_enabled AS item_watermark_enabled
     FROM download_grants g
     JOIN product_files f ON f.id = g.product_file_id
     JOIN orders o ON o.id = g.order_id
     LEFT JOIN products fp ON fp.id = f.product_id
     LEFT JOIN order_items oi ON oi.id = g.order_item_id
     LEFT JOIN products ip ON ip.id = oi.product_id
     WHERE g.token_hash = ?`,
  )
    .bind(tokenHash)
    .first<{
      id: string;
      max_downloads: number;
      download_count: number;
      expires_at: string;
      revoked_at: string | null;
      order_id: string;
      order_item_id: string | null;
      product_file_id: string;
      r2_key: string;
      filename: string;
      content_type: string;
      file_product_id: string;
      order_status: string;
      buyer_email: string;
      order_number: string;
      file_watermark_enabled: number | null;
      item_watermark_enabled: number | null;
    }>();
  if (!grant) return c.html(await brandedError(c.env, "Invalid link", "Download link not found", "Use the download links in your email, or contact support with your order number."), 404);
  if (grant.revoked_at) {
    return c.html(simplePage("Refunded", "<h1>This order was refunded</h1><p>Download links stop working after a full refund. Contact support if this is a mistake.</p>"), 403);
  }
  if (grant.order_status !== "paid") {
    return c.html(simplePage("Not available", "<h1>This order is not paid</h1>"), 403);
  }
  if (grant.expires_at < new Date().toISOString().slice(0, 19).replace("T", " ")) {
    return c.html(simplePage("Link expired", "<h1>Download link expired</h1><p>Contact support and we will resend it.</p>"), 410);
  }
  if (grant.download_count >= grant.max_downloads) {
    return c.html(simplePage("Limit reached", "<h1>Download limit reached</h1><p>Contact support and we will resend your link.</p>"), 410);
  }
  // PDF watermarking: serve the buyer-stamped copy when one exists
  // (including while a regeneration is in flight), otherwise the
  // untouched original. A missing/pending/unsupported stamp never
  // blocks the buyer; a not-yet-queued stamp (toggle enabled after
  // purchase, legacy grant) is queued lazily here.
  let serveKey = grant.r2_key;
  let serveContentType = grant.content_type;
  if (isPdfFile(grant.filename, grant.content_type) && grant.order_item_id) {
    const job = await getWatermarkJob(c.env, grant.order_item_id, grant.product_file_id)
      .catch(() => null);
    if (job?.stamped_r2_key) {
      serveKey = job.stamped_r2_key;
      serveContentType = "application/pdf";
    } else if (
      !job &&
      (grant.file_watermark_enabled === 1 || grant.item_watermark_enabled === 1)
    ) {
      await ensureWatermarkJobs(
        c.env,
        { id: grant.order_id, email: grant.buyer_email, order_number: grant.order_number },
        [{
          orderItemId: grant.order_item_id,
          productId: grant.file_product_id,
          productFileId: grant.product_file_id,
          filename: grant.filename,
          contentType: grant.content_type,
          watermarkEnabled: true,
        }],
      ).catch(() => undefined);
    }
  }
  let obj = await c.env.FILES.get(serveKey);
  if (!obj && serveKey !== grant.r2_key) {
    // Stamped copy vanished from R2: fall back to the original.
    obj = await c.env.FILES.get(grant.r2_key);
    serveContentType = grant.content_type;
  }
  if (!obj) return c.html(simplePage("File missing", "<h1>File not found</h1><p>Contact support.</p>"), 404);
  // Atomic redemption: concurrent requests cannot exceed the cap.
  const claim = await c.env.DB.prepare(
    `UPDATE download_grants SET download_count = download_count + 1
     WHERE id = ? AND download_count < max_downloads
       AND revoked_at IS NULL AND expires_at >= datetime('now')`,
  )
    .bind(grant.id)
    .run();
  if ((claim.meta.changes ?? 0) === 0) {
    return c.html(simplePage("Limit reached", "<h1>Download limit reached</h1><p>Contact support and we will resend your link.</p>"), 410);
  }
  return new Response(obj.body, {
    headers: {
      "Content-Type": serveContentType,
      "Content-Disposition": `attachment; filename="${grant.filename.replaceAll('"', "")}"`,
      "Cache-Control": "private, no-store",
    },
  });
});


// ---------- currency switcher ----------

// Manual currency choice: sets (or clears, with currency=auto) the
// switcher cookie and returns to the page. The cookie only picks the
// charge currency; pricing/discount eligibility still resolves from
// the detected country server-side (lib/geo.ts), and a currency the
// store cannot price in simply falls back to the base price.
store.get("/currency", async (c) => {
  const currency = (c.req.query("currency") ?? "").trim().toUpperCase();
  const nextRaw = c.req.query("next") ?? "/";
  const next =
    nextRaw.startsWith("/") && !nextRaw.startsWith("//") ? nextRaw : "/";
  const secure = c.req.url.startsWith("https://");
  if (currency === "AUTO" || currency === "") {
    c.header("Set-Cookie", clearCurrencyCookie(secure));
  } else if (validCurrency(currency)) {
    c.header("Set-Cookie", currencyCookie(currency, secure));
  } else {
    return c.json({ error: "Invalid currency." }, 400);
  }
  return c.redirect(next);
});

// ---------- license key API ----------
//
// Public, account-free API for desktop/app activation. Keys are
// high-entropy + checksummed; responses never include buyer email or
// order details. CORS is open (no cookies involved) so apps and web
// clients can call it directly. Rate limited per IP.

const LICENSE_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
};

for (const action of ["validate", "activate", "deactivate"]) {
  store.options(`/api/licenses/${action}`, (c) =>
    c.body(null, 204, LICENSE_CORS),
  );
}

async function licenseApiBody(c: {
  req: { json: () => Promise<unknown> };
}): Promise<{ key: string; deviceFingerprint: string; deviceLabel: string }> {
  const body = (await c.req.json().catch(() => ({}))) as {
    key?: string;
    deviceFingerprint?: string;
    deviceLabel?: string;
  };
  return {
    key: String(body.key ?? "").trim().slice(0, 200),
    deviceFingerprint: String(body.deviceFingerprint ?? "").trim().slice(0, 500),
    deviceLabel: String(body.deviceLabel ?? "").trim().slice(0, 120),
  };
}

function licenseJson(
  c: { json: (data: unknown, status?: number) => Response; header: (k: string, v: string) => void },
  data: Record<string, unknown>,
  status = 200,
): Response {
  for (const [k, v] of Object.entries(LICENSE_CORS)) c.header(k, v);
  return c.json(data, status as never);
}

store.post("/api/licenses/validate", async (c) => {
  if (await tooMany(c, "licenseApi")) {
    return licenseJson(c, { valid: false, reason: "rate_limited" }, 429);
  }
  const { key, deviceFingerprint } = await licenseApiBody(c);
  if (!key) return licenseJson(c, { valid: false, reason: "invalid" }, 400);
  const found = await lookupLicenseKey(c.env, key);
  const state = licenseState(found);
  if (!found || state !== "active") {
    return licenseJson(c, {
      valid: false,
      reason: state,
      ...(found
        ? { product: found.product_slug, expiresAt: found.expires_at }
        : {}),
    });
  }
  const seatsUsed = await activeActivationCount(c.env, found.id);
  let deviceActivated: boolean | undefined;
  if (deviceFingerprint) {
    const row = await c.env.DB.prepare(
      `SELECT id FROM license_activations
       WHERE license_key_id = ? AND device_fingerprint_hash = ?
         AND deactivated_at IS NULL`,
    )
      .bind(found.id, await deviceFingerprintHash(deviceFingerprint))
      .first<{ id: string }>();
    deviceActivated = Boolean(row);
  }
  return licenseJson(c, {
    valid: true,
    status: "active",
    product: found.product_slug,
    productTitle: found.product_title,
    expiresAt: found.expires_at,
    seats: found.license_seats,
    seatsUsed,
    ...(deviceActivated !== undefined ? { deviceActivated } : {}),
  });
});

store.post("/api/licenses/activate", async (c) => {
  if (await tooMany(c, "licenseApi")) {
    return licenseJson(c, { activated: false, reason: "rate_limited" }, 429);
  }
  const { key, deviceFingerprint, deviceLabel } = await licenseApiBody(c);
  if (!key || !deviceFingerprint) {
    return licenseJson(
      c,
      { activated: false, reason: "key and deviceFingerprint are required" },
      400,
    );
  }
  const found = await lookupLicenseKey(c.env, key);
  const state = licenseState(found);
  if (!found || state !== "active") {
    return licenseJson(c, { activated: false, reason: state }, 403);
  }
  const fingerprintHash = await deviceFingerprintHash(deviceFingerprint);
  const existing = await c.env.DB.prepare(
    `SELECT id FROM license_activations
     WHERE license_key_id = ? AND device_fingerprint_hash = ?
       AND deactivated_at IS NULL`,
  )
    .bind(found.id, fingerprintHash)
    .first<{ id: string }>();
  if (existing) {
    await c.env.DB.prepare(
      `UPDATE license_activations SET last_seen_at = datetime('now'),
         device_label = CASE WHEN ? != '' THEN ? ELSE device_label END
       WHERE id = ?`,
    )
      .bind(deviceLabel, deviceLabel, existing.id)
      .run();
    return licenseJson(c, {
      activated: true,
      alreadyActive: true,
      product: found.product_slug,
      expiresAt: found.expires_at,
      seats: found.license_seats,
      seatsUsed: await activeActivationCount(c.env, found.id),
    });
  }
  const seatsUsed = await activeActivationCount(c.env, found.id);
  if (found.license_seats > 0 && seatsUsed >= found.license_seats) {
    return licenseJson(
      c,
      {
        activated: false,
        reason: "seat_limit",
        seats: found.license_seats,
        seatsUsed,
      },
      409,
    );
  }
  const activationId = crypto.randomUUID();
  try {
    await c.env.DB.prepare(
      `INSERT INTO license_activations
         (id, license_key_id, device_fingerprint_hash, device_label)
       VALUES (?, ?, ?, ?)`,
    )
      .bind(activationId, found.id, fingerprintHash, deviceLabel)
      .run();
  } catch {
    // Concurrent activation of the same device won the unique index.
    return licenseJson(c, {
      activated: true,
      alreadyActive: true,
      product: found.product_slug,
      expiresAt: found.expires_at,
      seats: found.license_seats,
      seatsUsed: await activeActivationCount(c.env, found.id),
    });
  }
  // Outbound webhook (Increment I): new device activations only
  // (already-active devices returned earlier). The key itself and the
  // device fingerprint never leave the store.
  await emitWebhookEvent(c.env, "license.activated", activationId, {
    license: {
      id: found.id,
      product_id: found.product_id,
      product_slug: found.product_slug,
      product_title: found.product_title,
      seats: found.license_seats,
      seats_used: seatsUsed + 1,
      expires_at: found.expires_at,
      key_last4: found.key_last4,
    },
    activation: { id: activationId, device_label: deviceLabel },
  }).catch(() => undefined);
  return licenseJson(c, {
    activated: true,
    product: found.product_slug,
    expiresAt: found.expires_at,
    seats: found.license_seats,
    seatsUsed: seatsUsed + 1,
  });
});

store.post("/api/licenses/deactivate", async (c) => {
  if (await tooMany(c, "licenseApi")) {
    return licenseJson(c, { deactivated: false, reason: "rate_limited" }, 429);
  }
  const { key, deviceFingerprint } = await licenseApiBody(c);
  if (!key || !deviceFingerprint) {
    return licenseJson(
      c,
      { deactivated: false, reason: "key and deviceFingerprint are required" },
      400,
    );
  }
  const found = await lookupLicenseKey(c.env, key);
  if (!found) return licenseJson(c, { deactivated: false, reason: "invalid" }, 403);
  const result = await c.env.DB.prepare(
    `UPDATE license_activations SET deactivated_at = datetime('now')
     WHERE license_key_id = ? AND device_fingerprint_hash = ?
       AND deactivated_at IS NULL`,
  )
    .bind(found.id, await deviceFingerprintHash(deviceFingerprint))
    .run();
  return licenseJson(c, {
    deactivated: true,
    wasActive: (result.meta.changes ?? 0) > 0,
    seats: found.license_seats,
    seatsUsed: await activeActivationCount(c.env, found.id),
  });
});

// ---------- analytics ingestion ----------

const ALLOWED_EVENTS = new Set([
  "page_view",
  "view_product",
  "checkout_start",
  "bump_shown",
  "bump_taken",
  "lead_magnet_view",
]);

store.post("/api/events", async (c) => {
  if (await tooMany(c, "events")) {
    return c.json({ error: "Too many requests." }, 429);
  }
  const body = (await c.req.json().catch(() => ({}))) as {
    consent?: boolean | string;
    events?: Array<Record<string, unknown>>;
  };
  const compliance = await getComplianceSettings(c.env);
  const events = Array.isArray(body.events) ? body.events.slice(0, 20) : [];
  // Server-side consent gate as well as the client one: with the banner
  // enabled, beacons without explicit consent are dropped, not recorded.
  if (
    compliance.consentBannerEnabled &&
    body.consent !== true &&
    body.consent !== "accepted"
  ) {
    return c.json({ ok: true, recorded: 0, dropped: events.length });
  }
  let recorded = 0;
  const device = deviceFromUserAgent(c.req.header("user-agent") ?? "");
  for (const e of events) {
    const type = String(e.event_type ?? "");
    if (!ALLOWED_EVENTS.has(type)) continue;
    recorded++;
    await recordEvent(c.env, {
      event_type: type,
      device,
      path: String(e.path ?? "").slice(0, 300),
      session_id: String(e.session_id ?? "").slice(0, 64),
      product_id: e.product_id ? String(e.product_id) : null,
      value_minor: typeof e.value_minor === "number" ? e.value_minor : null,
      currency: String(e.currency ?? ""),
      variant: String(e.variant ?? ""),
      attribution: {
        ref: String(e.ref ?? "").slice(0, 120),
        utm_source: String(e.utm_source ?? "").slice(0, 120),
        utm_medium: String(e.utm_medium ?? "").slice(0, 120),
        utm_campaign: String(e.utm_campaign ?? "").slice(0, 120),
      },
    });
  }
  return c.json({ ok: true, recorded, dropped: events.length - recorded });
});


// ---------- lead magnets (Increment G) ----------
//
// Hosted landing page /free/:slug (theme-aware, template variants),
// CORS-open subscribe/resend endpoints for the embeddable form,
// scanner-safe double opt-in confirmation (GET shows a button, POST
// confirms), signed free-file downloads, and click-tracking
// redirects for sequence emails.

const LEAD_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
};

function leadJson(
  c: { json: (data: unknown, status?: number) => Response; header: (k: string, v: string) => void },
  data: Record<string, unknown>,
  status = 200,
): Response {
  for (const [k, v] of Object.entries(LEAD_CORS)) c.header(k, v);
  return c.json(data, status as never);
}

store.get("/free/:slug", async (c) => {
  const magnet = await getMagnetBySlug(c.env, c.req.param("slug"));
  if (!magnet) {
    return c.html(await brandedError(c.env, "Not found", "This free download is not available", "That download may have ended. Browse the store for current products."), 404);
  }
  const ch = await chrome(c.env);
  const { name, pixelId, consentEnabled, turnstile, theme } = ch;
  const origin = siteOrigin(c.env, c.req.url, ch.siteUrl);
  const subscribed = c.req.query("subscribed") === "1";
  const headline = magnet.lead_headline || magnet.title;
  const benefits = magnet.benefits.split("\n").map((b) => b.trim()).filter(Boolean);
  const template = ["classic", "minimal", "bold"].includes(magnet.template)
    ? magnet.template
    : "classic";
  const form = subscribed
    ? `<div class="ok" style="display:block" role="status"><strong>Almost there.</strong> Check your inbox and click the confirmation link to get your free download.</div>`
    : `<form id="lead-form" method="post" action="/api/free/${esc(magnet.slug)}/subscribe">
        <label for="lead-name">Your name (optional)</label>
        <input id="lead-name" name="name" autocomplete="name" maxlength="120">
        <label for="lead-email">Email address</label>
        <input id="lead-email" name="email" type="email" required autocomplete="email" placeholder="you@example.com">
        <input type="text" name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">
        ${turnstileWidgetHtml(turnstile)}
        <button class="btn" style="width:100%;margin-top:20px;font-size:17px;padding:15px" type="submit">${esc(magnet.lead_button_text || "Send me the free download")}</button>
        <p class="muted" style="text-align:center">Free. We email a confirmation link first (double opt-in), then your download. Unsubscribe anytime.</p>
        <div class="err" id="lead-err" role="alert"></div>
        <div class="ok" id="lead-ok" role="status"></div>
      </form>
      <script>
      (function(){
        var form = document.getElementById('lead-form');
        form.addEventListener('submit', function(e){
          e.preventDefault();
          var err = document.getElementById('lead-err');
          var ok = document.getElementById('lead-ok');
          err.style.display = 'none'; ok.style.display = 'none';
          var consent = window.__shelfstackConsent ? __shelfstackConsent() : null;
          var attr = window.__shelfstackAttr || {};
          var q = new URLSearchParams(location.search);
          var tracked = consent === 'accepted';
          var data = {
            email: document.getElementById('lead-email').value,
            name: document.getElementById('lead-name').value,
            website: form.website.value,
            source: 'landing',
            consent: consent,
            ref: tracked ? (q.get('ref') || attr.ref || '') : '',
            utm_source: tracked ? (q.get('utm_source') || attr.utm_source || '') : '',
            utm_medium: tracked ? (q.get('utm_medium') || attr.utm_medium || '') : '',
            utm_campaign: tracked ? (q.get('utm_campaign') || attr.utm_campaign || '') : ''
          };
          var ts = form.querySelector('[name="cf-turnstile-response"]');
          if (ts) data.turnstileToken = ts.value;
          fetch(form.action, {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(data)})
            .then(function(r){ return r.json().then(function(d){ return {status:r.status, d:d}; }); })
            .then(function(res){
              if (res.d.ok) { ok.textContent = res.d.message; ok.style.display = 'block'; form.reset(); }
              else { err.textContent = res.d.error || 'Something went wrong. Please try again.'; err.style.display = 'block'; }
            })
            .catch(function(){ err.textContent = 'Something went wrong. Please try again.'; err.style.display = 'block'; });
        });
      })();
      </script>`;
  const inner = `
    <span class="badge">Free download</span>
    <h1 style="margin:14px 0 10px${template === "bold" ? ";font-size:42px" : ""}">${esc(headline)}</h1>
    ${magnet.image_key ? `<img src="/media/${esc(magnet.image_key)}" alt="${esc(magnet.image_alt || magnet.title)}" width="1200" height="900" style="width:100%;height:auto;border-radius:14px;margin:10px 0">` : ""}
    <div class="ss-richtext">${renderRichText(magnet.description)}</div>
    ${benefits.length ? `<ul style="line-height:1.9;font-size:16px">${benefits.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : ""}
    ${form}`;
  const body = template === "minimal"
    ? `<main class="wrap" id="main" tabindex="-1" style="max-width:640px;padding-top:40px;padding-bottom:48px"><div class="card">${inner}</div></main>`
    : template === "bold"
      ? `<main class="wrap" id="main" tabindex="-1" style="max-width:760px;padding-top:28px;padding-bottom:48px"><div class="tpl-bold-hero">${inner}</div></main>`
      : `<main class="wrap" id="main" tabindex="-1" style="max-width:680px;padding-top:40px;padding-bottom:48px"><div class="card">${inner}</div></main>`;
  return c.html(
    storePage({
      title: `${headline} · ${name}`,
      storeName: name,
      pixelId,
      consentEnabled,
      theme,
      ...chromeProps(ch),
      preconnect: ch.preconnect,
      extraHead: seoHead({
        title: `${headline} · ${name}`,
        description: richTextPlain(magnet.description, 160) || `Get ${magnet.title} free from ${name}.`,
        canonical: `${origin}/free/${magnet.slug}`,
      }),
      body: `${body}
<script>window.__shelfstackTrack && __shelfstackTrack('lead_magnet_view', {product_id: ${JSON.stringify(magnet.id)}});</script>`,
    }),
  );
});

async function leadRequestBody(c: {
  req: {
    header: (name: string) => string | undefined;
    json: () => Promise<unknown>;
    formData: () => Promise<FormData>;
  };
}): Promise<Record<string, unknown>> {
  const contentType = c.req.header("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  }
  const form = await c.req.formData().catch(() => null);
  const out: Record<string, unknown> = {};
  if (form) for (const [k, v] of form.entries()) out[k] = String(v);
  return out;
}

for (const action of ["subscribe", "resend"]) {
  store.options(`/api/free/:slug/${action}`, (c) => c.body(null, 204, LEAD_CORS));
}

store.post("/api/free/:slug/subscribe", async (c) => {
  if (await tooMany(c, "leadMagnet")) {
    return leadJson(c, { ok: false, error: "Too many signups. Please wait and try again." }, 429);
  }
  const magnet = await getMagnetBySlug(c.env, c.req.param("slug"));
  if (!magnet) return leadJson(c, { ok: false, error: "This free download is not available." }, 404);
  const body = await leadRequestBody(c);
  const wantsHtml = (c.req.header("accept") ?? "").includes("text/html") &&
    !(c.req.header("content-type") ?? "").includes("application/json");
  // Honeypot: real visitors never fill the hidden field. Answer with
  // a fake success and create nothing, so bots learn nothing.
  if (String(body.website ?? body.company_website ?? "").trim()) {
    if (wantsHtml) return c.redirect(`/free/${magnet.slug}?subscribed=1`);
    return leadJson(c, { ok: true, status: "pending", message: "Check your inbox to confirm your email." });
  }
  const email = String(body.email ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    if (wantsHtml) return c.redirect(`/free/${magnet.slug}?error=email`);
    return leadJson(c, { ok: false, error: "Enter a valid email address." }, 400);
  }
  const turnstile = await verifyTurnstile(
    c.env,
    String(body.turnstileToken ?? body["cf-turnstile-response"] ?? ""),
    c.req.raw.headers,
  );
  if (!turnstile.ok) {
    return leadJson(c, { ok: false, error: turnstile.detail }, 400);
  }
  // Cookie-consent respect: an explicit decline strips campaign
  // attribution from the lead record.
  const declined = body.consent === "declined" || body.consent === false || body.consent === "0";
  const origin = new URL(c.req.url).origin;
  const result = await signupLead(c.env, magnet, {
    email,
    name: String(body.name ?? ""),
    source: String(body.source ?? "landing"),
    ref: declined ? "" : String(body.ref ?? ""),
    utm_source: declined ? "" : String(body.utm_source ?? ""),
    utm_medium: declined ? "" : String(body.utm_medium ?? ""),
    utm_campaign: declined ? "" : String(body.utm_campaign ?? ""),
    consent: (body.consent as string | boolean | null) ?? null,
    testExpiresInSeconds:
      typeof body._test_expires_in_seconds === "number"
        ? body._test_expires_in_seconds
        : undefined,
  }, origin);
  if (wantsHtml) return c.redirect(`/free/${magnet.slug}?subscribed=1`);
  return leadJson(c, {
    ok: true,
    status: result.status,
    leadId: result.leadId,
    message:
      result.status === "already_confirmed"
        ? "You are already confirmed — check your inbox for the download link."
        : "Check your inbox and click the confirmation link to get your free download.",
    ...(result.testConfirmUrl ? { testConfirmUrl: result.testConfirmUrl } : {}),
  });
});

store.post("/api/free/:slug/resend", async (c) => {
  if (await tooMany(c, "leadMagnet")) {
    return leadJson(c, { ok: false, error: "Too many requests. Please wait and try again." }, 429);
  }
  const magnet = await getMagnetBySlug(c.env, c.req.param("slug"));
  if (!magnet) return leadJson(c, { ok: false, error: "This free download is not available." }, 404);
  const body = await leadRequestBody(c);
  const email = String(body.email ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return leadJson(c, { ok: false, error: "Enter a valid email address." }, 400);
  }
  const result = await resendConfirm(
    c.env, magnet, email, new URL(c.req.url).origin,
  );
  return leadJson(c, {
    ok: true,
    status: result.status,
    message: "If that email signed up, a fresh confirmation link is on its way.",
    ...(result.testConfirmUrl ? { testConfirmUrl: result.testConfirmUrl } : {}),
  });
});

// Double opt-in confirmation. GET only shows a button (mail scanners
// prefetch links); POST confirms and delivers the free file.
store.get("/free/confirm/:token", async (c) => {
  const token = c.req.param("token");
  return c.html(
    simplePage(
      "Confirm your free download",
      `<h1>Confirm your email</h1>
       <p>Click below to confirm and get your free download. We will also email you the download links.</p>
       <form method="post" action="/free/confirm/${esc(token)}">
         <button class="btn" style="width:100%" type="submit">Confirm and get my free download</button>
       </form>`,
    ),
  );
});

store.post("/free/confirm/:token", async (c) => {
  if (await tooMany(c, "leadMagnet")) {
    return c.html(simplePage("Too many requests", "<h1>Too many attempts</h1><p>Please wait and try your link again.</p>"), 429);
  }
  const origin = new URL(c.req.url).origin;
  const result = await confirmLead(c.env, c.req.param("token"), origin);
  if (!result.ok) {
    const resend = result.reason === "expired" && result.magnetSlug
      ? `<p>This confirmation link has expired. Enter your email for a fresh one:</p>
         <form id="resend-form" method="post" action="/api/free/${esc(result.magnetSlug)}/resend">
           <label for="resend-email">Email address</label>
           <input id="resend-email" name="email" type="email" required>
           <button class="btn" style="width:100%;margin-top:16px" type="submit">Resend confirmation link</button>
           <div class="ok" id="resend-ok" role="status"></div>
         </form>
         <script>
         document.getElementById('resend-form').addEventListener('submit', function(e){
           e.preventDefault();
           fetch(this.action, {method:'POST', headers:{'content-type':'application/json'},
             body: JSON.stringify({email: document.getElementById('resend-email').value})})
             .then(function(r){ return r.json(); })
             .then(function(d){ var ok = document.getElementById('resend-ok'); ok.textContent = d.message || 'Sent.'; ok.style.display = 'block'; });
         });
         </script>`
      : `<p>This confirmation link is invalid or has already been used. Sign up again from the download page to get a fresh link.</p>`;
    return c.html(
      simplePage("Confirmation link problem", `<h1>${result.reason === "expired" ? "Link expired" : "Invalid link"}</h1>${resend}`),
      result.reason === "expired" ? 410 : 400,
    );
  }
  const ch = await chrome(c.env);
  return c.html(
    storePage({
      sensitive: true,
      title: "Your free download",
      storeName: ch.name,
      pixelId: ch.pixelId,
      consentEnabled: ch.consentEnabled,
      theme: ch.theme,
      ...chromeProps(ch),
      preconnect: ch.preconnect,
      extraHead: '<meta name="robots" content="noindex,nofollow">',
      body: `<main class="wrap" id="main" tabindex="-1" style="max-width:640px;padding-top:40px;padding-bottom:48px">
        <div class="card" style="text-align:center">
          <span class="badge">Confirmed</span>
          <h1 style="margin:14px 0 8px">Your free download is ready</h1>
          <p class="muted">${esc(result.magnet.title)} · links also sent to ${esc(result.lead.email)}</p>
          ${result.links.length
            ? result.links.map((l) => `<p><a class="btn" style="width:100%" href="${esc(l.url)}">${icon("download", 18)} Download ${esc(l.filename)}</a></p>`).join("")
            : "<p>Your file is being prepared — it will arrive by email shortly.</p>"}
          <p class="muted">Links are valid for 72 hours, up to 5 downloads each.</p>
        </div>
      </main>`,
    }),
  );
});

store.get("/free/download/:token", async (c) => {
  if (await tooMany(c, "download")) {
    return c.html(simplePage("Too many requests", "<h1>Too many download attempts</h1><p>Please wait and try your link again.</p>"), 429);
  }
  const tokenHash = await sha256Hex(c.req.param("token"));
  const grant = await c.env.DB.prepare(
    `SELECT g.id, g.max_downloads, g.download_count, g.expires_at, g.revoked_at,
            f.r2_key, f.filename, f.content_type
     FROM lead_download_grants g
     JOIN product_files f ON f.id = g.product_file_id
     WHERE g.token_hash = ?`,
  )
    .bind(tokenHash)
    .first<{
      id: string; max_downloads: number; download_count: number;
      expires_at: string; revoked_at: string | null;
      r2_key: string; filename: string; content_type: string;
    }>();
  if (!grant) return c.html(await brandedError(c.env, "Invalid link", "Download link not found", "Use the download links in your email, or contact support with your order number."), 404);
  if (grant.revoked_at) {
    return c.html(simplePage("Not available", "<h1>This download is no longer available</h1>"), 403);
  }
  if (grant.expires_at < new Date().toISOString().slice(0, 19).replace("T", " ")) {
    return c.html(simplePage("Link expired", "<h1>Download link expired</h1><p>Sign up again on the download page for a fresh link.</p>"), 410);
  }
  if (grant.download_count >= grant.max_downloads) {
    return c.html(simplePage("Limit reached", "<h1>Download limit reached</h1><p>Sign up again on the download page for a fresh link.</p>"), 410);
  }
  const obj = await c.env.FILES.get(grant.r2_key);
  if (!obj) return c.html(simplePage("File missing", "<h1>File not found</h1><p>Contact support.</p>"), 404);
  const claim = await c.env.DB.prepare(
    `UPDATE lead_download_grants SET download_count = download_count + 1
     WHERE id = ? AND download_count < max_downloads
       AND revoked_at IS NULL AND expires_at >= datetime('now')`,
  ).bind(grant.id).run();
  if ((claim.meta.changes ?? 0) === 0) {
    return c.html(simplePage("Limit reached", "<h1>Download limit reached</h1><p>Sign up again on the download page for a fresh link.</p>"), 410);
  }
  return new Response(obj.body, {
    headers: {
      "Content-Type": grant.content_type,
      "Content-Disposition": `attachment; filename="${grant.filename.replaceAll('"', "")}"`,
      "Cache-Control": "private, no-store",
    },
  });
});

// Sequence email click tracking: signed redirect, counts the click
// on the send row, analytics event only with the lead's consent.
store.get("/r/lead/:sendId", async (c) => {
  const sendId = c.req.param("sendId");
  const target = c.req.query("u") ?? "";
  const sig = c.req.query("sig") ?? "";
  if (!(await verifyClick(c.env, sendId, target, sig))) {
    return c.html(simplePage("Invalid link", "<h1>This link is invalid</h1>"), 400);
  }
  const send = await c.env.DB.prepare(
    `SELECT s.id, s.product_id, l.consent_given, l.ref, l.utm_source,
            l.utm_medium, l.utm_campaign, l.id AS lead_id
     FROM lead_sequence_sends s JOIN leads l ON l.id = s.lead_id
     WHERE s.id = ?`,
  )
    .bind(sendId)
    .first<{
      id: string; product_id: string; consent_given: number | null;
      ref: string; utm_source: string; utm_medium: string;
      utm_campaign: string; lead_id: string;
    }>();
  if (send) {
    await c.env.DB.prepare(
      `UPDATE lead_sequence_sends SET click_count = click_count + 1,
         first_clicked_at = COALESCE(first_clicked_at, datetime('now')),
         last_clicked_at = datetime('now')
       WHERE id = ?`,
    ).bind(sendId).run();
    const compliance = await getComplianceSettings(c.env);
    if (!compliance.consentBannerEnabled || send.consent_given === 1) {
      await recordEvent(c.env, {
        event_type: "lead_sequence_click",
        product_id: send.product_id,
        attribution: {
          ref: send.ref, utm_source: send.utm_source,
          utm_medium: send.utm_medium, utm_campaign: send.utm_campaign,
        },
        meta: { lead_id: send.lead_id, send_id: sendId },
      }).catch(() => undefined);
    }
  }
  return c.redirect(target, 302);
});

// ---------- policy pages ----------
// Bodies may be legacy plain text (## headings, - lists) or
// sanitised HTML from the WYSIWYG editor; renderRichText handles both.

store.get("/policies/:slug", async (c) => {
  const slug = c.req.param("slug");
  const policy = await getPolicy(c.env, slug);
  if (!policy) {
    return c.html(await brandedError(c.env, "Not found", "Policy not found", "That policy page does not exist. Policy links are in the store footer."), 404);
  }
  return cachedResponse(c, {
    path: `/policies/${slug}`,
    render: async () => {
      const ch = await chrome(c.env);
      const origin = siteOrigin(c.env, c.req.url, ch.siteUrl);
      const announcementCd = await announcementCountdown(c.env, null);
      const html = storePage({
        title: `${policy.title} · ${ch.name}`,
        storeName: ch.name,
        pixelId: ch.pixelId,
        consentEnabled: ch.consentEnabled,
        theme: ch.theme,
        ...chromeProps(ch),
        preconnect: ch.preconnect,
        announcementCountdownHtml: announcementCd,
        extraHead: seoHead({
          title: `${policy.title} · ${ch.name}`,
          description: `${policy.title} for ${ch.name}.`,
          canonical: `${origin}/policies/${slug}`,
        }),
        body: `<main class="wrap" id="main" tabindex="-1" style="max-width:760px;padding-top:36px;padding-bottom:48px">
        <h1>${esc(policy.title)}</h1>
        <p class="muted">Version ${policy.version} · Last updated ${esc(policy.updated_at)} UTC</p>
        <div class="policy-body ss-richtext">${renderRichText(policy.body)}</div>
      </main>
      ${announcementCd ? COUNTDOWN_SCRIPT : ""}`,
      });
      return { body: html };
    },
  });
});

// ---------- custom pages (Milestone E) ----------

store.get("/pages/:slug", async (c) => {
  const slug = c.req.param("slug");
  const page = await c.env.DB.prepare(
    "SELECT * FROM pages WHERE slug = ? AND status = 'published'",
  )
    .bind(slug)
    .first<{
      slug: string; title: string; body: string;
      meta_title: string; meta_description: string; updated_at: string;
    }>()
    .catch(() => null);
  if (!page) {
    return c.html(await brandedError(c.env, "Not found", "Page not found", "That page may have been moved or removed."), 404);
  }
  return cachedResponse(c, {
    path: `/pages/${slug}`,
    render: async () => {
      const ch = await chrome(c.env);
      const origin = siteOrigin(c.env, c.req.url, ch.siteUrl);
      const announcementCd = await announcementCountdown(c.env, null);
      const html = storePage({
        title: `${page.meta_title || page.title} · ${ch.name}`,
        storeName: ch.name,
        pixelId: ch.pixelId,
        consentEnabled: ch.consentEnabled,
        theme: ch.theme,
        ...chromeProps(ch),
        preconnect: ch.preconnect,
        announcementCountdownHtml: announcementCd,
        extraHead: seoHead({
          title: `${page.meta_title || page.title} · ${ch.name}`,
          description: page.meta_description || richTextPlain(page.body, 200) || page.title,
          canonical: `${origin}/pages/${slug}`,
        }),
        body: `<main class="wrap" id="main" tabindex="-1" style="max-width:760px;padding-top:36px;padding-bottom:48px">
        <h1>${esc(page.title)}</h1>
        <div class="policy-body ss-richtext">${renderRichText(page.body)}</div>
      </main>
      ${announcementCd ? COUNTDOWN_SCRIPT : ""}`,
      });
      return { body: html };
    },
  });
});

// ---------- one-click reorder (signed delivery-email link) ----------

store.get("/reorder/:orderId", async (c) => {
  const orderId = c.req.param("orderId");
  const exp = c.req.query("exp") ?? "";
  const sig = c.req.query("sig") ?? "";
  if (!(await verifyReorderLink(c.env, orderId, exp, sig))) {
    return c.html(
      simplePage("Link expired", "<h1>This reorder link has expired</h1><p>Head back to the store and check out again whenever you are ready.</p>"),
      403,
    );
  }
  const order = await getOrder(c.env, orderId);
  if (!order || order.status !== "paid") {
    return c.html(simplePage("Not available", "<h1>That order is not available for reorder</h1>"), 404);
  }
  const item = await c.env.DB.prepare(
    `SELECT p.slug FROM order_items i JOIN products p ON p.id = i.product_id
     WHERE i.order_id = ? AND i.is_bump = 0 AND p.status = 'active'
     ORDER BY i.created_at LIMIT 1`,
  )
    .bind(orderId)
    .first<{ slug: string }>();
  if (!item) {
    return c.html(simplePage("Not available", "<h1>That product is no longer available</h1>"), 404);
  }
  return c.redirect(
    `/checkout/${item.slug}?reorder=${orderId}&exp=${encodeURIComponent(exp)}&sig=${encodeURIComponent(sig)}`,
  );
});

// ---------- marketing unsubscribe (signed token) ----------

store.get("/unsubscribe", async (c) => {
  const email = (c.req.query("email") ?? "").trim().toLowerCase();
  const token = c.req.query("token") ?? "";
  if (!(await verifyUnsubscribeToken(c.env, email, token))) {
    return c.html(
      simplePage("Invalid link", "<h1>This unsubscribe link is invalid</h1><p>Use the link from the email we sent you, or contact support.</p>"),
      400,
    );
  }
  // GET only shows a confirmation (mail scanners prefetch links);
  // POST performs the unsubscribe, including one-click List-Unsubscribe.
  return c.html(
    simplePage(
      "Unsubscribe",
      `<h1>Unsubscribe from marketing email?</h1>
       <p>${esc(email)} will no longer receive marketing email from this store. Order receipts and download emails are transactional and still arrive.</p>
       <form method="post" action="/unsubscribe">
         <input type="hidden" name="email" value="${esc(email)}">
         <input type="hidden" name="token" value="${esc(token)}">
         <button class="btn" style="width:100%" type="submit">Yes, unsubscribe me</button>
       </form>`,
    ),
  );
});

store.post("/unsubscribe", async (c) => {
  if (await tooMany(c, "unsubscribe")) {
    return c.html(simplePage("Too many requests", "<h1>Too many attempts</h1><p>Please wait and try again.</p>"), 429);
  }
  let email = "";
  let token = "";
  const contentType = c.req.header("content-type") ?? "";
  if (contentType.includes("application/json")) {
    const body = (await c.req.json().catch(() => ({}))) as {
      email?: string;
      token?: string;
    };
    email = (body.email ?? "").trim().toLowerCase();
    token = body.token ?? "";
  } else {
    const form = await c.req.formData().catch(() => null);
    email = String(form?.get("email") ?? c.req.query("email") ?? "").trim().toLowerCase();
    token = String(form?.get("token") ?? c.req.query("token") ?? "");
  }
  if (!(await verifyUnsubscribeToken(c.env, email, token))) {
    return c.html(simplePage("Invalid link", "<h1>This unsubscribe link is invalid</h1>"), 400);
  }
  await c.env.DB.prepare(
    "INSERT OR IGNORE INTO suppressions (email, reason) VALUES (?, 'unsubscribe')",
  )
    .bind(email)
    .run();
  await markLeadsUnsubscribed(c.env, email);
  return c.html(
    simplePage(
      "Unsubscribed",
      `<h1>You are unsubscribed</h1><p>${esc(email)} will not receive marketing email from this store. Transactional order emails still arrive.</p>`,
    ),
  );
});

// ---------- post-purchase funnel ----------

async function funnelContext(
  env: Env,
  sessionId: string,
  exp: string,
  sig: string,
) {
  const session = await verifyFunnelLink(env, sessionId, exp, sig);
  if (!session) return null;
  const parent = await getOrder(env, session.parent_order_id);
  if (!parent || parent.status !== "paid") return null;
  await syncSessionFromChildren(env, session);
  const fresh = await getFunnelSessionForOrder(env, parent.id);
  if (!fresh) return null;
  const root = await rootProductForOrder(env, parent.id);
  const offers = root
    ? await resolveOffers(env, root, parent.currency, {
        country: parent.buyer_country ?? "",
        group: (parent.country_group || "UNKNOWN") as never,
      })
    : {};
  return { session: fresh, parent, root, offers };
}

function funnelOfferPage(opts: {
  storeName: string;
  pixelId: string;
  consentEnabled: boolean;
  theme?: ThemeSettings;
  preconnect?: string[];
  chrome?: Chrome;
  sessionId: string;
  exp: string;
  sig: string;
  offer: FunnelOffer;
  currency: string;
  gateway: string;
  testMode: boolean;
}): string {
  const { offer } = opts;
  const stepLabel =
    offer.step === "downsell"
      ? "Wait — a smaller option"
      : offer.step === "upsell2"
        ? "One more upgrade"
        : "Special one-time offer";
  const oneClick =
    opts.gateway === "stripe" || opts.gateway === "paypal" || opts.gateway === "test";
  const body = `<main class="wrap" id="main" tabindex="-1" style="max-width:680px;padding-top:36px;padding-bottom:48px">
    <div class="card" style="text-align:center">
      <span class="badge">${stepLabel}</span>
      ${opts.testMode ? `<p><span class="badge bad">TEST GATEWAY — NO REAL MONEY</span></p>` : ""}
      <h1 style="margin:14px 0 8px">${esc(offer.headline || offer.product.title)}</h1>
      ${offer.product.image_key ? `<img src="/media/${esc(offer.product.image_key)}" alt="${esc(offer.product.image_alt || offer.product.title)}" width="1200" height="900" loading="lazy" style="width:100%;height:auto;border-radius:14px;margin:10px 0">` : ""}
      <div class="ss-richtext">${renderRichText(offer.product.description)}</div>
      <p><strong style="font-size:30px">${fmtMoney(offer.priceMinor, opts.currency)}</strong>
      ${offer.product.currency === opts.currency && offer.product.price_minor !== offer.priceMinor ? `<span class="compare">${fmtMoney(offer.product.price_minor, opts.currency)}</span>` : ""}</p>
      <p class="muted">${oneClick ? "One click — charged to the payment method you just used. Delivered instantly by email." : "You will confirm payment on the next screen. Delivered instantly by email."}</p>
      <form method="post" action="/funnel/${opts.sessionId}/accept?exp=${encodeURIComponent(opts.exp)}&sig=${encodeURIComponent(opts.sig)}">
        <input type="hidden" name="step" value="${offer.step}">
        <button class="btn" style="width:100%;font-size:18px;padding:16px" type="submit">Yes, add ${esc(offer.product.title)} — ${fmtMoney(offer.priceMinor, opts.currency)}</button>
      </form>
      <form method="post" action="/funnel/${opts.sessionId}/decline?exp=${encodeURIComponent(opts.exp)}&sig=${encodeURIComponent(opts.sig)}" style="margin-top:12px">
        <input type="hidden" name="step" value="${offer.step}">
        <button class="btn secondary" style="width:100%" type="submit">No thanks, continue</button>
      </form>
    </div>
  </main>`;
  return storePage({
    sensitive: true,
    title: offer.headline || offer.product.title,
    storeName: opts.storeName,
    pixelId: opts.pixelId,
    consentEnabled: opts.consentEnabled,
    theme: opts.theme,
    ...(opts.chrome ? chromeProps(opts.chrome) : {}),
    preconnect: opts.preconnect,
    extraHead: '<meta name="robots" content="noindex,nofollow">',
    body,
  });
}

store.get("/funnel/:sessionId", async (c) => {
  if (await tooMany(c, "funnel")) {
    return c.html(simplePage("Too many requests", "<h1>Too many requests</h1><p>Please wait a moment.</p>"), 429);
  }
  const exp = c.req.query("exp") ?? "";
  const sig = c.req.query("sig") ?? "";
  const ctx = await funnelContext(c.env, c.req.param("sessionId"), exp, sig);
  if (!ctx) {
    return c.html(
      simplePage("Link expired", "<h1>This offer link has expired</h1><p>Your original order is complete — use the download links in your email.</p>"),
      403,
    );
  }
  const origin = new URL(c.req.url).origin;
  const step = nextStep(ctx.session, ctx.offers);
  if (step === "thank_you") {
    return c.redirect(await thankYouUrl(c.env, origin, ctx.parent.id));
  }
  const offer = ctx.offers[step]!;
  if (stepStatus(ctx.session, step) === "") {
    await setStepStatus(c.env, ctx.session.id, step, "shown");
    await recordFunnelEvent(c.env, ctx.parent, step, "shown", offer);
  }
  const ch = await chrome(c.env);
  const { name, pixelId, consentEnabled } = ch;
  const settings = await getSettings(c.env, ["test_mode"]);
  return c.html(
    funnelOfferPage({
      storeName: name,
      pixelId,
      consentEnabled,
      theme: ch.theme,
      preconnect: ch.preconnect,
      chrome: ch,
      sessionId: ctx.session.id,
      exp,
      sig,
      offer,
      currency: ctx.parent.currency,
      gateway: ctx.parent.gateway,
      testMode: settings.test_mode === "1" && ctx.parent.gateway === "test",
    }),
  );
});

store.post("/funnel/:sessionId/accept", async (c) => {
  if (await tooMany(c, "funnel")) {
    return c.html(simplePage("Too many requests", "<h1>Too many requests</h1>"), 429);
  }
  const exp = c.req.query("exp") ?? "";
  const sig = c.req.query("sig") ?? "";
  const ctx = await funnelContext(c.env, c.req.param("sessionId"), exp, sig);
  if (!ctx) {
    return c.html(simplePage("Link expired", "<h1>This offer link has expired</h1>"), 403);
  }
  const origin = new URL(c.req.url).origin;
  const form = await c.req.formData().catch(() => null);
  const step = String(form?.get("step") ?? "") as FunnelStep;
  const offer = ctx.offers[step];
  const funnelBack = await funnelUrl(c.env, origin, ctx.session);
  if (!offer) return c.redirect(funnelBack);
  // Idempotent accept: already accepted (or child already paid) just
  // moves on — never a second charge.
  const existingChild = await getChildOrder(c.env, ctx.parent.id, step);
  if (stepStatus(ctx.session, step) === "accepted" || existingChild?.status === "paid") {
    if (stepStatus(ctx.session, step) !== "accepted") {
      await setStepStatus(c.env, ctx.session.id, step, "accepted");
    }
    return c.redirect(
      step === "cross_sell"
        ? await thankYouUrl(c.env, origin, ctx.parent.id)
        : funnelBack,
    );
  }
  // Only the current step (or the thank-you cross-sell) can be accepted.
  const current = nextStep(ctx.session, ctx.offers);
  if (step !== current && !(step === "cross_sell" && current === "thank_you")) {
    return c.redirect(funnelBack);
  }
  let child;
  try {
    child = await createChildOrder(c.env, ctx.parent, offer);
  } catch (err) {
    if (String(err).includes("sold out")) {
      return c.html(
        simplePage("Sold out", `<h1>This add-on is sold out</h1><p>No payment was taken for it. Your original order is unaffected.</p>`),
        409,
      );
    }
    throw err;
  }
  try {
    const outcome = await chargeChildOrder(c.env, ctx.parent, child, offer, origin);
    if (outcome.kind === "paid") {
      const { mismatch } = await completeOrder(
        c.env, child.id, outcome.gateway, outcome.paymentId, origin, {},
        outcome.verified,
      );
      if (mismatch) {
        return c.html(
          simplePage("Payment issue", `<h1>Payment does not match this add-on.</h1><p>Contact support with your order number. Your original order is unaffected.</p>`),
          400,
        );
      }
      await setStepStatus(c.env, ctx.session.id, step, "accepted");
      await recordFunnelEvent(c.env, ctx.parent, step, "accepted", offer);
      return c.redirect(
        step === "cross_sell"
          ? await thankYouUrl(c.env, origin, ctx.parent.id)
          : funnelBack,
      );
    }
    if (outcome.kind === "redirect") {
      return c.redirect(outcome.url);
    }
    if (outcome.kind === "cashfree") {
      const chCf = await chrome(c.env);
      return c.html(
        storePage({
          sensitive: true,
          title: `Confirm payment · ${offer.product.title}`,
          storeName: chCf.name,
          pixelId: chCf.pixelId,
          consentEnabled: chCf.consentEnabled,
          theme: chCf.theme,
          preconnect: chCf.preconnect,
          extraHead: '<meta name="robots" content="noindex,nofollow">',
          body: `<main class="wrap" id="main" tabindex="-1" style="max-width:560px;padding-top:40px;padding-bottom:48px">
            <div class="card" style="text-align:center">
              <h1>Confirm your add-on</h1>
              <p>${esc(offer.product.title)} — <strong>${fmtMoney(child.total_minor, child.currency)}</strong></p>
              <p class="muted">Payment is confirmed with Cashfree (UPI / card / netbanking).</p>
              <button class="btn" id="pay" style="width:100%;font-size:18px;padding:16px" type="button">Pay ${fmtMoney(child.total_minor, child.currency)}</button>
              <div class="err" id="err" role="alert"></div>
              <p style="margin-top:14px"><a href="${esc(funnelBack)}">Back to offers</a></p>
            </div>
          </main>
          <script src="https://sdk.cashfree.com/js/v3/cashfree.js" defer></script>
          <script>
            document.getElementById('pay').addEventListener('click', async function(){
              var btn = this; btn.disabled = true;
              try {
                var cf = Cashfree({ mode: ${JSON.stringify(outcome.mode)} });
                var result = await cf.checkout({ paymentSessionId: ${JSON.stringify(outcome.paymentSessionId)}, redirectTarget: '_self' });
                if (result && result.error) throw new Error(result.error.message || 'Cashfree checkout could not start.');
              } catch (e) {
                var err = document.getElementById('err');
                err.textContent = e.message || 'Cashfree checkout could not start.';
                err.style.display = 'block';
                btn.disabled = false;
              }
            });
          </script>`,
        }),
      );
    }
    // Razorpay second checkout, prefilled with the buyer's email.
    const ch = await chrome(c.env);
    const { name, pixelId, consentEnabled } = ch;
    return c.html(
      storePage({
        sensitive: true,
        title: `Confirm payment · ${offer.product.title}`,
        storeName: name,
        pixelId,
        consentEnabled,
        theme: ch.theme,
        preconnect: ch.preconnect,
        extraHead: '<meta name="robots" content="noindex,nofollow">',
        body: `<main class="wrap" id="main" tabindex="-1" style="max-width:560px;padding-top:40px;padding-bottom:48px">
          <div class="card" style="text-align:center">
            <h1>Confirm your add-on</h1>
            <p>${esc(offer.product.title)} — <strong>${fmtMoney(child.total_minor, child.currency)}</strong></p>
            <p class="muted">Payment is confirmed with Razorpay (UPI / card / netbanking).</p>
            <button class="btn" id="pay" style="width:100%;font-size:18px;padding:16px" type="button">Pay ${fmtMoney(child.total_minor, child.currency)}</button>
            <div class="err" id="err" role="alert"></div>
            <p style="margin-top:14px"><a href="${esc(funnelBack)}">Back to offers</a></p>
          </div>
        </main>
        <script src="https://checkout.razorpay.com/v1/checkout.js" defer></script>
        <script>
          document.getElementById('pay').addEventListener('click', function(){
            var rzp = new Razorpay({
              key: ${JSON.stringify(outcome.keyId)},
              amount: ${outcome.amount},
              currency: ${JSON.stringify(outcome.currency)},
              order_id: ${JSON.stringify(outcome.gatewayOrderId)},
              name: ${JSON.stringify(name)},
              prefill: { email: ${JSON.stringify(outcome.email)} },
              handler: async function(resp){
                var v = await fetch('/api/checkout/razorpay/verify', {method:'POST', headers:{'content-type':'application/json'},
                  body: JSON.stringify({orderId: ${JSON.stringify(child.id)}, razorpay_order_id: resp.razorpay_order_id,
                    razorpay_payment_id: resp.razorpay_payment_id, razorpay_signature: resp.razorpay_signature})});
                var vd = await v.json();
                if (v.ok && vd.redirectUrl) location.href = vd.redirectUrl;
                else { var e = document.getElementById('err'); e.textContent = vd.error || 'Payment verification failed.'; e.style.display = 'block'; }
              }
            });
            rzp.open();
          });
        </script>`,
      }),
    );
  } catch (err) {
    // Charge failed before payment: release the stock reservation
    // so the unit is sellable again (retry re-reserves).
    await releaseStock(c.env, child.id).catch(() => undefined);
    return c.html(
      simplePage(
        "Payment issue",
        `<h1>We could not charge that add-on</h1><p>${esc(String(err).replace(/^Error:\s*/, "").slice(0, 300))}</p><p>Your original order is unaffected. <a href="${esc(funnelBack)}">Back to offers</a></p>`,
      ),
      502,
    );
  }
});

store.post("/funnel/:sessionId/decline", async (c) => {
  if (await tooMany(c, "funnel")) {
    return c.html(simplePage("Too many requests", "<h1>Too many requests</h1>"), 429);
  }
  const exp = c.req.query("exp") ?? "";
  const sig = c.req.query("sig") ?? "";
  const ctx = await funnelContext(c.env, c.req.param("sessionId"), exp, sig);
  if (!ctx) {
    return c.html(simplePage("Link expired", "<h1>This offer link has expired</h1>"), 403);
  }
  const origin = new URL(c.req.url).origin;
  const form = await c.req.formData().catch(() => null);
  const step = String(form?.get("step") ?? "") as FunnelStep;
  const offer = ctx.offers[step];
  if (offer && stepStatus(ctx.session, step) !== "accepted") {
    if (stepStatus(ctx.session, step) !== "declined") {
      await setStepStatus(c.env, ctx.session.id, step, "declined");
      await recordFunnelEvent(c.env, ctx.parent, step, "declined", offer);
    }
  }
  if (step === "cross_sell") {
    return c.redirect(await thankYouUrl(c.env, origin, ctx.parent.id));
  }
  return c.redirect(await funnelUrl(c.env, origin, ctx.session));
});

// ---------- abandoned-checkout recovery link ----------

store.get("/recover/:sessionId", async (c) => {
  if (await tooMany(c, "recover")) {
    return c.html(simplePage("Too many requests", "<h1>Too many requests</h1>"), 429);
  }
  const sessionId = c.req.param("sessionId");
  const exp = c.req.query("exp") ?? "";
  const sig = c.req.query("sig") ?? "";
  if (!(await verifyRecoveryLink(c.env, sessionId, exp, sig))) {
    return c.html(
      simplePage("Link expired", "<h1>This recovery link has expired</h1><p>Head back to the store and check out again whenever you are ready.</p>"),
      403,
    );
  }
  const session = await c.env.DB.prepare(
    `SELECT cs.id, p.slug FROM checkout_sessions cs
     JOIN products p ON p.id = cs.product_id WHERE cs.id = ? AND p.status = 'active'`,
  )
    .bind(sessionId)
    .first<{ id: string; slug: string }>();
  if (!session) {
    return c.html(simplePage("Not found", "<h1>That checkout is no longer available</h1>"), 404);
  }
  return c.redirect(
    `/checkout/${session.slug}?recover=${session.id}&exp=${encodeURIComponent(exp)}&sig=${encodeURIComponent(sig)}`,
  );
});

// Deterministic gateway-helper probe for smoke tests, test mode only:
// proves PhonePe v1 base64 + X-VERIFY checksum construction against
// the configured (fake) salt without calling PhonePe.
store.post("/api/__test/gateway-helpers", async (c) => {
  const s = await getSettings(c.env, ["test_mode", "phonepe_salt_key", "phonepe_salt_index"]);
  if (s.test_mode !== "1") return c.json({ error: "Not found." }, 404);
  const body = (await c.req.json().catch(() => ({}))) as {
    action?: string;
    payload?: Record<string, unknown>;
  };
  // Authenticated test-mode probes for the P0 hardening smoke checks
  // (step-up ageing, legacy password hash). Test mode + a valid admin
  // session are both required; these never exist on a live store.
  if (
    body.action === "age-session" ||
    body.action === "legacy-password-hash" ||
    body.action === "password-hash-format"
  ) {
    const admin = await sessionAdmin(c.env, c.req.header("cookie"));
    if (!admin?.sessionId) return c.json({ error: "Unauthorized" }, 401);
    if (body.action === "age-session") {
      await c.env.DB.prepare(
        "UPDATE sessions SET authenticated_at = datetime('now', '-11 minutes') WHERE id = ?",
      ).bind(admin.sessionId).run();
      return c.json({ ok: true });
    }
    if (body.action === "password-hash-format") {
      const row = await c.env.DB.prepare(
        "SELECT password_hash FROM admin_users WHERE id = ?",
      ).bind(admin.id).first<{ password_hash: string }>();
      return c.json({
        format: row?.password_hash.startsWith("pbkdf2-sha256$v2$")
          ? "v2"
          : "legacy",
      });
    }
    // legacy-password-hash: downgrade own hash to the pre-v0.12
    // bare-hex 100k format so smoke can prove login + rehash.
    const password = String(body.payload?.password ?? "");
    const row = await c.env.DB.prepare(
      "SELECT password_salt FROM admin_users WHERE id = ?",
    ).bind(admin.id).first<{ password_salt: string }>();
    if (!row || !password) return c.json({ error: "Bad request" }, 400);
    const { PBKDF2_LEGACY_ITERATIONS, fromHex, toHex } = await import("../lib/core");
    const key = await crypto.subtle.importKey(
      "raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"],
    );
    const bits = await crypto.subtle.deriveBits(
      {
        name: "PBKDF2", hash: "SHA-256",
        salt: fromHex(row.password_salt) as BufferSource,
        iterations: PBKDF2_LEGACY_ITERATIONS,
      },
      key, 256,
    );
    await c.env.DB.prepare(
      "UPDATE admin_users SET password_hash = ? WHERE id = ?",
    ).bind(toHex(bits), admin.id).run();
    return c.json({ ok: true });
  }
  if (body.action === "pending-order") {
    // Test-mode only: a pending order bound to a real gateway, so
    // signed fake webhooks can be smoked without calling the gateway
    // to create a checkout. Never exists outside test mode.
    const slug = String(body.payload?.slug ?? "");
    const email = String(body.payload?.email ?? "pending@example.com");
    const gateway = String(body.payload?.gateway ?? "");
    if (!["paypal", "razorpay", "stripe", "phonepe", "cashfree"].includes(gateway)) {
      return c.json({ error: "Bad gateway" }, 400);
    }
    const product = await c.env.DB.prepare(
      "SELECT id, title, price_minor, currency FROM products WHERE slug = ?",
    ).bind(slug).first<{ id: string; title: string; price_minor: number; currency: string }>();
    if (!product) return c.json({ error: "Product not found" }, 404);
    const totalMinor = Number(body.payload?.totalMinor ?? product.price_minor);
    const currency = String(body.payload?.currency ?? product.currency);
    const orderId = crypto.randomUUID();
    const orderNumber = `SS-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;
  const mainItemId = crypto.randomUUID();
  const bumpItemId = crypto.randomUUID();
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO orders (id, order_number, email, status, subtotal_minor,
           total_minor, currency, gateway)
         VALUES (?, ?, ?, 'pending', ?, ?, ?, ?)`,
      ).bind(orderId, orderNumber, email, totalMinor, totalMinor, currency, gateway),
      c.env.DB.prepare(
        `INSERT INTO order_items (id, order_id, product_id, title_snapshot, price_minor)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(crypto.randomUUID(), orderId, product.id, product.title, totalMinor),
    ]);
    return c.json({ orderId, orderNumber, totalMinor, currency });
  }
  if (body.action === "phonepe-v1-checksum") {
    const base64Payload = base64EncodeUtf8(JSON.stringify(body.payload ?? {}));
    const checksum = await phonepeV1Checksum(
      base64Payload,
      "/pg/v1/pay",
      s.phonepe_salt_key,
      s.phonepe_salt_index || "1",
    );
    return c.json({ base64Payload, checksum });
  }
  return c.json({ error: "Unknown action." }, 400);
});

// ---------- webhooks ----------
// Verification + processing live in lib/webhooks.ts so the admin Ops
// replay action re-runs exactly the same idempotent handler. Only
// signature-verified payloads are ever processed here, and only
// verified rows can be replayed later.

for (const gateway of ["paypal", "razorpay", "stripe", "phonepe", "cashfree", "zeptomail"] as const) {
  store.post(`/webhooks/${gateway}`, async (c) => {
    const raw = await c.req.text();
    const origin = new URL(c.req.url).origin;
    let verified = false;
    if (gateway === "zeptomail") {
      const s = await getSettings(c.env, ["zeptomail_webhook_secret"]);
      if (s.zeptomail_webhook_secret) {
        verified = await verifyWebhook(c.env, gateway, c.req.raw.headers, raw);
        if (!verified) {
          await logWebhook(c.env, gateway, "", "", false, false, raw, "Bad webhook secret");
          return c.json({ ok: false }, 401);
        }
      }
      // No secret configured: accepted but marked unverified, so it
      // can never be replayed from Ops. Set a webhook secret in
      // Settings to get verified, replayable ZeptoMail webhooks.
    } else {
      verified = await verifyWebhook(c.env, gateway, c.req.raw.headers, raw);
      if (!verified) {
        let eventType = "";
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          eventType = String(parsed.event_type ?? parsed.event ?? parsed.type ?? "");
        } catch { /* keep empty */ }
        await logWebhook(c.env, gateway, eventType, "", false, false, raw, "Signature verification failed");
        return c.json({ ok: true }, 400);
      }
    }
    // Webhook inbox dedupe: a verified event id is processed once.
    // Redeliveries are acknowledged without re-running the handler
    // (admin replay remains available for failed rows).
    const dedupeKey = verified
      ? webhookDedupeKey(gateway, c.req.raw.headers, raw)
      : "";
    if (dedupeKey && (await webhookAlreadySeen(c.env, dedupeKey))) {
      return c.json({ ok: true, duplicate: true });
    }
    let outcome;
    try {
      outcome = await processWebhookPayload(c.env, gateway, raw, origin);
    } catch (err) {
      outcome = {
        eventType: "", externalId: "", processed: false,
        error: String(err).slice(0, 300),
      };
    }
    await logWebhook(
      c.env, gateway, outcome.eventType, outcome.externalId,
      verified, outcome.processed, raw, outcome.error, dedupeKey,
    ).catch(() => undefined);
    return c.json({ ok: true });
  });
}
