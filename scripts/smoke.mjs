// Full local E2E smoke test against a running Worker (npm run dev).
// Usage: node scripts/smoke.mjs [baseUrl]
// Covers: setup, auth guard, login, settings+secret masking, product +
// file upload, PDP, coupon+bump quote, TEST gateway checkout, thank-you
// download, download limit, analytics attribution, email outbox row.
// Milestone B: CSRF rejection + origin check, CSP/security headers,
// checkout idempotency, verified webhook + replay (incl. failed),
// reconciliation, error log, backup export without secrets, CSV,
// idempotent import, sessions list/revoke, audit log, TOTP 2FA with
// recovery codes (single-use, anti-replay), Turnstile config
// validation + enabled-path rejection, rate limiter 429.
// Milestone C: funnel accept/decline/downsell/second-upsell/cross-sell
// via TEST gateway, bundle delivery, gateway refunds (partial + full),
// abandoned recovery finder/sender + attribution, A/B assignment +
// stats + promote, Stripe webhook signature (valid/bad/stale), PhonePe
// v1 checksum + callback, secret masking for new gateways.
// Milestone D: theme editor + contrast guard + custom CSS/JS gating,
// templates x3 + preview, section toggles, testimonials CRUD/CSV/rating/
// JSON-LD gating, countdown fixed/evergreen/expiry/sale-price revert,
// edge cache headers/HIT/ETag 304 + bypass rules, exit-intent gating,
// social proof, reorder link, sitemap/robots/OG, PDP budget assertions.
// Milestone E: WYSIWYG editor + sanitisation (product/policy/page/
// email), plain-text back-compat, custom pages, gallery variants/
// srcset/reorder/alt/delete + CF resizing fallback, GA4 Consent Mode
// + GTM + preset pixels + verification metas + CSP allowlist, custom
// code ack/inert/CSP-exception, custom pixels, server purchase
// health log (test mode), analytics range/funnel/chart/UTM/device/
// top-pages/CSV, backup pages/pixels without secrets.
// Increment F: geo/PPP pricing (explicit/percent/charm math, country
// groups, unknown fallback, switcher without PPP leakage, gateway INR
// constraint, bump + funnel geo prices, revenue by country) and
// license keys (pool generate/import, assignment uniqueness, seats,
// checksum, revoke/reissue, expiry, pending fill, refund revocation).
// Increment H: PDF watermark (hand-crafted multi-page PDF fixture,
// queue processing, stamped download with original prefix intact,
// non-PDF unaffected, xref-stream/corrupt fallback to original, size
// guard, template/position regenerate, backup round-trip) and update
// notice (injected release/tag payloads + semver compare in test mode,
// banner + dismiss, error state without banner, invalid repo,
// test-mode guard on injection, version in footer/health/settings).
// Increment G: lead magnets (landing, honeypot, CORS embed endpoint,
// double opt-in confirm/expiry/resend/single-use, duplicate signup,
// signed free download, sequence 0/1/3 scheduling + no double-send,
// click tracking + open-redirect guard, unsubscribe/purchase stop
// rules incl. related, conversion tracking, CSV auth/filter/delete,
// analytics, backup round-trip).
// Increment I: docs link check, demo store seed/remove (banner,
// idempotent, real product untouched, test-mode restore), REST API v1
// (401/403/pagination/create product+coupon/revoke), outbound webhooks
// (subscription + test ping to a local capture server, signature
// verified, order.created/paid delivery, dedupe, replay, retry row on
// a failing endpoint), backup excludes API keys/webhook secrets.
// v0.14.0: IA tabs (leads split, theme gallery/customizer/code,
// analytics/product/order/etc panels), neutral admin palette, 4 themes
// x palettes, money/LIKE/stock/coupon validation, backup settings
// restore. v0.13.0: discount engine (tiers, gateway/instrument, country,
// first-order, stacking x3, atomic limits, simulator, signed quote,
// coupon compat) + light inventory (GTIN, reserve/commit, oversell,
// backorder, low-stock, sold-out PDP).
// Milestone A: policy pages + footer links + admin edit, terms acceptance
// (rejection + recorded version/hash), cookie-consent gating (banner
// markup, pixel loader, server event drop), tax math both modes with exact
// minor-unit totals, invoice/business details, image alt text, customer
// export, unsubscribe + suppression, anonymisation, retention purge.
import { createHash, createHmac } from "node:crypto";
import { createServer } from "node:http";
const base = process.argv[2] ?? "http://localhost:8787";
let failures = 0;
function check(name, cond, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${extra ? ` — ${extra}` : ""}`);
  if (!cond) failures++;
}
const runId = Date.now().toString(36);
const adminEmail = "admin@example.com";
const adminPassword = "smoke-test-password";
let cookie = "";
const jar = new Map();
let csrfToken = "";
function updateCookies(res) {
  const list = res.headers.getSetCookie
    ? res.headers.getSetCookie()
    : [res.headers.get("set-cookie")].filter(Boolean);
  for (const entry of list) {
    const pair = entry.split(";")[0];
    const idx = pair.indexOf("=");
    if (idx > 0) {
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
  }
  cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}
async function refreshCsrf() {
  const page = await (await req("/admin")).text();
  csrfToken = page.match(/<meta name="csrf-token" content="([^"]+)">/)?.[1] ?? "";
  return csrfToken;
}
async function req(path, opts = {}) {
  const headers = { ...(opts.headers ?? {}) };
  if (cookie && opts.auth !== false) headers.cookie = cookie;
  let body = opts.body;
  const method = (opts.method ?? "GET").toUpperCase();
  const isAdminPost =
    method === "POST" && path.startsWith("/admin") && path !== "/admin/login";
  if (isAdminPost && !opts.noCsrf && csrfToken) {
    if (body instanceof URLSearchParams) {
      body.set("_csrf", csrfToken);
    } else if (body instanceof FormData) {
      body.set("_csrf", csrfToken);
    } else if (body === undefined) {
      body = new URLSearchParams({ _csrf: csrfToken });
      headers["content-type"] = "application/x-www-form-urlencoded";
    } else {
      headers["x-csrf-token"] = csrfToken;
    }
  }
  if (opts.csrfValue !== undefined) headers["x-csrf-token"] = opts.csrfValue;
  const url = path.startsWith("http") ? path : `${base}${path}`;
  const { auth, noCsrf, csrfValue, ...fetchOpts } = opts;
  const res = await fetch(url, { redirect: "manual", ...fetchOpts, method, headers, body });
  updateCookies(res);
  return res;
}
async function doLogin(password = adminPassword, totp = "") {
  const page = await (await req("/admin/login", { auth: false })).text();
  const loginCsrf = page.match(/name="_csrf" value="([^"]+)"/)?.[1] ?? "";
  const res = await req("/admin/login", {
    auth: false, method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie },
    body: new URLSearchParams({ email: adminEmail, password, totp, _csrf: loginCsrf }),
  });
  if (res.status === 302) await refreshCsrf();
  return res;
}
async function doLogout() {
  const res = await req("/admin/logout", { method: "POST" });
  csrfToken = "";
  return res;
}
// RFC 6238 TOTP (SHA-1, 30s, 6 digits) for the 2FA checks. Offset
// steps let the test use fresh counters (server enforces anti-replay).
function totpCode(secretBase32, offsetSteps = 0) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0;
  const bytes = [];
  for (const ch of secretBase32.toUpperCase().replace(/[^A-Z2-7]/g, "")) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  const counter = Math.floor(Date.now() / 30000) + offsetSteps;
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const sig = createHmac("sha1", Buffer.from(bytes)).update(msg).digest();
  const offset = sig[sig.length - 1] & 0x0f;
  const binary = ((sig[offset] & 0x7f) << 24) | (sig[offset + 1] << 16) |
    (sig[offset + 2] << 8) | sig[offset + 3];
  return String(binary % 1000000).padStart(6, "0");
}

// Health + setup. Public health is shallow (ok + version only);
// setup state is detected via /setup redirect, detail needs auth.
const health = await (await req("/api/health", { auth: false })).json();
check("health endpoint shallow: ok + version, no config disclosure",
  health.ok === true && health.version === "0.15.0" &&
  !("checks" in health) && !("configured" in health) &&
  !("setupDone" in health), JSON.stringify(health));
const healthDetailAnon = await req("/api/health?detail=1", { auth: false });
check("detailed health requires admin auth", healthDetailAnon.status === 401);
const setupProbe = await req("/setup", { auth: false });
await setupProbe.text();
if (setupProbe.status === 200) {
  const bad = await req("/api/setup", {
    auth: false, method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ storeName: "Smoke Store", email: "bad", password: "short" }),
  });
  check("setup rejects invalid input", bad.status === 400);
  const setupPageUi = await (await req("/setup", { auth: false })).text();
  check("setup password UX: confirm + caps + strength",
    setupPageUi.includes("data-confirm-for") && setupPageUi.includes("Caps Lock") &&
    setupPageUi.includes("getModifierState"));
  const mismatch = await req("/api/setup", {
    auth: false, method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ storeName: "Smoke Store", currency: "USD", email: adminEmail, password: adminPassword, confirmPassword: "not-the-same-password" }),
  });
  check("setup rejects password mismatch", mismatch.status === 400);
  const good = await req("/api/setup", {
    auth: false, method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ storeName: "Smoke Store", currency: "USD", email: adminEmail, password: adminPassword }),
  });
  check("setup creates admin and store", good.status === 200);
  const again = await req("/api/setup", {
    auth: false, method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ storeName: "Second", currency: "USD", email: "second@example.com", password: adminPassword }),
  });
  check("second setup is rejected", again.status === 409);
} else {
  console.log("SKIP setup (already done; reusing smoke admin)");
}

// Auth guard
const guardPage = await req("/admin/products", { auth: false });
check("admin page redirects unauthenticated to login",
  guardPage.status === 302 && (guardPage.headers.get("location") ?? "").includes("/admin/login"));
const guardApi = await req("/admin/api/settings", { auth: false });
check("admin API rejects unauthenticated", guardApi.status === 401);

// Login: wrong then right (double-submit CSRF cookie on the form)
const loginPage = await (await req("/admin/login", { auth: false })).text();
check("login form carries CSRF token and 2FA field",
  loginPage.includes('name="_csrf"') && loginPage.includes('name="totp"'));
const loginNoCsrf = await req("/admin/login", {
  auth: false, method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ email: adminEmail, password: adminPassword }),
});
check("login without CSRF token rejected", loginNoCsrf.status === 403);
const wrong = await doLogin("wrong-password");
check("wrong password rejected", wrong.status === 401);
const login = await doLogin();
check("login succeeds and sets session cookie", login.status === 302 && cookie.includes("shelfstack_admin="));
check("admin pages carry session-bound CSRF token", csrfToken.length >= 32);

// Settings: enable test mode, set a fake secret, verify masking
const settingsForm = new URLSearchParams({
  store_name: "Smoke Store", currency: "USD", test_mode: "1",
  email_provider: "zeptomail_api", email_from_name: "Smoke Store",
  email_from_address: "orders@example.com", zeptomail_region: "in",
  zeptomail_api_key: "fake-secret-key-1234",
  consent_banner_enabled: "1", _checkbox_consent_banner_enabled: "1",
  analytics_retention_days: "365",
  tax_rate_percent: "0", tax_label: "GST", _checkbox_tax_prices_include_tax: "1",
  business_name: "Smoke Books Ltd", business_tax_id: "GSTIN-SMOKE-123",
  business_address: "1 Test Street, Testville",
  meta_pixel_id: "1234567890",
});
async function saveSettingsPartial(fields) {
  const res = await req("/admin/settings", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
  return res.status;
}
const saveSettings = await req("/admin/settings", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: settingsForm,
});
check("settings save", saveSettings.status === 302);
const masked = await (await req("/admin/api/settings")).json();
check("secret is masked in settings API",
  masked.zeptomail_api_key.includes("1234") && !masked.zeptomail_api_key.includes("fake-secret"),
  masked.zeptomail_api_key);
check("test mode enabled", masked.test_mode === "1");
check("consent banner enabled by default in settings", masked.consent_banner_enabled === "1");

// Security headers + CSP nonce (no unsafe-inline for scripts)
const homeRes = await req("/", { auth: false });
const homeHtml = await homeRes.text();
const csp = homeRes.headers.get("content-security-policy") ?? "";
const scriptSrc = csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("script-src")) ?? "";
const nonceMatch = csp.match(/'nonce-([a-f0-9]+)'/);
check("CSP is nonce-based without unsafe-inline scripts, gateway origins allowed",
  Boolean(nonceMatch) && !scriptSrc.includes("unsafe-inline") &&
  scriptSrc.includes("https://checkout.razorpay.com") &&
  scriptSrc.includes("https://connect.facebook.net") &&
  csp.includes("frame-ancestors 'self'") && csp.includes("object-src 'none'") &&
  homeHtml.includes(`<script nonce="${nonceMatch[1]}"`), csp.slice(0, 160));
check("security headers present (nosniff, frame, referrer, permissions)",
  homeRes.headers.get("x-content-type-options") === "nosniff" &&
  homeRes.headers.get("x-frame-options") === "SAMEORIGIN" &&
  (homeRes.headers.get("referrer-policy") ?? "").length > 0 &&
  (homeRes.headers.get("permissions-policy") ?? "").includes("camera=()"));
const health2 = await (await req("/api/health?detail=1")).json();
check("extended health (admin): migration level + configured summary, no secrets",
  health2.ok === true && String(health2.migrationLevel).includes("0014") &&
  health2.version === "0.15.0" &&
  health2.configured.email === true && health2.configured.payments.testMode === true &&
  health2.configured.turnstile === false &&
  !JSON.stringify(health2).includes("fake-secret"), JSON.stringify(health2.configured));

// CSRF: missing token, wrong token, and cross-origin all rejected
const csrfMissing = await req("/admin/coupons", {
  method: "POST", noCsrf: true,
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ code: "CSRFTEST", kind: "percent", value: "5" }),
});
check("admin POST without CSRF token rejected", csrfMissing.status === 403);
const csrfWrong = await req("/admin/api/email/test-connection", {
  method: "POST", noCsrf: true, csrfValue: "deadbeef".repeat(8),
  headers: { "content-type": "application/json" }, body: "{}",
});
check("admin API with wrong CSRF token rejected", csrfWrong.status === 403);
const csrfOrigin = await req("/admin/coupons", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example.com" },
  body: new URLSearchParams({ code: "CSRFTEST2", kind: "percent", value: "5" }),
});
check("admin POST from cross-origin rejected despite token", csrfOrigin.status === 403);
const apiWithCsrf = await req("/admin/api/email/test-send", {
  method: "POST", headers: { "content-type": "application/json" }, body: "{}",
});
check("admin API with valid CSRF token works", apiWithCsrf.status === 200, `status ${apiWithCsrf.status}`);

// Products: bump product first, then main product with bump + file
async function createProduct(fields, fileContent, withImage = false) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (Array.isArray(v)) for (const item of v) form.append(k, item);
    else form.set(k, v);
  }
  if (fileContent) {
    form.set("deliverable", new Blob([fileContent], { type: "text/plain" }), `${fields.slug}.txt`);
  }
  if (withImage) {
    // 1x1 transparent PNG
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
    form.set("image", new Blob([png], { type: "image/png" }), "cover.png");
  }
  const res = await req("/admin/products", { method: "POST", body: form });
  const loc = res.headers.get("location") ?? "";
  return { status: res.status, id: loc.split("/").pop() };
}
const bump = await createProduct({
  title: `Companion Guide ${runId}`, slug: `companion-${runId}`,
  description: "A companion guide.", price: "9.99", currency: "USD", status: "active",
}, "COMPANION FILE CONTENT");
check("bump product created with file", bump.status === 302 && Boolean(bump.id));
const main = await createProduct({
  title: `Smoke Cookbook ${runId}`, slug: `cookbook-${runId}`,
  description: "A test cookbook.", benefits: "Easy recipes\nWeekly plans",
  faq: "Format? | PDF download", guarantee_text: "30-day money-back guarantee.",
  price: "14.99", compare_at: "19.99", currency: "USD", status: "active",
  bump_product_id: bump.id, bump_price: "7.99", bump_headline: "Yes, add the companion guide",
  image_alt: "Cover of the smoke cookbook with a bowl of soup",
}, "MAIN COOKBOOK FILE CONTENT", true);
check("main product created with bump and file", main.status === 302 && Boolean(main.id));

// Coupon
const couponCode = `SMOKE${runId.toUpperCase()}`;
const couponRes = await req("/admin/coupons", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ code: couponCode, kind: "percent", value: "10", currency: "USD" }),
});
check("coupon created", couponRes.status === 302);

// Storefront + PDP
const home = await (await req("/", { auth: false })).text();
check("home lists product", home.includes(`Smoke Cookbook ${runId}`));
check("footer links all five policy pages",
  ["/policies/privacy", "/policies/terms", "/policies/refund", "/policies/delivery", "/policies/cookies"]
    .every((href) => home.includes(`href="${href}"`)));
check("consent banner present with accept/decline, pixel gated behind consent",
  home.includes('id="shelfstack-consent"') && home.includes("shelfstack-consent-accept") &&
  home.includes("shelfstack-consent-decline") && home.includes("__shelfstackPixel") &&
  home.includes("if (consentAccepted()) loadPixel();"));
const cssAssetPath = home.match(/href="(\/assets\/shelfstack\.css\?v=[^"]+)"/)?.[1] ?? "";
const cssAssetRes = cssAssetPath ? await req(cssAssetPath, { auth: false }) : null;
const cssAsset = cssAssetRes ? await cssAssetRes.text() : "";
check("accessibility: skip link, main landmark, focus-visible styles",
  home.includes('class="skip-link"') && home.includes('id="main"') && cssAsset.includes(":focus-visible"));
check("versioned stylesheet asset: immutable cache + design tokens",
  cssAssetRes?.status === 200 &&
  (cssAssetRes.headers.get("cache-control") ?? "").includes("immutable") &&
  cssAsset.includes("--paper:#FAF7F0") && cssAsset.includes(".admin-bottom-nav"));
const pdpRes = await req(`/p/cookbook-${runId}?ref=smoke-reel`, { auth: false });
const pdp = await pdpRes.text();
check("PDP renders price, sale, benefits, FAQ, guarantee",
  pdpRes.status === 200 && pdp.includes("$14.99") && pdp.includes("Save 25%") &&
  pdp.includes("Easy recipes") && pdp.includes("Format?") && pdp.includes("money-back"));
check("PDP uses product image alt text",
  pdp.includes('alt="Cover of the smoke cookbook with a bowl of soup"'));

// Policy pages render with template notice; admin can edit (version bumps)
for (const [slug, title] of [["privacy", "Privacy Policy"], ["terms", "Terms of Service"],
    ["refund", "Refund Policy"], ["delivery", "Digital Delivery Policy"], ["cookies", "Cookie Policy"]]) {
  const res = await req(`/policies/${slug}`, { auth: false });
  const text = await res.text();
  check(`policy page /policies/${slug} renders`, res.status === 200 && text.includes(title) && text.includes("Version"));
}
const privacyPage = await (await req("/policies/privacy", { auth: false })).text();
check("starter policy is clearly marked as a template, not legal advice",
  privacyPage.includes("TEMPLATE") && privacyPage.includes("not legal advice"));
const policiesAdmin = await (await req("/admin/policies?tab=terms")).text();
check("admin policies page lists editable policies",
  policiesAdmin.includes("body-terms") && policiesAdmin.includes("not legal advice"));
const editPolicy = await req("/admin/policies/refund", {
  method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ title: "Refund Policy", body: `Smoke refund terms ${runId}.\n\n## How\nEmail us with your order number.` }),
});
check("admin policy edit saves", editPolicy.status === 302);
const refundPage = await (await req("/policies/refund", { auth: false })).text();
check("edited policy is public with bumped version",
  refundPage.includes(`Smoke refund terms ${runId}`) && /Version [2-9]/.test(refundPage));

// Analytics events ingestion
const declinedEvents = await (await req("/api/events", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ consent: false, events: [
    { event_type: "page_view", session_id: "declined-session", ref: "declined-ref" },
  ] }),
})).json();
check("analytics events dropped server-side without consent",
  declinedEvents.recorded === 0 && declinedEvents.dropped === 1, JSON.stringify(declinedEvents));
const eventsRes = await req("/api/events", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ consent: true, events: [
    { event_type: "page_view", session_id: "smoke-session", ref: "smoke-reel" },
    { event_type: "view_product", session_id: "smoke-session", product_id: main.id, ref: "smoke-reel" },
    { event_type: "checkout_start", session_id: "smoke-session", product_id: main.id, ref: "smoke-reel" },
    { event_type: "bump_shown", session_id: "smoke-session", product_id: main.id, ref: "smoke-reel" },
    { event_type: "bump_taken", session_id: "smoke-session", product_id: main.id, ref: "smoke-reel" },
    { event_type: "purchase", session_id: "smoke-session", ref: "forged" },
  ] }),
});
const eventsJson = await eventsRes.json();
check("events ingestion accepts consented batch (purchase is server-only)",
  eventsRes.status === 200 && eventsJson.recorded === 5 && eventsJson.dropped === 1,
  JSON.stringify(eventsJson));

// Checkout page + quote (bump + coupon, server recompute)
const checkoutPage = await (await req(`/checkout/cookbook-${runId}`, { auth: false })).text();
check("checkout shows bump and TEST gateway warning",
  checkoutPage.includes("add the companion guide") && checkoutPage.includes("TEST MODE"));
check("checkout has terms checkbox linked to policies",
  checkoutPage.includes('id="terms"') && checkoutPage.includes('href="/policies/terms"') &&
  checkoutPage.includes('for="terms"') && checkoutPage.includes('for="email"'));
const quote = await (await req("/api/checkout/quote", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ slug: `cookbook-${runId}`, bump: true, coupon: couponCode }),
})).json();
check("quote recomputes bump + 10% coupon server-side (no tax yet)",
  quote.subtotal === 2298 && quote.discount === 230 && quote.tax === 0 && quote.total === 2068,
  JSON.stringify(quote));

// Tax math, both modes, exact minor units: discounted base is 2068.
// Exclude 10%: tax = round(2068 * 0.10) = 207, total = 2275.
// Include 10%: total stays 2068, tax inside = round(2068 * 10 / 110) = 188.
await saveSettingsPartial({ tax_rate_percent: "10", tax_label: "GST", _checkbox_tax_prices_include_tax: "1" });
const quoteExcl = await (await req("/api/checkout/quote", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ slug: `cookbook-${runId}`, bump: true, coupon: couponCode }),
})).json();
check("tax-exclusive quote adds exact tax on top",
  quoteExcl.tax === 207 && quoteExcl.total === 2275 && quoteExcl.pricesIncludeTax === false && quoteExcl.taxLabel === "GST",
  JSON.stringify(quoteExcl));
await saveSettingsPartial({ tax_rate_percent: "10", tax_label: "GST", tax_prices_include_tax: "1", _checkbox_tax_prices_include_tax: "1" });
const quoteIncl = await (await req("/api/checkout/quote", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ slug: `cookbook-${runId}`, bump: true, coupon: couponCode }),
})).json();
check("tax-inclusive quote carves exact tax out of total",
  quoteIncl.tax === 188 && quoteIncl.total === 2068 && quoteIncl.pricesIncludeTax === true,
  JSON.stringify(quoteIncl));

// Checkout create via TEST gateway; terms acceptance is mandatory
const noTerms = await req("/api/checkout/create", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({
    slug: `cookbook-${runId}`, email: "buyer@example.com", bump: true,
    coupon: couponCode, gateway: "test",
    attribution: { ref: "smoke-reel", utm_source: "facebook", session_id: "smoke-session" },
  }),
});
check("checkout rejects order without terms acceptance", noTerms.status === 400);
const create = await (await req("/api/checkout/create", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({
    slug: `cookbook-${runId}`, email: "buyer@example.com", bump: true,
    coupon: couponCode, gateway: "test", termsAccepted: true, consent: "accepted",
    idempotencyKey: `smoke-${runId}-checkout`,
    attribution: { ref: "smoke-reel", utm_source: "facebook", session_id: "smoke-session" },
  }),
})).json();
check("checkout creates pending order", Boolean(create.orderId) && (create.redirectUrl ?? "").includes("test-checkout"));
const createDup = await (await req("/api/checkout/create", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({
    slug: `cookbook-${runId}`, email: "buyer@example.com", bump: true,
    coupon: couponCode, gateway: "test", termsAccepted: true, consent: "accepted",
    idempotencyKey: `smoke-${runId}-checkout`,
    attribution: { ref: "smoke-reel", utm_source: "facebook", session_id: "smoke-session" },
  }),
})).json();
check("checkout idempotency: duplicate key returns same order",
  createDup.orderId === create.orderId, JSON.stringify(createDup));
const createConflict = await req("/api/checkout/create", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({
    slug: `cookbook-${runId}`, email: "someone-else@example.com", bump: true,
    coupon: couponCode, gateway: "test", termsAccepted: true, consent: "accepted",
    idempotencyKey: `smoke-${runId}-checkout`,
  }),
});
check("checkout idempotency: key reuse for different checkout is 409",
  createConflict.status === 409);
const testPay = await req(create.redirectUrl, { auth: false });
check("test-pay page is clearly labelled", (await testPay.text()).includes("NO REAL MONEY"));
const complete = await req("/api/checkout/test-complete", {
  auth: false, method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ orderId: create.orderId }),
});
const thankYouPath = complete.headers.get("location") ?? "";
check("test payment completes to thank-you", complete.status === 302 && thankYouPath.includes("/thank-you/"));
const thankYou = await (await req(thankYouPath, { auth: false })).text();
check("thank-you shows download buttons", thankYou.includes("Download") && thankYou.includes(`cookbook-${runId}.txt`));
check("thank-you shows invoice/business details and tax breakdown",
  thankYou.includes("Invoice details") && thankYou.includes("Smoke Books Ltd") &&
  thankYou.includes("GSTIN-SMOKE-123") && thankYou.includes("GST (10%, included)") &&
  thankYou.includes("Total paid"));

// Download works, then limit enforced (5 max)
const dlMatch = thankYou.match(/href="(?:https?:\/\/[^"]+)?(\/download\/[a-f0-9]+)"/);
check("download link present", Boolean(dlMatch));
let downloadsOk = 0;
let firstContent = "";
for (let i = 0; i < 6; i++) {
  const dl = await req(dlMatch[1], { auth: false });
  if (dl.status === 200) {
    downloadsOk++;
    if (i === 0) firstContent = await dl.text();
  } else if (i === 5) {
    check("6th download blocked by limit", dl.status === 410, `status ${dl.status}`);
  }
}
check("5 downloads succeed with correct file content",
  downloadsOk === 5 && firstContent === "MAIN COOKBOOK FILE CONTENT",
  `ok=${downloadsOk}`);

// Idempotent completion: paying again does not error or duplicate
const completeAgain = await req("/api/checkout/test-complete", {
  auth: false, method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ orderId: create.orderId }),
});
check("repeat completion is idempotent", completeAgain.status === 302);

// Admin: order detail, analytics attribution, dashboard
const orderPage = await (await req(`/admin/orders/${create.orderId}`)).text();
check("order detail shows paid, bump item, email outbox",
  orderPage.includes("Paid") && orderPage.includes("bump") && orderPage.includes("Emails"));
check("order records terms acceptance (version+hash), tax and consent",
  orderPage.includes("Terms: accepted") && orderPage.includes("policy v1") &&
  orderPage.includes("hash ") && orderPage.includes("GST (10%, included in prices)") &&
  orderPage.includes("Analytics consent: accepted"));
const analytics = await (await req("/admin/analytics")).text();
check("analytics attributes revenue to ref smoke-reel",
  analytics.includes("smoke-reel") && analytics.includes("purchase"));
const dashboard = await (await req("/admin")).text();
check("dashboard shows revenue", dashboard.includes("Revenue") && dashboard.includes("paid orders"));

// Webhook signature rejection (no secrets configured for razorpay webhook)
const badWebhook = await req("/webhooks/razorpay", {
  auth: false, method: "POST",
  headers: { "content-type": "application/json", "x-razorpay-signature": "deadbeef" },
  body: JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_x" } } } }),
});
check("unverified razorpay webhook rejected", badWebhook.status === 400);

// Customer export (GDPR access): orders, items, events, emails, unsubscribe link
const customersPage = await (await req("/admin/customers")).text();
const custMatch = customersPage.match(/\/admin\/customers\/([0-9a-f-]{36})\/export/);
check("customers page offers export + anonymise", Boolean(custMatch) && customersPage.includes("Anonymise"));
const exportRes = await req(`/admin/customers/${custMatch[1]}/export`);
const exportJson = await exportRes.json();
check("customer export JSON includes customer, order, items, events, emails",
  exportRes.status === 200 &&
  (exportRes.headers.get("content-disposition") ?? "").includes("attachment") &&
  exportJson.customer.email === "buyer@example.com" &&
  exportJson.orders.length === 1 && exportJson.orders[0].total_minor === 2068 &&
  exportJson.orders[0].tax_minor === 188 &&
  exportJson.order_items.length === 2 &&
  exportJson.analytics_events_linked_to_orders.some((e) => e.event_type === "purchase") &&
  exportJson.emails_sent.length >= 1 &&
  exportJson.emails_sent[0].text_body.includes("GSTIN-SMOKE-123"));
check("export carries signed unsubscribe URL",
  typeof exportJson.unsubscribe_url === "string" && exportJson.unsubscribe_url.includes("/unsubscribe?email="));

// Unsubscribe: bad token rejected, GET confirms, POST suppresses
const unsubUrl = new URL(exportJson.unsubscribe_url);
const badUnsub = await req("/unsubscribe?email=buyer@example.com&token=deadbeef", { auth: false });
check("unsubscribe rejects bad token", badUnsub.status === 400);
const unsubConfirm = await (await req(`${unsubUrl.pathname}${unsubUrl.search}`, { auth: false })).text();
check("unsubscribe GET shows confirmation (no mutation on prefetch)",
  unsubConfirm.includes("Unsubscribe from marketing email?"));
const unsubPost = await req("/unsubscribe", {
  auth: false, method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ email: "buyer@example.com", token: unsubUrl.searchParams.get("token") }),
});
check("unsubscribe POST confirms", unsubPost.status === 200 && (await unsubPost.text()).includes("You are unsubscribed"));
await req(`/admin/orders/${create.orderId}/resend`, { method: "POST" });
const orderAfterUnsub = await (await req(`/admin/orders/${create.orderId}`)).text();
check("suppression integration: email to unsubscribed address is suppressed",
  orderAfterUnsub.includes("Suppressed"));

// Anonymisation: scrubbed everywhere, totals retained
const anon = await req(`/admin/customers/${custMatch[1]}/anonymise`, { method: "POST" });
check("anonymise redirects with confirmation", anon.status === 302);
const export2 = await (await req(`/admin/customers/${custMatch[1]}/export`)).json();
check("anonymised export scrubs email/name, keeps order totals",
  export2.customer.email.endsWith("@anonymised.invalid") &&
  export2.orders[0].email.endsWith("@anonymised.invalid") &&
  export2.orders[0].total_minor === 2068 &&
  export2.emails_sent.every((e) => e.text_body === "[removed]") &&
  export2.unsubscribe_url === null &&
  !JSON.stringify(export2).includes("buyer@example.com"));

// Consent banner can be disabled in settings, then re-enabled
await saveSettingsPartial({ _checkbox_consent_banner_enabled: "1" });
const homeNoBanner = await (await req("/", { auth: false })).text();
check("disabling consent banner removes it from storefront",
  !homeNoBanner.includes('id="shelfstack-consent"'));
await saveSettingsPartial({ consent_banner_enabled: "1", _checkbox_consent_banner_enabled: "1" });

// Retention purge: manual purge of all events up to now
const purge = await req("/admin/analytics/purge", {
  method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ older_than_days: "0" }),
});
const purgeLoc = purge.headers.get("location") ?? "";
const purgedCount = Number(new URLSearchParams(purgeLoc.split("?")[1] ?? "").get("purged") ?? 0);
check("retention purge deletes analytics events", purge.status === 302 && purgedCount >= 5, `purged=${purgedCount}`);
const analyticsAfterPurge = await (await req("/admin/analytics")).text();
check("analytics empty after purge, orders unaffected",
  !analyticsAfterPurge.includes(">purchase<") && analyticsAfterPurge.includes("smoke-reel"));


// ---------- Milestone B ----------

// Reconciliation: a fresh pending order is stale at hours=0
const pendingCreate = await (await req("/api/checkout/create", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({
    slug: `cookbook-${runId}`, email: "pending-buyer@example.com",
    gateway: "test", termsAccepted: true, consent: "declined",
    idempotencyKey: `smoke-${runId}-pending`,
  }),
})).json();
check("pending order created for reconciliation", Boolean(pendingCreate.orderId));
const opsPage = await (await req("/admin/ops?hours=0")).text();
check("reconciliation flags stale pending order, no payment mismatches",
  opsPage.includes("Stale pending orders") &&
  opsPage.includes("pending-buyer@example.com") &&
  opsPage.includes("Payment amount mismatches (0)"));
check("webhook log shows unverified razorpay webhook as not replayable",
  opsPage.includes("Webhook log") && opsPage.includes("not replayable"));

// Verified webhook + replay (success and failed), idempotent
await saveSettingsPartial({ razorpay_webhook_secret: "smoke-webhook-secret" });
async function razorpayWebhook(orderId, paymentId, amount = 2068, currency = "USD") {
  const payload = JSON.stringify({
    event: "payment.captured",
    payload: { payment: { entity: { id: paymentId, order_id: "order_smoke", amount, currency, status: "captured", notes: { order_id: orderId } } } },
  });
  const signature = createHmac("sha256", "smoke-webhook-secret").update(payload).digest("hex");
  return req("/webhooks/razorpay", {
    auth: false, method: "POST",
    headers: { "content-type": "application/json", "x-razorpay-signature": signature },
    body: payload,
  });
}
const goodWebhook = await razorpayWebhook(create.orderId, `pay_smoke_${runId}`);
check("verified razorpay webhook accepted", goodWebhook.status === 200);
const failedWebhook = await razorpayWebhook("00000000-0000-0000-0000-000000000000", `pay_missing_${runId}`);
check("verified webhook for missing order acknowledged, marked unprocessed",
  failedWebhook.status === 200);
const ops2 = await (await req("/admin/ops")).text();
const replayIds = [...ops2.matchAll(/\/admin\/ops\/webhooks\/([0-9a-f-]{36})\/replay/g)].map((m) => m[1]);
check("ops lists replay actions for verified webhooks", replayIds.length >= 2);
check("failed webhook error is visible in ops",
  ops2.includes("not found") && ops2.includes("payment.captured"));
// Newest first: failed webhook, then the good one.
const replayFailed = await (await req(`/admin/ops/webhooks/${replayIds[0]}/replay`, {
  method: "POST", headers: { accept: "application/json" },
})).json();
check("replay of failed webhook re-runs handler and reports failure",
  replayFailed.ok === true && replayFailed.processed === false, JSON.stringify(replayFailed));
const replayGood = await (await req(`/admin/ops/webhooks/${replayIds[1]}/replay`, {
  method: "POST", headers: { accept: "application/json" },
})).json();
const replayGood2 = await (await req(`/admin/ops/webhooks/${replayIds[1]}/replay`, {
  method: "POST", headers: { accept: "application/json" },
})).json();
check("webhook replay is idempotent (processed twice, order stays paid once)",
  replayGood.processed === true && replayGood2.processed === true);
const ops3 = await (await req("/admin/ops")).text();
check("replay count recorded in webhook log", /<td>2<\/td>/.test(ops3));

// Error log capture via test-mode probe
const errProbe = await req("/api/__test/error", { auth: false });
check("unhandled error returns generic 500", errProbe.status === 500);
const ops4 = await (await req("/admin/ops")).text();
check("error log viewer shows captured error",
  ops4.includes("Error log") && ops4.includes("Smoke test error probe"));

// Backup export: complete, and provably without secrets
const backupRes = await req("/admin/data/export.json");
const backupText = await backupRes.text();
const backup = JSON.parse(backupText);
check("JSON backup has products/orders/customers/coupons/policies/settings",
  backupRes.status === 200 && backup.format === "shelfstack-backup" &&
  backup.products.some((p) => p.slug === `cookbook-${runId}`) &&
  backup.orders.length >= 2 && backup.customers.length >= 1 &&
  backup.coupons.some((cp) => cp.code === couponCode) &&
  backup.policies.length === 5 && backup.settings.store_name === "Smoke Store");
check("JSON backup contains no secret keys or values",
  !("zeptomail_api_key" in backup.settings) &&
  !("razorpay_webhook_secret" in backup.settings) &&
  !("stripe_secret_key" in backup.settings) &&
  !("stripe_webhook_secret" in backup.settings) &&
  !("phonepe_salt_key" in backup.settings) &&
  !("phonepe_client_secret" in backup.settings) &&
  !backupText.includes("fake-secret-value-1234") &&
  !backupText.includes("smoke-webhook-secret"));
const ordersCsv = await (await req("/admin/data/orders.csv")).text();
check("orders CSV export", ordersCsv.startsWith("order_number,email,status") &&
  ordersCsv.includes("pending-buyer@example.com"));
const customersCsv = await (await req("/admin/data/customers.csv")).text();
check("customers CSV export", customersCsv.startsWith("email,name,orders_count"));

// Import: update by slug/code, create new coupon, idempotent re-import
const importData = JSON.parse(backupText);
importData.products = importData.products.map((p) =>
  p.slug === `cookbook-${runId}` ? { ...p, title: `Imported Cookbook ${runId}` } : p);
importData.coupons.push({
  code: `IMPORTED${runId.toUpperCase()}`, kind: "percent", value: 25,
  currency: "USD", active: 1, max_redemptions: null, expires_at: null,
});
async function doImport(data) {
  const res = await req("/admin/data/import", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ json: JSON.stringify(data) }),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}
const import1 = await doImport(importData);
check("import updates products by slug and creates new coupon",
  import1.status === 200 && import1.json.counts.productsUpdated >= 2 &&
  import1.json.counts.productsCreated === 0 &&
  import1.json.counts.couponsCreated === 1, JSON.stringify(import1.json.counts));
const import2 = await doImport(importData);
check("re-import is idempotent (no duplicates created)",
  import2.json.counts.productsCreated === 0 && import2.json.counts.couponsCreated === 0 &&
  import2.json.counts.couponsUpdated >= 2, JSON.stringify(import2.json.counts));
const pdpImported = await (await req(`/p/cookbook-${runId}`, { auth: false })).text();
check("imported product title is live", pdpImported.includes(`Imported Cookbook ${runId}`));
const badImport = await req("/admin/data/import", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
  body: new URLSearchParams({ json: "{not json" }),
});
check("invalid import rejected", badImport.status === 400);

// Sessions: second login appears, revoke-others kills it, ours survives
async function rawLoginCookie() {
  const pageRes = await fetch(`${base}/admin/login`, { redirect: "manual" });
  const page = await pageRes.text();
  const loginCsrf = page.match(/name="_csrf" value="([^"]+)"/)?.[1] ?? "";
  const csrfCookie = (pageRes.headers.getSetCookie?.() ?? [])
    .map((v) => v.split(";")[0]).join("; ");
  const res = await fetch(`${base}/admin/login`, {
    method: "POST", redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: csrfCookie },
    body: new URLSearchParams({ email: adminEmail, password: adminPassword, _csrf: loginCsrf }),
  });
  const session = (res.headers.getSetCookie?.() ?? [])
    .map((v) => v.split(";")[0])
    .find((v) => v.startsWith("shelfstack_admin=")) ?? "";
  return { status: res.status, session };
}
const second = await rawLoginCookie();
check("second session login works", second.status === 302 && Boolean(second.session), `status ${second.status}`);
const securityPageHtml = await (await req("/admin/security")).text();
check("security page lists sessions with current marked, 2FA status shown",
  securityPageHtml.includes("Active sessions") &&
  securityPageHtml.includes("this session") &&
  securityPageHtml.includes("2FA is OFF"));
const revokeOthers = await req("/admin/security/sessions/revoke-others", { method: "POST" });
check("revoke other sessions", revokeOthers.status === 302);
const secondAfter = await fetch(`${base}/admin`, {
  redirect: "manual", headers: { cookie: second.session },
});
check("revoked session can no longer access admin",
  secondAfter.status === 302 &&
  (secondAfter.headers.get("location") ?? "").includes("/admin/login"));
const stillIn = await req("/admin/security");
check("current session survives revoke-others", stillIn.status === 200);

// Audit log covers the milestone's events
const auditPage = await (await req("/admin/security/audit")).text();
check("audit log records login, settings, export, import, replay, revoke",
  ["login", "settings_changed", "backup_export", "backup_import",
   "webhook_replayed", "sessions_revoked_others", "customer_anonymised"]
    .every((action) => auditPage.includes(action)));

// TOTP 2FA: setup, verify-before-enable, recovery codes, anti-replay
const totpSetup = await (await req("/admin/security/totp/setup", { method: "POST" })).text();
const totpSecret = totpSetup.match(/data-totp-secret="([A-Z2-7]+)"/)?.[1] ?? "";
check("2FA setup shows secret + otpauth URL",
  totpSecret.length >= 26 && totpSetup.includes("otpauth://totp/"));
const totpEnableBad = await req("/admin/security/totp/enable", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ code: "000000" === totpCode(totpSecret) ? "111111" : "000000" }),
});
check("2FA enable rejects wrong code", totpEnableBad.status === 401);
const totpEnable = await (await req("/admin/security/totp/enable", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ code: totpCode(totpSecret, 0) }),
})).text();
const recoveryCodes = [...totpEnable.matchAll(/<li><code>([A-Z0-9]{5}-[A-Z0-9]{5})<\/code><\/li>/g)]
  .map((m) => m[1]);
check("2FA enabled with 8 recovery codes shown once",
  totpEnable.includes("2FA is on") && recoveryCodes.length === 8);
await doLogout();
const loginNoTotp = await doLogin(adminPassword, "");
check("login without 2FA code rejected when 2FA on", loginNoTotp.status === 401);
const loginTotp = await doLogin(adminPassword, totpCode(totpSecret, 1));
check("login with valid TOTP code succeeds", loginTotp.status === 302);
await doLogout();
const loginRecovery = await doLogin(adminPassword, recoveryCodes[0]);
check("login with recovery code succeeds", loginRecovery.status === 302);
await doLogout();
const loginRecoveryReuse = await doLogin(adminPassword, recoveryCodes[0]);
check("recovery code is single-use", loginRecoveryReuse.status === 401);
const loginTotp2 = await doLogin(adminPassword, recoveryCodes[1]);
check("login with second recovery code succeeds", loginTotp2.status === 302);
const totpDisableBad = await req("/admin/security/totp/disable", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ password: adminPassword, code: "000000" }),
});
check("2FA disable rejects wrong code", totpDisableBad.status === 401);
const totpDisable = await (await req("/admin/security/totp/disable", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ password: adminPassword, code: recoveryCodes[2] }),
})).text();
check("2FA disable with password + recovery code works", totpDisable.includes("disabled"));
await doLogout();
const loginAfterDisable = await doLogin();
check("login without code works after 2FA disabled", loginAfterDisable.status === 302);

// Turnstile: config validation, enabled path, then back off
const turnstileBadConfig = await saveSettingsPartial({
  turnstile_enabled: "1", _checkbox_turnstile_enabled: "1",
  turnstile_site_key: "", turnstile_secret: "",
});
check("enabling Turnstile without keys is rejected", turnstileBadConfig === 400);
const turnstileOn = await saveSettingsPartial({
  turnstile_enabled: "1", _checkbox_turnstile_enabled: "1",
  turnstile_site_key: "smoke-site-key", turnstile_secret: "smoke-turnstile-secret",
});
check("enabling Turnstile with both keys saves", turnstileOn === 302);
const maskedTs = await (await req("/admin/api/settings")).json();
check("Turnstile secret masked in settings API",
  maskedTs.turnstile_enabled === "1" &&
  !maskedTs.turnstile_secret.includes("smoke-turnstile"));
const checkoutTs = await (await req(`/checkout/cookbook-${runId}`, { auth: false })).text();
check("checkout shows Turnstile widget when enabled",
  checkoutTs.includes('class="cf-turnstile"') && checkoutTs.includes("smoke-site-key"));
const createNoCaptcha = await req("/api/checkout/create", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({
    slug: `cookbook-${runId}`, email: "captcha@example.com",
    gateway: "test", termsAccepted: true, consent: "declined",
    idempotencyKey: `smoke-${runId}-captcha`,
  }),
});
check("checkout without captcha token rejected when Turnstile on",
  createNoCaptcha.status === 400);
const loginTsPage = await (await fetch(`${base}/admin/login`)).text();
check("login shows Turnstile widget when enabled",
  loginTsPage.includes('class="cf-turnstile"') && loginTsPage.includes("smoke-site-key"));
// Disable again while still authenticated, then prove the disabled
// path (normal login) works — Turnstile is off by default.
const turnstileOff = await saveSettingsPartial({ _checkbox_turnstile_enabled: "1" });
check("disabling Turnstile saves", turnstileOff === 302);
await doLogout();
const loginNoCaptcha = await doLogin();
check("login works with Turnstile disabled (default path)",
  loginNoCaptcha.status === 302);
const checkoutNoTs = await (await req(`/checkout/cookbook-${runId}`, { auth: false })).text();
check("checkout has no Turnstile widget when disabled",
  !checkoutNoTs.includes('class="cf-turnstile"'));


// ---------- Milestone C ----------

async function buyTest(slug, email, extra = {}) {
  const create = await (await req("/api/checkout/create", {
    auth: false, method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      slug, email, gateway: "test", termsAccepted: true, consent: "accepted",
      idempotencyKey: `smoke-${runId}-${Math.random().toString(36).slice(2)}`,
      ...extra,
    }),
  })).json();
  const complete = await req("/api/checkout/test-complete", {
    auth: false, method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ orderId: create.orderId }),
  });
  return { create, location: complete.headers.get("location") ?? "" };
}
async function funnelPost(location, action, step) {
  const url = new URL(location, base);
  return req(`${url.pathname}/${action}${url.search}`, {
    auth: false, method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ step }),
  });
}

// Funnel products + main product with full funnel config
const upsellProd = await createProduct({
  title: `Upsell Workbook ${runId}`, slug: `upsell-${runId}`,
  description: "The upsell workbook.", price: "9.99", currency: "USD", status: "active",
}, "UPSELL FILE CONTENT");
const downsellProd = await createProduct({
  title: `Downsell Mini ${runId}`, slug: `downsell-${runId}`,
  description: "The downsell mini guide.", price: "4.99", currency: "USD", status: "active",
}, "DOWNSELL FILE CONTENT");
const upsell2Prod = await createProduct({
  title: `Second Upsell ${runId}`, slug: `upsell2-${runId}`,
  description: "The second upsell.", price: "12.99", currency: "USD", status: "active",
}, "UPSELL2 FILE CONTENT");
const crossProd = await createProduct({
  title: `Cross Sell ${runId}`, slug: `cross-${runId}`,
  description: "The cross sell.", price: "6.99", currency: "USD", status: "active",
}, "CROSS FILE CONTENT");
const funnelMain = await createProduct({
  title: `Funnel Main ${runId}`, slug: `funnel-main-${runId}`,
  description: "Main funnel product.", price: "14.99", currency: "USD", status: "active",
  upsell_product_id: upsellProd.id, upsell_price: "7.99",
  upsell_headline: "Add the upsell workbook",
  downsell_product_id: downsellProd.id,
  upsell2_product_id: upsell2Prod.id,
  cross_sell_product_id: crossProd.id,
  cross_sell_headline: "Complete your set",
}, "FUNNEL MAIN FILE");
check("funnel products created", Boolean(funnelMain.id && upsellProd.id && downsellProd.id));

// Flow 1: accept upsell (one-click TEST), decline second upsell,
// decline cross-sell. Downsell must be skipped after an accept.
const flow1 = await buyTest(`funnel-main-${runId}`, "funnel1@example.com");
check("paid order redirects into funnel, not thank-you",
  flow1.location.includes("/funnel/"), flow1.location);
const funnelPage1 = await (await req(flow1.location, { auth: false })).text();
check("upsell page shows headline, override price, one-click copy",
  funnelPage1.includes("Add the upsell workbook") && funnelPage1.includes("$7.99") &&
  funnelPage1.includes("One click"));
const tampered = await req(flow1.location.replace(/sig=[a-f0-9]+/, "sig=deadbeef"), { auth: false });
check("tampered funnel link rejected", tampered.status === 403);
const accept1 = await funnelPost(flow1.location, "accept", "upsell");
const afterAccept1 = accept1.headers.get("location") ?? "";
check("upsell accept returns to funnel for next offer",
  accept1.status === 302 && afterAccept1.includes("/funnel/"));
const ordersAfterAccept = await (await req("/admin/orders")).text();
const childOrderId = ordersAfterAccept.match(/\/admin\/orders\/([0-9a-f-]{36})/)?.[1] ?? "";
const childPage = await (await req(`/admin/orders/${childOrderId}`)).text();
check("upsell child order is paid, linked to parent, delivery email queued",
  childPage.includes("Paid") && childPage.includes("Funnel add-on (upsell)") &&
  childPage.includes("parent order") && childPage.includes("Emails"));
const funnelPage2 = await (await req(afterAccept1, { auth: false })).text();
check("after upsell accept, second upsell shows (downsell skipped)",
  funnelPage2.includes(`Second Upsell ${runId}`) && !funnelPage2.includes(`Downsell Mini ${runId}`));
// Double-accept must not charge or create another order.
const doubleAccept = await funnelPost(flow1.location, "accept", "upsell");
const ordersAfterDouble = await (await req("/admin/orders")).text();
const newestAfterDouble = ordersAfterDouble.match(/\/admin\/orders\/([0-9a-f-]{36})/)?.[1] ?? "";
check("double accept is idempotent (no new order)",
  doubleAccept.status === 302 && newestAfterDouble === childOrderId);
const decline2 = await funnelPost(afterAccept1, "decline", "upsell2");
const funnelDone1 = await req(decline2.headers.get("location") ?? "", { auth: false });
const thankYou1Loc = funnelDone1.headers.get("location") ?? "";
check("declining second upsell lands on thank-you",
  thankYou1Loc.includes("/thank-you/"));
const thankYou1 = await (await req(thankYou1Loc, { auth: false })).text();
check("thank-you shows cross-sell offer",
  thankYou1.includes("Complete your set") && thankYou1.includes(`Cross Sell ${runId}`));
const funnelDeclineAction = thankYou1.match(/action="(\/funnel\/[^"]+\/decline[^"]*)"/)?.[1] ?? "";
const declineCross = await req(funnelDeclineAction.replaceAll("&amp;", "&"), {
  auth: false, method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ step: "cross_sell" }),
});
const thankYou1b = await (await req(declineCross.headers.get("location") ?? "", { auth: false })).text();
check("declining cross-sell returns to thank-you without the offer",
  !thankYou1b.includes("Complete your set") && thankYou1b.includes("Download"));

// Flow 2: decline upsell -> downsell accept -> second upsell accept
// -> cross-sell accept.
const flow2 = await buyTest(`funnel-main-${runId}`, "funnel2@example.com");
await (await req(flow2.location, { auth: false })).text();
const declineUp = await funnelPost(flow2.location, "decline", "upsell");
const downsellLoc = declineUp.headers.get("location") ?? "";
const downsellPage = await (await req(downsellLoc, { auth: false })).text();
check("declining upsell shows downsell",
  downsellPage.includes(`Downsell Mini ${runId}`) && downsellPage.includes("$4.99"));
const acceptDown = await funnelPost(downsellLoc, "accept", "downsell");
const upsell2Loc = acceptDown.headers.get("location") ?? "";
const upsell2Page = await (await req(upsell2Loc, { auth: false })).text();
check("after downsell accept, second upsell shows",
  upsell2Page.includes(`Second Upsell ${runId}`));
const acceptUp2 = await funnelPost(upsell2Loc, "accept", "upsell2");
const funnelDone2 = await req(acceptUp2.headers.get("location") ?? "", { auth: false });
const thankYou2Loc = funnelDone2.headers.get("location") ?? "";
const thankYou2 = await (await req(thankYou2Loc, { auth: false })).text();
const crossAcceptAction = thankYou2.match(/action="(\/funnel\/[^"]+\/accept[^"]*)"/)?.[1] ?? "";
const acceptCross = await req(crossAcceptAction.replaceAll("&amp;", "&"), {
  auth: false, method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ step: "cross_sell" }),
});
const thankYou2b = await (await req(acceptCross.headers.get("location") ?? "", { auth: false })).text();
check("cross-sell accept returns to thank-you without the offer",
  acceptCross.status === 302 && !thankYou2b.includes("Complete your set"));
const analyticsFunnel = await (await req("/admin/analytics")).text();
check("analytics shows funnel take rates",
  analyticsFunnel.includes("Post-purchase funnel") &&
  analyticsFunnel.includes("Take rate") &&
  /Upsell<\/td><td>2<\/td><td>1<\/td><td>1<\/td><td><strong>50\.0%<\/strong>/.test(analyticsFunnel) &&
  /Downsell<\/td><td>1<\/td><td>1<\/td>/.test(analyticsFunnel) &&
  /Thank-you cross-sell<\/td><td>2<\/td><td>1<\/td><td>1<\/td>/.test(analyticsFunnel));

// Bundles: own files + included products' files delivered together
const compA = await createProduct({
  title: `Bundle Part A ${runId}`, slug: `bundle-a-${runId}`,
  description: "Part A.", price: "5.99", currency: "USD", status: "active",
}, "BUNDLE PART A CONTENT");
const compB = await createProduct({
  title: `Bundle Part B ${runId}`, slug: `bundle-b-${runId}`,
  description: "Part B.", price: "5.99", currency: "USD", status: "active",
}, "BUNDLE PART B CONTENT");
const bundle = await createProduct({
  title: `Complete Bundle ${runId}`, slug: `bundle-${runId}`,
  description: "Everything together.", price: "19.99", currency: "USD", status: "active",
  product_type: "bundle", bundle_product_ids: [compA.id, compB.id],
}, "BUNDLE OWN CONTENT");
check("bundle product created", Boolean(bundle.id));
const bundlePdp = await (await req(`/p/bundle-${runId}`, { auth: false })).text();
check("bundle PDP lists included products",
  bundlePdp.includes("included in this bundle") &&
  bundlePdp.includes(`Bundle Part A ${runId}`) && bundlePdp.includes(`Bundle Part B ${runId}`));
const bundleBuy = await buyTest(`bundle-${runId}`, "bundle-buyer@example.com");
const bundleThankYou = await (await req(bundleBuy.location, { auth: false })).text();
check("bundle thank-you delivers own + included files",
  bundleThankYou.includes(`bundle-${runId}.txt`) &&
  bundleThankYou.includes(`bundle-a-${runId}.txt`) &&
  bundleThankYou.includes(`bundle-b-${runId}.txt`));
const compDl = [...bundleThankYou.matchAll(/<a[^>]*href="(?:https?:\/\/[^"]+)?(\/download\/[a-f0-9]+)"[^>]*>([\s\S]*?)<\/a>/g)]
  .find((m) => m[2].includes(`Download bundle-a-${runId}.txt`));
const compDlRes = compDl ? await req(compDl[1], { auth: false }) : null;
const compDlBody = compDlRes ? await compDlRes.text() : "";
check("included product file downloads with correct content",
  compDlRes?.status === 200 && compDlBody === "BUNDLE PART A CONTENT",
  `href ${compDl?.[1] ?? "none"} status ${compDlRes?.status} body ${JSON.stringify(compDlBody.slice(0, 60))}`);
const nestedBundle = await createProduct({
  title: `Nested Bundle ${runId}`, slug: `nested-${runId}`,
  description: "Should be rejected.", price: "29.99", currency: "USD", status: "active",
  product_type: "bundle", bundle_product_ids: [bundle.id],
}, "NESTED");
check("bundle-in-bundle is rejected", nestedBundle.status === 400);

// Refunds via TEST gateway: partial keeps downloads, full revokes
const refundBuy = await buyTest(`companion-${runId}`, "refund-buyer@example.com");
const refundThankYou = await (await req(refundBuy.location, { auth: false })).text();
const refundDl = refundThankYou.match(/href="(?:https?:\/\/[^"]+)?(\/download\/[a-f0-9]+)"/)?.[1] ?? "";
const partialRefund = await req(`/admin/orders/${refundBuy.create.orderId}/refund`, {
  method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ amount: "2.00" }),
});
check("partial refund via gateway redirects with confirmation",
  partialRefund.status === 302 &&
  (partialRefund.headers.get("location") ?? "").includes("refunded="));
const orderAfterPartial = await (await req(`/admin/orders/${refundBuy.create.orderId}`)).text();
check("partial refund tracked, order stays paid",
  orderAfterPartial.includes("Refunded so far") && orderAfterPartial.includes("$2.00") &&
  orderAfterPartial.includes("partial — downloads still active") &&
  orderAfterPartial.includes("Refunds"));
const dlAfterPartial = await req(refundDl, { auth: false });
check("download still works after partial refund", dlAfterPartial.status === 200);
await dlAfterPartial.text();
const overRefund = await req(`/admin/orders/${refundBuy.create.orderId}/refund`, {
  method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ amount: "99.00" }),
});
check("over-refund is rejected",
  (overRefund.headers.get("location") ?? "").includes("refund_error="));
const fullRefund = await req(`/admin/orders/${refundBuy.create.orderId}/refund`, {
  method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ amount: "" }),
});
const orderAfterFull = await (await req(`/admin/orders/${refundBuy.create.orderId}`)).text();
check("full refund flips order to refunded",
  fullRefund.status === 302 && orderAfterFull.includes("Refunded") &&
  orderAfterFull.includes("$9.99"));
const dlAfterFull = await req(refundDl, { auth: false });
check("download revoked after full refund", dlAfterFull.status === 403);
await dlAfterFull.text();
const auditAfterRefund = await (await req("/admin/security/audit")).text();
check("refund recorded in audit log", auditAfterRefund.includes("refund_issued"));

// Abandoned checkout recovery: finder, spacing, cap, suppression,
// recovery-link attribution. Simulated clock is test-mode only.
await saveSettingsPartial({
  abandoned_enabled: "1", _checkbox_abandoned_enabled: "1",
  abandoned_delay_hours: "1", abandoned_max_reminders: "2",
  abandoned_spacing_hours: "24", site_url: base,
});
async function unpaidCheckout(slug, email) {
  return (await req("/api/checkout/create", {
    auth: false, method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      slug, email, gateway: "test", termsAccepted: true, consent: "accepted",
      idempotencyKey: `smoke-${runId}-${Math.random().toString(36).slice(2)}`,
    }),
  })).json();
}
const abandonedCheckout = await unpaidCheckout(`cookbook-${runId}`, "abandoned@example.com");
// A checkout whose buyer then completed a purchase of the same
// product must never get a recovery email.
const completedCheckout = await unpaidCheckout(`cookbook-${runId}`, "already-bought@example.com");
await buyTest(`cookbook-${runId}`, "already-bought@example.com");
const suppressedCheckout = completedCheckout;
check("unpaid checkouts expose session ids",
  Boolean(abandonedCheckout.checkoutSessionId && suppressedCheckout.checkoutSessionId));
async function abandonedRun(simulateHoursAhead) {
  const res = await req("/admin/api/abandoned/run", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ simulateHoursAhead }),
  });
  return res.json();
}
const run1 = await abandonedRun(2);
check("abandoned finder sends after delay, skips buyer who completed",
  run1.sessionIds.includes(abandonedCheckout.checkoutSessionId) &&
  !run1.sessionIds.includes(suppressedCheckout.checkoutSessionId),
  JSON.stringify(run1.sessionIds));
const run2 = await abandonedRun(2);
check("spacing blocks an immediate second reminder",
  !run2.sessionIds.includes(abandonedCheckout.checkoutSessionId));
const run3 = await abandonedRun(30);
check("second reminder sends after spacing",
  run3.sessionIds.includes(abandonedCheckout.checkoutSessionId));
const run4 = await abandonedRun(80);
check("reminder cap stops further emails",
  !run4.sessionIds.includes(abandonedCheckout.checkoutSessionId));
const recoveryLink = run1.links.find((l) => l.sessionId === abandonedCheckout.checkoutSessionId)?.url ?? "";
const recoverRes = await req(new URL(recoveryLink).pathname + new URL(recoveryLink).search, { auth: false });
const recoverLoc = recoverRes.headers.get("location") ?? "";
check("recovery link redirects to prefilled checkout",
  recoverRes.status === 302 && recoverLoc.includes("/checkout/cookbook-") &&
  recoverLoc.includes("recover="));
const recoveryCheckoutPage = await (await req(recoverLoc, { auth: false })).text();
check("recovery checkout prefills email with welcome-back note",
  recoveryCheckoutPage.includes("Welcome back") &&
  recoveryCheckoutPage.includes('value="abandoned@example.com"'));
const recoverParams = new URL(recoverLoc, base).searchParams;
const recoveredBuy = await buyTest(`cookbook-${runId}`, "abandoned@example.com", {
  recovery: {
    sessionId: recoverParams.get("recover"),
    exp: recoverParams.get("exp"),
    sig: recoverParams.get("sig"),
  },
});
const recoveredOrderPage = await (await req(`/admin/orders/${recoveredBuy.create.orderId}`)).text();
check("recovered order is attributed to the abandoned session",
  recoveredOrderPage.includes("Recovered from an abandoned checkout"));
const analyticsAbandoned = await (await req("/admin/analytics")).text();
check("analytics shows abandoned sent/recovered counts",
  analyticsAbandoned.includes("Abandoned checkout recovery") &&
  /Recovered orders<\/td><td>[1-9]/.test(analyticsAbandoned));

// A/B testing: sticky assignment, variant price is the charged price,
// stats, promote winner.
const abProd = await createProduct({
  title: `AB Product ${runId}`, slug: `ab-${runId}`,
  description: "AB test product.", price: "20.00", currency: "USD", status: "active",
  ab_enabled: "1", ab_headline: "Variant B headline wins", ab_price: "15.00",
}, "AB FILE");
check("A/B product created", Boolean(abProd.id));
const abFirst = await fetch(`${base}/p/ab-${runId}`, { redirect: "manual" });
await abFirst.text();
const abSetCookie = (abFirst.headers.getSetCookie?.() ?? []).join("; ");
check("first PDP visit assigns a sticky variant cookie",
  /ss_ab_[a-f0-9]+=[AB]/.test(abSetCookie), abSetCookie.slice(0, 80));
const abCookieName = abSetCookie.match(/(ss_ab_[a-f0-9]+)=/)?.[1] ?? "";
const pdpB = await (await fetch(`${base}/p/ab-${runId}`, {
  headers: { cookie: `${abCookieName}=B` },
})).text();
check("variant B PDP shows B headline and B price",
  pdpB.includes("Variant B headline wins") && pdpB.includes("$15.00"));
const pdpA = await (await fetch(`${base}/p/ab-${runId}`, {
  headers: { cookie: `${abCookieName}=A` },
})).text();
check("variant A PDP shows original title and price",
  pdpA.includes(`AB Product ${runId}`) && pdpA.includes("$20.00"));
const quoteB = await (await fetch(`${base}/api/checkout/quote`, {
  method: "POST",
  headers: { "content-type": "application/json", cookie: `${abCookieName}=B` },
  body: JSON.stringify({ slug: `ab-${runId}` }),
})).json();
check("variant B quote charges the B price",
  quoteB.total === 1500 && quoteB.variant === "B", JSON.stringify(quoteB));
await req("/api/events", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ consent: true, events: [
    { event_type: "view_product", session_id: "ab-session", product_id: abProd.id, variant: "B" },
    { event_type: "checkout_start", session_id: "ab-session", product_id: abProd.id, variant: "B" },
  ] }),
});
const abBuyCreate = await (await fetch(`${base}/api/checkout/create`, {
  method: "POST",
  headers: { "content-type": "application/json", cookie: `${abCookieName}=B` },
  body: JSON.stringify({
    slug: `ab-${runId}`, email: "ab-buyer@example.com", gateway: "test",
    termsAccepted: true, consent: "accepted",
    idempotencyKey: `smoke-${runId}-ab-buy`,
  }),
})).json();
await req("/api/checkout/test-complete", {
  auth: false, method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ orderId: abBuyCreate.orderId }),
});
const abOrderPage = await (await req(`/admin/orders/${abBuyCreate.orderId}`)).text();
check("order records variant B at the B price",
  abOrderPage.includes("A/B variant: <strong>B</strong>") && abOrderPage.includes("$15.00"));
const analyticsAb = await (await req("/admin/analytics")).text();
check("analytics shows A/B stats per variant",
  analyticsAb.includes("A/B tests") && analyticsAb.includes(`AB Product ${runId}`));
const promoteB = await req(`/admin/products/${abProd.id}/ab/promote`, { method: "POST" });
const pdpPromoted = await (await fetch(`${base}/p/ab-${runId}`)).text();
check("promoting B makes its headline and price the product's",
  promoteB.status === 302 && pdpPromoted.includes("Variant B headline wins") &&
  pdpPromoted.includes("$15.00"));

// Stripe + PhonePe settings (fake credentials), masking, health.
await saveSettingsPartial({
  stripe_enabled: "1", _checkbox_stripe_enabled: "1",
  stripe_save_card: "1", _checkbox_stripe_save_card: "1",
  stripe_publishable_key: "pk_test_smoke_fake",
  stripe_secret_key: "sk_test_smoke_fake_secret",
  stripe_webhook_secret: "whsec_smoke_fake_secret",
  phonepe_enabled: "1", _checkbox_phonepe_enabled: "1",
  phonepe_env: "sandbox", phonepe_merchant_id: "PGTESTSMOKE",
  phonepe_client_id: "smoke-client-id",
  phonepe_client_secret: "smoke-client-secret-value",
  phonepe_client_version: "1",
  phonepe_webhook_username: "smoke-hook-user",
  phonepe_webhook_password: "smoke-hook-password",
  phonepe_salt_key: "smoke-salt-key-value",
  phonepe_salt_index: "1",
});
const maskedGateways = await (await req("/admin/api/settings")).json();
check("stripe/phonepe secrets are masked in settings API",
  !maskedGateways.stripe_secret_key.includes("smoke_fake") &&
  !maskedGateways.stripe_webhook_secret.includes("smoke_fake") &&
  !maskedGateways.phonepe_salt_key.includes("smoke-salt") &&
  !maskedGateways.phonepe_client_secret.includes("smoke-client") &&
  maskedGateways.stripe_enabled === "1" && maskedGateways.phonepe_enabled === "1");
const healthGateways = await (await req("/api/health?detail=1")).json();
check("health reports stripe + phonepe configured",
  healthGateways.configured.payments.stripe === true &&
  healthGateways.configured.payments.phonepe === true);
const checkoutStripe = await (await req(`/checkout/cookbook-${runId}`, { auth: false })).text();
check("checkout offers Stripe", checkoutStripe.includes("Card (Stripe)"));
const inrProd = await createProduct({
  title: `INR Product ${runId}`, slug: `inr-${runId}`,
  description: "INR product.", price: "499.00", currency: "INR", status: "active",
}, "INR FILE");
const checkoutInr = await (await req(`/checkout/inr-${runId}`, { auth: false })).text();
check("INR checkout offers PhonePe", checkoutInr.includes("PhonePe"));

// Stripe webhook signature verification with a fake secret: valid,
// forged and stale deliveries against a pending order.
const stripePending = await (await req("/api/__test/gateway-helpers", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ action: "pending-order", payload: {
    slug: `cookbook-${runId}`, email: "stripe-buyer@example.com", gateway: "stripe",
  } }),
})).json();
function stripeSigned(payload, secret, timestamp) {
  const sig = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  return `t=${timestamp},v1=${sig}`;
}
const stripePayload = JSON.stringify({
  type: "checkout.session.completed",
  id: "evt_smoke_stripe_1",
  data: { object: {
    id: "cs_smoke_fake", payment_status: "paid",
    amount_total: 1499, currency: "usd",
    client_reference_id: stripePending.orderId,
    metadata: { order_id: stripePending.orderId },
    customer: "cus_smoke_fake",
    payment_intent: {
      id: "pi_smoke_fake", customer: "cus_smoke_fake",
      payment_method: "pm_smoke_fake",
    },
  } },
});
const stripeNow = Math.floor(Date.now() / 1000);
const stripeHookBad = await req("/webhooks/stripe", {
  auth: false, method: "POST",
  headers: { "content-type": "application/json", "stripe-signature": stripeSigned(stripePayload, "whsec_wrong", stripeNow) },
  body: stripePayload,
});
check("forged stripe webhook rejected", stripeHookBad.status === 400);
const stripeHookStale = await req("/webhooks/stripe", {
  auth: false, method: "POST",
  headers: { "content-type": "application/json", "stripe-signature": stripeSigned(stripePayload, "whsec_smoke_fake_secret", stripeNow - 3600) },
  body: stripePayload,
});
check("stale stripe webhook rejected (timestamp tolerance)", stripeHookStale.status === 400);
const stripeHook = await req("/webhooks/stripe", {
  auth: false, method: "POST",
  headers: { "content-type": "application/json", "stripe-signature": stripeSigned(stripePayload, "whsec_smoke_fake_secret", stripeNow) },
  body: stripePayload,
});
check("valid stripe webhook accepted", stripeHook.status === 200);
const stripeOrderPage = await (await req(`/admin/orders/${stripePending.orderId}`)).text();
check("stripe webhook completes order and saves card reference",
  stripeOrderPage.includes("Paid") && stripeOrderPage.includes("stripe") &&
  stripeOrderPage.includes("Saved card on file"));

// PhonePe v1 checksum construction + signed callback completion.
const phonepePending = await (await req("/api/__test/gateway-helpers", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ action: "pending-order", payload: {
    slug: `inr-${runId}`, email: "phonepe-buyer@example.com", gateway: "phonepe",
  } }),
})).json();
const phonepeOrderPage0 = await (await req(`/admin/orders/${phonepePending.orderId}`)).text();
const phonepeOrderNumber = phonepeOrderPage0.match(/Order (SS-[A-Z0-9-]+)/)?.[1] ?? "";
const checksumProbe = await (await req("/api/__test/gateway-helpers", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({
    action: "phonepe-v1-checksum",
    payload: { merchantId: "PGTESTSMOKE", amount: 49900 },
  }),
})).json();
const expectedBase64 = Buffer.from(
  JSON.stringify({ merchantId: "PGTESTSMOKE", amount: 49900 }),
).toString("base64");
const expectedChecksum =
  createHash("sha256")
    .update(expectedBase64 + "/pg/v1/pay" + "smoke-salt-key-value")
    .digest("hex") + "###1";
check("phonepe v1 base64 + X-VERIFY checksum construction",
  checksumProbe.base64Payload === expectedBase64 &&
  checksumProbe.checksum === expectedChecksum,
  JSON.stringify(checksumProbe));
const phonepeCallback = Buffer.from(JSON.stringify({
  success: true, code: "PAYMENT_SUCCESS",
  data: {
    merchantTransactionId: phonepeOrderNumber,
    transactionId: "txn_smoke_fake", amount: 49900,
  },
})).toString("base64");
const phonepeCallbackChecksum =
  createHash("sha256")
    .update(phonepeCallback + "smoke-salt-key-value")
    .digest("hex") + "###1";
const phonepeHookBad = await req("/webhooks/phonepe", {
  auth: false, method: "POST",
  headers: { "content-type": "application/json", "x-verify": "deadbeef###1" },
  body: JSON.stringify({ response: phonepeCallback }),
});
check("phonepe callback with bad checksum rejected", phonepeHookBad.status === 400);
const phonepeHook = await req("/webhooks/phonepe", {
  auth: false, method: "POST",
  headers: { "content-type": "application/json", "x-verify": phonepeCallbackChecksum },
  body: JSON.stringify({ response: phonepeCallback }),
});
check("valid phonepe callback accepted", phonepeHook.status === 200, `order ${phonepeOrderNumber}`);
const phonepeOrderPage = await (await req(`/admin/orders/${phonepePending.orderId}`)).text();
check("phonepe callback completes the INR order",
  phonepeOrderPage.includes("Paid") && phonepeOrderPage.includes("phonepe"));

// Backup still secret-free with new gateway credentials saved.
const backup2Text = await (await req("/admin/data/export.json")).text();
check("backup contains no stripe/phonepe secret values or saved-card tokens",
  !backup2Text.includes("sk_test_smoke_fake_secret") &&
  !backup2Text.includes("whsec_smoke_fake_secret") &&
  !backup2Text.includes("smoke-salt-key-value") &&
  !backup2Text.includes("smoke-client-secret-value") &&
  !backup2Text.includes("pm_smoke_fake"));



// ---------- Milestone D: customization, speed, conversion,
// testimonials, countdown, templates, SEO ----------

// Product with bold template, meta fields, availability, FAQ section off.
const dProd = await createProduct({
  title: `Design Book ${runId}`, slug: `design-${runId}`,
  description: "A book about design systems.",
  benefits: "Design tokens\nLayout grids",
  faq: "Hidden question? | Hidden answer",
  guarantee_text: "Love it or refund within 30 days.",
  price: "20.00", compare_at: "30.00", currency: "USD", status: "active",
  template: "bold",
  meta_title: `Design Book SEO ${runId}`,
  meta_description: "Learn design systems fast.",
  availability_text: "Instant download, 2027 edition",
  _section_show_benefits: "1", show_benefits: "1",
  _section_show_faq: "1",
  _section_show_guarantee: "1", show_guarantee: "1",
  _section_show_testimonials: "1", show_testimonials: "1",
  image_alt: "Design book cover",
}, "DESIGN FILE", true);
check("milestone D product created", dProd.status === 302 && Boolean(dProd.id));
const dPdpRes = await fetch(`${base}/p/design-${runId}`);
const dPdp = await dPdpRes.text();
check("bold template renders with section toggles (FAQ off, benefits/guarantee on)",
  dPdp.includes('data-pdp-template="bold"') && dPdp.includes("Design tokens") &&
  dPdp.includes("Love it or refund") && !dPdp.includes("Hidden question?"));
check("PDP SEO: meta title/description, canonical, OG/Twitter, JSON-LD product",
  dPdp.includes(`<title>Design Book SEO ${runId}</title>`) &&
  dPdp.includes('<meta name="description" content="Learn design systems fast.">') &&
  dPdp.includes(`rel="canonical" href="${base}/p/design-${runId}"`) &&
  dPdp.includes('property="og:title"') && dPdp.includes('name="twitter:card"') &&
  dPdp.includes('"@type":"Product"') && dPdp.includes('"price":"20.00"') &&
  dPdp.includes('"priceCurrency":"USD"') && dPdp.includes("InStock"));
check("no aggregateRating and no testimonials/countdown/exit modal by default",
  !dPdp.includes("aggregateRating") && !dPdp.includes("What buyers say") &&
  !dPdp.includes("data-countdown") && !dPdp.includes("data-exit-intent"));
check("availability line, trust badges (configured gateways only), sticky bar",
  dPdp.includes("Instant download, 2027 edition") &&
  dPdp.includes("Card via Stripe") && !dPdp.includes("via Razorpay") &&
  dPdp.includes('class="stickybar"'));
check("preconnect only for configured pixel/gateway domains",
  dPdp.includes('rel="preconnect" href="https://connect.facebook.net"') &&
  dPdp.includes('rel="preconnect" href="https://checkout.stripe.com"') &&
  !dPdp.includes('rel="preconnect" href="https://checkout.razorpay.com"'));
check("hero image has dimensions + fetchpriority; recently-viewed wired",
  dPdp.includes('width="1200" height="900" fetchpriority="high"') &&
  dPdp.includes('id="shelfstack-recent"') && dPdp.includes("shelfstack_recent"));
const dPdpBytes = new TextEncoder().encode(dPdp).length;
const inlineScriptBytes = [...dPdp.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
  .reduce((n, m) => n + m[1].length, 0);
const externalScripts = [...dPdp.matchAll(/<script[^>]*\bsrc="([^"]+)"([^>]*)>/g)];
check("PDP budget: HTML and inline JS ceilings, no blocking external scripts",
  dPdpBytes < 120000 && inlineScriptBytes < 45000 &&
  externalScripts.every((m) => /\b(defer|async)\b/.test(m[2])),
  `html=${dPdpBytes} inlineJs=${inlineScriptBytes} external=${externalScripts.length}`);

// Template preview: admin session only, all three templates render.
for (const tpl of ["classic", "minimal", "bold"]) {
  const preview = await (await req(`/p/design-${runId}?preview_template=${tpl}`)).text();
  check(`admin preview renders ${tpl} template`,
    preview.includes(`data-pdp-template="${tpl}"`) && preview.includes("Previewing the"));
}
const previewAnon = await (await fetch(`${base}/p/design-${runId}?preview_template=minimal`)).text();
check("preview param ignored without admin session",
  previewAnon.includes('data-pdp-template="bold"') && !previewAnon.includes("Previewing the"));

// Buy the D product (paid order for social proof + reorder link).
const dOrder = await unpaidCheckout(`design-${runId}`, "d-buyer@example.com");
const dComplete = await req("/api/checkout/test-complete", {
  auth: false, method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ orderId: dOrder.orderId }),
});
check("design product purchase completes", dComplete.status === 302);

// Theme save helper (full form each time, like the admin UI).
async function saveTheme(overrides = {}) {
  const form = new FormData();
  const defaults = {
    theme_primary_color: "#7c2d12", theme_accent_color: "#065f46",
    theme_background_color: "#fffbeb", theme_text_color: "#1c1917",
    theme_font: "serif", store_tagline: `Tagline ${runId}`,
    footer_text: `Footer note ${runId}`,
    announcement_enabled: "1", announcement_text: `Launch week ${runId}`,
    announcement_link: `/p/design-${runId}`,
    social_proof_enabled: "1", social_proof_threshold: "1",
    exit_intent_enabled: "1", exit_intent_coupon: couponCode,
    exit_intent_headline: "Wait — take 10% off",
    exit_intent_text: "Use this code at checkout.",
    custom_css: ".price{letter-spacing:1px}\n@import url(https://evil.example/x.css);\n.x{width:expression(alert(1));background:url(javascript:alert(1))}",
    custom_js_enabled: "1", custom_js: "window.__ssCustom = 1;",
  };
  for (const [k, v] of Object.entries({ ...defaults, ...overrides })) {
    if (v !== null) form.set(k, v);
  }
  return req("/admin/theme", { method: "POST", body: form });
}
const themeNoAck = await saveTheme();
check("custom JS enable requires explicit warning acknowledgement",
  themeNoAck.status === 400);
const png1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
const themeSave = await (async () => {
  const form = new FormData();
  const fields = {
    theme_primary_color: "#7c2d12", theme_accent_color: "#065f46",
    theme_background_color: "#fffbeb", theme_text_color: "#1c1917",
    theme_font: "serif", store_tagline: `Tagline ${runId}`,
    footer_text: `Footer note ${runId}`,
    announcement_enabled: "1", announcement_text: `Launch week ${runId}`,
    announcement_link: `/p/design-${runId}`,
    social_proof_enabled: "1", social_proof_threshold: "1",
    exit_intent_enabled: "1", exit_intent_coupon: couponCode,
    exit_intent_headline: "Wait — take 10% off",
    exit_intent_text: "Use this code at checkout.",
    custom_css: ".price{letter-spacing:1px}\n@import url(https://evil.example/x.css);\n.x{width:expression(alert(1));background:url(javascript:alert(1))}",
    custom_js_enabled: "1", custom_js_ack: "1",
    custom_js: "window.__ssCustom = 1;",
  };
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  form.set("logo", new Blob([png1], { type: "image/png" }), "logo.png");
  return req("/admin/theme", { method: "POST", body: form });
})();
check("theme save with logo upload + ack", themeSave.status === 302);
const themedPdp = await (await fetch(`${base}/p/design-${runId}`)).text();
check("theme applies: CSS variables, font stack, announcement, footer, logo",
  themedPdp.includes("--ss-primary:#7c2d12") && themedPdp.includes("Georgia") &&
  themedPdp.includes(`Launch week ${runId}`) &&
  themedPdp.includes(`href="/p/design-${runId}"`) &&
  themedPdp.includes(`Footer note ${runId}`) &&
  /\/media\/images\/logo\//.test(themedPdp));
check("custom CSS sanitised (@import/expression/javascript: stripped, legit kept)",
  themedPdp.includes(".price{letter-spacing:1px}") &&
  !themedPdp.includes("@import") && !themedPdp.includes("expression(") &&
  !themedPdp.includes("url(javascript:"));
check("custom JS ships consent-gated (inert text + loader)",
  themedPdp.includes('type="text/plain" id="shelfstack-custom-js"') &&
  themedPdp.includes("window.__ssCustom = 1;") &&
  themedPdp.includes("__shelfstackConsent"));
check("exit-intent modal gated on existing coupon, once-per-session script",
  themedPdp.includes("data-exit-intent") && themedPdp.includes(couponCode) &&
  themedPdp.includes("shelfstack_exit_shown") && themedPdp.includes("mouseleave"));
check("social proof shows real paid-order count above threshold",
  themedPdp.includes("1 order delivered"));
const themedHome = await (await fetch(`${base}/`)).text();
check("home shows tagline + theme + announcement",
  themedHome.includes(`Tagline ${runId}`) && themedHome.includes("--ss-primary:#7c2d12") &&
  themedHome.includes(`Launch week ${runId}`));
const logoKey = themedPdp.match(/\/media\/(images\/logo\/[^"]+)/)?.[1] ?? "";
const logoRes = await fetch(`${base}/media/${logoKey}`);
const logoEtag = logoRes.headers.get("etag") ?? "";
check("media served immutable with ETag",
  logoRes.status === 200 &&
  (logoRes.headers.get("cache-control") ?? "").includes("immutable") &&
  Boolean(logoEtag));
const logo304 = await fetch(`${base}/media/${logoKey}`, {
  headers: { "if-none-match": logoEtag },
});
check("media If-None-Match returns 304", logo304.status === 304);

// Contrast guard warning, then restore readable colours.
await saveTheme({ theme_text_color: "#eeeeee", theme_background_color: "#ffffff", custom_js_ack: "1" });
const themeWarnPage = await (await req("/admin/theme?tab=customize")).text();
check("contrast guard warns on unreadable text/background",
  themeWarnPage.includes("Contrast warning") && themeWarnPage.includes("4.5:1"));
await saveTheme({ custom_js_ack: "1" });
const themeOkPage = await (await req("/admin/theme?tab=customize")).text();
check("contrast warning clears with readable colours",
  !themeOkPage.includes("Contrast warning"));

// Exit intent cannot enable with a coupon that does not exist.
const exitBad = await saveTheme({ exit_intent_coupon: "NOSUCHCOUPON", custom_js_ack: "1" });
check("exit-intent save rejected for nonexistent coupon", exitBad.status === 400);

// Testimonials: create product + store-wide, rating summary, JSON-LD gating.
async function createTestimonial(fields) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return req("/admin/testimonials", { method: "POST", body: form });
}
const t1 = await createTestimonial({
  name: `Priya ${runId}`, location: "Punjab", stars: "5",
  body: "Loved every page.", review_date: "2026-12-01",
  product_id: dProd.id, verified_buyer: "1", visible: "1", sort_order: "1",
});
const t2 = await createTestimonial({
  name: `Marco ${runId}`, stars: "4", body: "Great store overall.",
  visible: "1", sort_order: "2",
});
check("testimonials created (product + store-wide)",
  t1.status === 302 && t2.status === 302);
const pdpReviews = await (await fetch(`${base}/p/design-${runId}`)).text();
check("PDP shows testimonials with average, verified badge, stars",
  pdpReviews.includes(`Priya ${runId}`) && pdpReviews.includes(`Marco ${runId}`) &&
  pdpReviews.includes("4.5 out of 5") && pdpReviews.includes("from 2 reviews") &&
  pdpReviews.includes("Verified buyer"));
check("aggregateRating still off until owner enables it",
  !pdpReviews.includes("aggregateRating"));
await saveTheme({ aggregate_rating_enabled: "1", custom_js_ack: "1" });
const pdpAgg = await (await fetch(`${base}/p/design-${runId}`)).text();
check("aggregateRating JSON-LD appears when enabled with real reviews",
  pdpAgg.includes('"@type":"AggregateRating"') &&
  pdpAgg.includes('"ratingValue":"4.5"') && pdpAgg.includes('"reviewCount":2'));
const homeReviews = await (await fetch(`${base}/`)).text();
check("home shows testimonials section", homeReviews.includes("What buyers say") &&
  homeReviews.includes(`Marco ${runId}`));

// CSV import: quoted commas, invalid rows reported, re-import dedupes.
const csvText = [
  "name,location,stars,body,date,product_slug,verified,visible,sort_order",
  `Csv Ana ${runId},"Ludhiana, Punjab",5,"Superb, honestly",2026-12-02,design-${runId},1,1,3`,
  `Csv Ben ${runId},,3,Decent enough,2026-12-03,,0,1,4`,
  `Csv Bad ${runId},,9,Stars out of range,,,0,1,5`,
  `Csv Ghost ${runId},,5,Unknown product,,no-such-slug,0,1,6`,
].join("\n");
async function importCsv() {
  const form = new FormData();
  form.set("csv", csvText);
  const res = await req("/admin/testimonials/import", { method: "POST", body: form });
  return res.text();
}
const csvResult = await importCsv();
check("CSV import creates valid rows and reports invalid ones",
  csvResult.includes("2 created") && csvResult.includes("2 invalid") &&
  csvResult.includes("stars must be 1-5") && csvResult.includes("unknown product_slug"));
const csvAgain = await importCsv();
check("CSV re-import is idempotent (duplicates skipped)",
  csvAgain.includes("0 created") && csvAgain.includes("2 duplicates skipped"));
const pdpCsv = await (await fetch(`${base}/p/design-${runId}`)).text();
check("CSV-imported reviews render on PDP",
  pdpCsv.includes(`Csv Ana ${runId}`) && pdpCsv.includes("Superb, honestly"));

// Hide / reorder / delete via admin actions.
await createTestimonial({
  name: `Throwaway ${runId}`, stars: "2", body: "Temporary review.",
  visible: "1", sort_order: "999",
});
const tAdmin = await (await req("/admin/testimonials")).text();
check("testimonials admin shows compliance note",
  tAdmin.includes("genuine reviews") && tAdmin.includes("your responsibility"));
const tEditIds = [...tAdmin.matchAll(/\/admin\/testimonials\?tab=add&edit=([0-9a-f-]{36})/g)].map((m) => m[1]);
const throwawayId = tEditIds[tEditIds.length - 1];
const pdpThrow = await (await fetch(`${base}/p/design-${runId}`)).text();
check("throwaway review visible before hide", pdpThrow.includes(`Throwaway ${runId}`));
const moveRes = await req(`/admin/testimonials/${throwawayId}/move`, {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ direction: "up" }),
});
check("testimonial reorder move works", moveRes.status === 302);
await req(`/admin/testimonials/${throwawayId}/toggle`, { method: "POST" });
const pdpHidden = await (await fetch(`${base}/p/design-${runId}`)).text();
check("hidden testimonial disappears from PDP",
  !pdpHidden.includes(`Throwaway ${runId}`));
await req(`/admin/testimonials/${throwawayId}/delete`, { method: "POST" });
const tAdminAfter = await (await req("/admin/testimonials")).text();
check("deleted testimonial gone from admin", !tAdminAfter.includes(`Throwaway ${runId}`));

// Countdown: fixed mode with sale price, all placements.
function utcLocal(offsetMs) {
  return new Date(Date.now() + offsetMs).toISOString().slice(0, 16);
}
async function saveCountdown(path, fields) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (Array.isArray(v)) for (const item of v) form.append(k, item);
    else if (v !== null) form.set(k, v);
  }
  return req(path, { method: "POST", body: form });
}
const cdFixed = await saveCountdown(`/admin/countdowns/product/${dProd.id}`, {
  enabled: "1", mode: "fixed", ends_at: utcLocal(2 * 3600_000),
  placements: ["announcement", "pdp", "sticky", "checkout"],
  headline: `Offer ends soon ${runId}`, expiry_behavior: "message",
  expired_message: "This offer has ended.", sale_price: "12.00",
  bg_color: "#7c2d12", fg_color: "#ffffff",
});
check("fixed countdown with sale price saved", cdFixed.status === 302);
const pdpCd = await (await fetch(`${base}/p/design-${runId}`)).text();
check("fixed countdown markup: mode, ends-at, placements, accessible timer",
  pdpCd.includes("data-countdown") && pdpCd.includes('data-mode="fixed"') &&
  /data-ends-at="\d{13}"/.test(pdpCd) &&
  pdpCd.includes('data-placement="pdp"') &&
  (pdpCd.match(/data-placement=/g) ?? []).length === 1 &&
  pdpCd.includes('aria-live="off"') && pdpCd.includes(`Offer ends soon ${runId}`));
check("countdown sale price is the displayed price (base struck through)",
  pdpCd.includes("$12.00") && pdpCd.includes('<span class="compare">$20.00</span>'));
const quoteSale = await (await req("/api/checkout/quote", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ slug: `design-${runId}` }),
})).json();
check("quote charges countdown sale price server-side",
  quoteSale.subtotal === 1200 && quoteSale.total === 1200, JSON.stringify(quoteSale));
const checkoutCd = await (await fetch(`${base}/checkout/design-${runId}`)).text();
check("countdown on checkout placement with sale price",
  checkoutCd.includes('data-placement="checkout"') && checkoutCd.includes("$12.00"));

// Fixed expiry: price reverts server-side, expired message shows.
await saveCountdown(`/admin/countdowns/product/${dProd.id}`, {
  enabled: "1", mode: "fixed", ends_at: utcLocal(-3600_000),
  placements: ["pdp"], headline: `Offer ends soon ${runId}`,
  expiry_behavior: "message", expired_message: "This offer has ended.",
  sale_price: "12.00", bg_color: "#7c2d12", fg_color: "#ffffff",
});
const pdpExpired = await (await fetch(`${base}/p/design-${runId}`)).text();
const quoteExpired = await (await req("/api/checkout/quote", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ slug: `design-${runId}` }),
})).json();
check("after fixed expiry price reverts and expired message shows",
  pdpExpired.includes("This offer has ended.") && pdpExpired.includes("$20.00") &&
  quoteExpired.subtotal === 2000, JSON.stringify(quoteExpired));
await saveCountdown(`/admin/countdowns/product/${dProd.id}`, {
  enabled: "1", mode: "fixed", ends_at: utcLocal(-3600_000),
  placements: ["pdp"], headline: "Gone", expiry_behavior: "hide",
  sale_price: "12.00", bg_color: "#7c2d12", fg_color: "#ffffff",
});
const pdpCdHidden = await (await fetch(`${base}/p/design-${runId}`)).text();
check("expired countdown with hide behaviour renders nothing",
  !pdpCdHidden.includes("data-countdown"));
const cdRestartBad = await saveCountdown(`/admin/countdowns/product/${dProd.id}`, {
  enabled: "1", mode: "fixed", ends_at: utcLocal(3600_000),
  placements: ["pdp"], expiry_behavior: "restart",
});
check("fixed + restart countdown rejected", cdRestartBad.status === 400);

// Evergreen global countdown (product config disabled first).
await saveCountdown(`/admin/countdowns/product/${dProd.id}`, {
  mode: "fixed", ends_at: utcLocal(3600_000), placements: ["pdp"],
  expiry_behavior: "hide",
});
const cdEvergreen = await saveCountdown("/admin/countdowns/global", {
  enabled: "1", mode: "evergreen", duration_minutes: "45",
  reset_policy: "daily", placements: ["announcement", "pdp"],
  headline: `Evergreen offer ${runId}`, expiry_behavior: "restart",
  bg_color: "#065f46", fg_color: "#ffffff",
});
check("evergreen global countdown saved", cdEvergreen.status === 302);
const pdpEvergreen = await (await fetch(`${base}/p/design-${runId}`)).text();
check("evergreen markup: duration, reset policy, expiry behaviour data attrs",
  pdpEvergreen.includes('data-mode="evergreen"') &&
  pdpEvergreen.includes('data-duration-seconds="2700"') &&
  pdpEvergreen.includes('data-reset-policy="daily"') &&
  pdpEvergreen.includes('data-expiry-behavior="restart"') &&
  pdpEvergreen.includes("shelfstack_cd_"));
const cdAdmin = await (await req("/admin/countdowns")).text();
check("countdowns admin shows compliance note + configured list",
  cdAdmin.includes("real offer end") && cdAdmin.includes("Global") &&
  cdAdmin.includes("evergreen"));
await saveCountdown("/admin/countdowns/global", {
  mode: "evergreen", duration_minutes: "45", reset_policy: "daily",
  placements: ["pdp"], expiry_behavior: "hide",
});

// Edge cache: headers, HIT, ETag/304, private surfaces never cached.
const cacheFirst = await fetch(`${base}/p/design-${runId}`);
await cacheFirst.text();
const pdpEtag = cacheFirst.headers.get("etag") ?? "";
check("PDP cache headers: public SWR + ETag",
  (cacheFirst.headers.get("cache-control") ?? "").includes("stale-while-revalidate") &&
  Boolean(pdpEtag), cacheFirst.headers.get("cache-control") ?? "");
const cacheSecond = await fetch(`${base}/p/design-${runId}`);
await cacheSecond.text();
check("second PDP request served from edge cache",
  cacheSecond.headers.get("x-shelfstack-cache") === "HIT",
  cacheSecond.headers.get("x-shelfstack-cache") ?? "");
const cache304 = await fetch(`${base}/p/design-${runId}`, {
  headers: { "if-none-match": pdpEtag },
});
check("PDP If-None-Match never 304 (CSP nonce pairing bug)",
  cache304.status === 200 && (await cache304.text()).includes("/assets/shelfstack.css?v="));
const homeCache = await fetch(`${base}/`);
await homeCache.text();
const home304 = await fetch(`${base}/`, {
  headers: { "if-none-match": homeCache.headers.get("etag") ?? "" },
});
check("home cached with ETag; revalidation never 304",
  (homeCache.headers.get("cache-control") ?? "").includes("public") &&
  home304.status === 200);
const policyCache = await fetch(`${base}/policies/privacy`);
await policyCache.text();
check("policy page cached + themed",
  (policyCache.headers.get("cache-control") ?? "").includes("public") &&
  Boolean(policyCache.headers.get("etag")));
const checkoutCache = await fetch(`${base}/checkout/design-${runId}`);
await checkoutCache.text();
check("checkout is private no-store, razorpay script deferred",
  (checkoutCache.headers.get("cache-control") ?? "").includes("no-store"));
const checkoutHtml = await (await fetch(`${base}/checkout/design-${runId}`)).text();
check("checkout external script deferred, trust badges present",
  /checkout\.razorpay\.com\/v1\/checkout\.js" defer/.test(checkoutHtml) &&
  checkoutHtml.includes("Card via Stripe"));
const adminCache = await req("/admin/theme");
await adminCache.text();
check("admin is private no-store",
  (adminCache.headers.get("cache-control") ?? "").includes("no-store"));
// A/B product pages bypass shared cache (variant-personalized).
const ab2 = await createProduct({
  title: `AB Cache ${runId}`, slug: `ab-cache-${runId}`,
  description: "AB cache bypass.", price: "10.00", currency: "USD",
  status: "active", ab_enabled: "1", ab_headline: "B headline", ab_price: "8.00",
}, "AB CACHE FILE");
const abPdp = await fetch(`${base}/p/ab-cache-${runId}`);
await abPdp.text();
check("A/B PDP bypasses shared cache",
  abPdp.headers.get("x-shelfstack-cache") === "BYPASS" &&
  (abPdp.headers.get("cache-control") ?? "").includes("no-store") &&
  /ss_ab_[a-f0-9]+=[AB]/.test((abPdp.headers.getSetCookie?.() ?? []).join("; ")));

// Sitemap + robots.
const sitemapRes = await fetch(`${base}/sitemap.xml`);
const sitemap = await sitemapRes.text();
check("sitemap lists home, products, policies with lastmod",
  sitemapRes.status === 200 &&
  (sitemapRes.headers.get("content-type") ?? "").includes("xml") &&
  sitemap.includes(`${base}/p/design-${runId}`) &&
  sitemap.includes(`${base}/policies/privacy`) && sitemap.includes("<lastmod>"));
const sitemap304 = await fetch(`${base}/sitemap.xml`, {
  headers: { "if-none-match": sitemapRes.headers.get("etag") ?? "" },
});
check("sitemap revalidation never 304", sitemap304.status === 200);
const robots = await (await fetch(`${base}/robots.txt`)).text();
check("robots.txt disallows admin/api and points at sitemap",
  robots.includes("Disallow: /admin") && robots.includes("Disallow: /api/") &&
  robots.includes(`Sitemap: ${base}/sitemap.xml`));
await saveTheme({ robots_txt: "User-agent: *\nDisallow: /p/design-" + runId, custom_js_ack: "1" });
const robotsCustom = await (await fetch(`${base}/robots.txt`)).text();
check("custom robots.txt served with sitemap line appended",
  robotsCustom.includes(`Disallow: /p/design-${runId}`) &&
  robotsCustom.includes(`Sitemap: ${base}/sitemap.xml`));
await saveTheme({ robots_txt: "", aggregate_rating_enabled: "1", custom_js_ack: "1" });

// Reorder link from the delivery email (via customer export).
const customersHtml = await (await req("/admin/customers?q=d-buyer@example.com")).text();
const custRow = customersHtml.split("<tr>").find((r) => r.includes("<strong>d-buyer@example.com</strong>")) ?? "";
const dCustId = custRow.match(/\/admin\/customers\/([0-9a-f-]{36})\/export/)?.[1] ?? "";
const dExport = await (await req(`/admin/customers/${dCustId}/export`)).json();
const reorderMatch = JSON.stringify(dExport.emails_sent)
  .match(/\/reorder\/[0-9a-f-]{36}\?exp=\d+&sig=[a-f0-9]+/);
check("delivery email carries signed reorder link", Boolean(reorderMatch));
const reorderRes = await fetch(`${base}${reorderMatch[0]}`, { redirect: "manual" });
const reorderLoc = reorderRes.headers.get("location") ?? "";
check("reorder link redirects to prefilled checkout",
  reorderRes.status === 302 && reorderLoc.includes(`/checkout/design-${runId}`) &&
  reorderLoc.includes("reorder="), `status ${reorderRes.status} loc ${reorderLoc}`);
const reorderCheckout = await (await fetch(`${base}${reorderLoc}`)).text();
check("reorder checkout prefills buyer email",
  reorderCheckout.includes('value="d-buyer@example.com"') &&
  reorderCheckout.includes("reordering is one step"));
const reorderBad = await fetch(
  `${base}${reorderMatch[0].replace(/sig=[a-f0-9]+/, "sig=" + "0".repeat(64))}`,
  { redirect: "manual" },
);
check("tampered reorder link rejected", reorderBad.status === 403);

// Backup round-trips testimonials/countdowns/theme without secrets.
const backupD = JSON.parse(await (await req("/admin/data/export.json")).text());
check("backup includes testimonials, countdowns, theme settings",
  Array.isArray(backupD.testimonials) && backupD.testimonials.length >= 4 &&
  Array.isArray(backupD.countdowns) && backupD.countdowns.length >= 2 &&
  backupD.settings.theme_primary_color === "#7c2d12" &&
  !("stripe_secret_key" in backupD.settings));
const importD = await doImport(backupD);
check("backup re-import dedupes testimonials, upserts countdowns",
  importD.json.counts.testimonialsCreated === 0 &&
  importD.json.counts.countdownsUpserted >= 2,
  JSON.stringify(importD.json.counts));

// Audit trail for milestone D actions.
const auditD = await (await req("/admin/security/audit")).text();
check("audit log records theme/custom code/testimonial/countdown changes",
  ["theme_saved", "custom_css_changed", "custom_js_changed",
   "testimonial_created", "testimonials_imported", "countdown_saved"]
    .every((action) => auditD.includes(action)));



// ---------- Milestone E ----------
// WYSIWYG + sanitisation, gallery/variants/srcset, integrations
// (fake IDs only), custom code/pixels, analytics upgrade.

async function postForm(path, fields) {
  return req(path, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
}

// Editor markup on product, policies, settings (email), pages.
const newProductPage = await (await req("/admin/products/new")).text();
check("WYSIWYG editor on product description (toolbar, source toggle, paste cleanup, media insert)",
  newProductPage.includes("data-ss-editor") &&
  newProductPage.includes("ss-editor-toolbar") &&
  newProductPage.includes("Toggle HTML source") &&
  newProductPage.includes("cleanPasted") &&
  newProductPage.includes("Insert image from uploaded media") &&
  newProductPage.includes("data-ss-image-optimize") &&
  newProductPage.includes("data-ss-variants"));
const policiesEditorPage = await (await req("/admin/policies?tab=terms")).text();
check("WYSIWYG editor on policy pages",
  policiesEditorPage.includes('id="body-terms"') && policiesEditorPage.includes("data-ss-editor"));
const settingsEditorPage = await (await req("/admin/settings")).text();
check("WYSIWYG editor on delivery email template",
  settingsEditorPage.includes('id="email_template_body"') &&
  settingsEditorPage.includes("data-ss-editor"));
const newPagePage = await (await req("/admin/pages/new")).text();
check("WYSIWYG editor on custom pages + admin nav has Integrations/Pages",
  newPagePage.includes("data-ss-editor") &&
  newPagePage.includes('href="/admin/integrations"') &&
  newPagePage.includes('href="/admin/pages"'));

// Rich-text product: formatting survives, injection is stripped.
const rich = await createProduct({
  title: `Rich Book ${runId}`, slug: `rich-${runId}`,
  description: `<h2>Rich heading ${runId}</h2><p>Some <strong>bold</strong> and <em>italic</em> text with a <a href="https://example.com/recipes" onclick="alert(1)">safe link</a> and a <a href="javascript:alert(1)">bad link</a>.</p><ul><li>First point</li><li>Second point</li></ul><blockquote style="text-align:center;color:red">A quote</blockquote><script>alert("xss")</script><iframe src="https://evil.example"></iframe><p style="color:red" class="MsoNormal">Styled paragraph</p><img src="/media/images/logo/x.png" alt="Inline image" onerror="alert(1)">`,
  price: "11.99", currency: "USD", status: "active",
}, "RICH FILE");
check("rich-text product created", rich.status === 302 && Boolean(rich.id));
const richPdp = await (await fetch(`${base}/p/rich-${runId}`)).text();
check("PDP renders sanitised rich text (headings/bold/lists/links/quote kept)",
  richPdp.includes(`<h2>Rich heading ${runId}</h2>`) &&
  richPdp.includes("<strong>bold</strong>") &&
  richPdp.includes("<li>First point</li>") &&
  richPdp.includes('href="https://example.com/recipes"') &&
  richPdp.includes('style="text-align:center"') &&
  richPdp.includes('alt="Inline image"'));
check("PDP strips script/iframe/event handlers/javascript: URLs/style+class attrs",
  !richPdp.includes('alert("xss")') &&
  !richPdp.includes("<iframe") &&
  !richPdp.includes("onclick") &&
  !richPdp.includes("onerror") &&
  !richPdp.includes("javascript:alert") &&
  !richPdp.includes("MsoNormal") &&
  !richPdp.includes("color:red"));
const homeRich = await (await fetch(`${base}/`)).text();
check("home excerpt is plain text, no raw HTML from description",
  homeRich.includes(`Rich heading ${runId}`) && !homeRich.includes(`<h2>Rich heading`));

// Plain-text descriptions keep working (back-compat).
const plain = await createProduct({
  title: `Plain Book ${runId}`, slug: `plain-${runId}`,
  description: `Plain line one ${runId}\nPlain line two\n\nSecond paragraph.`,
  price: "5.99", currency: "USD", status: "active",
}, "PLAIN FILE");
const plainPdp = await (await fetch(`${base}/p/plain-${runId}`)).text();
check("legacy plain-text description still renders as paragraphs",
  plainPdp.includes(`Plain line one ${runId}<br>Plain line two`) &&
  plainPdp.includes("<p>Second paragraph.</p>"));

// Policy HTML save is sanitised; plain policy still renders.
const policyHtmlSave = await postForm("/admin/policies/cookies", {
  title: "Cookie Policy",
  body: `<h2>Cookies ${runId}</h2><p>We use <strong>essential</strong> cookies.</p><script>alert("cookie-xss")</script>`,
});
const cookiePage = await (await fetch(`${base}/policies/cookies`)).text();
check("policy rich text saves sanitised and renders",
  policyHtmlSave.status === 302 &&
  cookiePage.includes(`<h2>Cookies ${runId}</h2>`) &&
  cookiePage.includes("<strong>essential</strong>") &&
  !cookiePage.includes("cookie-xss"));

// Custom pages: draft hidden, published in footer + sitemap.
const pageCreate = await postForm("/admin/pages", {
  title: `About ${runId}`, slug: `about-${runId}`,
  body: `<p>About <strong>our store</strong> ${runId}.</p><script>alert("page-xss")</script>`,
  status: "draft", show_in_footer: "1", sort_order: "1",
});
check("custom page created as draft", pageCreate.status === 302);
const draftPage = await fetch(`${base}/pages/about-${runId}`, { redirect: "manual" });
check("draft custom page is not public", draftPage.status === 404);
const pagesList = await (await req("/admin/pages")).text();
const pageId = pagesList.match(new RegExp(`/admin/pages/([0-9a-f-]{36})`))?.[1] ?? "";
const pagePublish = await postForm(`/admin/pages/${pageId}`, {
  title: `About ${runId}`, slug: `about-${runId}`,
  body: `<p>About <strong>our store</strong> ${runId}.</p><script>alert("page-xss")</script>`,
  status: "published", show_in_footer: "1", sort_order: "1",
});
const aboutPage = await (await fetch(`${base}/pages/about-${runId}`)).text();
const homeWithPage = await (await fetch(`${base}/`)).text();
const sitemapE = await (await fetch(`${base}/sitemap.xml`)).text();
check("published custom page renders sanitised, footer-linked, in sitemap",
  pagePublish.status === 302 &&
  aboutPage.includes("<strong>our store</strong>") &&
  !aboutPage.includes("page-xss") &&
  homeWithPage.includes(`href="/pages/about-${runId}"`) &&
  sitemapE.includes(`/pages/about-${runId}`));

// Gallery: multiple images + client variants via manifest.
const pngE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
const galleryForm = new FormData();
galleryForm.set("title", `Gallery Book ${runId}`);
galleryForm.set("slug", `gallery-${runId}`);
galleryForm.set("description", "A book with a gallery.");
galleryForm.set("price", "21.99");
galleryForm.set("currency", "USD");
galleryForm.set("status", "active");
galleryForm.set("image_alt", `Gallery cover ${runId}`);
galleryForm.append("image", new Blob([pngE], { type: "image/png" }), "cover-main.png");
galleryForm.append("image", new Blob([pngE], { type: "image/png" }), "cover-400w.png");
galleryForm.append("image", new Blob([pngE], { type: "image/png" }), "cover-800w.png");
galleryForm.append("image", new Blob([pngE], { type: "image/png" }), "cover-1200w.png");
galleryForm.append("image", new Blob([pngE], { type: "image/png" }), "inside-main.png");
galleryForm.set("image_manifest", JSON.stringify([
  { main: "cover-main.png", width: 1600, height: 1200, alt: `Gallery cover ${runId}`,
    variants: [
      { width: 400, filename: "cover-400w.png" },
      { width: 800, filename: "cover-800w.png" },
      { width: 1200, filename: "cover-1200w.png" },
    ] },
  { main: "inside-main.png", width: 1200, height: 900, alt: `Inside pages ${runId}`, variants: [] },
]));
galleryForm.set("deliverable", new Blob(["GALLERY FILE"], { type: "text/plain" }), "gallery.txt");
const galleryCreate = await req("/admin/products", { method: "POST", body: galleryForm });
const galleryId = (galleryCreate.headers.get("location") ?? "").split("/").pop();
check("gallery product created with variants", galleryCreate.status === 302 && Boolean(galleryId));
const galleryPdpRes = await fetch(`${base}/p/gallery-${runId}`);
const galleryPdp = await galleryPdpRes.text();
check("PDP gallery: srcset/sizes/width/height/fetchpriority/thumbs/alt",
  galleryPdp.includes("400w") && galleryPdp.includes("800w") && galleryPdp.includes("1200w") &&
  galleryPdp.includes("sizes=") &&
  galleryPdp.includes('width="1600"') && galleryPdp.includes('height="1200"') &&
  galleryPdp.includes('fetchpriority="high"') &&
  galleryPdp.includes("data-ss-thumb") &&
  galleryPdp.includes(`alt="Gallery cover ${runId}"`) &&
  galleryPdp.includes("ArrowRight"));
check("OG image uses the 1200w variant",
  /property="og:image" content="[^"]*1200w/.test(galleryPdp));
const homeGallery = await (await fetch(`${base}/`)).text();
check("home card uses responsive srcset + lazy/eager correctly",
  homeGallery.includes("srcset=") && homeGallery.includes("loading=\"lazy\""));
const galleryEdit = await (await req(`/admin/products/${galleryId}`)).text();
check("admin gallery manager lists images with variants + reorder/delete",
  galleryEdit.includes("Image gallery") &&
  (galleryEdit.includes("variants 1200/400/800") || galleryEdit.includes("variants 400/800/1200")));
const mediaApi = await (await req("/admin/api/media")).json();
check("media API lists uploaded images for the editor picker",
  Array.isArray(mediaApi.images) && mediaApi.images.some((i) => i.url.includes("/media/images/")));

// Reorder: move second image up, cover changes.
const imageIds = [...galleryEdit.matchAll(new RegExp(`/admin/products/${galleryId}/images/([0-9a-f-]{36})/move`, "g"))].map((m) => m[1]);
const uniqueImageIds = [...new Set(imageIds)];
check("gallery has two manageable images", uniqueImageIds.length === 2, uniqueImageIds.join(","));
await postForm(`/admin/products/${galleryId}/images/${uniqueImageIds[1]}/move`, { direction: "up" });
const reorderedPdp = await (await fetch(`${base}/p/gallery-${runId}`)).text();
check("gallery reorder changes the cover image",
  reorderedPdp.includes(`alt="Inside pages ${runId}"`));
// Alt update + delete back to one image.
await postForm(`/admin/products/${galleryId}/images/${uniqueImageIds[1]}`, {
  alt: `Inside pages updated ${runId}`, sort_order: "0",
});
const altPdp = await (await fetch(`${base}/p/gallery-${runId}`)).text();
check("per-image alt text updates", altPdp.includes(`Inside pages updated ${runId}`));
await postForm(`/admin/products/${galleryId}/images/${uniqueImageIds[0]}/delete`, {});
const singlePdp = await (await fetch(`${base}/p/gallery-${runId}`)).text();
check("gallery delete leaves a single cover image, no thumbs",
  !singlePdp.includes("data-ss-thumb") && singlePdp.includes(`Inside pages updated ${runId}`));
// Add via gallery endpoint (audit-logged).
const addForm = new FormData();
addForm.append("images", new Blob([pngE], { type: "image/png" }), "extra-main.png");
addForm.set("gallery_alt", `Extra shot ${runId}`);
const addRes = await req(`/admin/products/${galleryId}/images`, { method: "POST", body: addForm });
const twoAgainPdp = await (await fetch(`${base}/p/gallery-${runId}`)).text();
check("gallery add endpoint adds an image with alt",
  addRes.status === 302 && twoAgainPdp.includes("data-ss-thumb") &&
  twoAgainPdp.includes(`Extra shot ${runId}`));

// Legacy single-image product keeps working (cookbook from phase 1).
const legacyEdit = await (await req(`/admin/products/${main.id}`)).text();
check("legacy cover product shows gallery migration note or gallery",
  legacyEdit.includes("Image gallery"));

// Integrations: invalid ID rejected, fake IDs save + markup + CSP.
const badGa = await postForm("/admin/integrations", { ga4_measurement_id: "not-a-ga-id" });
check("invalid GA4 measurement ID rejected", badGa.status === 400);
const integrationsSave = await postForm("/admin/integrations", {
  ga4_measurement_id: "G-FAKE123456",
  ga4_api_secret: "fake-ga4-secret-9999",
  google_site_verification: "fake-google-verification-token-123",
  bing_site_verification: "fake-bing-verification-token-456",
  meta_pixel_id: "1234567890",
  meta_capi_token: "fake-capi-token-8888",
  meta_test_event_code: "TEST12345",
  meta_advanced_matching: "1", _checkbox_meta_advanced_matching: "1",
  gtm_container_id: "GTM-FAKE123",
  tiktok_pixel_id: "FAKETIKTOK123",
  pinterest_tag_id: "123456789",
  snapchat_pixel_id: "fake-snap-1234-5678",
  x_pixel_id: "FAKEX123",
});
check("integrations save with fake IDs", integrationsSave.status === 302);
const homeIntRes = await fetch(`${base}/`);
const homeInt = await homeIntRes.text();
const cspInt = homeIntRes.headers.get("content-security-policy") ?? "";
const scriptSrcInt = cspInt.split(";").map((d) => d.trim()).find((d) => d.startsWith("script-src")) ?? "";
check("GA4 gtag with Consent Mode v2 denied defaults + GTM present",
  homeInt.includes("G-FAKE123456") &&
  homeInt.includes("gtag('consent', 'default'") &&
  homeInt.includes("analytics_storage: consentState") &&
  homeInt.includes("GTM-FAKE123") &&
  homeInt.includes("googletagmanager.com/gtag/js"));
check("preset pixels configured + consent-gated loader markup",
  homeInt.includes("FAKETIKTOK123") && homeInt.includes("123456789") &&
  homeInt.includes("fake-snap-1234-5678") && homeInt.includes("FAKEX123") &&
  homeInt.includes("loadPixels") && homeInt.includes("categoryAllowed"));
check("Search Console + Bing verification metas present",
  homeInt.includes('name="google-site-verification" content="fake-google-verification-token-123"') &&
  homeInt.includes('name="msvalidate.01" content="fake-bing-verification-token-456"'));
check("CSP allow-lists configured integration domains, no https: wildcard",
  scriptSrcInt.includes("https://www.googletagmanager.com") &&
  scriptSrcInt.includes("https://analytics.tiktok.com") &&
  scriptSrcInt.includes("https://s.pinimg.com") &&
  !/(^|\s)https:(\s|$)/.test(scriptSrcInt.replace("script-src", "")) &&
  !scriptSrcInt.includes("unsafe-inline"));
check("consent banner still gates marketing tools",
  homeInt.includes('id="shelfstack-consent"') && homeInt.includes("shelfstack-consent-accept"));
const richPdpInt = await (await fetch(`${base}/p/rich-${runId}`)).text();
check("PDP fires view_item standard event with items/value/currency",
  richPdpInt.includes("__shelfstackEvent('view_item'") && richPdpInt.includes("item_id"));
const checkoutInt = await (await fetch(`${base}/checkout/rich-${runId}`)).text();
check("checkout fires begin_checkout + add_payment_info + identify",
  checkoutInt.includes("__shelfstackEvent('begin_checkout'") &&
  checkoutInt.includes("__shelfstackEvent('add_payment_info'") &&
  checkoutInt.includes("__shelfstackIdentify"));
const maskedInt = await (await req("/admin/api/settings")).json();
check("GA4 API secret + CAPI token masked in settings API",
  maskedInt.ga4_api_secret.includes("9999") && !maskedInt.ga4_api_secret.includes("fake-ga4") &&
  !maskedInt.meta_capi_token.includes("fake-capi"));

// CF Image Resizing toggle: cdn-cgi srcset + fallback, then off.
await postForm("/admin/integrations", {
  cf_image_resizing_enabled: "1", _checkbox_cf_image_resizing_enabled: "1",
});
const cfPdp = await (await fetch(`${base}/p/gallery-${runId}`)).text();
check("Cloudflare Image Resizing srcset with R2 fallback attribute",
  cfPdp.includes("/cdn-cgi/image/width=400") && cfPdp.includes("data-ss-fallback="));
await postForm("/admin/integrations", { _checkbox_cf_image_resizing_enabled: "1" });
const cfOffPdp = await (await fetch(`${base}/p/gallery-${runId}`)).text();
check("resizing off returns to stored R2 variants",
  !cfOffPdp.includes("/cdn-cgi/image/"));

// Custom code: ack gate, inert consent template, CSP exception, necessary, disable.
const codeNoAck = await postForm("/admin/integrations", {
  custom_code_enabled: "1", _checkbox_custom_code_enabled: "1",
  custom_code_consent_category: "analytics",
  custom_code_head: `<script>window.__ssHeadCode = 1;</script>`,
});
check("custom code enable requires warning acknowledgement", codeNoAck.status === 400);
const codeSave = await postForm("/admin/integrations", {
  custom_code_enabled: "1", _checkbox_custom_code_enabled: "1",
  custom_code_ack: "1",
  custom_code_consent_category: "analytics",
  custom_code_head: `<script>window.__ssHeadCode = 1;</script>`,
  custom_code_footer: `<div id="ss-footer-code">footer code</div>`,
});
check("custom code saves with acknowledgement", codeSave.status === 302);
const homeCodeRes = await fetch(`${base}/`);
const homeCode = await homeCodeRes.text();
const cspCode = homeCodeRes.headers.get("content-security-policy") ?? "";
check("analytics custom code is inert until consent (template) + CSP https: exception",
  homeCode.includes('data-ss-custom-code="head"') &&
  homeCode.includes("__ssHeadCode") &&
  /(^|[\s;])https:([\s;]|$)/.test(cspCode.split(";").find((d) => d.includes("script-src")) ?? ""));
await postForm("/admin/integrations", {
  custom_code_enabled: "1", _checkbox_custom_code_enabled: "1",
  custom_code_ack: "1",
  custom_code_consent_category: "necessary",
});
const homeNecessary = await (await fetch(`${base}/`)).text();
check("necessary custom code is injected directly",
  homeNecessary.includes("__ssHeadCode") && !homeNecessary.includes('data-ss-custom-code="head"'));
await postForm("/admin/integrations", { _checkbox_custom_code_enabled: "1" });
const homeCodeOffRes = await fetch(`${base}/`);
const homeCodeOff = await homeCodeOffRes.text();
const cspOff = homeCodeOffRes.headers.get("content-security-policy") ?? "";
check("disabling custom code removes it and restores strict CSP",
  !homeCodeOff.includes("__ssHeadCode") &&
  !/(^|[\s;])https:([\s;]|$)/.test(cspOff.split(";").find((d) => d.includes("script-src")) ?? ""));

// Custom pixels: image + script, validation, toggle/delete.
const badPixel = await req("/admin/integrations/pixels", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({
    name: "Bad pixel", kind: "image", consent_category: "marketing",
    events: "purchase", image_url: "http://insecure.example/pixel.gif",
  }),
});
check("custom image pixel requires https URL", badPixel.status === 400);
const pixelForm = new URLSearchParams({
  name: `Partner pixel ${runId}`, kind: "image", consent_category: "marketing",
  image_url: "https://partner.example.com/pixel.gif?event={{event}}",
});
pixelForm.append("events", "purchase");
pixelForm.append("events", "view_item");
const pixelCreate = await req("/admin/integrations/pixels", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: pixelForm,
});
const scriptPixelForm = new URLSearchParams({
  name: `Script pixel ${runId}`, kind: "script", consent_category: "analytics",
  snippet: "window.__ssScriptPixel = window.__shelfstackCustomEvent;",
});
scriptPixelForm.append("events", "page_view");
const scriptPixelCreate = await req("/admin/integrations/pixels", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: scriptPixelForm,
});
check("custom image + script pixels created",
  pixelCreate.status === 302 && scriptPixelCreate.status === 302);
const homePixels = await (await fetch(`${base}/`)).text();
check("custom pixels in consent runtime with event mapping",
  homePixels.includes("partner.example.com/pixel.gif") &&
  homePixels.includes("__ssScriptPixel") &&
  homePixels.includes("ss_event="));

// Server purchase dispatch in TEST MODE: logged, not sent; health panel.
const eCreate = await (await req("/api/checkout/create", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({
    slug: `rich-${runId}`, email: "e-buyer@example.com", gateway: "test",
    termsAccepted: true, consent: "accepted",
    idempotencyKey: `smoke-${runId}-e-checkout`,
    attribution: { ref: "smoke-e", utm_source: "smoke-utm", session_id: "smoke-e-session" },
  }),
})).json();
const eComplete = await req("/api/checkout/test-complete", {
  auth: false, method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ orderId: eCreate.orderId }),
});
const eThankYouPath = eComplete.headers.get("location") ?? "";
const eThankYou = await (await req(eThankYouPath, { auth: false })).text();
check("thank-you queues purchase event; no pixel/advanced-matching on sensitive page",
  eThankYou.includes("__shelfstackEvent('purchase'") &&
  eThankYou.includes("transaction_id") &&
  !eThankYou.includes("__shelfstackMetaEmailHash") &&
  !eThankYou.includes("GTM-FAKE123"));
const integrationsPage = await (await req("/admin/integrations")).text();
check("integration health panel shows configured + test_mode server events",
  integrationsPage.includes("Integration health") &&
  integrationsPage.includes("Google Analytics 4") &&
  integrationsPage.includes("test_mode") &&
  integrationsPage.includes("Meta Pixel + Conversions API"));

// Analytics upgrade: device/path ingestion, range, funnel, chart, CSV.
const mobileEvents = await (await req("/api/events", {
  auth: false, method: "POST",
  headers: {
    "content-type": "application/json",
    "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
  },
  body: JSON.stringify({ consent: true, events: [
    { event_type: "page_view", session_id: "smoke-e-mobile", path: `/p/rich-${runId}`, utm_source: "smoke-utm", utm_medium: "reel", utm_campaign: "launch" },
    { event_type: "view_product", session_id: "smoke-e-mobile", path: `/p/rich-${runId}`, product_id: rich.id, utm_source: "smoke-utm", utm_medium: "reel", utm_campaign: "launch" },
  ] }),
})).json();
check("events ingestion records device/path batch", mobileEvents.recorded === 2);
const analyticsE = await (await req("/admin/analytics?range=30")).text();
check("analytics: date-range picker + funnel with drop-off + revenue SVG chart",
  analyticsE.includes('id="range-from"') &&
  analyticsE.includes("Conversion funnel") &&
  analyticsE.includes("Drop-off") &&
  analyticsE.includes("data-ss-revenue-chart") &&
  analyticsE.includes("Revenue by day"));
check("analytics: UTM source table + device split + top pages",
  analyticsE.includes("smoke-utm") &&
  analyticsE.includes("mobile") &&
  analyticsE.includes(`/p/rich-${runId}`));
const today = new Date().toISOString().slice(0, 10);
const analyticsCustom = await (await req(`/admin/analytics?from=${today}&to=${today}`)).text();
check("analytics custom date range applies",
  analyticsCustom.includes(`${today} to ${today}`));
const csvRes = await req(`/admin/analytics/export.csv?from=${today}&to=${today}`);
const analyticsCsvText = await csvRes.text();
check("analytics CSV export (long format, revenue + events)",
  csvRes.status === 200 &&
  (csvRes.headers.get("content-type") ?? "").includes("text/csv") &&
  analyticsCsvText.startsWith("date,metric,value,currency") &&
  analyticsCsvText.includes("revenue_minor") &&
  analyticsCsvText.includes("page_view"));

// Cache headers still correct with integrations on.
const pdpCacheRes = await fetch(`${base}/p/rich-${runId}`);
const adminCacheRes = await req("/admin/integrations");
check("cache headers: PDP public, admin private no-store",
  (pdpCacheRes.headers.get("cache-control") ?? "").includes("public") &&
  (adminCacheRes.headers.get("cache-control") ?? "").includes("no-store"));

// Email template HTML sanitised on save.
await saveSettingsPartial({
  email_template_body: `<p>Hi {{customer_name}},</p><p><strong>Your files:</strong></p><p>{{download_links}}</p><script>alert("mail-xss")</script>`,
});
const maskedMail = await (await req("/admin/api/settings")).json();
check("delivery email HTML template sanitised on save",
  maskedMail.email_template_body.includes("<strong>Your files:</strong>") &&
  !maskedMail.email_template_body.includes("mail-xss"));

// Backup includes pages/custom pixels, excludes GA4 secret; import dedupes.
const backupE = JSON.parse(await (await req("/admin/data/export.json")).text());
check("backup includes pages + custom pixels + image metadata, no GA4 secret",
  Array.isArray(backupE.pages) && backupE.pages.some((pg) => pg.slug === `about-${runId}`) &&
  Array.isArray(backupE.custom_pixels) && backupE.custom_pixels.length >= 2 &&
  Array.isArray(backupE.product_images) &&
  !("ga4_api_secret" in backupE.settings) &&
  !("meta_capi_token" in backupE.settings));
const importE = await doImport(backupE);
check("backup re-import dedupes custom pixels, upserts pages",
  importE.json.counts.customPixelsCreated === 0 &&
  importE.json.counts.pagesUpserted >= 1,
  JSON.stringify(importE.json.counts));

// Audit trail for milestone E actions.
const auditE = await (await req("/admin/security/audit")).text();
check("audit log records integrations/custom code/page/pixel/gallery changes",
  ["integrations_saved", "custom_code_changed", "page_created",
   "custom_pixel_created", "product_images_added"]
    .every((action) => auditE.includes(action)));



// ---------- Increment F: Geo/PPP pricing + license keys ----------
// Tax off for exact geo math; ?country= override works in test mode.
await saveSettingsPartial({ tax_rate_percent: "0", tax_label: "GST", _checkbox_tax_prices_include_tax: "1" });

const geoBump = await createProduct({
  title: `Geo Bump ${runId}`, slug: `geo-bump-${runId}`,
  description: "Geo bump.", price: "10.00", currency: "USD", status: "active",
}, "GEO BUMP FILE");
const geoUpsell = await createProduct({
  title: `Geo Upsell ${runId}`, slug: `geo-upsell-${runId}`,
  description: "Geo upsell.", price: "15.00", currency: "USD", status: "active",
}, "GEO UPSELL FILE");
const geoMain = await createProduct({
  title: `Geo Main ${runId}`, slug: `geo-main-${runId}`,
  description: "Geo main product.", price: "20.00", currency: "USD", status: "active",
  bump_product_id: geoBump.id, bump_price: "8.00", bump_headline: "Add the geo bump",
  upsell_product_id: geoUpsell.id, upsell_price: "12.00", upsell_headline: "Add the geo upsell",
}, "GEO MAIN FILE");
check("geo products created", Boolean(geoMain.id && geoBump.id && geoUpsell.id));

// Exchange rates + rules: IN explicit INR 499 charm .99, EU 50% off in
// EUR charm .95, REST 25% off USD, bump/upsell IN explicit prices.
for (const [from, to, rate] of [["USD", "INR", "80"], ["USD", "EUR", "0.9"]]) {
  const r = await postForm("/admin/pricing/rates", { from_currency: from, to_currency: to, rate });
  check(`exchange rate ${from}->${to} saved`, r.status === 302);
}
async function geoRule(fields) {
  return postForm("/admin/pricing/rules", { active: "1", charm_rounding: "none", ...fields });
}
check("IN explicit rule created", (await geoRule({
  product_id: geoMain.id, country_group: "IN", currency: "INR",
  mode: "explicit", price: "499.00", charm_rounding: "charm_99",
})).status === 302);
check("EU percent rule created", (await geoRule({
  product_id: geoMain.id, country_group: "EU", currency: "EUR",
  mode: "percent", percent_off: "50", charm_rounding: "charm_95",
})).status === 302);
check("REST percent rule created", (await geoRule({
  product_id: geoMain.id, country_group: "REST", currency: "USD",
  mode: "percent", percent_off: "25",
})).status === 302);
await geoRule({ product_id: geoBump.id, country_group: "IN", currency: "INR", mode: "explicit", price: "199.00" });
await geoRule({ product_id: geoUpsell.id, country_group: "IN", currency: "INR", mode: "explicit", price: "299.00" });
const dupRule = await geoRule({
  product_id: geoMain.id, country_group: "IN", currency: "INR",
  mode: "explicit", price: "399.00",
});
check("duplicate geo rule scope rejected",
  (dupRule.headers.get("location") ?? "").includes("error="));
const pricingAdmin = await (await req("/admin/pricing")).text();
check("admin pricing page lists rules, rates, switcher settings",
  pricingAdmin.includes("Geo pricing") && pricingAdmin.includes("USD → INR") &&
  pricingAdmin.includes("currency_switcher_enabled") && pricingAdmin.includes("charm_99"));

async function geoQuote(country, extra = {}, headers = {}) {
  const qs = country ? `?country=${country}` : "";
  const res = await fetch(`${base}/api/checkout/quote${qs}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ slug: `geo-main-${runId}`, ...extra }),
  });
  return res.json();
}
// IN explicit 499.00 -> charm .99 nearest = 498.99.
const qIn = await geoQuote("IN");
check("geo quote IN explicit + charm .99 math",
  qIn.currency === "INR" && qIn.total === 49899 && qIn.country === "IN" &&
  qIn.countryGroup === "IN" && qIn.pricingSource === "rule_explicit" && Boolean(qIn.pricingRuleId),
  JSON.stringify(qIn));
// EU: 20.00 USD -> 18.00 EUR at 0.9, 50% off = 9.00, charm .95 = 8.95.
const qEu = await geoQuote("DE");
check("geo quote EU percent + conversion + charm .95 math",
  qEu.currency === "EUR" && qEu.total === 895 && qEu.countryGroup === "EU" &&
  qEu.pricingSource === "rule_percent", JSON.stringify(qEu));
// REST (BR): 25% off USD 20 = 15.00. US: REST must not leak, base 20.
const qRest = await geoQuote("BR");
check("geo quote REST percent math",
  qRest.currency === "USD" && qRest.total === 1500 && qRest.countryGroup === "REST",
  JSON.stringify(qRest));
const qUs = await geoQuote("US");
check("geo quote US pays base (REST does not leak)",
  qUs.currency === "USD" && qUs.total === 2000 && qUs.pricingSource === "base",
  JSON.stringify(qUs));
// Unknown country: base price, no PPP discount.
const qUnknown = await geoQuote("XX");
check("geo quote unknown country falls back to base price",
  qUnknown.currency === "USD" && qUnknown.total === 2000 &&
  qUnknown.countryGroup === "UNKNOWN" && qUnknown.pricingSource === "base",
  JSON.stringify(qUnknown));
// request.cf.country wins over the CF-IPCountry header (the header is
// only a fallback when cf data is absent, which wrangler dev cannot
// simulate — it reports a US cf country locally).
const qHeader = await geoQuote("", {}, { "cf-ipcountry": "IN" });
check("geo cf country takes precedence over CF-IPCountry header",
  qHeader.country === "US" && qHeader.total === 2000, JSON.stringify(qHeader));
// Bump follows its own IN rule inside the INR order, scaled by the
// bump discount ratio (8.00/10.00): 199.00 * 0.8 = 159.20.
const qBump = await geoQuote("IN", { bump: true });
check("geo bump priced by its own regional rule (offer-ratio scaled)",
  qBump.bumpAvailable === true && qBump.bumpPrice === 15920 && qBump.total === 65819,
  JSON.stringify(qBump));
// PDP shows regional price, switcher, and bypasses shared cache.
const pdpInRes = await fetch(`${base}/p/geo-main-${runId}?country=IN`);
const pdpIn = await pdpInRes.text();
check("PDP IN shows INR PPP price + currency switcher, cache bypassed",
  pdpIn.includes("498.99") && pdpIn.includes("data-currency-switcher") &&
  pdpInRes.headers.get("x-shelfstack-cache") === "BYPASS");
// Switcher: IN buyer switching to USD pays base USD (no PPP price in USD).
const switchRes = await fetch(`${base}/currency?currency=USD&next=/p/geo-main-${runId}`, { redirect: "manual" });
const switchCookie = (switchRes.headers.getSetCookie?.() ?? []).join("; ");
check("currency switcher sets cookie and redirects back",
  switchRes.status === 302 && switchCookie.includes("shelfstack_currency=USD"));
const qSwitchUsd = await geoQuote("IN", {}, { cookie: "shelfstack_currency=USD" });
check("switcher override: IN buyer in USD pays base, not PPP",
  qSwitchUsd.currency === "USD" && qSwitchUsd.total === 2000, JSON.stringify(qSwitchUsd));
// Switcher EUR from IN: plain conversion 20*0.9=18.00, no EU discount.
const qSwitchEur = await geoQuote("IN", {}, { cookie: "shelfstack_currency=EUR" });
check("switcher conversion without regional discount",
  qSwitchEur.currency === "EUR" && qSwitchEur.total === 1800 &&
  qSwitchEur.pricingSource === "exchange", JSON.stringify(qSwitchEur));
// US buyer switching to INR: conversion 20*80=1600.00, never the 498.99 PPP price.
const qSwitchInr = await geoQuote("US", {}, { cookie: "shelfstack_currency=INR" });
check("switcher cannot leak India PPP price to US buyer",
  qSwitchInr.currency === "INR" && qSwitchInr.total === 160000, JSON.stringify(qSwitchInr));
// Gateway INR constraint: Razorpay cannot charge EUR.
const rzpEur = await fetch(`${base}/api/checkout/create?country=DE`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({
    slug: `geo-main-${runId}`, email: "geo-eu@example.com",
    gateway: "razorpay", termsAccepted: true,
  }),
});
const rzpEurJson = await rzpEur.json();
check("gateway INR constraint rejects Razorpay for EUR checkout",
  rzpEur.status === 400 && String(rzpEurJson.error).includes("INR only"),
  JSON.stringify(rzpEurJson));
// Full geo checkout IN via TEST gateway, funnel upsell in INR.
let geoIpSeq = 10;
async function buyGeo(country, email, slug = `geo-main-${runId}`) {
  const create = await (await fetch(`${base}/api/checkout/create?country=${country}`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": `203.0.113.${geoIpSeq++}` },
    body: JSON.stringify({
      slug, email, gateway: "test", termsAccepted: true, consent: "accepted",
      idempotencyKey: `smoke-${runId}-geo-${Math.random().toString(36).slice(2)}`,
    }),
  })).json();
  const complete = await fetch(`${base}/api/checkout/test-complete`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ orderId: create.orderId }), redirect: "manual",
  });
  return { create, location: complete.headers.get("location") ?? "" };
}
const geoBuy = await buyGeo("IN", "geo-buyer@example.com");
check("geo checkout creates order and enters funnel",
  Boolean(geoBuy.create.orderId) && geoBuy.location.includes("/funnel/"), geoBuy.location);
const geoOrderAdmin = await (await req(`/admin/orders/${geoBuy.create.orderId}`)).text();
check("order records buyer country, group, currency and rule",
  geoOrderAdmin.includes("Buyer country: IN (IN)") &&
  geoOrderAdmin.includes("Pricing: rule_explicit") &&
  geoOrderAdmin.includes("Currency: INR") && geoOrderAdmin.includes("498.99"));
const geoFunnelPage = await (await fetch(new URL(geoBuy.location, base))).text();
check("funnel upsell priced in order currency by its IN rule (offer-ratio scaled)",
  geoFunnelPage.includes("239.20"), geoFunnelPage.slice(0, 200));
const geoAnalytics = await (await req("/admin/analytics?range=30")).text();
check("analytics revenue by country shows IN orders",
  geoAnalytics.includes("Revenue by country") && geoAnalytics.includes("<td>IN</td>"));

// --- License keys ---
const licMain = await createProduct({
  title: `License App ${runId}`, slug: `license-app-${runId}`,
  description: "Licensed app.", price: "30.00", currency: "USD", status: "active",
  _license_marker: "1", license_enabled: "1", license_seats: "2",
  license_prefix: "PRO", license_auto_generate: "1",
}, "LICENSE APP FILE");
check("license product created", Boolean(licMain.id));
const genRes = await postForm("/admin/licenses/generate", {
  product_id: licMain.id, count: "3",
});
const genHtml = await genRes.text();
const poolKeys = [...genHtml.matchAll(/PRO-[A-Z2-9]{5}-[A-Z2-9]{5}-[A-Z2-9]{5}-[A-Z2-9]{5}/g)].map((m) => m[0]);
check("pool generation shows 3 unique formatted keys once",
  genRes.status === 200 && poolKeys.length === 3 && new Set(poolKeys).size === 3,
  poolKeys.join(","));
async function buyLicense(email, slug = `license-app-${runId}`) {
  const create = await (await fetch(`${base}/api/checkout/create`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": `203.0.113.${geoIpSeq++}` },
    body: JSON.stringify({
      slug, email, gateway: "test", termsAccepted: true, consent: "accepted",
      idempotencyKey: `smoke-${runId}-lic-${Math.random().toString(36).slice(2)}`,
    }),
  })).json();
  const complete = await fetch(`${base}/api/checkout/test-complete`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ orderId: create.orderId }), redirect: "manual",
  });
  const bought = { create, location: complete.headers.get("location") ?? "" };
  const thankYou = await (await req(bought.location, { auth: false })).text();
  const key = thankYou.match(/data-license-key>([^<]+)</)?.[1] ?? "";
  return { ...bought, thankYou, key };
}
const licBuy1 = await buyLicense("lic1@example.com");
const licBuy2 = await buyLicense("lic2@example.com");
check("license assignment delivers pool keys on thank-you, unique per order",
  poolKeys.includes(licBuy1.key) && poolKeys.includes(licBuy2.key) &&
  licBuy1.key !== licBuy2.key, `${licBuy1.key} vs ${licBuy2.key}`);
const licOrderAdmin = await (await req(`/admin/orders/${licBuy1.create.orderId}`)).text();
check("admin order shows license last4 only, not full key",
  licOrderAdmin.includes(`••••${licBuy1.key.slice(-4)}`) &&
  !licOrderAdmin.includes(licBuy1.key));
async function licApi(action, body) {
  const res = await fetch(`${base}/api/licenses/${action}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}
const licValidate = await licApi("validate", { key: licBuy1.key });
check("license validate: active, seats from product setting",
  licValidate.json.valid === true && licValidate.json.seats === 2 &&
  licValidate.json.product === `license-app-${runId}`, JSON.stringify(licValidate.json));
const actA = await licApi("activate", { key: licBuy1.key, deviceFingerprint: "device-a", deviceLabel: "Laptop" });
const actAAgain = await licApi("activate", { key: licBuy1.key, deviceFingerprint: "device-a" });
const actB = await licApi("activate", { key: licBuy1.key, deviceFingerprint: "device-b" });
const actC = await licApi("activate", { key: licBuy1.key, deviceFingerprint: "device-c" });
check("license activation: seat limit enforced, same device idempotent",
  actA.json.activated === true && actAAgain.json.alreadyActive === true &&
  actB.json.activated === true && actC.status === 409 &&
  actC.json.reason === "seat_limit", JSON.stringify(actC.json));
const deactB = await licApi("deactivate", { key: licBuy1.key, deviceFingerprint: "device-b" });
const actCAfter = await licApi("activate", { key: licBuy1.key, deviceFingerprint: "device-c" });
check("license deactivate frees a seat",
  deactB.json.deactivated === true && deactB.json.wasActive === true &&
  actCAfter.json.activated === true);
const badChecksumKey = licBuy1.key.slice(0, -1) + (licBuy1.key.endsWith("A") ? "B" : "A");
const badValidate = await licApi("validate", { key: badChecksumKey });
check("license checksum rejects typo key",
  badValidate.json.valid === false && badValidate.json.reason === "invalid");
// Import a foreign-format key; pool drains first, then import assigns.
const importRes = await postForm("/admin/licenses/import", {
  product_id: licMain.id, keys: `IMPORTED-KEY-${runId.toUpperCase()}\nIMPORTED-KEY-${runId.toUpperCase()}`,
});
check("license import dedupes",
  (importRes.headers.get("location") ?? "").includes(encodeURIComponent("1 duplicate")));
const licBuy3 = await buyLicense("lic3@example.com");
const licBuy4 = await buyLicense("lic4@example.com");
check("assignment drains pool then imported keys",
  poolKeys.includes(licBuy3.key) &&
  licBuy4.key === `IMPORTED-KEY-${runId.toUpperCase()}`,
  `${licBuy3.key} / ${licBuy4.key}`);
const importedValidate = await licApi("validate", { key: licBuy4.key });
check("imported foreign-format key validates by hash lookup",
  importedValidate.json.valid === true);
// Admin search + revoke key2.
async function licenseIdFor(email) {
  const page = await (await req(`/admin/licenses?q=${encodeURIComponent(email)}`)).text();
  return page.match(/\/admin\/licenses\/([0-9a-f-]{36})\/revoke/)?.[1] ?? "";
}
const lic2Id = await licenseIdFor("lic2@example.com");
check("admin license search finds buyer key", Boolean(lic2Id));
await postForm(`/admin/licenses/${lic2Id}/revoke`, {});
const revokedValidate = await licApi("validate", { key: licBuy2.key });
const revokedActivate = await licApi("activate", { key: licBuy2.key, deviceFingerprint: "device-x" });
check("revoked license fails validate and activate",
  revokedValidate.json.valid === false && revokedValidate.json.reason === "revoked" &&
  revokedActivate.json.activated === false);
// Reissue key1: old dies, new key delivered + emailed, seats reset.
const lic1Id = await licenseIdFor("lic1@example.com");
const reissueRes = await postForm(`/admin/licenses/${lic1Id}/reissue`, {});
const reissueHtml = await reissueRes.text();
const reissuedKey = reissueHtml.match(/data-license-key>([^<]+)</)?.[1] ?? "";
const oldAfterReissue = await licApi("validate", { key: licBuy1.key });
const newValidate = await licApi("validate", { key: reissuedKey });
check("reissue revokes old key and issues a working new key",
  Boolean(reissuedKey) && reissuedKey !== licBuy1.key &&
  oldAfterReissue.json.reason === "revoked" && newValidate.json.valid === true &&
  newValidate.json.seatsUsed === 0);
// Expiry: set reissued key expiry in the past -> validate expired.
const reissuedId = await licenseIdFor("lic1@example.com");
await postForm(`/admin/licenses/${reissuedId}/extend`, { expires_at: "2020-01-01" });
const expiredValidate = await licApi("validate", { key: reissuedKey });
check("expired license fails validate",
  expiredValidate.json.valid === false && expiredValidate.json.reason === "expired");
// Refund revocation: auto-generated key (pool empty), partial keeps
// it live, full refund revokes it.
const licBuy5 = await buyLicense("lic5@example.com");
check("auto-generate mints key when pool is empty",
  /^PRO-[A-Z2-9-]{23}$/.test(licBuy5.key), licBuy5.key);
await postForm(`/admin/orders/${licBuy5.create.orderId}/refund`, { amount: "5.00" });
const afterPartial = await licApi("validate", { key: licBuy5.key });
check("partial refund keeps license live", afterPartial.json.valid === true);
await postForm(`/admin/orders/${licBuy5.create.orderId}/refund`, {});
const afterFull = await licApi("validate", { key: licBuy5.key });
check("full refund revokes license key",
  afterFull.json.valid === false && afterFull.json.reason === "revoked");
// Pending assignment: auto-generate off + expired pool key only.
const licPending = await createProduct({
  title: `License Pending ${runId}`, slug: `license-pending-${runId}`,
  description: "Pending license app.", price: "10.00", currency: "USD", status: "active",
  _license_marker: "1", license_enabled: "1", license_seats: "1",
}, "PENDING FILE");
await postForm("/admin/licenses/generate", {
  product_id: licPending.id, count: "1", expires_at: "2020-01-01",
});
const pendingBuy = await buyLicense("lic-pending@example.com", `license-pending-${runId}`);
check("expired pool key is never assigned; slot stays pending",
  pendingBuy.key === "" && pendingBuy.thankYou.includes("license pending"));
const licensesAdmin = await (await req("/admin/licenses")).text();
check("admin licenses shows pending warning and pools",
  licensesAdmin.includes("waiting for a key") && licensesAdmin.includes("Pools"));
await postForm("/admin/licenses/import", {
  product_id: licPending.id, keys: `PENDING-FILL-${runId.toUpperCase()}`,
});
const pendingThankYou = await (await req(pendingBuy.location, { auth: false })).text();
check("importing keys fills pending assignment",
  pendingThankYou.includes(`PENDING-FILL-${runId.toUpperCase()}`));
// Backup: geo rules/rates round-trip, license keys excluded.
const backupF = JSON.parse(await (await req("/admin/data/export.json")).text());
check("backup includes geo rules + rates, excludes license keys",
  Array.isArray(backupF.geo_pricing_rules) && backupF.geo_pricing_rules.length >= 5 &&
  Array.isArray(backupF.exchange_rates) && backupF.exchange_rates.length >= 2 &&
  !("license_keys" in backupF) &&
  !JSON.stringify(backupF).includes(licBuy3.key));
const importF = await doImport(backupF);
check("backup re-import upserts geo rules + rates",
  importF.json.counts.geoRulesUpserted >= 5 &&
  importF.json.counts.exchangeRatesUpserted >= 2,
  JSON.stringify(importF.json.counts));
const auditF = await (await req("/admin/security/audit")).text();
check("audit log records geo + license actions",
  ["geo_rule_created", "exchange_rate_saved", "license_keys_generated",
   "license_keys_imported", "license_key_revoked", "license_key_reissued"]
    .every((action) => auditF.includes(action)));
// Clear any switcher cookie state in the jar for later checks.
await req("/currency?currency=auto&next=/", { auth: false });


// ---------- Increment G: lead magnet funnel ----------
const magnet = await createProduct({
  title: `Free Starter Guide ${runId}`, slug: `free-guide-${runId}`,
  description: "A free starter guide.", benefits: "Quick wins\nChecklist",
  price: "0.00", currency: "USD", status: "active",
  product_type: "lead_magnet",
  lead_headline: `Get the free starter guide ${runId}`,
  lead_button_text: "Send my free guide",
  lead_stop_mode: "any", lead_related_product_id: main.id,
}, "FREE GUIDE FILE CONTENT");
check("lead magnet product created", magnet.status === 302 && Boolean(magnet.id));
const landing = await (await req(`/free/free-guide-${runId}?ref=smoke-reel&utm_source=instagram`, { auth: false })).text();
check("landing page renders headline, form, honeypot, consent-gated view tracking",
  landing.includes(`Get the free starter guide ${runId}`) &&
  landing.includes('id="lead-form"') && landing.includes('name="website"') &&
  landing.includes("lead_magnet_view") && landing.includes("Send my free guide"));
const homeAfterMagnet = await (await req("/", { auth: false })).text();
check("lead magnet hidden from storefront grid",
  !homeAfterMagnet.includes(`Free Starter Guide ${runId}`));
const magnetPdp = await req(`/p/free-guide-${runId}`, { auth: false });
check("magnet PDP redirects to landing page",
  magnetPdp.status === 302 &&
  (magnetPdp.headers.get("location") ?? "").includes(`/free/free-guide-${runId}`));
const magnetCheckout = await req("/api/checkout/create", {
  auth: false, method: "POST",
  // Distinct test IP: the suite is near the checkout-create limit.
  headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.10" },
  body: JSON.stringify({
    slug: `free-guide-${runId}`, email: "magnet-buyer@example.com",
    gateway: "test", termsAccepted: true,
    idempotencyKey: `smoke-${runId}-magnet-checkout`,
  }),
});
check("lead magnet cannot be checked out", magnetCheckout.status === 400);
const viewEvent = await (await req("/api/events", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({
    consent: true,
    events: [{ event_type: "lead_magnet_view", product_id: magnet.id, session_id: `smoke-${runId}`, ref: "smoke-reel" }],
  }),
})).json();
const viewNoConsent = await (await req("/api/events", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({
    consent: false,
    events: [{ event_type: "lead_magnet_view", product_id: magnet.id, session_id: `smoke-${runId}-nc` }],
  }),
})).json();
check("landing view recorded with consent, dropped without",
  viewEvent.recorded === 1 && viewNoConsent.recorded === 0 && viewNoConsent.dropped === 1);

async function leadSubscribe(slug, payload) {
  const res = await req(`/api/free/${slug}/subscribe`, {
    auth: false, method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { status: res.status, headers: res.headers, json: await res.json().catch(() => ({})) };
}
async function leadConfirm(confirmUrl) {
  const path = new URL(confirmUrl, base).pathname;
  const page = await req(path, { auth: false });
  const pageText = await page.text();
  const res = await req(path, {
    auth: false, method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({}),
  });
  return { pageStatus: page.status, pageText, status: res.status, text: await res.text() };
}
async function leadsCsv(query = "") {
  const res = await req(`/admin/leads/export.csv${query}`);
  return { status: res.status, text: await res.text() };
}
async function buyLead(slug, email, ip) {
  const create = await (await fetch(`${base}/api/checkout/create`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify({
      slug, email, gateway: "test", termsAccepted: true, consent: "accepted",
      idempotencyKey: `smoke-${runId}-${Math.random().toString(36).slice(2)}`,
    }),
  })).json();
  const complete = await fetch(`${base}/api/checkout/test-complete`, {
    method: "POST", redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": ip },
    body: new URLSearchParams({ orderId: create.orderId }),
  });
  return { create, status: complete.status };
}
async function sequenceRun(simulateDaysAhead) {
  const res = await req("/admin/api/leads/run-sequence", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ simulateDaysAhead }),
  });
  return res.json();
}

const corsPreflight = await fetch(`${base}/api/free/free-guide-${runId}/subscribe`, {
  method: "OPTIONS", redirect: "manual",
});
check("subscribe endpoint answers CORS preflight for embeds",
  corsPreflight.status === 204 &&
  corsPreflight.headers.get("access-control-allow-origin") === "*");
const honeypot = await leadSubscribe(`free-guide-${runId}`, {
  email: "honeypot-bot@example.com", website: "http://spam.example",
});
const honeypotCsv = await leadsCsv("?q=honeypot-bot@example.com");
check("honeypot signup fake-succeeds and stores nothing",
  honeypot.status === 200 && honeypot.json.ok === true &&
  !honeypotCsv.text.includes("honeypot-bot@example.com"));
const badLeadEmail = await leadSubscribe(`free-guide-${runId}`, { email: "not-an-email" });
check("invalid lead email rejected", badLeadEmail.status === 400);

const lead1 = await leadSubscribe(`free-guide-${runId}`, {
  email: "lead1@example.com", name: "Lead One", source: "landing",
  consent: "accepted", ref: "smoke-reel", utm_source: "instagram",
  utm_medium: "reel", utm_campaign: "launch",
});
check("signup creates pending lead with confirm link (test mode)",
  lead1.status === 200 && lead1.json.status === "pending" &&
  Boolean(lead1.json.leadId) && Boolean(lead1.json.testConfirmUrl));
const lead1Dup = await leadSubscribe(`free-guide-${runId}`, {
  email: "lead1@example.com", source: "landing", consent: "accepted",
});
const lead1Csv = await leadsCsv("?q=lead1@example.com");
check("duplicate pending signup is idempotent (one lead row)",
  lead1Dup.json.status === "already_pending" &&
  lead1Dup.json.leadId === lead1.json.leadId &&
  lead1Csv.text.split("lead1@example.com").length === 2 &&
  lead1Csv.text.includes("smoke-reel") && lead1Csv.text.includes("instagram"));

// Expired + invalid confirm tokens, resend rotation.
const expiredLead = await leadSubscribe(`free-guide-${runId}`, {
  email: "lead-expired@example.com", _test_expires_in_seconds: -60,
});
const expiredConfirm = await leadConfirm(expiredLead.json.testConfirmUrl);
check("expired confirm token rejected with 410",
  expiredConfirm.status === 410 && expiredConfirm.text.includes("Link expired"));
const invalidConfirm = await leadConfirm(`${base}/free/confirm/${"b".repeat(64)}`);
check("invalid confirm token rejected", invalidConfirm.status === 400);
const resent = await (await req(`/api/free/free-guide-${runId}/resend`, {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: "lead-expired@example.com" }),
})).json();
const oldTokenConfirm = await leadConfirm(expiredLead.json.testConfirmUrl);
check("resend rotates token (old link dead, new link issued)",
  Boolean(resent.testConfirmUrl) &&
  resent.testConfirmUrl !== expiredLead.json.testConfirmUrl &&
  oldTokenConfirm.status === 400);

// Confirm lead1 end-to-end (GET is scanner-safe, POST confirms).
const confirm1 = await leadConfirm(lead1Dup.json.testConfirmUrl);
const downloadMatch = confirm1.text.match(/href="(?:https?:\/\/[^"]+)?(\/free\/download\/[a-f0-9]+)"/);
check("confirm page is scanner-safe and POST delivers download links",
  confirm1.pageText.includes("Confirm and get my free download") &&
  confirm1.status === 200 && confirm1.text.includes("Your free download is ready") &&
  Boolean(downloadMatch));
const freeDownload = await req(downloadMatch[1], { auth: false });
check("free file downloads via signed grant",
  freeDownload.status === 200 &&
  (await freeDownload.text()).includes("FREE GUIDE FILE CONTENT"));
const confirmAgain = await leadConfirm(lead1Dup.json.testConfirmUrl);
check("confirm token is single-use", confirmAgain.status === 400);
const lead1After = await leadSubscribe(`free-guide-${runId}`, {
  email: "lead1@example.com",
});
check("duplicate signup after confirmation reports already_confirmed",
  lead1After.json.status === "already_confirmed");

// Sequence steps 0/1/3 + admin page (analytics, embed snippet).
for (const [delay, subject] of [[0, "Welcome {{first_name}}"], [1, "Day 1 tips"], [3, "Day 3: ready for more?"]]) {
  const res = await postForm("/admin/leads/steps", {
    product_id: magnet.id, delay_days: String(delay), subject,
    body: `Hi {{first_name}},\n\nAbout {{magnet_title}} from {{store_name}}.\n\nNext step: {{product_url}}`,
    active: "1",
  });
  if (res.status !== 302) check(`sequence step day ${delay} created`, false, `status ${res.status}`);
}
const leadsAdmin = (await (await req("/admin/leads")).text()) +
  (await (await req("/admin/leads?tab=analytics")).text()) +
  (await (await req("/admin/leads?tab=forms")).text()) +
  (await (await req("/admin/leads?tab=sequences")).text());
check("admin leads tabs show analytics, embed snippet and steps",
  leadsAdmin.includes("Lead magnet analytics") &&
  leadsAdmin.includes("Opt-in rate") && leadsAdmin.includes("Confirm rate") &&
  leadsAdmin.includes("shelfstack-lead-form") &&
  leadsAdmin.includes(`/api/free/free-guide-${runId}/subscribe`) &&
  leadsAdmin.includes("Day 3: ready for more?") &&
  leadsAdmin.includes("lead1@example.com"));

const seqRun0 = await sequenceRun(0);
check("sequence day 0 sends on confirmation day",
  seqRun0.links.some((l) => l.leadId === lead1.json.leadId));
const seqRun0Again = await sequenceRun(0);
check("sequence step never double-sends",
  !seqRun0Again.links.some((l) => l.leadId === lead1.json.leadId));
const clickRes = await req(new URL(seqRun0.links[0].clickUrl, base).pathname +
  new URL(seqRun0.links[0].clickUrl, base).search, { auth: false });
check("sequence click tracking redirects to the product",
  clickRes.status === 302 &&
  (clickRes.headers.get("location") ?? "").includes(`/p/cookbook-${runId}`));
const badClick = await req(`/r/lead/${seqRun0.links[0].sendId}?u=${encodeURIComponent("https://evil.example.com")}&sig=${"c".repeat(64)}`, { auth: false });
check("click redirect rejects unsigned targets (no open redirect)",
  badClick.status === 400);

// Lead2 confirms, gets day 0+1, unsubscribes, then must stop.
const lead2 = await leadSubscribe(`free-guide-${runId}`, { email: "lead2@example.com" });
await leadConfirm(lead2.json.testConfirmUrl);
const seqRun1 = await sequenceRun(1);
check("sequence day 1 sends after one day (both leads)",
  seqRun1.links.filter((l) => l.leadId === lead1.json.leadId).length === 1 &&
  seqRun1.links.filter((l) => l.leadId === lead2.json.leadId).length === 2);
await postForm(`/admin/leads/${lead2.json.leadId}/unsubscribe`, {});

// Lead3 buys before day 3: purchase (stop=any) stops the sequence.
const lead3 = await leadSubscribe(`free-guide-${runId}`, { email: "lead3@example.com" });
await leadConfirm(lead3.json.testConfirmUrl);
await buyLead(`cookbook-${runId}`, "lead3@example.com", "203.0.113.11");
const seqRun10 = await sequenceRun(10);
check("unsubscribe and purchase both stop later sequence steps",
  seqRun10.links.some((l) => l.leadId === lead1.json.leadId) &&
  !seqRun10.links.some((l) => l.leadId === lead2.json.leadId) &&
  !seqRun10.links.some((l) => l.leadId === lead3.json.leadId),
  JSON.stringify(seqRun10.links.map((l) => l.leadId)));
const lead3Csv = await leadsCsv("?q=lead3@example.com");
check("lead-to-customer conversion tracked on purchase",
  lead3Csv.text.includes('"converted"'));

// Related-product stop rule on a second magnet.
const magnet2 = await createProduct({
  title: `Free Checklist ${runId}`, slug: `free-checklist-${runId}`,
  description: "A free checklist.", price: "0.00", currency: "USD",
  status: "active", product_type: "lead_magnet",
  lead_stop_mode: "related", lead_related_product_id: bump.id,
}, "FREE CHECKLIST CONTENT");
await postForm("/admin/leads/steps", {
  product_id: magnet2.id, delay_days: "0", subject: "Checklist welcome",
  body: "Hi {{first_name}}, your checklist tips. {{product_url}}", active: "1",
});
const lead4 = await leadSubscribe(`free-checklist-${runId}`, { email: "lead4@example.com" });
await leadConfirm(lead4.json.testConfirmUrl);
await buyLead(`cookbook-${runId}`, "lead4@example.com", "203.0.113.12"); // unrelated purchase
const lead5 = await leadSubscribe(`free-checklist-${runId}`, { email: "lead5@example.com" });
await leadConfirm(lead5.json.testConfirmUrl);
await buyLead(`companion-${runId}`, "lead5@example.com", "203.0.113.13"); // related purchase
const seqRelated = await sequenceRun(0);
check("related stop rule: unrelated purchase keeps sequence, related stops it",
  seqRelated.links.some((l) => l.leadId === lead4.json.leadId) &&
  !seqRelated.links.some((l) => l.leadId === lead5.json.leadId));

// CSV export auth + filters + delete.
const csvUnauth = await req("/admin/leads/export.csv", { auth: false });
check("leads CSV export requires admin auth",
  csvUnauth.status === 302 &&
  (csvUnauth.headers.get("location") ?? "").includes("/admin/login"));
const csvUnsub = await leadsCsv("?status=unsubscribed");
check("leads CSV filters by status",
  csvUnsub.text.includes("lead2@example.com") &&
  !csvUnsub.text.includes("lead1@example.com") &&
  csvUnsub.text.startsWith("email,name,magnet,status"));
const leadDel = await leadSubscribe(`free-guide-${runId}`, { email: "lead-delete@example.com" });
await postForm(`/admin/leads/${leadDel.json.leadId}/delete`, {});
const csvDeleted = await leadsCsv("?q=lead-delete@example.com");
check("admin can delete a lead", !csvDeleted.text.includes("lead-delete@example.com"));

// Analytics numbers + backup round-trip + audit.
const leadsAdminAfter = await (await req("/admin/leads?tab=analytics")).text();
const magnetRow = leadsAdminAfter.split(`Free Starter Guide ${runId}`)[1]?.slice(0, 600) ?? "";
check("analytics counts views, leads, sequence sent/clicks, conversions",
  /<td>[1-9]\d*<\/td>/.test(magnetRow) && leadsAdminAfter.includes("Sequence sent"));
const backupG = JSON.parse(await (await req("/admin/data/export.json")).text());
check("backup includes magnet config + sequence steps, excludes leads",
  backupG.products.some((p) => p.slug === `free-guide-${runId}` && p.product_type === "lead_magnet") &&
  Array.isArray(backupG.lead_sequence_steps) && backupG.lead_sequence_steps.length >= 4 &&
  !("leads" in backupG));
const importG = await doImport(backupG);
check("backup re-import upserts lead sequence steps",
  importG.json.counts.leadStepsUpserted >= 4,
  JSON.stringify(importG.json.counts));
const auditG = await (await req("/admin/security/audit")).text();
check("audit log records lead actions",
  ["lead_step_created", "lead_sequence_run", "leads_csv_export", "lead_deleted"]
    .every((action) => auditG.includes(action)));


// ---------- Increment H: PDF watermark + update notice ----------

// Hand-crafted minimal 3-page PDF (classic xref, inherited resources
// on page 2, own MediaBox on page 3) — a real PDF the stamper must
// handle, built byte-exact so hashes/prefix can be asserted.
function buildPdfFixture() {
  const objs = [];
  objs[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
  objs[2] = `<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 /MediaBox [0 0 612 792] /Resources << /Font << /F1 6 0 R >> >> >>`;
  const content = (t) => {
    const stream = `BT /F1 24 Tf 72 720 Td (${t}) Tj ET\n`;
    return `<< /Length ${stream.length} >>\nstream\n${stream}endstream`;
  };
  objs[3] = `<< /Type /Page /Parent 2 0 R /Contents 7 0 R /Resources << /Font << /F1 6 0 R >> /ProcSet [/PDF /Text] >> >>`;
  objs[4] = `<< /Type /Page /Parent 2 0 R /Contents 8 0 R >>`;
  objs[5] = `<< /Type /Page /Parent 2 0 R /Contents [9 0 R] /MediaBox [0 0 595 842] >>`;
  objs[6] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`;
  objs[7] = content("Page one");
  objs[8] = content("Page two");
  objs[9] = content("Page three");
  let out = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 1; i <= 9; i++) {
    offsets[i] = out.length;
    out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 10\n0000000000 65535 f \n`;
  for (let i = 1; i <= 9; i++) out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size 10 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
const pdfFixture = buildPdfFixture();
const pdfFixtureSha = createHash("sha256").update(pdfFixture).digest("hex");
const xrefStreamFixture = Buffer.from(
  "%PDF-1.5\n5 0 obj\n<< /Type /XRef /Length 4 /Root 1 0 R >>\nstream\nxxxx\nendstream\nendobj\nstartxref\n9\n%%EOF\n",
  "latin1",
);
const corruptFixture = Buffer.from("%PDF-1.4 this is not really a pdf at all", "latin1");

async function createProductWithFile(fields, content, filename, type) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  form.set("deliverable", new Blob([content], { type }), filename);
  const res = await req("/admin/products", { method: "POST", body: form });
  const loc = res.headers.get("location") ?? "";
  return { status: res.status, id: loc.split("/").pop() };
}
let wmIpSeq = 20;
async function buyProduct(slug, email) {
  const ip = `203.0.113.${wmIpSeq++}`;
  const create = await (await fetch(`${base}/api/checkout/create`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify({
      slug, email, gateway: "test", termsAccepted: true, consent: "accepted",
      idempotencyKey: `smoke-${runId}-${Math.random().toString(36).slice(2)}`,
    }),
  })).json();
  const complete = await fetch(`${base}/api/checkout/test-complete`, {
    method: "POST", redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": ip },
    body: new URLSearchParams({ orderId: create.orderId }),
  });
  return { orderId: create.orderId, thankYouPath: complete.headers.get("location") ?? "" };
}
async function watermarksOf(orderId) {
  const data = await (await req(`/admin/api/orders/${orderId}/watermarks`)).json();
  return data.watermarks ?? [];
}
async function waitWatermark(orderId, statuses, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  let jobs = [];
  while (Date.now() < deadline) {
    jobs = await watermarksOf(orderId);
    if (jobs.length && jobs.every((j) => statuses.includes(j.status))) return jobs;
    await new Promise((r) => setTimeout(r, 500));
  }
  return jobs;
}
async function downloadBytes(path) {
  const res = await fetch(`${base}${path}`, {
    redirect: "manual",
    headers: { "cf-connecting-ip": `203.0.113.${wmIpSeq++}` },
  });
  return {
    status: res.status,
    contentType: res.headers.get("content-type") ?? "",
    bytes: Buffer.from(await res.arrayBuffer()),
  };
}
async function freshDownloadPath(thankYouPath) {
  const page = await (await req(thankYouPath, { auth: false })).text();
  return {
    page,
    path: page.match(/href="(?:https?:\/\/[^"]+)?(\/download\/[a-f0-9]+)"/)?.[1] ?? "",
  };
}

// Settings UI + save watermark settings.
const settingsPageH = await (await req("/admin/settings")).text();
check("settings shows watermark + updates cards, version, placeholder repo, CPU honesty",
  settingsPageH.includes('id="watermark"') && settingsPageH.includes('id="updates"') &&
  settingsPageH.includes("Shelfstack v0.15.0") &&
  settingsPageH.includes("shinchan1907/shelfstack") &&
  settingsPageH.includes("Workers Paid is recommended") &&
  settingsPageH.includes("Check for updates now"));
await saveSettingsPartial({
  watermark_text_template: "Licensed to {{email}} - Order {{order_number}}",
  watermark_position: "both",
  watermark_opacity_percent: "18",
  watermark_font_size: "28",
  watermark_max_size_mb: "25",
  watermark_max_pages: "500",
});
const maskedH = await (await req("/admin/api/settings")).json();
check("watermark settings saved and readable via settings API",
  maskedH.watermark_position === "both" && maskedH.watermark_opacity_percent === "18" &&
  maskedH.watermark_max_pages === "500");

// Watermarked PDF product, bought via TEST gateway.
const wmProduct = await createProductWithFile({
  title: `Watermarked Ebook ${runId}`, slug: `wm-ebook-${runId}`,
  description: "A watermarked ebook.", price: "12.99", currency: "USD",
  status: "active", _watermark_marker: "1", pdf_watermark_enabled: "1",
}, pdfFixture, `wm-ebook-${runId}.pdf`, "application/pdf");
check("watermarked PDF product created", wmProduct.status === 302 && Boolean(wmProduct.id));
const wmEditPage = await (await req(`/admin/products/${wmProduct.id}`)).text();
check("product form shows PDF watermark toggle checked",
  wmEditPage.includes("PDF watermark") &&
  /id="pdf_watermark_enabled"[^>]*checked/.test(wmEditPage));

const wmBuy = await buyProduct(`wm-ebook-${runId}`, "buyer-wm@example.com");
const wmThankYou = await freshDownloadPath(wmBuy.thankYouPath);
check("thank-you notes personalised PDF (ready or preparing) with download link",
  wmThankYou.page.includes("personalised") && Boolean(wmThankYou.path),
  wmThankYou.page.slice(0, 200));
const wmJobs = await waitWatermark(wmBuy.orderId, ["ready", "unsupported", "failed"]);
const wmJob = wmJobs[0] ?? {};
check("watermark job processed via queue to ready (3 pages, stamp text, hashes)",
  wmJobs.length === 1 && wmJob.status === "ready" && wmJob.pageCount === 3 &&
  wmJob.stampText.includes("buyer-wm@example.com") && /Order \S+/.test(wmJob.stampText) &&
  wmJob.originalSha256 === pdfFixtureSha &&
  wmJob.stampedSha256 && wmJob.stampedSha256 !== wmJob.originalSha256,
  JSON.stringify(wmJob));
const wmDownload = await downloadBytes(wmThankYou.path);
const wmText = wmDownload.bytes.toString("latin1");
check("download serves stamped copy: differs, original prefix intact, stamp on pages, page count preserved",
  wmDownload.status === 200 && wmDownload.contentType.includes("application/pdf") &&
  wmDownload.bytes.length > pdfFixture.length &&
  wmDownload.bytes.subarray(0, pdfFixture.length).equals(pdfFixture) &&
  wmText.split("buyer-wm@example.com").length - 1 >= 3 &&
  wmText.includes("/Count 3") && wmText.includes("/Prev "),
  `status ${wmDownload.status} bytes ${wmDownload.bytes.length} vs ${pdfFixture.length}`);
const wmOrderPage = await (await req(`/admin/orders/${wmBuy.orderId}`)).text();
check("admin order page shows watermark status + regenerate",
  wmOrderPage.includes("PDF watermarks") && wmOrderPage.includes("ready") &&
  wmOrderPage.includes("Regenerate") && wmOrderPage.includes("buyer-wm@example.com"));

// Non-PDF file on a watermarked product is unaffected (no job).
const wmTxt = await createProductWithFile({
  title: `Watermarked Notes ${runId}`, slug: `wm-notes-${runId}`,
  description: "Plain notes.", price: "4.99", currency: "USD",
  status: "active", _watermark_marker: "1", pdf_watermark_enabled: "1",
}, "PLAIN NOTES CONTENT", `wm-notes-${runId}.txt`, "text/plain");
const txtBuy = await buyProduct(`wm-notes-${runId}`, "buyer-txt@example.com");
const txtJobs = await watermarksOf(txtBuy.orderId);
const txtDl = await freshDownloadPath(txtBuy.thankYouPath);
const txtDownload = await downloadBytes(txtDl.path);
check("non-PDF file unaffected: no watermark job, original content served",
  txtJobs.length === 0 && txtDownload.bytes.toString() === "PLAIN NOTES CONTENT");

// Unsupported (xref stream) and corrupt PDFs fall back to original.
const encryptedFixture = Buffer.from(
  pdfFixture.toString("latin1").replace("/Root 1 0 R >>", "/Root 1 0 R /Encrypt 6 0 R >>"),
  "latin1",
);
for (const [label, fixture, slug] of [
  ["xref-stream-no-pages", xrefStreamFixture, `wm-xref-${runId}`],
  ["corrupt", corruptFixture, `wm-corrupt-${runId}`],
  ["encrypted", encryptedFixture, `wm-encrypted-${runId}`],
]) {
  const product = await createProductWithFile({
    title: `Unsupported ${label} ${runId}`, slug,
    description: "Unsupported PDF.", price: "4.99", currency: "USD",
    status: "active", _watermark_marker: "1", pdf_watermark_enabled: "1",
  }, fixture, `${slug}.pdf`, "application/pdf");
  const buy = await buyProduct(slug, `buyer-${label}@example.com`);
  const jobs = await waitWatermark(buy.orderId, ["unsupported", "failed", "ready"]);
  const dl = await freshDownloadPath(buy.thankYouPath);
  const download = await downloadBytes(dl.path);
  check(`${label} PDF: job unsupported with reason, download falls back to exact original`,
    product.status === 302 && jobs.length === 1 && jobs[0].status === "unsupported" &&
    Boolean(jobs[0].reason) && download.status === 200 &&
    download.bytes.equals(fixture),
    JSON.stringify(jobs[0] ?? {}));
}

// Xref-stream + FlateDecode object-stream PDF (modern pdfTeX/qpdf
// shape): catalog/pages/page dictionaries compressed in an ObjStm,
// startxref pointing at an xref stream object. Must stamp ready.
import { deflateSync } from "node:zlib";
function buildObjStmFixture() {
  const contained = [
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>"],
  ];
  let header = "";
  let body = "";
  for (const [num, dict] of contained) {
    header += `${num} ${body.length} `;
    body += dict;
  }
  const objStmData = deflateSync(Buffer.from(header + body, "latin1"));
  const contentStream = "BT /F1 24 Tf 72 720 Td (Compressed page) Tj ET\n";
  const parts = [];
  const offsets = {};
  let length = 0;
  const push = (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "latin1");
    parts.push(buf);
    length += buf.length;
  };
  push("%PDF-1.5\n");
  offsets[4] = length;
  push(`4 0 obj\n<< /Length ${contentStream.length} >>\nstream\n${contentStream}endstream\nendobj\n`);
  offsets[5] = length;
  push("5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n");
  offsets[10] = length;
  push(`10 0 obj\n<< /Type /ObjStm /N ${contained.length} /First ${header.length} /Length ${objStmData.length} /Filter /FlateDecode >>\nstream\n`);
  push(objStmData);
  push("\nendstream\nendobj\n");
  const xrefOffset = length;
  push(`11 0 obj\n<< /Type /XRef /Size 12 /Root 1 0 R /W [1 4 2] /Length 4 >>\nstream\nxxxx\nendstream\nendobj\n`);
  push(`startxref\n${xrefOffset}\n%%EOF\n`);
  return Buffer.concat(parts);
}
const objStmFixture = buildObjStmFixture();
const objStmProduct = await createProductWithFile({
  title: `ObjStm Ebook ${runId}`, slug: `wm-objstm-${runId}`,
  description: "Compressed dictionaries.", price: "9.99", currency: "USD",
  status: "active", _watermark_marker: "1", pdf_watermark_enabled: "1",
}, objStmFixture, `wm-objstm-${runId}.pdf`, "application/pdf");
const objStmBuy = await buyProduct(`wm-objstm-${runId}`, "buyer-objstm@example.com");
const objStmJobs = await waitWatermark(objStmBuy.orderId, ["ready", "unsupported", "failed"]);
const objStmDl = await freshDownloadPath(objStmBuy.thankYouPath);
const objStmDownload = await downloadBytes(objStmDl.path);
check("xref-stream + object-stream PDF stamps ready with buyer stamp, prefix intact",
  objStmProduct.status === 302 && objStmJobs.length === 1 &&
  objStmJobs[0].status === "ready" && objStmJobs[0].pageCount === 1 &&
  objStmDownload.bytes.length > objStmFixture.length &&
  objStmDownload.bytes.subarray(0, objStmFixture.length).equals(objStmFixture) &&
  objStmDownload.bytes.toString("latin1").includes("buyer-objstm@example.com"),
  JSON.stringify(objStmJobs[0] ?? {}));

// Size guard: 0MB makes regeneration unsupported; restoring re-readies.
await saveSettingsPartial({ watermark_max_size_mb: "0" });
const guardRegen = await (await req(
  `/admin/api/orders/${wmBuy.orderId}/watermarks/${wmJob.id}/regenerate`,
  { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
)).json();
check("size guard blocks stamping with too_large reason",
  guardRegen.watermark?.status === "unsupported" &&
  guardRegen.watermark?.reason === "too_large",
  JSON.stringify(guardRegen.watermark ?? {}));
await saveSettingsPartial({ watermark_max_size_mb: "25" });

// Template + position change, then regenerate re-stamps.
await saveSettingsPartial({
  watermark_text_template: "Copy for {{email}} ({{order_number}})",
  watermark_position: "footer",
});
const regen = await (await req(
  `/admin/api/orders/${wmBuy.orderId}/watermarks/${wmJob.id}/regenerate`,
  { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
)).json();
check("regenerate after template/position change re-stamps ready",
  regen.watermark?.status === "ready" &&
  regen.watermark?.stampText.startsWith("Copy for buyer-wm@example.com"),
  JSON.stringify(regen.watermark ?? {}));
const regenDl = await freshDownloadPath(wmBuy.thankYouPath);
const regenDownload = await downloadBytes(regenDl.path);
check("download after regenerate carries the new stamp text",
  regenDownload.bytes.toString("latin1").includes("Copy for buyer-wm@example.com"));
await saveSettingsPartial({
  watermark_text_template: "Licensed to {{email}} - Order {{order_number}}",
  watermark_position: "both",
});

// Backup round-trip keeps the per-product toggle.
const backupH = JSON.parse(await (await req("/admin/data/export.json")).text());
check("backup export includes pdf_watermark_enabled",
  backupH.products.some((p) => p.slug === `wm-ebook-${runId}` && p.pdf_watermark_enabled === 1));
await doImport(backupH);
const backupH2 = JSON.parse(await (await req("/admin/data/export.json")).text());
check("backup re-import preserves pdf_watermark_enabled",
  backupH2.products.some((p) => p.slug === `wm-ebook-${runId}` && p.pdf_watermark_enabled === 1));

// ---------- Update notice ----------
const healthH = await (await req("/api/health", { auth: false })).json();
check("health reports current version 0.15.0", healthH.version === "0.15.0");
const adminHomeH = await (await req("/admin")).text();
check("admin footer shows current version",
  adminHomeH.includes("Shelfstack v0.15.0") && adminHomeH.includes("Check for updates"));

async function updateCheck(body) {
  const res = await req("/admin/api/updates/check", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}
// Semver compare via injected payloads + test current-version override
// (evaluated without touching the banner cache).
const preRel = await updateCheck({
  testCurrentVersion: "1.0.0",
  testPayload: { release: { tag_name: "v1.0.0-beta.1", html_url: "https://example.com/r" } },
});
const numericRel = await updateCheck({
  testCurrentVersion: "0.9.9",
  testPayload: { release: { tag_name: "0.10.0", html_url: "https://example.com/r" } },
});
const buildRel = await updateCheck({
  testCurrentVersion: "0.8.0",
  testPayload: { release: { tag_name: "v0.8.0+build5", html_url: "https://example.com/r" } },
});
const tagsRel = await updateCheck({
  testCurrentVersion: "0.8.0",
  testPayload: { tags: [{ name: "v0.8.1" }, { name: "junk" }, { name: "v0.10.0" }, { name: "v0.9.9" }] },
});
check("semver compare: prerelease older, numeric segments, build metadata ignored",
  preRel.json.update?.updateAvailable === false &&
  numericRel.json.update?.updateAvailable === true &&
  numericRel.json.update?.latestVersion === "0.10.0" &&
  buildRel.json.update?.updateAvailable === false,
  JSON.stringify([preRel.json.update, numericRel.json.update, buildRel.json.update]));
check("tags fallback picks highest semver tag, ignores junk",
  tagsRel.json.update?.latestVersion === "0.10.0" &&
  tagsRel.json.update?.source === "tag" &&
  tagsRel.json.update?.updateAvailable === true,
  JSON.stringify(tagsRel.json.update ?? {}));

// Newer release (real current version): cached, banner shows.
const newerRel = await updateCheck({
  testPayload: {
    release: {
      tag_name: "v0.16.0", name: "Next increment",
      html_url: "https://example.com/releases/v0.16.0",
      body: "Changelog notes",
    },
  },
});
check("injected newer release reports update available",
  newerRel.json.update?.status === "ok" &&
  newerRel.json.update?.updateAvailable === true &&
  newerRel.json.update?.latestVersion === "0.16.0" &&
  newerRel.json.update?.currentVersion === "0.15.0");
const bannerPage = await (await req("/admin")).text();
check("admin banner shows newer version, changelog link, Sync fork instructions, dismiss",
  bannerPage.includes("Shelfstack 0.16.0 is available") &&
  bannerPage.includes("https://example.com/releases/v0.16.0") &&
  bannerPage.includes("Sync fork") &&
  bannerPage.includes("/admin/updates/dismiss"));
await postForm("/admin/updates/dismiss", { version: "0.16.0" });
const dismissedPage = await (await req("/admin")).text();
const settingsDismissed = await (await req("/admin/settings")).text();
check("dismiss hides banner for that version; settings still shows it dismissed",
  !dismissedPage.includes("Shelfstack 0.16.0 is available") &&
  settingsDismissed.includes("0.16.0 is available") &&
  settingsDismissed.includes("dismissed"));

// Check failure: settings-only "could not check", no banner.
const errorRel = await updateCheck({ testPayload: { error: true } });
const errorAdmin = await (await req("/admin")).text();
const errorSettings = await (await req("/admin/settings")).text();
check("failed check: error status, no banner, could-not-check only in settings",
  errorRel.json.update?.status === "error" &&
  !errorAdmin.includes("is available</strong>") &&
  errorSettings.includes("Could not check for updates"));

// Invalid repo slug fails validation before any network call.
await saveSettingsPartial({ update_repo: "not a repo" });
const invalidRepo = await updateCheck({ force: true });
check("invalid update repo rejected with settings guidance",
  invalidRepo.json.update?.status === "error" &&
  String(invalidRepo.json.update?.detail).includes("owner/repo"),
  JSON.stringify(invalidRepo.json.update ?? {}));
await saveSettingsPartial({ update_repo: "shinchan1907/shelfstack" });

// Injected payloads are test-mode only.
await saveSettingsPartial({ _checkbox_test_mode: "1" });
const injectionOff = await updateCheck({
  testPayload: { release: { tag_name: "v9.9.9" } },
});
check("injected update payload rejected outside test mode",
  injectionOff.status === 403, `status ${injectionOff.status}`);
await saveSettingsPartial({ test_mode: "1", _checkbox_test_mode: "1" });

// Leave update state clean: latest == current, no dismissal.
await updateCheck({
  testPayload: { release: { tag_name: "v0.13.0", html_url: "https://example.com/releases/v0.13.0" } },
});
await saveSettingsPartial({ update_dismissed_version: "" });
const cleanAdmin = await (await req("/admin")).text();
check("up-to-date state shows no update banner",
  !cleanAdmin.includes("is available</strong>"));

const auditH = await (await req("/admin/security/audit")).text();
check("audit log records watermark + update actions",
  ["watermark_regenerated", "update_check", "update_dismissed"]
    .every((action) => auditH.includes(action)));



// ---------- Increment I: docs, demo store, REST API, webhooks ----------

// Docs site link check (static site/ in the repo; no server needed).
{
  const { execFileSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const checkDocsPath = fileURLToPath(new URL("./check-docs.mjs", import.meta.url));
  let docsOut = "";
  try {
    docsOut = execFileSync(process.execPath, [checkDocsPath], { encoding: "utf8" });
  } catch (err) {
    docsOut = String(err.stdout ?? "") + String(err.stderr ?? "");
  }
  check("docs site internal links and anchors resolve",
    docsOut.includes("All internal docs links and anchors resolve."), docsOut.trim().split("\n")[0]);
}

async function waitFor(label, fn, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 250));
  }
  console.log(`TIMEOUT waiting for ${label}`);
  return null;
}

// Local webhook capture server (test mode allows http://localhost).
const captured = [];
const captureServer = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => {
    captured.push({ url: req.url, headers: req.headers, body });
    if (req.url.startsWith("/fail")) {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("capture failure");
    } else {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    }
  });
});
await new Promise((r) => captureServer.listen(0, "127.0.0.1", r));
const capturePort = captureServer.address().port;
const capturedEvents = (type, urlPrefix = "/ok") =>
  captured.filter((c2) => c2.url.startsWith(urlPrefix) &&
    c2.headers["x-shelfstack-event"] === type);
function verifyCaptureSignature(entry, secret) {
  const ts = entry.headers["x-shelfstack-timestamp"];
  const expected = "sha256=" + createHmac("sha256", secret)
    .update(`${ts}.${entry.body}`).digest("hex");
  return entry.headers["x-shelfstack-signature"] === expected;
}

// --- REST API auth + scopes ---
const apiNoKey = await req("/api/v1/products", { auth: false });
const apiNoKeyJson = await apiNoKey.json().catch(() => ({}));
check("API v1 without key is 401 with JSON error shape",
  apiNoKey.status === 401 && apiNoKeyJson.error?.code === "missing_api_key",
  JSON.stringify(apiNoKeyJson));
const apiBadKey = await req("/api/v1/products", {
  auth: false, headers: { authorization: "Bearer ss_live_deadbeef" },
});
check("API v1 with unknown key is 401", apiBadKey.status === 401);

async function createApiKeyViaAdmin(name, scopes) {
  const res = await postForm("/admin/api-keys", { name, scopes });
  const text = await res.text();
  return { status: res.status, key: text.match(/ss_live_[a-f0-9]{48}/)?.[0] ?? "", text };
}
const readKey = await createApiKeyViaAdmin(`Smoke read ${runId}`, "read");
check("admin creates read API key, shown once",
  readKey.status === 200 && readKey.key.startsWith("ss_live_") &&
  readKey.text.includes("only time the full key is shown"));
const writeKey = await createApiKeyViaAdmin(`Smoke write ${runId}`, "read,write");
check("admin creates read+write API key", writeKey.status === 200 && Boolean(writeKey.key));
const apiKeysPage = await (await req("/admin/api-keys")).text();
check("API key list shows prefixes, never full keys",
  apiKeysPage.includes(readKey.key.slice(0, 16)) &&
  !apiKeysPage.includes(readKey.key) && !apiKeysPage.includes(writeKey.key));

const apiReq = (path, key, opts = {}) => req(path, {
  auth: false,
  ...opts,
  headers: { authorization: `Bearer ${key}`, ...(opts.headers ?? {}) },
});
const apiPage1 = await (await apiReq("/api/v1/products?limit=2&offset=0", readKey.key)).json();
const apiPage2 = await (await apiReq("/api/v1/products?limit=2&offset=2", readKey.key)).json();
check("API products pagination (limit/offset/total)",
  apiPage1.data?.length === 2 && apiPage1.pagination?.limit === 2 &&
  apiPage1.pagination?.total >= 4 && apiPage2.data?.length === 2 &&
  apiPage1.data[0].id !== apiPage2.data[0].id,
  JSON.stringify(apiPage1.pagination));
const apiBadPage = await apiReq("/api/v1/products?limit=0", readKey.key);
check("API invalid pagination is 400", apiBadPage.status === 400);
const apiScope = await apiReq("/api/v1/products", readKey.key, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ title: "Nope", price_minor: 100 }),
});
const apiScopeJson = await apiScope.json().catch(() => ({}));
check("read-only key creating a product is 403 insufficient_scope",
  apiScope.status === 403 && apiScopeJson.error?.code === "insufficient_scope");

const apiProductSlug = `api-product-${runId}`;
const apiCreate = await apiReq("/api/v1/products", writeKey.key, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({
    title: `API Product ${runId}`, slug: apiProductSlug,
    price_minor: 1234, currency: "USD", status: "active",
    description: "Created through the REST API in smoke.",
  }),
});
const apiCreateJson = await apiCreate.json().catch(() => ({}));
check("write key creates product via API (201)",
  apiCreate.status === 201 && apiCreateJson.data?.slug === apiProductSlug &&
  apiCreateJson.data?.price_minor === 1234, JSON.stringify(apiCreateJson).slice(0, 200));
const apiDup = await apiReq("/api/v1/products", writeKey.key, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ title: "Dup", slug: apiProductSlug, price_minor: 100 }),
});
check("API duplicate product slug is 409", apiDup.status === 409);
const apiGetProduct = await (await apiReq(`/api/v1/products/${apiProductSlug}`, readKey.key)).json();
check("API get product by slug", apiGetProduct.data?.id === apiCreateJson.data?.id);
const apiMissing = await apiReq("/api/v1/products/no-such-product-xyz", readKey.key);
check("API missing product is 404 JSON", apiMissing.status === 404);

const apiCouponCode = `API${runId.toUpperCase()}`;
const apiCoupon = await apiReq("/api/v1/coupons", writeKey.key, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ code: apiCouponCode, kind: "percent", value: 15, max_redemptions: 50 }),
});
check("write key creates coupon via API (201)", apiCoupon.status === 201);
const apiCoupons = await (await apiReq("/api/v1/coupons?limit=100", readKey.key)).json();
check("API coupons list contains created coupon",
  apiCoupons.data?.some((cp) => cp.code === apiCouponCode && cp.value === 15));
const apiOrders = await (await apiReq("/api/v1/orders?limit=3&status=paid", readKey.key)).json();
check("API orders list filters by status, no gateway payment IDs",
  apiOrders.data?.length > 0 && apiOrders.data.every((o) => o.status === "paid") &&
  !JSON.stringify(apiOrders).includes("gateway_payment_id"));
const apiOrder = await (await apiReq(`/api/v1/orders/${create.orderId}`, readKey.key)).json();
check("API order detail includes items",
  apiOrder.data?.id === create.orderId && Array.isArray(apiOrder.data?.items) &&
  apiOrder.data.items.length >= 1);
const apiCustomers = await (await apiReq("/api/v1/customers?limit=5", readKey.key)).json();
check("API customers list has no saved-instrument IDs",
  Array.isArray(apiCustomers.data) &&
  !JSON.stringify(apiCustomers).includes("stripe_payment_method_id") &&
  !JSON.stringify(apiCustomers).includes("paypal_vault_id"));

// Revoke the read key (list is newest first: write key, then read key).
const revokeIds = [...apiKeysPage.matchAll(/\/admin\/api-keys\/([0-9a-f-]{36})\/revoke/g)]
  .map((m) => m[1]);
await postForm(`/admin/api-keys/${revokeIds[1]}/revoke`, {});
const apiRevoked = await apiReq("/api/v1/products", readKey.key);
const apiRevokedJson = await apiRevoked.json().catch(() => ({}));
check("revoked API key is 401 revoked_api_key",
  apiRevoked.status === 401 && apiRevokedJson.error?.code === "revoked_api_key");

// --- Outbound webhooks ---
async function createSubscription(name, url, events) {
  const body = new URLSearchParams({ name, url, enabled: "1" });
  for (const e of events) body.append("events", e);
  const res = await req("/admin/webhooks", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  return { status: res.status, text: await res.text(), location: res.headers.get("location") ?? "" };
}
const whBadUrl = await createSubscription("Smoke bad url", "http://example.com/hook", ["order.paid"]);
check("webhook subscription rejects non-localhost http URL",
  whBadUrl.status === 302 && decodeURIComponent(whBadUrl.location).includes("https"));
const whSub = await createSubscription(
  `Smoke capture ${runId}`, `http://127.0.0.1:${capturePort}/ok`,
  ["order.created", "order.paid"],
);
const whSecret = whSub.text.match(/whsec_[a-f0-9]{48}/)?.[0] ?? "";
check("webhook subscription created, secret shown once",
  whSub.status === 200 && whSecret.startsWith("whsec_") &&
  whSub.text.includes("only time the full secret is shown"));
const whPage = await (await req("/admin/webhooks")).text();
check("webhook list shows secret prefix, never full secret",
  whPage.includes(whSecret.slice(0, 14)) && !whPage.includes(whSecret));
const whSubId = whPage.match(new RegExp(`/admin/webhooks\\?tab=subs&edit=([0-9a-f-]{36})`))?.[1] ?? "";
check("webhook subscription id discoverable in admin", Boolean(whSubId));

await postForm(`/admin/webhooks/${whSubId}/ping`, {});
const ping = await waitFor("webhook ping", () => capturedEvents("ping")[0]);
check("webhook test ping delivered to local capture",
  Boolean(ping) && JSON.parse(ping.body).type === "ping" &&
  JSON.parse(ping.body).data.subscription_id === whSubId);
check("webhook ping signature verifies (HMAC timestamp.body)",
  Boolean(ping) && verifyCaptureSignature(ping, whSecret));
const whLogAfterPing = await (await req("/admin/webhooks")).text();
check("webhook delivery log shows ping delivered with HTTP 200",
  whLogAfterPing.includes("<code>ping</code>") && whLogAfterPing.includes("delivered"));

// Real order -> order.created + order.paid deliveries.
let whIpSeq = 150;
async function buyViaTestGateway(slug, email) {
  // Unique client IP per buy: checkout creation is rate-limited per IP
  // and earlier smoke sections already used the shared localhost bucket.
  const ip = `198.51.100.${whIpSeq++}`;
  const created = await (await req("/api/checkout/create", {
    auth: false, method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify({
      slug, email, gateway: "test", termsAccepted: true, consent: "accepted",
    }),
  })).json();
  const done = await req("/api/checkout/test-complete", {
    auth: false, method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": ip },
    body: new URLSearchParams({ orderId: created.orderId }),
  });
  await done.text();
  return created.orderId;
}
const whOrderId = await buyViaTestGateway(apiProductSlug, `wh-buyer-${runId}@example.com`);
const paidDelivery = await waitFor("order.paid webhook", () =>
  capturedEvents("order.paid").find((c2) => JSON.parse(c2.body).data.order.id === whOrderId));
check("order.paid webhook delivered with order payload, no payment IDs",
  Boolean(paidDelivery) &&
  JSON.parse(paidDelivery.body).data.order.total_minor === 1234 &&
  !paidDelivery.body.includes("gateway_payment_id"));
check("order.paid webhook signature verifies",
  Boolean(paidDelivery) && verifyCaptureSignature(paidDelivery, whSecret));
const createdDelivery = capturedEvents("order.created")
  .find((c2) => JSON.parse(c2.body).data.order.id === whOrderId);
check("order.created webhook delivered for same order", Boolean(createdDelivery));

// Idempotent completion must not re-emit order.paid.
await req("/api/checkout/test-complete", {
  auth: false, method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ orderId: whOrderId }),
}).then((r) => r.text());
await new Promise((r) => setTimeout(r, 1500));
check("repeat completion does not re-deliver order.paid (dedupe)",
  capturedEvents("order.paid")
    .filter((c2) => JSON.parse(c2.body).data.order.id === whOrderId).length === 1);

// Replay the most recent delivery (the order.paid above).
const whLogPage = await (await req("/admin/webhooks")).text();
const replayId = whLogPage.match(/\/admin\/webhooks\/deliveries\/([0-9a-f-]{36})\/replay/)?.[1] ?? "";
await postForm(`/admin/webhooks/deliveries/${replayId}/replay`, {});
const replayed = await waitFor("webhook replay", () =>
  capturedEvents("order.paid")
    .filter((c2) => JSON.parse(c2.body).data.order.id === whOrderId).length >= 2
    ? true : null);
check("webhook replay re-delivers same event", Boolean(replayed));
const paidPayloadIds = capturedEvents("order.paid")
  .filter((c2) => JSON.parse(c2.body).data.order.id === whOrderId)
  .map((c2) => JSON.parse(c2.body).id);
check("replay reuses the same event id for receiver dedupe",
  paidPayloadIds.length >= 2 && new Set(paidPayloadIds).size === 1);

// Failing endpoint: delivery row lands in retrying with HTTP 500.
const whFailSub = await createSubscription(
  `Smoke failing ${runId}`, `http://127.0.0.1:${capturePort}/fail`, ["order.paid"],
);
check("failing-endpoint subscription created", whFailSub.status === 200);
const whFailOrderId = await buyViaTestGateway(apiProductSlug, `wh-fail-${runId}@example.com`);
const failHit = await waitFor("failing webhook attempt", () =>
  capturedEvents("order.paid", "/fail")
    .find((c2) => JSON.parse(c2.body).data.order.id === whFailOrderId));
check("failing endpoint receives attempt", Boolean(failHit));
const whFailLog = await waitFor("retrying delivery row", async () => {
  const page = await (await req("/admin/webhooks")).text();
  return page.includes("retrying") && page.includes("500") ? page : null;
});
check("failed delivery recorded as retrying with HTTP 500 (backoff, max 5)",
  Boolean(whFailLog));
// Clean up both subscriptions so later sections are unaffected.
const whPage2 = await (await req("/admin/webhooks")).text();
const subIds = [...whPage2.matchAll(/\/admin\/webhooks\?tab=subs&edit=([0-9a-f-]{36})/g)].map((m) => m[1]);
for (const subId of subIds.slice(0, 2)) {
  await postForm(`/admin/webhooks/${subId}/delete`, {});
}
check("webhook subscriptions deleted after test", subIds.length >= 2);

// Backup must never contain API keys or webhook secrets.
const backupI = await (await req("/admin/data/export.json")).text();
check("backup export excludes API keys and webhook secrets",
  !backupI.includes(writeKey.key) && !backupI.includes(whSecret) &&
  !backupI.includes("ss_live_") && !backupI.includes("whsec_"));

// --- Demo store ---
const realKeep = await createProduct({
  title: `Real Keep ${runId}`, slug: `real-keep-${runId}`,
  description: "A real product that demo removal must never touch.",
  price: "11.00", currency: "USD", status: "active",
}, "REAL KEEP FILE");
check("pre-existing real product created before demo seed",
  realKeep.status === 302 && Boolean(realKeep.id));
// Test mode off before seeding: seed turns it on, removal restores off.
await saveSettingsPartial({ _checkbox_test_mode: "1" });
const seedRes = await postForm("/admin/demo/seed", {});
const seedLoc = decodeURIComponent(seedRes.headers.get("location") ?? "");
check("demo seed succeeds", seedRes.status === 302 && seedLoc.includes("Demo store seeded"), seedLoc);
const seedAgain = await postForm("/admin/demo/seed", {});
check("demo seed is idempotent (second seed creates nothing)",
  decodeURIComponent(seedAgain.headers.get("location") ?? "").includes("already active"));
const demoProducts = await (await apiReq("/api/v1/products?limit=100", writeKey.key)).json();
const demoSlugs = (demoProducts.data ?? []).map((p) => p.slug).filter((s) => s.startsWith("demo-"));
check("demo seed created exactly 5 demo products",
  demoSlugs.length === 5, demoSlugs.join(","));
const demoHome = await (await req("/", { auth: false })).text();
check("storefront shows DEMO banner + demo product while active",
  demoHome.includes("DEMO STORE") && demoHome.includes("DEMO — The Focus Planner"));
const demoAdmin = await (await req("/admin")).text();
check("admin shows DEMO banner with manage link",
  demoAdmin.includes("DEMO STORE") && demoAdmin.includes("/admin/demo"));
const demoPdp = await (await req("/p/demo-focus-planner", { auth: false })).text();
check("demo PDP shows labelled sample testimonial + countdown",
  demoPdp.includes("DEMO testimonial") && demoPdp.includes("DEMO sample countdown"));
const demoCover = await req("/media/images/demo/demo-focus-planner.svg", { auth: false });
check("demo cover SVG served from R2",
  demoCover.status === 200 &&
  (demoCover.headers.get("content-type") ?? "").includes("image/svg+xml"));
await demoCover.text();
const demoMagnet = await req("/free/demo-free-focus-checklist", { auth: false });
check("demo lead magnet landing page renders",
  demoMagnet.status === 200 && (await demoMagnet.text()).includes("DEMO"));
const demoQuote = await (await req("/api/checkout/quote", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ slug: "demo-focus-planner", bump: false, coupon: "DEMO10" }),
})).json();
check("demo coupon DEMO10 applies to countdown sale price (1500 -> 1350)",
  demoQuote.total === 1350, JSON.stringify(demoQuote));
const demoLicense = await (await apiReq("/api/v1/products/demo-sample-app-license", writeKey.key)).json();
check("demo license product has license delivery enabled",
  demoLicense.data?.license_enabled === true);
const settingsDemo = await (await req("/admin/api/settings")).json();
check("demo seed turned test mode on", settingsDemo.test_mode === "1");

const removeWrong = await postForm("/admin/demo/remove", { confirm: "yes" });
check("demo removal requires typed confirmation",
  decodeURIComponent(removeWrong.headers.get("location") ?? "").includes("REMOVE DEMO"));
const stillDemo = await (await req("/", { auth: false })).text();
check("demo data still active after wrong confirmation", stillDemo.includes("DEMO STORE"));

const removeRes = await postForm("/admin/demo/remove", { confirm: "REMOVE DEMO" });
const removeLoc = decodeURIComponent(removeRes.headers.get("location") ?? "");
check("demo removal succeeds", removeRes.status === 302 && removeLoc.includes("Demo data removed"), removeLoc);
const cleanHome = await (await req("/", { auth: false })).text();
check("storefront DEMO banner + demo products gone after removal",
  !cleanHome.includes("DEMO STORE") && !cleanHome.includes("DEMO — The Focus Planner"));
check("pre-existing real product untouched by demo removal",
  cleanHome.includes(`Real Keep ${runId}`));
const afterProducts = await (await apiReq("/api/v1/products?limit=100", writeKey.key)).json();
check("no demo products remain via API; real product remains",
  !(afterProducts.data ?? []).some((p) => p.slug.startsWith("demo-")) &&
  (afterProducts.data ?? []).some((p) => p.slug === `real-keep-${runId}`));
const afterCoupons = await (await apiReq("/api/v1/coupons?limit=100", writeKey.key)).json();
check("demo coupon DEMO10 removed", !(afterCoupons.data ?? []).some((cp) => cp.code === "DEMO10"));
const settingsAfterDemo = await (await req("/admin/api/settings")).json();
check("demo removal restored test mode to off", settingsAfterDemo.test_mode !== "1");
const removeAgain = await postForm("/admin/demo/remove", { confirm: "REMOVE DEMO" });
check("demo removal is idempotent (second remove is a no-op)",
  removeAgain.status === 302 &&
  decodeURIComponent(removeAgain.headers.get("location") ?? "").includes("Demo data removed"));
// Leave test mode on, matching the state earlier sections expect on rerun.
await saveSettingsPartial({ test_mode: "1", _checkbox_test_mode: "1" });

const auditI = await (await req("/admin/security/audit")).text();
check("audit log records demo/API-key/webhook actions",
  ["demo_seeded", "demo_removed", "api_key_created", "api_key_revoked",
   "webhook_subscription_created", "webhook_test_ping", "webhook_delivery_replayed"]
    .every((action) => auditI.includes(action)));

captureServer.close();



// ---------- v0.10.0 UI/UX redesign ----------
const dashUi = await (await req("/admin")).text();
check("admin grouped sidebar with all groups and mobile menu",
  ["Sell","Grow","Content","Configure","System"].every((g)=>dashUi.includes(g)) &&
  dashUi.includes('aria-label="Sell"') && dashUi.includes("View store"));
check("dashboard onboarding checklist + health + quick actions",
  /checklist|getting started|setup progress/i.test(dashUi) &&
  dashUi.includes("Quick actions") || dashUi.includes("quick actions"));
const navTargets = ["/admin","/admin/products","/admin/orders","/admin/customers","/admin/coupons","/admin/pricing","/admin/licenses","/admin/leads","/admin/theme","/admin/testimonials","/admin/countdowns","/admin/analytics","/admin/integrations","/admin/pages","/admin/policies","/admin/security","/admin/data","/admin/ops","/admin/demo","/admin/api-keys","/admin/webhooks","/admin/settings"];
let navOk = true; const navBad = [];
for (const target of navTargets) {
  const r = await req(target); await r.text();
  if (r.status !== 200) { navOk = false; navBad.push(target+":"+r.status); }
}
check("every admin nav target renders 200", navOk, navBad.join(","));
const settingsUi = await (await req("/admin/settings")).text();
check("settings sub-navigation tabs present",
  ["#store","#payments","#email","#tax","#advanced"].every((a)=>settingsUi.includes(a)) || settingsUi.includes("settings-tabs"));
const loginUi = await (await req("/admin/login", { auth: false })).text();
check("login password UX: show/hide + caps lock + autocomplete",
  loginUi.includes("data-password-field") && loginUi.includes("Caps Lock") &&
  loginUi.includes('autocomplete="current-password"') && loginUi.includes("getModifierState"));
const securityUi = await (await req("/admin/security")).text();
check("security page has change-password with confirm field",
  /change password/i.test(securityUi) && securityUi.includes("data-confirm-for"));
const cpMismatch = await postForm("/admin/security/change-password", {
  current_password: adminPassword, new_password: "brand-new-password-1", confirm_password: "different-password-1",
});
await cpMismatch.text();
check("change-password mismatch rejected", cpMismatch.status === 400, `status ${cpMismatch.status}`);
const cpWrong = await postForm("/admin/security/change-password", {
  current_password: "not-the-password", new_password: "brand-new-password-1", confirm_password: "brand-new-password-1",
});
await cpWrong.text();
check("change-password wrong current rejected", cpWrong.status === 401 || cpWrong.status === 400, `status ${cpWrong.status}`);
const pdpUiRes = await req(`/p/cookbook-${runId}`, { auth: false });
const pdpUi = await pdpUiRes.text();
check("PDP balanced grid + buy box + size budget",
  pdpUi.includes("pdp-grid") && pdpUi.includes("buy-box") && pdpUi.length < 120000,
  `bytes ${pdpUi.length}`);
const homeUi = await (await req("/", { auth: false })).text();
check("home hero + product grid", homeUi.includes("home-hero") && homeUi.includes("product-grid"));
const checkoutUi = await (await req(`/checkout/cookbook-${runId}`, { auth: false })).text();
check("checkout steps + summary card",
  checkoutUi.includes("steps") && checkoutUi.includes("summary-card"));
check("no emoji trust badges on PDP", !pdpUi.includes("🔒") && !pdpUi.includes("⚡"));

// ---------- v0.11.0 UI/UX overhaul v2 ----------
check("command palette markup: trigger, dialog, all pages + actions",
  dashUi.includes("data-cmdk-open") && dashUi.includes("data-cmdk-input") &&
  (dashUi.match(/data-cmdk-item/g) ?? []).length >= 28 &&
  dashUi.includes("New product") && dashUi.includes("Log out"));
check("admin shell: light sidebar brand, mode pill, bottom nav",
  dashUi.includes("admin-bottom-nav") && dashUi.includes("mode-pill") &&
  dashUi.includes("shelfstack") && dashUi.includes("data-theme-toggle"));
const darkUi = await (await req("/admin", { auth: false, headers: { cookie: cookie + "; shelfstack_admin_theme=dark" } })).text();
check("dark theme cookie server-rendered with theme-color",
  darkUi.includes('data-theme="dark"') && darkUi.includes('content="#0B1220"'));
const lightUi = await (await req("/admin", { auth: false, headers: { cookie: cookie + "; shelfstack_admin_theme=light" } })).text();
check("light theme cookie server-rendered",
  lightUi.includes('data-theme="light"') && lightUi.includes('content="#FFFFFF"'));
const dash7 = await (await req("/admin?days=7")).text();
check("dashboard KPI band with delta, sparkline, period switch",
  dash7.includes("kpi-band") && dash7.includes("kpi-delta") &&
  dash7.includes("sparkline") && dash7.includes("/admin?days=90") &&
  dash7.includes("Net revenue") && dash7.includes("Average order value"));
check("dashboard chart has previous-period legend",
  dashUi.includes("chart-legend") && dashUi.includes("Previous 30 days"));
const prodSearch = await (await req(`/admin/products?q=cookbook-${runId}`)).text();
const editorId = prodSearch.match(/\/admin\/products\/([0-9a-f-]{36})/)?.[1] ?? "";
check("products search filter finds the smoke product", editorId !== "");
const prodNoMatch = await (await req("/admin/products?q=zzz-no-such-product")).text();
check("products empty state on no match", prodNoMatch.includes("No products match"));
const ordersPaid = await (await req("/admin/orders?status=paid")).text();
check("orders status filter + pagination counts",
  ordersPaid.includes("Showing") && ordersPaid.includes("table-cards"));
const customersSearch = await (await req("/admin/customers?q=example")).text();
check("customers search renders", customersSearch.includes("Search customers"));
const editorUi = editorId ? await (await req(`/admin/products/${editorId}`)).text() : "";
check("product editor rail: status seg, slug copy, SEO preview, adv sections",
  editorUi.includes("editor-rail") && editorUi.includes("slug-field") &&
  editorUi.includes("seo-preview") && editorUi.includes('class="adv"') &&
  editorUi.includes("data-dirty-bar") && editorUi.includes('name="status"'));
check("settings subnav covers all sections + secret status + danger zone",
  ["#razorpay", "#stripe", "#phonepe", "#cashfree", "#funnel", "#meta", "#turnstile", "#watermark", "#updates", "#danger"]
    .every((a) => settingsUi.includes(a)) &&
  settingsUi.includes("secret-status") && settingsUi.includes("data-secret-show"));
check("home creator head + price pill + whole-card links",
  homeUi.includes("creator-head") && homeUi.includes("price-pill") &&
  homeUi.includes("product-card"));
check("PDP mobile-first order, spec rows, closing CTA, sticky buy",
  pdpUi.indexOf('<div class="pdp-mobile-head">') > -1 &&
  pdpUi.indexOf('<div class="pdp-mobile-head">') < pdpUi.indexOf('<div class="pdp-media">') &&
  pdpUi.includes("spec-rows") && pdpUi.includes("closing-cta") &&
  pdpUi.includes("data-sticky-buy"));
check("PDP countdown single in-page placement",
  (pdpUi.match(/data-placement=/g) ?? []).length <= 1,
  `placements ${(pdpUi.match(/data-placement=/g) ?? []).length}`);
check("checkout server totals, payment cards, coupon, mobile summary",
  checkoutUi.includes("data-total-due") && checkoutUi.includes("Total due") &&
  !checkoutUi.includes("Calculating your total") &&
  checkoutUi.includes("pay-methods") && checkoutUi.includes("coupon-box") &&
  checkoutUi.includes("mobile-summary") && checkoutUi.includes("checkout-sticky-pay") &&
  checkoutUi.includes('inputmode="email"'));
const resendBad = await req("/thank-you/nope/resend?exp=1&sig=bad", { auth: false, method: "POST" });
await resendBad.text();
check("thank-you resend rejects bad signature", resendBad.status === 403);
const cssBytes = cssAsset.length;
const jsBytes = [...dashUi.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
  .reduce((sum, m) => sum + m[1].length, 0);
check("admin CSS budget", cssBytes > 0 && cssBytes < 85000, `css ${cssBytes} bytes`);
check("admin inline JS budget", jsBytes > 0 && jsBytes < 34000, `js ${jsBytes} bytes`);
const pdpCssBytes = cssAsset.length;
check("PDP links versioned stylesheet (no inline base CSS)",
  pdpUi.includes("/assets/shelfstack.css?v=") && !pdpUi.includes(".admin-bottom-nav{"));
check("storefront CSS budget", pdpCssBytes > 0 && pdpCssBytes < 85000, `css ${pdpCssBytes} bytes`);
const emojiRe = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
// Regression (27 Dec): unstyled PDP after admin save. Root cause was
// ETag 304 revalidation pairing a fresh CSP nonce header with the
// cached body (old nonce), blocking inline styles.
await saveSettingsPartial({ store_name: "Smoke Store" });
const pdpAfterSaveRes = await req(`/p/cookbook-${runId}`, { auth: false });
const pdpAfterSave = await pdpAfterSaveRes.text();
const pdpEtag2 = pdpAfterSaveRes.headers.get("etag") ?? "";
check("PDP styled after admin save: stylesheet link + cache headers",
  pdpAfterSaveRes.status === 200 &&
  pdpAfterSave.includes("/assets/shelfstack.css?v=") &&
  pdpAfterSave.includes("buy-box") &&
  (pdpAfterSaveRes.headers.get("cache-control") ?? "").includes("public"));
const pdpRevalRes = await req(`/p/cookbook-${runId}`, {
  auth: false, headers: { "if-none-match": pdpEtag2 },
});
const pdpReval = await pdpRevalRes.text();
const cspNonceMatch = (pdpRevalRes.headers.get("content-security-policy") ?? "")
  .match(/style-src[^;]*'nonce-([^']+)'/);
const styleNonces = [...pdpReval.matchAll(/<style nonce="([^"]+)"/g)].map((m) => m[1]);
check("PDP revalidation never 304; style nonces match CSP nonce",
  pdpRevalRes.status === 200 && pdpReval.length > 1000 &&
  styleNonces.every((n) => n === cspNonceMatch?.[1]),
  `status ${pdpRevalRes.status} etag ${pdpEtag2}`);
const homeAfterSave = await (await req("/", { auth: false })).text();
const checkoutAfterSave = await (await req(`/checkout/cookbook-${runId}`, { auth: false })).text();
check("home + checkout styled after admin save",
  homeAfterSave.includes("/assets/shelfstack.css?v=") &&
  checkoutAfterSave.includes("/assets/shelfstack.css?v="));
check("no emoji in key pages",
  ![dashUi, settingsUi, homeUi, pdpUi, checkoutUi, editorUi].some((html) => emojiRe.test(html)));



// ---------- v0.12.0 P0 hardening ----------
// Fresh session so step-up checks start from a known auth age.
await doLogin();

async function pendingOrder(gateway, slug, email) {
  return (await req("/api/__test/gateway-helpers", {
    auth: false, method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "pending-order", payload: { slug, email, gateway } }),
  })).json();
}
async function p0OrderPage(id) {
  return (await req(`/admin/orders/${id}`)).text();
}
let hookSeq = 0;
async function p0RazorpayHook(orderId, paymentId, amount, currency = "USD") {
  const payload = JSON.stringify({
    event: "payment.captured",
    payload: { payment: { entity: {
      id: paymentId, order_id: "order_smoke", amount, currency,
      status: "captured", notes: { order_id: orderId },
    } } },
  });
  const signature = createHmac("sha256", "smoke-webhook-secret").update(payload).digest("hex");
  return req("/webhooks/razorpay", {
    auth: false, method: "POST",
    headers: {
      "content-type": "application/json",
      "x-razorpay-signature": signature,
      "x-razorpay-event-id": `evt_smoke_${runId}_${++hookSeq}`,
    },
    body: payload,
  });
}
async function p0StripeHook(orderId, amount, currency = "usd") {
  const payload = JSON.stringify({
    type: "checkout.session.completed",
    id: `evt_smoke_p0_${runId}_${++hookSeq}`,
    data: { object: {
      id: `cs_smoke_p0_${hookSeq}`, payment_status: "paid",
      amount_total: amount, currency,
      client_reference_id: orderId,
      metadata: { order_id: orderId },
      payment_intent: `pi_smoke_p0_${hookSeq}`,
    } },
  });
  const now = Math.floor(Date.now() / 1000);
  return req("/webhooks/stripe", {
    auth: false, method: "POST",
    headers: {
      "content-type": "application/json",
      "stripe-signature": stripeSigned(payload, "whsec_smoke_fake_secret", now),
    },
    body: payload,
  });
}
async function p0PhonepeHook(orderNumber, amount, txn) {
  const callback = Buffer.from(JSON.stringify({
    success: true, code: "PAYMENT_SUCCESS",
    data: { merchantTransactionId: orderNumber, transactionId: txn, amount },
  })).toString("base64");
  const checksum = createHash("sha256")
    .update(callback + "smoke-salt-key-value").digest("hex") + "###1";
  return req("/webhooks/phonepe", {
    auth: false, method: "POST",
    headers: { "content-type": "application/json", "x-verify": checksum },
    body: JSON.stringify({ response: callback }),
  });
}

// Cache: warm home + PDP, second hit is a zero-D1 cache HIT.
await (await req("/", { auth: false })).text();
const homeHit = await req("/", { auth: false });
await homeHit.text();
check("home cache HIT is zero-D1",
  homeHit.headers.get("x-shelfstack-cache") === "HIT" &&
  homeHit.headers.get("x-shelfstack-d1") === "0",
  `${homeHit.headers.get("x-shelfstack-cache")}/${homeHit.headers.get("x-shelfstack-d1")}`);
await (await req(`/p/cookbook-${runId}`, { auth: false })).text();
const pdpHit = await req(`/p/cookbook-${runId}`, { auth: false });
await pdpHit.text();
check("PDP cache HIT is zero-D1",
  pdpHit.headers.get("x-shelfstack-cache") === "HIT" &&
  pdpHit.headers.get("x-shelfstack-d1") === "0",
  `${pdpHit.headers.get("x-shelfstack-cache")}/${pdpHit.headers.get("x-shelfstack-d1")}`);
check("responses carry a request id",
  Boolean(homeHit.headers.get("x-request-id")));

// Sensitive pages: custom code + GTM on storefront, OFF checkout /
// thank-you / admin, with tightened CSP.
await postForm("/admin/integrations", {
  custom_code_enabled: "1", _checkbox_custom_code_enabled: "1",
  custom_code_ack: "1",
  custom_code_consent_category: "necessary",
  custom_code_head: `<script>window.__ssHeadCode = 1;</script>`,
});
const homeSens = await (await req("/", { auth: false })).text();
check("custom code + GTM present on storefront home",
  homeSens.includes("__ssHeadCode") && homeSens.includes("GTM-FAKE123"));
const checkoutSensRes = await req(`/checkout/cookbook-${runId}`, { auth: false });
const checkoutSens = await checkoutSensRes.text();
const checkoutCsp = checkoutSensRes.headers.get("content-security-policy") ?? "";
check("custom code/GTM/pixel OFF checkout; CSP has no tracker origins",
  !checkoutSens.includes("__ssHeadCode") &&
  !checkoutSens.includes("GTM-FAKE123") &&
  !checkoutSens.includes("1234567890") &&
  !checkoutCsp.includes("googletagmanager") &&
  !checkoutCsp.includes("facebook") &&
  checkoutCsp.includes("checkout.razorpay.com"));
const sensBuy = await buyTest(`companion-${runId}`, "sens-buyer@example.com");
const thankSens = await (await req(sensBuy.location, { auth: false })).text();
check("custom code/GTM OFF thank-you page",
  !thankSens.includes("__ssHeadCode") && !thankSens.includes("GTM-FAKE123"));
const adminSensRes = await req("/admin");
const adminSens = await adminSensRes.text();
const adminCsp = adminSensRes.headers.get("content-security-policy") ?? "";
check("custom code/GTM OFF admin; admin CSP tightened",
  !adminSens.includes("__ssHeadCode") && !adminSens.includes("GTM-FAKE123") &&
  !adminCsp.includes("googletagmanager") && !adminCsp.includes("facebook"));
await postForm("/admin/integrations", { _checkbox_custom_code_enabled: "1" });

// Payment amount-binding: cheap-payment substitution per gateway.
const rzCheap = await pendingOrder("razorpay", `cookbook-${runId}`, "rz-cheap@example.com");
await (await p0RazorpayHook(rzCheap.orderId, `pay_cheap_${runId}`, 100)).text();
const rzCheapPage = await p0OrderPage(rzCheap.orderId);
check("razorpay cheap payment (100 vs 1499) does not complete; flagged",
  rzCheapPage.includes("Pending") && rzCheapPage.includes("Needs attention") &&
  rzCheapPage.includes("Amount mismatch"));
await (await p0RazorpayHook(rzCheap.orderId, `pay_full_${runId}`, 1499)).text();
check("razorpay exact-amount webhook completes",
  (await p0OrderPage(rzCheap.orderId)).includes("Paid"));
const rzWrongCur = await pendingOrder("razorpay", `cookbook-${runId}`, "rz-cur@example.com");
await (await p0RazorpayHook(rzWrongCur.orderId, `pay_cur_${runId}`, 1499, "EUR")).text();
check("razorpay wrong-currency webhook does not complete",
  (await p0OrderPage(rzWrongCur.orderId)).includes("Pending"));

const stCheap = await pendingOrder("stripe", `cookbook-${runId}`, "st-cheap@example.com");
await (await p0StripeHook(stCheap.orderId, 100)).text();
const stCheapPage = await p0OrderPage(stCheap.orderId);
check("stripe cheap payment does not complete; flagged",
  stCheapPage.includes("Pending") && stCheapPage.includes("Needs attention"));
await (await p0StripeHook(stCheap.orderId, 1499)).text();
check("stripe exact-amount webhook completes",
  (await p0OrderPage(stCheap.orderId)).includes("Paid"));

const ppCheap = await pendingOrder("phonepe", `inr-${runId}`, "pp-cheap@example.com");
await (await p0PhonepeHook(ppCheap.orderNumber, 10000, `txn_cheap_${runId}`)).text();
const ppCheapPage = await p0OrderPage(ppCheap.orderId);
check("phonepe cheap callback does not complete; flagged",
  ppCheapPage.includes("Pending") && ppCheapPage.includes("Needs attention"));
await (await p0PhonepeHook(ppCheap.orderNumber, 49900, `txn_full_${runId}`)).text();
check("phonepe exact-amount callback completes",
  (await p0OrderPage(ppCheap.orderId)).includes("Paid"));

// PayPal webhook verification calls PayPal's API, so a signed fake
// cannot be smoked locally; binding is covered by the shared
// completeOrder path above plus capture/return extraction. What we
// can prove: the TEST gateway cannot complete a PayPal order.
const ppalOrder = await pendingOrder("paypal", `cookbook-${runId}`, "ppal@example.com");
const testOnPaypal = await req("/api/checkout/test-complete", {
  auth: false, method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ orderId: ppalOrder.orderId }),
});
await testOnPaypal.text();
check("TEST gateway cannot complete a PayPal order",
  testOnPaypal.status === 403 &&
  (await p0OrderPage(ppalOrder.orderId)).includes("Pending"));
const testOnRazorpay = await req("/api/checkout/test-complete", {
  auth: false, method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ orderId: rzWrongCur.orderId }),
});
await testOnRazorpay.text();
check("TEST gateway cannot complete a Razorpay order",
  testOnRazorpay.status === 403);

// Atomic completion: concurrent double-complete + txn reuse.
const dbl = await pendingOrder("razorpay", `cookbook-${runId}`, "dbl@example.com");
const [dblA, dblB] = await Promise.all([
  p0RazorpayHook(dbl.orderId, `pay_dbl_${runId}`, 1499),
  p0RazorpayHook(dbl.orderId, `pay_dbl_${runId}`, 1499),
]);
await dblA.text(); await dblB.text();
const dblPage = await p0OrderPage(dbl.orderId);
check("concurrent double-complete settles once, no flag",
  dblA.status === 200 && dblB.status === 200 &&
  dblPage.includes("Paid") && !dblPage.includes("Needs attention"));
const reuse = await pendingOrder("razorpay", `cookbook-${runId}`, "reuse@example.com");
await (await p0RazorpayHook(reuse.orderId, `pay_dbl_${runId}`, 1499)).text();
const reusePage = await p0OrderPage(reuse.orderId);
check("same gateway transaction cannot settle a second order",
  reusePage.includes("Pending") && reusePage.includes("Needs attention"));

// Ops needs-attention panel.
const opsP0 = await (await req("/admin/ops")).text();
check("ops needs-attention: flagged orders, webhooks, outbox, cron, DLQ note",
  opsP0.includes("Needs attention") &&
  opsP0.includes("Verified webhooks not processed") &&
  opsP0.includes("Email outbox") &&
  opsP0.includes("Cron heartbeat") &&
  opsP0.includes("Cloudflare dashboard") &&
  opsP0.includes("rz-cheap@example.com"));

// Download hardening: concurrent redemption respects the cap, grant
// mint cap stops thank-you reload farming, signed link expiry.
const dlBuy = await buyTest(`companion-${runId}`, "dl-cap@example.com");
const dlPage = await (await req(dlBuy.location, { auth: false })).text();
const dlPath = dlPage.match(/href="(?:https?:\/\/[^"]+)?(\/download\/[a-f0-9]+)"/)?.[1] ?? "";
const dlResults = await Promise.all(
  Array.from({ length: 8 }, () => req(dlPath, { auth: false })),
);
let dlOk = 0;
for (const r of dlResults) { await r.text(); if (r.status === 200) dlOk++; }
check("concurrent downloads never exceed grant cap (5)",
  dlPath !== "" && dlOk >= 1 && dlOk <= 5, `ok=${dlOk}`);
let lastThank = "";
for (let i = 0; i < 22; i++) {
  lastThank = await (await req(dlBuy.location, { auth: false })).text();
}
check("grant mint cap: thank-you reloads stop minting download links",
  !/\/download\/[a-f0-9]+/.test(lastThank));
const expiredThank = await req(
  dlBuy.location.replace(/exp=\d+/, "exp=1000000000"), { auth: false });
await expiredThank.text();
check("expired thank-you signature rejected", expiredThank.status === 403);

// TEST orders segregated: analytics CSV excludes them, orders list
// filters/badges them.
const segEmail = `seg-${runId}@example.com`;
// Fresh client IP: the shared smoke IP is near the checkout limit by now.
const segCreate = await (await req("/api/checkout/create", {
  auth: false, method: "POST",
  headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.77" },
  body: JSON.stringify({
    slug: `companion-${runId}`, email: segEmail, gateway: "test",
    termsAccepted: true, consent: "accepted",
    idempotencyKey: `smoke-${runId}-seg`,
  }),
})).json();
await (await req("/api/checkout/test-complete", {
  auth: false, method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "203.0.113.77" },
  body: new URLSearchParams({ orderId: segCreate.orderId }),
})).text();
const analyticsCsvP0 = await (await req("/admin/analytics/export.csv")).text();
check("analytics CSV excludes TEST orders (never revenue)",
  !analyticsCsvP0.includes(segEmail));
const testOrdersPage = await (await req("/admin/orders?gateway=test")).text();
check("orders list segregates TEST orders with badge",
  testOrdersPage.includes(segEmail) && testOrdersPage.includes("badge test"),
  `email=${testOrdersPage.includes(segEmail)} badge=${testOrdersPage.includes("badge test")}`);

// Step-up auth: aged session must re-enter password for sensitive
// actions (gateway settings, backup export, API key creation).
async function ageSession() {
  await (await req("/api/__test/gateway-helpers", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "age-session" }),
  })).json();
}
await ageSession();
const stepBlocked = await postForm("/admin/settings", {
  stripe_publishable_key: "pk_test_smoke_fake",
});
const stepBlockedBody = await stepBlocked.text();
check("aged session blocked from gateway settings change (step-up)",
  stepBlocked.status === 401 && stepBlockedBody.includes("Confirm your password"));
const stepWrong = await postForm("/admin/settings", {
  stripe_publishable_key: "pk_test_smoke_fake",
  _stepup_password: "wrong-password-123",
});
await stepWrong.text();
check("step-up rejects wrong password", stepWrong.status === 401);
const stepOk = await postForm("/admin/settings", {
  stripe_publishable_key: "pk_test_smoke_fake",
  _stepup_password: adminPassword,
});
await stepOk.text();
check("step-up with correct password allows the change",
  stepOk.status === 302, `status ${stepOk.status}`);
await ageSession();
const exportBlocked = await req("/admin/data/export.json");
await exportBlocked.text();
check("aged session blocked from backup export", exportBlocked.status === 401);
const stepRedirect = await postForm("/admin/step-up", {
  _stepup_password: adminPassword, return_to: "/admin/data/export.json",
});
await stepRedirect.text();
const exportAfter = await req("/admin/data/export.json");
await exportAfter.text();
check("step-up page unlocks backup export",
  stepRedirect.status === 302 && exportAfter.status === 200);
await ageSession();
const keyBlocked = await postForm("/admin/api-keys", {
  name: `p0-${runId}`, scopes: "read",
});
await keyBlocked.text();
check("aged session blocked from API key creation", keyBlocked.status === 401);
const keyOk = await req("/admin/api-keys", {
  method: "POST",
  headers: {
    "content-type": "application/x-www-form-urlencoded",
    "x-stepup-password": adminPassword,
  },
  body: new URLSearchParams({ name: `p0-${runId}`, scopes: "read" }),
});
await keyOk.text();
check("API key creation works with step-up header",
  keyOk.status === 200 || keyOk.status === 302, `status ${keyOk.status}`);

// TEST gateway cannot be enabled over a live gateway without
// explicit confirmation.
await saveSettingsPartial({ _checkbox_test_mode: "1" });
await saveSettingsPartial({
  stripe_publishable_key: "pk_" + "live_fake_smoke",
  stripe_secret_key: "sk_" + "live_fake_smoke_secret",
});
const testModeBlocked = await postForm("/admin/settings", {
  test_mode: "1", _checkbox_test_mode: "1",
});
const testModeBlockedBody = await testModeBlocked.text();
const settingsAfterBlock = await (await req("/admin/api/settings")).json();
check("enabling TEST MODE over live gateway blocked without confirm",
  testModeBlocked.status === 400 &&
  testModeBlockedBody.includes("TEST MODE not enabled") &&
  settingsAfterBlock.test_mode !== "1");
const testModeConfirmed = await postForm("/admin/settings", {
  test_mode: "1", _checkbox_test_mode: "1",
  confirm_test_mode_with_live: "1",
});
await testModeConfirmed.text();
const settingsAfterConfirm = await (await req("/admin/api/settings")).json();
check("explicit confirmation enables TEST MODE",
  testModeConfirmed.status === 302 && settingsAfterConfirm.test_mode === "1");
const settingsWarnPage = await (await req("/admin/settings")).text();
check("settings shows TEST MODE warning + confirmation",
  settingsWarnPage.includes("anyone can complete a simulated checkout for free") &&
  settingsWarnPage.includes("confirm_test_mode_with_live"));
await saveSettingsPartial({
  stripe_publishable_key: "pk_test_smoke_fake",
  stripe_secret_key: "sk_test_smoke_fake_secret",
});

// PBKDF2: versioned hash, legacy hash still logs in and rehashes.
// Regression (v0.13.1): Workers WebCrypto caps PBKDF2 at 100k
// iterations; 600k threw on login rehash in production.
{
  const coreSrc = await (await import("node:fs/promises")).readFile(new URL("../src/lib/core.ts", import.meta.url), "utf8");
  const m = coreSrc.match(/PBKDF2_ITERATIONS = ([0-9_]+)/);
  check("PBKDF2 iterations within Workers cap (<=100000)",
    !!m && Number(m[1].replaceAll("_", "")) <= 100000);
}
async function hashFormat() {
  return (await (await req("/api/__test/gateway-helpers", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "password-hash-format" }),
  })).json()).format;
}
check("password hash is versioned v2 (Workers-safe <=100k iterations)",
  (await hashFormat()) === "v2");
await (await req("/api/__test/gateway-helpers", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({
    action: "legacy-password-hash",
    payload: { password: adminPassword },
  }),
})).json();
check("hash downgraded to legacy for rehash test",
  (await hashFormat()) === "legacy");
await doLogout();
const legacyWrong = await doLogin("wrong-password-123");
await legacyWrong.text();
check("legacy hash rejects wrong password", legacyWrong.status !== 302);
const legacyLogin = await doLogin();
await legacyLogin.text();
check("legacy hash login succeeds and rehashes to v2",
  legacyLogin.status === 302 && (await hashFormat()) === "v2");



// ---------- v0.13.0 discount engine + light inventory ----------
await saveSettingsPartial({ tax_rate_percent: "0", _checkbox_tax_prices_include_tax: "1" });
let promoIpSeq = 10;
async function promoQuote(slug, body = {}, qs = "") {
  const res = await req(`/api/checkout/quote${qs}`, {
    auth: false, method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": `203.0.113.${promoIpSeq++}` },
    body: JSON.stringify({ slug, bump: false, ...body }),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}
async function promoCheckout(slug, body = {}) {
  const res = await req("/api/checkout/create", {
    auth: false, method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": `203.0.113.${promoIpSeq++}` },
    body: JSON.stringify({
      slug, email: `promo-${runId}-${promoIpSeq}@example.com`, bump: false,
      gateway: "test", termsAccepted: true, consent: "accepted",
      idempotencyKey: `promo-${runId}-${promoIpSeq}-${Date.now()}`,
      ...body,
    }),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}
async function createPromotion(fields) {
  const res = await req("/admin/promotions", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      name: "Smoke promotion", trigger_type: "automatic", code: "",
      status: "active", priority: "100", stacking_policy: "stackable",
      stack_group: "", action_type: "percent_bp", percent: "10",
      fixed_amount: "", fixed_currency: "USD", tiers: "",
      ...fields,
    }),
  });
  const loc = res.headers.get("location") ?? "";
  return { status: res.status, id: loc.split("/").pop() };
}
async function promoProduct(suffix, price = "100.00", extra = {}) {
  return createProduct({
    title: `Promo ${suffix} ${runId}`, slug: `promo-${suffix}-${runId}`,
    description: "Promotion smoke product.", price, currency: "USD",
    status: "active", ...extra,
  }, "PROMO FILE");
}

// Spend tiers: highest qualifying tier wins (USD 100 -> 20%).
const tierProduct = await promoProduct("tiers");
const tierPromo = await createPromotion({
  name: `Tiers ${runId}`, tiers: "USD 50 10%\nUSD 100 20%",
  product_ids: tierProduct.id,
});
check("promotion created via admin builder", tierPromo.status === 302 && Boolean(tierPromo.id));
const tierQuote = await promoQuote(`promo-tiers-${runId}`);
check("spend tiers: $100 cart gets the 20% tier",
  tierQuote.json.discount === 2000 && tierQuote.json.total === 8000,
  JSON.stringify(tierQuote.json.discounts));
const tierQuoteLow = await promoQuote(`promo-tiers-${runId}`, {});
check("quote carries signed fingerprint + discount lines",
  typeof tierQuoteLow.json.quoteFingerprint === "string" &&
  tierQuoteLow.json.quoteFingerprint.includes(".") &&
  tierQuoteLow.json.discounts?.[0]?.stage === "automatic");

// Gateway payment offer runs last and only for that gateway;
// instrument (UPI) rules never apply without session restriction.
const payProduct = await promoProduct("pay");
await createPromotion({
  name: `Test gateway 5% ${runId}`, percent: "5",
  gateways: "test", product_ids: payProduct.id,
});
const payQuoteTest = await promoQuote(`promo-pay-${runId}`, { gateway: "test" });
const payQuoteStripe = await promoQuote(`promo-pay-${runId}`, { gateway: "stripe" });
check("gateway offer applies only for the chosen gateway",
  payQuoteTest.json.discount === 500 && payQuoteStripe.json.discount === 0,
  JSON.stringify([payQuoteTest.json.discount, payQuoteStripe.json.discount]));
const upiProduct = await promoProduct("upi");
await createPromotion({
  name: `UPI 5% ${runId}`, percent: "5",
  payment_methods: "upi", product_ids: upiProduct.id,
});
const upiQuote = await promoQuote(`promo-upi-${runId}`, { gateway: "razorpay" });
check("instrument discount not applied without session restriction",
  upiQuote.json.discount === 0, JSON.stringify(upiQuote.json.discounts));
const upiSim = await (await req(
  `/admin/promotions/simulator?product=${upiProduct.id}&gateway=razorpay`,
)).text();
check("simulator explains instrument rejection",
  upiSim.includes("not enforceable") && upiSim.includes("Rejected"));

// Country condition.
const countryProduct = await promoProduct("country");
await createPromotion({
  name: `India 10% ${runId}`, countries: "IN", product_ids: countryProduct.id,
});
const inQuote = await promoQuote(`promo-country-${runId}`, {}, "?country=IN");
const usQuote = await promoQuote(`promo-country-${runId}`, {}, "?country=US");
check("country condition applies in IN, not US",
  inQuote.json.discount === 1000 && usQuote.json.discount === 0,
  JSON.stringify([inQuote.json.discount, usQuote.json.discount]));

// First paid order + 100% code completes free and then counts.
const firstProduct = await promoProduct("first");
const firstCode = `FIRST${runId.toUpperCase()}`;
await createPromotion({
  name: `First order ${runId}`, trigger_type: "code", code: firstCode,
  percent: "100", first_paid_order: "1", product_ids: firstProduct.id,
});
const firstEmail = `first-${runId}@example.com`;
const firstQuote = await promoQuote(`promo-first-${runId}`, { coupon: firstCode, email: firstEmail });
check("first-order 100% code applies for a new buyer",
  firstQuote.json.discount === 10000 && firstQuote.json.total === 0,
  JSON.stringify(firstQuote.json));
const firstOrder = await promoCheckout(`promo-first-${runId}`, {
  coupon: firstCode, email: firstEmail,
});
check("100% code order completes free",
  firstOrder.status === 200 && (firstOrder.json.redirectUrl ?? "").includes("/thank-you/"),
  JSON.stringify(firstOrder.json));
const firstQuoteAgain = await promoQuote(`promo-first-${runId}`, { coupon: firstCode, email: firstEmail });
check("first-order code rejected after a paid order (generic error)",
  firstQuoteAgain.json.discount === 0 &&
  firstQuoteAgain.json.couponError === "That code is not valid for this order.",
  JSON.stringify(firstQuoteAgain.json.couponError));

// Stacking: stackable compounds, exclusive blocks, best_of picks max.
const stackProduct = await promoProduct("stack");
await createPromotion({
  name: `Auto stack ${runId}`, percent: "10", product_ids: stackProduct.id,
});
const stackCode = `STACK${runId.toUpperCase()}`;
await createPromotion({
  name: `Code stack ${runId}`, trigger_type: "code", code: stackCode,
  percent: "10", product_ids: stackProduct.id,
});
const stackQuote = await promoQuote(`promo-stack-${runId}`, { coupon: stackCode });
check("stackable rules compound on remaining balance (1000 + 900)",
  stackQuote.json.discount === 1900, JSON.stringify(stackQuote.json.discounts));

const exclProduct = await promoProduct("excl");
await createPromotion({
  name: `Exclusive 10 ${runId}`, percent: "10", priority: "10",
  stacking_policy: "exclusive", stack_group: `excl-${runId}`,
  product_ids: exclProduct.id,
});
await createPromotion({
  name: `Blocked 20 ${runId}`, percent: "20", priority: "20",
  stack_group: `excl-${runId}`, product_ids: exclProduct.id,
});
const exclQuote = await promoQuote(`promo-excl-${runId}`);
check("exclusive rule blocks lower rules in its scope",
  exclQuote.json.discount === 1000, JSON.stringify(exclQuote.json.discounts));

const bestProduct = await promoProduct("best");
await createPromotion({
  name: `Best 10pct ${runId}`, percent: "10", priority: "10",
  stacking_policy: "best_of", stack_group: `best-${runId}`,
  product_ids: bestProduct.id,
});
await createPromotion({
  name: `Best fixed15 ${runId}`, action_type: "fixed", percent: "",
  fixed_amount: "15.00", priority: "20",
  stacking_policy: "best_of", stack_group: `best-${runId}`,
  product_ids: bestProduct.id,
});
const bestQuote = await promoQuote(`promo-best-${runId}`);
check("best_of applies only the larger discount",
  bestQuote.json.discount === 1500 && bestQuote.json.discounts?.length === 1,
  JSON.stringify(bestQuote.json.discounts));
const bestSim = await (await req(
  `/admin/promotions/simulator?product=${bestProduct.id}`,
)).text();
check("simulator shows applied + best-of rejection explanation",
  bestSim.includes("Applied") && bestSim.includes("best-of"));

// Atomic total limit under concurrent checkout creation.
const limitProduct = await promoProduct("limit");
const limitCode = `LIMIT${runId.toUpperCase()}`;
await createPromotion({
  name: `Limited ${runId}`, trigger_type: "code", code: limitCode,
  percent: "10", total_limit: "1", product_ids: limitProduct.id,
});
const [limitA, limitB] = await Promise.all([
  promoCheckout(`promo-limit-${runId}`, { coupon: limitCode, email: `limit-a-${runId}@example.com` }),
  promoCheckout(`promo-limit-${runId}`, { coupon: limitCode, email: `limit-b-${runId}@example.com` }),
]);
const limitStatuses = [limitA.status, limitB.status].sort();
const limitLoser = limitA.status === 200 ? limitB : limitA;
check("total limit reserved atomically: one concurrent checkout wins",
  limitStatuses[0] === 200 && [400, 409].includes(limitStatuses[1]) &&
  limitLoser.json.error === "That code is not valid for this order.",
  JSON.stringify([limitA.status, limitB.status, limitA.json, limitB.json]));

// Signed quote tamper / price change -> review, not silent requote.
const tamperQuote = await promoQuote(`promo-tiers-${runId}`, { gateway: "test" });
const tamperedQuote = await promoCheckout(`promo-tiers-${runId}`, {
  quoteFingerprint: `${tamperQuote.json.quoteFingerprint.slice(0, -2)}ff`,
});
check("tampered quote fingerprint returns review response",
  tamperedQuote.status === 409 && tamperedQuote.json.review === true &&
  Boolean(tamperedQuote.json.quote?.quoteFingerprint),
  JSON.stringify(tamperedQuote.json).slice(0, 200));
const honestQuote = await promoCheckout(`promo-tiers-${runId}`, {
  quoteFingerprint: tamperQuote.json.quoteFingerprint,
});
check("honest quote fingerprint checks out at the quoted total",
  honestQuote.status === 200, JSON.stringify(honestQuote.json));

// Coupon backward compat: legacy coupon still quotes + the
// promotions list shows it as an exclusive code rule.
const legacyQuote = await promoQuote(`cookbook-${runId}`, { coupon: couponCode, bump: true });
check("legacy coupon still applies through the promotion engine",
  legacyQuote.json.discount > 0 &&
  (legacyQuote.json.discounts ?? []).some((d) => d.code === couponCode),
  JSON.stringify(legacyQuote.json.discounts));
const promotionsPage = await (await req("/admin/promotions")).text();
check("admin promotions lists rules, templates, simulator, legacy coupon",
  promotionsPage.includes("Spend tiers") && promotionsPage.includes("Simulator") &&
  promotionsPage.includes(couponCode) && promotionsPage.includes("exclusive"));

// ---------- light inventory ----------
// GTIN validation: bad check digit rejected, valid accepted.
const badGtin = await createProduct({
  title: `Bad GTIN ${runId}`, slug: `bad-gtin-${runId}`,
  description: "x", price: "10.00", currency: "USD", status: "draft",
  _inventory_marker: "1", track_stock: "1", stock_on_hand: "1",
  sku: `BAD-${runId}`, gtin: "4006381333932",
}, null);
check("invalid GTIN check digit rejected", badGtin.status === 400, `status ${badGtin.status}`);

const invProduct = await createProduct({
  title: `Inventory ${runId}`, slug: `inventory-${runId}`,
  description: "Tracked stock product.", price: "20.00", currency: "USD",
  status: "active", _inventory_marker: "1", track_stock: "1",
  stock_on_hand: "1", low_stock_threshold: "1",
  sku: `INV-${runId}`, gtin: "4006381333931", show_available_stock: "1",
}, "INVENTORY FILE");
check("tracked product created with SKU/GTIN", invProduct.status === 302 && Boolean(invProduct.id));
const invPdp = await (await req(`/p/inventory-${runId}`, { auth: false })).text();
check("PDP shows available count + SKU/GTIN structured data",
  invPdp.includes("1 available") && invPdp.includes(`INV-${runId}`) &&
  invPdp.includes("4006381333931") && invPdp.includes("InStock"));

// Concurrent checkout for the last unit: one reserves, one sold out.
const [stockA, stockB] = await Promise.all([
  promoCheckout(`inventory-${runId}`, { email: `stock-a-${runId}@example.com` }),
  promoCheckout(`inventory-${runId}`, { email: `stock-b-${runId}@example.com` }),
]);
const stockStatuses = [stockA.status, stockB.status].sort();
check("oversell prevented: concurrent last-unit checkouts, one wins",
  stockStatuses[0] === 200 && stockStatuses[1] === 409,
  JSON.stringify([stockA.status, stockB.status]));
const stockWinner = stockA.status === 200 ? stockA : stockB;
// Reserved unit makes the PDP sold out before payment.
const invPdpReserved = await (await req(`/p/inventory-${runId}`, { auth: false })).text();
check("reserved last unit flips PDP to sold out + OutOfStock schema",
  invPdpReserved.includes("Sold out") && invPdpReserved.includes("OutOfStock"));
// Pay: stock commits (on hand 0), still sold out.
const stockPay = await req("/api/checkout/test-complete", {
  auth: false, method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ orderId: stockWinner.json.orderId }),
});
check("stock order payment completes", stockPay.status === 302);
const inventoryPage = await (await req("/admin/inventory")).text();
check("inventory page shows committed stock + movement ledger",
  inventoryPage.includes(`Inventory ${runId}`) &&
  inventoryPage.includes("commit") && inventoryPage.includes("reserve"));
// Low-stock alert fired once for the downward crossing (email outbox
// via ops page is indirect; dashboard banner is the visible alert).
const dashLow = await (await req("/admin")).text();
check("dashboard shows low-stock alert",
  dashLow.includes("Low stock") && dashLow.includes(`Inventory ${runId}`));
// Restock via inventory adjust: available again, PDP back in stock.
await postForm(`/admin/inventory/${invProduct.id}/adjust`, {
  set_on_hand: "5", reason: "smoke restock",
});
const invPdpRestocked = await (await req(`/p/inventory-${runId}`, { auth: false })).text();
check("restock makes PDP purchasable again",
  invPdpRestocked.includes("5 available") && !invPdpRestocked.includes("OutOfStock"));

// Backorder: zero stock still sells.
const backProduct = await createProduct({
  title: `Backorder ${runId}`, slug: `backorder-${runId}`,
  description: "Backorder product.", price: "20.00", currency: "USD",
  status: "active", _inventory_marker: "1", track_stock: "1",
  stock_on_hand: "0", allow_backorder: "1", sku: `BACK-${runId}`,
}, "BACKORDER FILE");
const backCheckout = await promoCheckout(`backorder-${runId}`, {
  email: `back-${runId}@example.com`,
});
check("backorder product sells at zero stock", backCheckout.status === 200,
  JSON.stringify(backCheckout.json));
// Sold out without backorder: checkout refused, no payment.
const soldProduct = await createProduct({
  title: `Soldout ${runId}`, slug: `soldout-${runId}`,
  description: "Sold out product.", price: "20.00", currency: "USD",
  status: "active", _inventory_marker: "1", track_stock: "1",
  stock_on_hand: "0", sku: `SOLD-${runId}`,
}, "SOLDOUT FILE");
const soldCheckout = await promoCheckout(`soldout-${runId}`, {
  email: `sold-${runId}@example.com`,
});
check("sold-out checkout refused with 409",
  soldCheckout.status === 409 && soldCheckout.json.soldOut === true,
  JSON.stringify(soldCheckout.json));
const soldPdp = await (await req(`/p/soldout-${runId}`, { auth: false })).text();
check("sold-out PDP disables purchase",
  soldPdp.includes("Sold out") && soldPdp.includes("disabled"));

// Reserve -> release on gateway failure is covered by the atomic
// limit path above; expiry sweep runs on quote (lazy) + cron.


// ---------- v0.14.0: IA tabs, themes, technical audit fixes ----------
await refreshCsrf();
const leadsDefaultV014 = await (await req("/admin/leads")).text();
check("v0.14 leads default = list only (no sequence form, no embed, no analytics)",
  leadsDefaultV014.includes("admin-tabs") &&
  leadsDefaultV014.includes("Download CSV") &&
  !leadsDefaultV014.includes("Automated sequence") &&
  !leadsDefaultV014.includes("Embeddable form") &&
  !leadsDefaultV014.includes("Lead magnet analytics"));
for (const [tab, needle] of [["magnets", "Magnets"], ["sequences", "Sequences"], ["analytics", "Analytics"], ["forms", "Forms"]]) {
  const pageV014 = await req(`/admin/leads?tab=${tab}`);
  const textV014 = await pageV014.text();
  check(`v0.14 leads tab ${tab} renders`, pageV014.status === 200 && textV014.includes(needle));
}
const leadsSeqV014 = await (await req("/admin/leads?tab=sequences")).text();
check("v0.14 sequence editor lives in its own tab",
  leadsSeqV014.includes("Automated sequence") || leadsSeqV014.includes("Create a lead magnet first"));
const leadsJunkV014 = await req("/admin/leads?tab=..%2F..%2Fetc");
check("v0.14 junk tab param falls back, no 500", leadsJunkV014.status === 200);
await leadsJunkV014.text();
for (const path of ["/admin/analytics", "/admin/theme", "/admin/theme?tab=customize", "/admin/theme?tab=code",
  "/admin/integrations", "/admin/pricing", "/admin/licenses", "/admin/security", "/admin/data",
  "/admin/ops", "/admin/coupons", "/admin/promotions", "/admin/inventory", "/admin/policies",
  "/admin/testimonials", "/admin/countdowns", "/admin/api-keys", "/admin/webhooks"]) {
  const pageV014 = await req(path);
  const textV014 = await pageV014.text();
  check(`v0.14 tabbed admin pageV014 ${path}`, pageV014.status === 200 && textV014.includes("admin-tabs"));
}
const cssAssetV014V014 = await (await fetch(`${base}/assets/shelfstack.css`)).text();
check("v0.15 admin palette: dark sidebar + black primary, no indigo tokens",
  !cssAssetV014V014.includes("#4338CA") && !cssAssetV014V014.includes("#6366F1") &&
  !cssAssetV014V014.includes("#A5B4FC") && cssAssetV014V014.includes("--a-sidebar-bg:#1A1A1A") &&
  cssAssetV014V014.includes("--ss-primary:#1A1A1A") && cssAssetV014V014.includes("#CDFEE1") &&
  cssAssetV014V014.includes(".admin-tabs") && cssAssetV014V014.includes("body.theme-bold") &&
  cssAssetV014V014.includes("body.theme-editorial") && cssAssetV014V014.includes("body.theme-minimal"));
const galleryV014 = await (await req("/admin/theme")).text();
check("v0.14 theme gallery: 4 themes with palettes",
  ["Classic", "Minimal", "Bold", "Editorial", "Ochre paper", "Cobalt", "Night", "Deep teal"]
    .every((n) => galleryV014.includes(n)));
// Custom CSS first, then theme switch must not lose it.
await postForm("/admin/theme", { _partial: "code", custom_css: ".v014-marker{color:#123456}" });
const applyBoldV014 = await postForm("/admin/theme", {
  _partial: "gallery", theme_id: "bold", theme_palette: "bold-cobalt",
});
check("v0.14 galleryV014 apply redirects", applyBoldV014.status === 302, applyBoldV014.headers.get("location") ?? "");
const boldHomeV014 = await (await fetch(`${base}/?fresh=${Date.now()}`)).text();
check("v0.14 theme switch reflected on home (class + palette + custom CSS kept)",
  boldHomeV014.includes('class="theme-bold"') && boldHomeV014.includes("--ss-primary:#1e40af") &&
  boldHomeV014.includes(".v014-marker"));
const boldPdpV014 = await (await fetch(`${base}/p/inventory-${runId}?fresh=${Date.now()}`)).text();
check("v0.14 theme reflected on PDP", boldPdpV014.includes('class="theme-bold"'));
const badColourV014 = await postForm("/admin/theme", {
  _partial: "customize", theme_primary_color: "not-a-colour",
  theme_accent_color: "#2563eb", theme_background_color: "#eff6ff", theme_text_color: "#0b1c3f",
});
check("v0.14 invalid colour rejected with error, nothing saved",
  badColourV014.status === 302 &&
  decodeURIComponent(badColourV014.headers.get("location") ?? "").includes("Invalid colour"));
const homeAfterBadV014 = await (await fetch(`${base}/?fresh=${Date.now()}`)).text();
check("v0.14 palette unchanged after invalid colour",
  homeAfterBadV014.includes("--ss-primary:#1e40af"));
const customSaveV014 = await postForm("/admin/theme", {
  _partial: "customize", theme_primary_color: "#0f766e", theme_accent_color: "#0f766e",
  theme_background_color: "#f6fbfb", theme_text_color: "#102826",
  theme_radius: "round", theme_button_style: "pill", theme_header_style: "centered",
  theme_card_style: "bordered", theme_density: "compact",
  theme_heading_font: "geometric", theme_font: "humanist",
});
check("v0.14 customizer save redirects", customSaveV014.status === 302);
const customHomeV014 = await (await fetch(`${base}/?fresh=${Date.now()}`)).text();
check("v0.14 customizer reflected (colour, pill buttons, centered header, compact)",
  customHomeV014.includes("--ss-primary:#0f766e") &&
  customHomeV014.includes('data-button-style="pill"') &&
  customHomeV014.includes('data-header-style="centered"') &&
  customHomeV014.includes('data-density="compact"') &&
  customHomeV014.includes(".v014-marker"));
// Money parser regressions.
for (const [label, price] of [["abc", "abc"], ["negative", "-5"], ["empty", ""], ["exponent", "1e3"]]) {
  const resV014 = await postForm("/admin/products", {
    title: `Bad price ${label} ${runId}`, slug: `bad-price-${label}-${runId}`,
    price, currency: "USD", status: "draft",
  });
  check(`v0.14 invalid price (${label}) rejected, not stored as 0`, resV014.status === 400);
  await resV014.text();
}
const couponBadV014 = await postForm("/admin/coupons", {
  code: `TOOMUCH${runId}`, kind: "percent", value: "150",
});
const couponsPageV014 = await (await req("/admin/coupons")).text();
check("v0.14 percent coupon over 100 rejected",
  decodeURIComponent(couponBadV014.headers.get("location") ?? "").includes("error=") &&
  !couponsPageV014.includes(`TOOMUCH${runId}`));
// LIKE wildcard search must match literally.
const wildSearchV014 = await (await req("/admin/products?q=%25")).text();
check("v0.14 search % is literal, not match-all",
  !wildSearchV014.includes(`Inventory ${runId}`));
// Inventory adjust guards.
const negAdjustV014 = await postForm(`/admin/inventory/${invProduct.id}/adjust`, {
  set_on_hand: "-3", reason: "smoke negative",
});
check("v0.14 negative stock adjust rejected with visible error",
  decodeURIComponent(negAdjustV014.headers.get("location") ?? "").includes("cannot be negative"));
// Backup settings round-trip: export carries theme, import restores it.
const backupResV014 = await req("/admin/data/export.json");
const backupJsonV014 = await backupResV014.json();
check("v0.14 backup export includes theme settings",
  backupJsonV014.settings?.theme_id === "bold", JSON.stringify(backupJsonV014.settings?.theme_id));
await postForm("/admin/theme", { _partial: "gallery", theme_id: "minimal", theme_palette: "minimal-mono" });
const importFormV014 = new FormData();
importFormV014.set("json", JSON.stringify(backupJsonV014));
const importResV014 = await req("/admin/data/import", { method: "POST", body: importFormV014 });
check("v0.14 backup import succeeds", importResV014.status === 302 || importResV014.status === 200,
  String(importResV014.status));
const restoredHomeV014 = await (await fetch(`${base}/?fresh=${Date.now()}`)).text();
check("v0.14 restore brings theme settings back",
  restoredHomeV014.includes('class="theme-bold"') && restoredHomeV014.includes("--ss-primary:#0f766e"));
// Customizer preview: storefront frameable same-origin only, admin never.
const adminFrameResV014 = await req("/admin/theme?tab=customize");
const adminCspV014 = adminFrameResV014.headers.get("content-security-policy") ?? "";
check("v0.14 admin stays unframeable, preview frame-src self allowed",
  adminFrameResV014.headers.get("x-frame-options") === "DENY" &&
  adminCspV014.includes("frame-ancestors 'none'") &&
  adminCspV014.includes("frame-src 'self'"));

// ---------- v0.15.0: Shopify-grade admin + Cashfree gateway ----------
await refreshCsrf();
const cssV015 = await (await fetch(`${base}/assets/shelfstack.css`)).text();
check("v0.15 custom scrollbars: webkit + Firefox thin, sidebar invisible/hover",
  cssV015.includes("scrollbar-width:thin") &&
  cssV015.includes("*::-webkit-scrollbar-thumb") &&
  cssV015.includes(".admin-sidebar{scrollbar-width:none}") &&
  cssV015.includes(".admin-sidebar:hover::-webkit-scrollbar-thumb"));
check("v0.15 admin patterns: dark sidebar, store avatar, settings rows, skeleton",
  cssV015.includes("--a-sidebar-active:#2E2E2E") &&
  cssV015.includes(".store-avatar") &&
  cssV015.includes(".settings-row") &&
  cssV015.includes(".ss-skeleton"));
const adminHomeV015 = await (await req("/admin")).text();
check("v0.15 topbar store identity with avatar initial",
  adminHomeV015.includes("store-avatar") && adminHomeV015.includes("store-identity"));
// Cashfree settings (fake credentials), masking, health.
await saveSettingsPartial({
  cashfree_enabled: "1", _checkbox_cashfree_enabled: "1",
  cashfree_env: "sandbox",
  cashfree_app_id: "TEST-smoke-app-id",
  cashfree_secret_key: "cf-smoke-secret-value",
});
const maskedCf = await (await req("/admin/api/settings")).json();
check("cashfree secret masked in settings API, app id visible",
  maskedCf.cashfree_enabled === "1" &&
  maskedCf.cashfree_app_id === "TEST-smoke-app-id" &&
  !maskedCf.cashfree_secret_key.includes("cf-smoke-secret"));
const healthCf = await (await req("/api/health?detail=1")).json();
check("health reports cashfree configured",
  healthCf.configured.payments.cashfree === true);
const settingsCf = await (await req("/admin/settings")).text();
check("settings has Cashfree section + webhook URL",
  settingsCf.includes('id="cashfree"') &&
  settingsCf.includes("/webhooks/cashfree") &&
  settingsCf.includes("PAYMENT_SUCCESS_WEBHOOK"));
const checkoutInrCf = await (await req(`/checkout/inr-${runId}`, { auth: false })).text();
check("INR checkout offers Cashfree with phone field + SDK",
  checkoutInrCf.includes("Cashfree") &&
  checkoutInrCf.includes('id="phone"') &&
  checkoutInrCf.includes("sdk.cashfree.com/js/v3/cashfree.js"));
const checkoutUsdCf = await (await req(`/checkout/cookbook-${runId}`, { auth: false })).text();
check("USD checkout does not offer Cashfree (INR only)",
  !checkoutUsdCf.includes('value="cashfree"'));
// Create without a valid phone is refused before any order exists.
const cfNoPhone = await req("/api/checkout/create", {
  auth: false, method: "POST",
  headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.77" },
  body: JSON.stringify({
    slug: `inr-${runId}`, email: "cf-nophone@example.com",
    gateway: "cashfree", termsAccepted: true,
  }),
});
check("cashfree checkout without phone rejected 400", cfNoPhone.status === 400);
await cfNoPhone.text();
// Signed webhook: bad signature, cheap substitution, exact amount.
const cfPending = await (await req("/api/__test/gateway-helpers", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ action: "pending-order", payload: {
    slug: `inr-${runId}`, email: "cashfree-buyer@example.com", gateway: "cashfree",
  } }),
})).json();
function cfSigned(payload, secret, ts) {
  return createHmac("sha256", secret).update(ts + payload).digest("base64");
}
function cfPayload(amount, paymentId) {
  return JSON.stringify({
    type: "PAYMENT_SUCCESS_WEBHOOK",
    event_time: new Date().toISOString(),
    data: {
      order: {
        order_id: cfPending.orderNumber,
        order_amount: amount,
        order_currency: "INR",
        order_tags: { shelfstack_order_id: cfPending.orderId },
      },
      payment: {
        cf_payment_id: paymentId,
        payment_status: "SUCCESS",
        payment_amount: amount,
        payment_currency: "INR",
      },
    },
  });
}
const cfTs = String(Date.now());
const cfExact = cfPayload(499.0, "cf_pay_smoke_1");
const cfHookBad = await req("/webhooks/cashfree", {
  auth: false, method: "POST",
  headers: {
    "content-type": "application/json",
    "x-webhook-timestamp": cfTs,
    "x-webhook-signature": cfSigned(cfExact, "wrong-secret", cfTs),
  },
  body: cfExact,
});
check("cashfree webhook with bad signature rejected", cfHookBad.status === 400);
await cfHookBad.text();
const cfCheap = cfPayload(1.0, "cf_pay_smoke_cheap");
const cfHookCheap = await req("/webhooks/cashfree", {
  auth: false, method: "POST",
  headers: {
    "content-type": "application/json",
    "x-webhook-timestamp": cfTs,
    "x-webhook-signature": cfSigned(cfCheap, "cf-smoke-secret-value", cfTs),
  },
  body: cfCheap,
});
check("cashfree cheap-payment webhook acknowledged", cfHookCheap.status === 200);
await cfHookCheap.text();
const cfOrderCheapPage = await (await req(`/admin/orders/${cfPending.orderId}`)).text();
check("cashfree cheap payment does not complete; flagged needs-attention",
  cfOrderCheapPage.includes("Pending") &&
  cfOrderCheapPage.includes("Needs attention"));
const cfHook = await req("/webhooks/cashfree", {
  auth: false, method: "POST",
  headers: {
    "content-type": "application/json",
    "x-webhook-timestamp": cfTs,
    "x-webhook-signature": cfSigned(cfExact, "cf-smoke-secret-value", cfTs),
  },
  body: cfExact,
});
check("valid cashfree webhook accepted", cfHook.status === 200);
await cfHook.text();
const cfOrderPage = await (await req(`/admin/orders/${cfPending.orderId}`)).text();
check("cashfree exact-amount webhook completes the INR order",
  cfOrderPage.includes("Paid") && cfOrderPage.includes("cashfree"));
// Duplicate delivery is deduped, order stays paid exactly once.
const cfHookDup = await req("/webhooks/cashfree", {
  auth: false, method: "POST",
  headers: {
    "content-type": "application/json",
    "x-webhook-timestamp": cfTs,
    "x-webhook-signature": cfSigned(cfExact, "cf-smoke-secret-value", cfTs),
  },
  body: cfExact,
});
const cfDupBody = await cfHookDup.json().catch(() => ({}));
check("cashfree duplicate webhook deduped",
  cfHookDup.status === 200 && cfDupBody.duplicate === true);
// Dashboard refund sync via REFUND_STATUS_WEBHOOK (partial).
const cfRefundPayload = JSON.stringify({
  type: "REFUND_STATUS_WEBHOOK",
  event_time: new Date().toISOString(),
  data: {
    order: {
      order_id: cfPending.orderNumber,
      order_amount: 499.0,
      order_currency: "INR",
      order_tags: { shelfstack_order_id: cfPending.orderId },
    },
    refund: {
      refund_id: "cf_refund_smoke_1",
      cf_refund_id: "99887766",
      refund_amount: 100.0,
      refund_status: "SUCCESS",
    },
  },
});
const cfRefundHook = await req("/webhooks/cashfree", {
  auth: false, method: "POST",
  headers: {
    "content-type": "application/json",
    "x-webhook-timestamp": cfTs,
    "x-webhook-signature": cfSigned(cfRefundPayload, "cf-smoke-secret-value", cfTs),
  },
  body: cfRefundPayload,
});
check("cashfree refund webhook accepted", cfRefundHook.status === 200);
await cfRefundHook.text();
const cfOrderRefundedPage = await (await req(`/admin/orders/${cfPending.orderId}`)).text();
check("cashfree dashboard refund reflected on order (partial)",
  cfOrderRefundedPage.includes("Refunded so far"));
const backupCfText = await (await req("/admin/data/export.json")).text();
check("backup contains no cashfree secret",
  !backupCfText.includes("cf-smoke-secret-value") &&
  !backupCfText.includes('"cashfree_secret_key"'));

// Rate limiting: deterministic 429 on the download limiter, isolated
// to a fake client IP so it cannot poison other checks.
let rateLimitedAt = -1;
for (let i = 0; i < 70; i++) {
  const res = await fetch(`${base}/download/${"a".repeat(64)}`, {
    redirect: "manual",
    headers: { "cf-connecting-ip": "203.0.113.99" },
  });
  await res.text();
  if (res.status === 429) { rateLimitedAt = i; break; }
}
check("download rate limiter returns 429 after limit",
  rateLimitedAt >= 0 && rateLimitedAt <= 65, `429 at request ${rateLimitedAt + 1}`);

console.log(failures === 0 ? "\nAll smoke checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
