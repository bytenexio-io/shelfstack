// Full local E2E smoke test against a running Worker (npm run dev).
// Usage: node scripts/smoke.mjs [baseUrl]
// Covers: setup, auth guard, login, settings+secret masking, product +
// file upload, PDP, coupon+bump quote, TEST gateway checkout, thank-you
// download, download limit, analytics attribution, email outbox row.
// Milestone A: policy pages + footer links + admin edit, terms acceptance
// (rejection + recorded version/hash), cookie-consent gating (banner
// markup, pixel loader, server event drop), tax math both modes with exact
// minor-unit totals, invoice/business details, image alt text, customer
// export, unsubscribe + suppression, anonymisation, retention purge.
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

async function req(path, opts = {}) {
  const headers = { ...(opts.headers ?? {}) };
  if (cookie && opts.auth !== false) headers.cookie = cookie;
  const url = path.startsWith("http") ? path : `${base}${path}`;
  const res = await fetch(url, { redirect: "manual", ...opts, headers });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie && setCookie.includes("shelfstack_admin=")) {
    cookie = setCookie.split(";")[0];
  }
  return res;
}

// Health + setup
const health = await (await req("/api/health", { auth: false })).json();
check("health endpoint", health.ok === true, JSON.stringify(health.checks));
if (!health.setupDone) {
  const bad = await req("/api/setup", {
    auth: false, method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ storeName: "Smoke Store", email: "bad", password: "short" }),
  });
  check("setup rejects invalid input", bad.status === 400);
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

// Login: wrong then right
const wrong = await req("/admin/login", {
  auth: false, method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ email: adminEmail, password: "wrong-password" }),
});
check("wrong password rejected", wrong.status === 401);
const login = await req("/admin/login", {
  auth: false, method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ email: adminEmail, password: adminPassword }),
});
check("login succeeds and sets session cookie", login.status === 302 && cookie.includes("shelfstack_admin="));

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

// Products: bump product first, then main product with bump + file
async function createProduct(fields, fileContent, withImage = false) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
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
check("accessibility: skip link, main landmark, focus-visible styles",
  home.includes('class="skip-link"') && home.includes('id="main"') && home.includes(":focus-visible"));
const pdpRes = await req(`/p/cookbook-${runId}?ref=smoke-reel`, { auth: false });
const pdp = await pdpRes.text();
check("PDP renders price, sale, benefits, FAQ, guarantee",
  pdpRes.status === 200 && pdp.includes("$14.99") && pdp.includes("SAVE 25%") &&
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
const policiesAdmin = await (await req("/admin/policies")).text();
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
    attribution: { ref: "smoke-reel", utm_source: "facebook", session_id: "smoke-session" },
  }),
})).json();
check("checkout creates pending order", Boolean(create.orderId) && (create.redirectUrl ?? "").includes("test-checkout"));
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
  orderPage.includes("paid") && orderPage.includes("bump") && orderPage.includes("Emails"));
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
  orderAfterUnsub.includes("suppressed"));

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

console.log(failures === 0 ? "\nAll smoke checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
