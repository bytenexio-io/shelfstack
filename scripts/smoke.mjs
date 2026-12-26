// Full local E2E smoke test against a running Worker (npm run dev).
// Usage: node scripts/smoke.mjs [baseUrl]
// Covers: setup, auth guard, login, settings+secret masking, product +
// file upload, PDP, coupon+bump quote, TEST gateway checkout, thank-you
// download, download limit, analytics attribution, email outbox row.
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
});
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

// Products: bump product first, then main product with bump + file
async function createProduct(fields, fileContent) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  if (fileContent) {
    form.set("deliverable", new Blob([fileContent], { type: "text/plain" }), `${fields.slug}.txt`);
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
}, "MAIN COOKBOOK FILE CONTENT");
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
const pdpRes = await req(`/p/cookbook-${runId}?ref=smoke-reel`, { auth: false });
const pdp = await pdpRes.text();
check("PDP renders price, sale, benefits, FAQ, guarantee",
  pdpRes.status === 200 && pdp.includes("$14.99") && pdp.includes("SAVE 25%") &&
  pdp.includes("Easy recipes") && pdp.includes("Format?") && pdp.includes("money-back"));

// Analytics events ingestion
const eventsRes = await req("/api/events", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ events: [
    { event_type: "page_view", session_id: "smoke-session", ref: "smoke-reel" },
    { event_type: "view_product", session_id: "smoke-session", product_id: main.id, ref: "smoke-reel" },
    { event_type: "checkout_start", session_id: "smoke-session", product_id: main.id, ref: "smoke-reel" },
    { event_type: "bump_shown", session_id: "smoke-session", product_id: main.id, ref: "smoke-reel" },
    { event_type: "bump_taken", session_id: "smoke-session", product_id: main.id, ref: "smoke-reel" },
    { event_type: "purchase", session_id: "smoke-session", ref: "forged" },
  ] }),
});
check("events ingestion accepts batch (purchase is server-only)", eventsRes.status === 200);

// Checkout page + quote (bump + coupon, server recompute)
const checkoutPage = await (await req(`/checkout/cookbook-${runId}`, { auth: false })).text();
check("checkout shows bump and TEST gateway warning",
  checkoutPage.includes("add the companion guide") && checkoutPage.includes("TEST MODE"));
const quote = await (await req("/api/checkout/quote", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ slug: `cookbook-${runId}`, bump: true, coupon: couponCode }),
})).json();
check("quote recomputes bump + 10% coupon server-side",
  quote.subtotal === 2298 && quote.discount === 230 && quote.total === 2068,
  JSON.stringify(quote));

// Checkout create via TEST gateway
const create = await (await req("/api/checkout/create", {
  auth: false, method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({
    slug: `cookbook-${runId}`, email: "buyer@example.com", bump: true,
    coupon: couponCode, gateway: "test",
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

console.log(failures === 0 ? "\nAll smoke checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
