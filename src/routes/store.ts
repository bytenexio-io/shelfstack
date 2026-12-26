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
  sha256Hex,
  timingSafeEqual,
} from "../lib/core";
import { simplePage, storePage } from "../lib/html";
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
  paypalVerifyWebhook,
  razorpayCreateOrder,
  razorpayVerifyPaymentSignature,
  razorpayVerifyWebhook,
} from "../lib/payments";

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
}

async function storeName(env: Env): Promise<string> {
  return (await getSetting(env, "store_name")) ?? "My Store";
}

async function chrome(env: Env) {
  const [name, pixelId, compliance] = await Promise.all([
    storeName(env),
    getSetting(env, "meta_pixel_id"),
    getComplianceSettings(env),
  ]);
  return {
    name,
    pixelId: pixelId ?? "",
    consentEnabled: compliance.consentBannerEnabled,
    compliance,
  };
}

function taxNote(compliance: { taxRatePercent: number; taxLabel: string; taxPricesIncludeTax: boolean }): string {
  if (!(compliance.taxRatePercent > 0)) return "";
  return compliance.taxPricesIncludeTax
    ? ` <span class="muted">incl. ${esc(compliance.taxLabel)}</span>`
    : ` <span class="muted">+ ${esc(compliance.taxLabel)} at checkout</span>`;
}

function priceHtml(p: ProductRow): string {
  const sale =
    p.compare_at_minor && p.compare_at_minor > p.price_minor
      ? `<span class="compare">${fmtMoney(p.compare_at_minor, p.currency)}</span><span class="sale">SAVE ${Math.round((1 - p.price_minor / p.compare_at_minor) * 100)}%</span>`
      : "";
  return `<span class="price">${fmtMoney(p.price_minor, p.currency)}</span>${sale}`;
}

store.get("/", async (c) => {
  const { name, pixelId, consentEnabled, compliance } = await chrome(c.env);
  const products = await c.env.DB.prepare(
    "SELECT * FROM products WHERE status = 'active' ORDER BY created_at DESC",
  ).all<ProductRow>();
  const cards = products.results
    .map(
      (p) => `<div class="card">
        ${p.image_key ? `<img src="/media/${esc(p.image_key)}" alt="${esc(p.image_alt || p.title)}" style="width:100%;border-radius:12px;aspect-ratio:4/3;object-fit:cover">` : ""}
        <h2 style="margin:14px 0 6px"><a href="/p/${esc(p.slug)}" style="color:#1c1917;text-decoration:none">${esc(p.title)}</a></h2>
        <p class="muted">${esc(p.description.slice(0, 140))}</p>
        <div>${priceHtml(p)}${taxNote(compliance)}</div>
        <p style="margin-top:16px"><a class="btn" href="/p/${esc(p.slug)}">View product</a></p>
      </div>`,
    )
    .join("");
  return c.html(
    storePage({
      title: name,
      storeName: name,
      pixelId,
      consentEnabled,
      body: `<main class="wrap" id="main" tabindex="-1" style="padding-top:36px;padding-bottom:48px">
        <h1 style="font-size:36px;margin:0 0 8px">${esc(name)}</h1>
        <p class="muted" style="font-size:17px">Digital products, delivered instantly.</p>
        <div class="grid cols2" style="margin-top:28px">${cards || '<div class="card"><p>No products yet. Check back soon.</p></div>'}</div>
        <script>window.__shelfstackTrack && __shelfstackTrack('page_view', {});</script>
      </main>`,
    }),
  );
});

store.get("/media/*", async (c) => {
  const key = decodeURIComponent(c.req.path.replace(/^\/media\//, ""));
  if (!key.startsWith("images/")) return c.notFound();
  const obj = await c.env.FILES.get(key);
  if (!obj) return c.notFound();
  return new Response(obj.body, {
    headers: {
      "Content-Type": obj.httpMetadata?.contentType ?? "application/octet-stream",
      "Cache-Control": "public, max-age=86400",
    },
  });
});

store.get("/p/:slug", async (c) => {
  const p = await c.env.DB.prepare(
    "SELECT * FROM products WHERE slug = ? AND status = 'active'",
  )
    .bind(c.req.param("slug"))
    .first<ProductRow>();
  if (!p) return c.html(simplePage("Not found", "<h1>Product not found</h1>"), 404);
  const { name, pixelId, consentEnabled, compliance } = await chrome(c.env);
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
  const body = `<main class="wrap" id="main" tabindex="-1" style="padding-top:36px">
    <div class="grid cols2" style="align-items:start">
      <div>${p.image_key ? `<img src="/media/${esc(p.image_key)}" alt="${esc(p.image_alt || p.title)}" style="width:100%;border-radius:16px">` : `<div class="card" style="aspect-ratio:4/3;display:flex;align-items:center;justify-content:center;font-size:64px">📘</div>`}</div>
      <div>
        <h1 style="font-size:34px;margin:0 0 10px">${esc(p.title)}</h1>
        <div>${priceHtml(p)}${taxNote(compliance)}</div>
        <p style="line-height:1.65;font-size:16px">${esc(p.description).replaceAll("\n", "<br>")}</p>
        ${benefits.length ? `<ul style="line-height:1.9;font-size:16px;padding-left:22px">${benefits.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : ""}
        <p style="margin-top:22px"><a class="btn" style="width:100%;font-size:18px;padding:16px" href="/checkout/${esc(p.slug)}">Get instant access</a></p>
        <p class="muted" style="text-align:center">🔒 Secure checkout · ⚡ Instant download · 📧 Delivered by email</p>
        ${p.guarantee_text ? `<div class="card" style="margin-top:18px;background:#ecfdf5;border-color:#a7f3d0"><strong>Our guarantee</strong><p style="margin:6px 0 0">${esc(p.guarantee_text)}</p></div>` : ""}
      </div>
    </div>
    ${faq.length ? `<section style="max-width:760px;margin:44px auto"><h2>Frequently asked questions</h2>${faq.map((f) => `<div class="card" style="margin-top:12px"><strong>${esc(f.q)}</strong><p style="margin:8px 0 0;line-height:1.6">${esc(f.a)}</p></div>`).join("")}</section>` : ""}
    <div style="height:30px"></div>
  </main>
  <div class="stickybar"><div class="wrap" style="display:flex;justify-content:space-between;align-items:center;gap:16px">
    <div><strong>${esc(p.title)}</strong><div>${fmtMoney(p.price_minor, p.currency)}</div></div>
    <a class="btn" href="/checkout/${esc(p.slug)}">Get instant access</a>
  </div></div>
  <script>
    window.__shelfstackTrack && __shelfstackTrack('page_view', {product_id: ${JSON.stringify(p.id)}});
    window.__shelfstackTrack && __shelfstackTrack('view_product', {product_id: ${JSON.stringify(p.id)}, value_minor: ${p.price_minor}, currency: ${JSON.stringify(p.currency)}});
    window.__shelfstackPixel && __shelfstackPixel('track','ViewContent',{value:${p.price_minor / 100},currency:${JSON.stringify(p.currency)}});
  </script>`;
  return c.html(storePage({ title: p.title, storeName: name, pixelId, consentEnabled, body }));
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
}

async function computeQuote(
  env: Env,
  p: ProductRow,
  bumpTaken: boolean,
  couponCode: string,
): Promise<Quote> {
  const bump = bumpTaken ? await bumpProduct(env, p) : null;
  const bumpPrice = bump ? (p.bump_price_minor ?? bump.price_minor) : 0;
  const subtotal = p.price_minor + bumpPrice;
  let discount = 0;
  let couponError: string | undefined;
  if (couponCode) {
    const coupon = await env.DB.prepare(
      "SELECT * FROM coupons WHERE code = ? AND active = 1",
    )
      .bind(couponCode.toUpperCase())
      .first<{
        kind: string;
        value: number;
        currency: string;
        max_redemptions: number | null;
        redemptions: number;
        expires_at: string | null;
      }>();
    if (!coupon) couponError = "That coupon code is not valid.";
    else if (coupon.expires_at && coupon.expires_at < new Date().toISOString().slice(0, 19).replace("T", " "))
      couponError = "That coupon has expired.";
    else if (coupon.max_redemptions !== null && coupon.redemptions >= coupon.max_redemptions)
      couponError = "That coupon has been fully redeemed.";
    else if (coupon.kind === "fixed" && coupon.currency !== p.currency)
      couponError = "That coupon is for a different currency.";
    else if (coupon.kind === "percent")
      discount = Math.round((subtotal * Math.min(coupon.value, 100)) / 100);
    else discount = Math.min(coupon.value, subtotal);
  }
  const compliance = await getComplianceSettings(env);
  const discounted = Math.max(0, subtotal - discount);
  const { taxMinor, totalMinor } = computeTax(
    discounted,
    compliance.taxRatePercent,
    compliance.taxPricesIncludeTax,
  );
  return {
    subtotal,
    discount,
    tax: taxMinor,
    taxRatePercent: compliance.taxRatePercent,
    taxLabel: compliance.taxLabel,
    pricesIncludeTax: compliance.taxPricesIncludeTax,
    total: totalMinor,
    couponError,
  };
}

store.get("/checkout/:slug", async (c) => {
  const p = await c.env.DB.prepare(
    "SELECT * FROM products WHERE slug = ? AND status = 'active'",
  )
    .bind(c.req.param("slug"))
    .first<ProductRow>();
  if (!p) return c.html(simplePage("Not found", "<h1>Product not found</h1>"), 404);
  const { name, pixelId, consentEnabled } = await chrome(c.env);
  const bump = await bumpProduct(c.env, p);
  const bumpPrice = bump ? (p.bump_price_minor ?? bump.price_minor) : 0;
  const gateways = await availableGateways(c.env, p.currency);
  const testMode = gateways.some((g) => g.id === "test");

  const body = `<main class="wrap" id="main" tabindex="-1" style="max-width:680px;padding-top:36px;padding-bottom:48px">
    <h1 style="margin:0 0 6px">Checkout</h1>
    <p class="muted">${esc(p.title)} — ${fmtMoney(p.price_minor, p.currency)}</p>
    ${testMode ? `<div class="card" style="background:#fef2f2;border-color:#fecaca;margin-bottom:16px"><strong>TEST MODE is on.</strong> The TEST gateway simulates payment. No real money moves. Turn test mode off in admin settings before selling for real.</div>` : ""}
    <div class="card">
    <form id="checkout-form" novalidate>
      <label for="email">Email address (delivery goes here)</label>
      <input id="email" type="email" required autocomplete="email" placeholder="you@example.com">
      ${bump ? `<div class="checkline"><input type="checkbox" id="bump"><div>
        <label for="bump" style="margin:0">${esc(p.bump_headline || `Add ${bump.title}`)} — ${fmtMoney(bumpPrice, p.currency)}</label>
        <div class="muted">${esc(bump.description.slice(0, 160))}</div>
      </div></div>` : ""}
      <label for="coupon">Coupon code (optional)</label>
      <div style="display:flex;gap:10px"><input id="coupon" placeholder="SAVE10"><button class="btn secondary" id="applyCoupon" type="button">Apply</button></div>
      <div id="totals" style="margin-top:20px;line-height:1.9"></div>
      <fieldset>
        <legend>Payment method</legend>
        ${gateways.length ? gateways.map((g, i) => `<div style="margin:8px 0"><input type="radio" id="gateway-${g.id}" name="gateway" value="${g.id}" ${i === 0 ? "checked" : ""} style="width:auto"> <label for="gateway-${g.id}" style="display:inline;font-weight:500;margin:0">${esc(g.label)}</label></div>`).join("") : `<p class="muted">No payment gateway is configured yet. The store owner needs to add PayPal or Razorpay in admin settings.</p>`}
      </fieldset>
      <div class="checkline" style="background:#fff;border:1px solid #a8a29e">
        <input type="checkbox" id="terms" required>
        <div><label for="terms" style="margin:0">I agree to the <a href="/policies/terms" target="_blank" rel="noopener">Terms of Service</a>, <a href="/policies/refund" target="_blank" rel="noopener">Refund Policy</a> and <a href="/policies/delivery" target="_blank" rel="noopener">Digital Delivery Policy</a>, and I consent to immediate digital delivery.</label></div>
      </div>
      <div class="err" id="err" role="alert"></div>
      <button class="btn" id="pay" type="submit" style="width:100%;margin-top:22px;font-size:18px;padding:16px" ${gateways.length ? "" : "disabled"}>Pay now</button>
      <p class="muted" style="text-align:center;margin-top:12px">🔒 Payments are processed securely by the gateway. We never see your card details. See our <a href="/policies/privacy">Privacy Policy</a>.</p>
    </form>
    </div>
  </main>
  <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
  <script>
    var slug = ${JSON.stringify(p.slug)};
    var productId = ${JSON.stringify(p.id)};
    __shelfstackTrack('checkout_start', {product_id: productId});
    ${bump ? `__shelfstackTrack('bump_shown', {product_id: productId});` : ""}
    function attr(){ return window.__shelfstackCheckoutAttr ? __shelfstackCheckoutAttr() : (window.__shelfstackAttr || {}); }
    function showErr(msg){ var e=document.getElementById('err'); e.textContent=msg; e.style.display='block'; }
    async function quote(){
      var bumpEl = document.getElementById('bump');
      var res = await fetch('/api/checkout/quote', {method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({slug: slug, bump: !!(bumpEl && bumpEl.checked), coupon: document.getElementById('coupon').value.trim()})});
      var q = await res.json();
      var fmt = function(m){ return new Intl.NumberFormat('en-US',{style:'currency',currency:q.currency}).format(m/100); };
      document.getElementById('totals').innerHTML =
        'Subtotal: <strong>' + fmt(q.subtotal) + '</strong><br>' +
        (q.discount ? 'Discount: <strong>-' + fmt(q.discount) + '</strong><br>' : '') +
        (q.tax ? q.taxLabel + ' (' + q.taxRatePercent + '%' + (q.pricesIncludeTax ? ', included' : '') + '): <strong>' + fmt(q.tax) + '</strong><br>' : '') +
        (q.couponError ? '<span style="color:#b91c1c">' + q.couponError + '</span><br>' : '') +
        'Total due: <strong style="font-size:20px">' + fmt(q.total) + '</strong>';
      return q;
    }
    quote();
    document.getElementById('applyCoupon').addEventListener('click', quote);
    var bumpEl2 = document.getElementById('bump');
    if (bumpEl2) bumpEl2.addEventListener('change', function(){
      if (bumpEl2.checked) __shelfstackTrack('bump_taken', {product_id: productId});
      quote();
    });
    document.getElementById('checkout-form').addEventListener('submit', async function(ev){ ev.preventDefault();
      var email = document.getElementById('email').value.trim();
      if (!/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(email)) { showErr('Enter a valid email address.'); return; }
      var gw = document.querySelector('input[name=gateway]:checked');
      if (!gw) { showErr('Choose a payment method.'); return; }
      if (!document.getElementById('terms').checked) { showErr('Please agree to the Terms of Service to continue.'); document.getElementById('terms').focus(); return; }
      var btn = document.getElementById('pay'); btn.disabled = true; btn.textContent = 'Processing…';
      try {
        var res = await fetch('/api/checkout/create', {method:'POST', headers:{'content-type':'application/json'},
          body: JSON.stringify({slug: slug, email: email, bump: !!(bumpEl2 && bumpEl2.checked),
            coupon: document.getElementById('coupon').value.trim(), gateway: gw.value, attribution: attr(),
            termsAccepted: true, consent: window.__shelfstackConsent ? __shelfstackConsent() : null})});
        var data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Checkout failed.');
        if (data.redirectUrl) { location.href = data.redirectUrl; return; }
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
            modal: { ondismiss: function(){ btn.disabled=false; btn.textContent='Pay now'; } }
          });
          rzp.open();
          return;
        }
        throw new Error('Unexpected checkout response.');
      } catch (e) {
        showErr(e.message || 'Checkout failed.');
        btn.disabled = false; btn.textContent = 'Pay now';
      }
    });
  </script>`;
  return c.html(storePage({ title: `Checkout · ${p.title}`, storeName: name, pixelId, consentEnabled, body }));
});

store.post("/api/checkout/quote", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    slug?: string;
    bump?: boolean;
    coupon?: string;
  };
  const p = await c.env.DB.prepare(
    "SELECT * FROM products WHERE slug = ? AND status = 'active'",
  )
    .bind(body.slug ?? "")
    .first<ProductRow>();
  if (!p) return c.json({ error: "Product not found." }, 404);
  const q = await computeQuote(c.env, p, Boolean(body.bump), (body.coupon ?? "").trim());
  return c.json({ ...q, currency: p.currency });
});

async function thankYouUrl(env: Env, origin: string, orderId: string): Promise<string> {
  const exp = Date.now() + 72 * 3600_000;
  const sig = await hmacSha256Hex(env.MASTER_ENCRYPTION_KEY, `${orderId}.${exp}`);
  return `${origin}/thank-you/${orderId}?exp=${exp}&sig=${sig}`;
}

store.post("/api/checkout/create", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    slug?: string;
    email?: string;
    bump?: boolean;
    coupon?: string;
    gateway?: string;
    termsAccepted?: boolean;
    consent?: string | boolean | null;
    attribution?: Partial<Attribution> & { session_id?: string };
  };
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
  const gateways = await availableGateways(c.env, p.currency);
  const gateway = body.gateway ?? "";
  if (!gateways.some((g) => g.id === gateway)) {
    return c.json({ error: "That payment method is not available." }, 400);
  }
  if (body.termsAccepted !== true) {
    return c.json(
      { error: "Please agree to the Terms of Service to continue." },
      400,
    );
  }
  const bump = body.bump ? await bumpProduct(c.env, p) : null;
  const couponCode = (body.coupon ?? "").trim().toUpperCase();
  const q = await computeQuote(c.env, p, Boolean(body.bump), couponCode);
  if (couponCode && q.couponError) return c.json({ error: q.couponError }, 400);

  const terms = await getPolicy(c.env, "terms");
  const termsHash = terms ? await policyHash(terms) : "";
  const consentGiven =
    body.consent === "accepted" || body.consent === true
      ? 1
      : body.consent === "declined" || body.consent === false
        ? 0
        : null;
  const attr = consentGiven === 1 ? (body.attribution ?? {}) : {};
  const sessionId = crypto.randomUUID();
  const orderId = crypto.randomUUID();
  const orderNumber = `SS-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO checkout_sessions (id, product_id, email, bump_taken, coupon_code, ref, utm_source, utm_medium, utm_campaign, consent_given, terms_accepted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    ).bind(
      sessionId,
      p.id,
      email,
      bump ? 1 : 0,
      couponCode || null,
      attr.ref ?? "",
      attr.utm_source ?? "",
      attr.utm_medium ?? "",
      attr.utm_campaign ?? "",
      consentGiven,
    ),
    c.env.DB.prepare(
      `INSERT INTO orders (id, order_number, email, status, currency, subtotal_minor, discount_minor,
         total_minor, tax_minor, tax_rate_percent, tax_label, prices_include_tax,
         terms_accepted_at, terms_policy_version, terms_policy_hash, consent_given,
         coupon_code, gateway, checkout_session_id, ref, utm_source, utm_medium, utm_campaign)
       VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      orderId,
      orderNumber,
      email,
      p.currency,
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
    ),
    c.env.DB.prepare(
      "INSERT INTO order_items (id, order_id, product_id, title_snapshot, price_minor, is_bump) VALUES (?, ?, ?, ?, ?, 0)",
    ).bind(crypto.randomUUID(), orderId, p.id, p.title, p.price_minor),
  ]);
  if (bump) {
    await c.env.DB.prepare(
      "INSERT INTO order_items (id, order_id, product_id, title_snapshot, price_minor, is_bump) VALUES (?, ?, ?, ?, ?, 1)",
    )
      .bind(
        crypto.randomUUID(),
        orderId,
        bump.id,
        bump.title,
        p.bump_price_minor ?? bump.price_minor,
      )
      .run();
  }

  const origin = new URL(c.req.url).origin;
  const order = (await getOrder(c.env, orderId))!;

  if (q.total === 0) {
    await completeOrder(c.env, orderId, "coupon", "free", origin);
    return c.json({ orderId, redirectUrl: await thankYouUrl(c.env, origin, orderId) });
  }
  try {
    if (gateway === "test") {
      return c.json({ orderId, redirectUrl: `/test-checkout?order=${orderId}` });
    }
    if (gateway === "paypal") {
      const { gatewayOrderId, approveUrl } = await paypalCreateOrder(c.env, order, origin);
      await c.env.DB.prepare("UPDATE orders SET gateway_order_id = ? WHERE id = ?")
        .bind(gatewayOrderId, orderId)
        .run();
      return c.json({ orderId, redirectUrl: approveUrl });
    }
    if (gateway === "razorpay") {
      const { gatewayOrderId, keyId } = await razorpayCreateOrder(c.env, order);
      await c.env.DB.prepare("UPDATE orders SET gateway_order_id = ? WHERE id = ?")
        .bind(gatewayOrderId, orderId)
        .run();
      return c.json({
        orderId,
        razorpay: {
          keyId,
          gatewayOrderId,
          amount: order.total_minor,
          currency: order.currency,
        },
      });
    }
  } catch (err) {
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
  const { order } = await completeOrder(c.env, orderId, "test", `test_${crypto.randomUUID()}`, origin);
  if (!order) return c.json({ error: "Order not found." }, 404);
  return c.redirect(await thankYouUrl(c.env, origin, orderId));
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
      await completeOrder(c.env, orderId, "paypal", capture.captureId, origin);
      return c.redirect(await thankYouUrl(c.env, origin, orderId));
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
  await completeOrder(c.env, order.id, "razorpay", body.razorpay_payment_id ?? "", origin);
  return c.json({ ok: true, redirectUrl: await thankYouUrl(c.env, origin, order.id) });
});

store.get("/checkout-cancelled", async (c) => {
  return c.html(
    simplePage("Checkout cancelled", "<h1>Checkout cancelled</h1><p>No payment was taken. You can go back and try again whenever you are ready.</p>"),
  );
});

store.get("/thank-you/:orderId", async (c) => {
  const orderId = c.req.param("orderId");
  const exp = Number(c.req.query("exp") ?? 0);
  const sig = c.req.query("sig") ?? "";
  const expected = await hmacSha256Hex(c.env.MASTER_ENCRYPTION_KEY, `${orderId}.${exp}`);
  if (!timingSafeEqual(expected, sig) || exp < Date.now()) {
    return c.html(simplePage("Link expired", "<h1>This link has expired</h1><p>Use the download links in your email, or contact support.</p>"), 403);
  }
  const order = await getOrder(c.env, orderId);
  if (!order || order.status !== "paid") {
    return c.html(simplePage("Order pending", "<h1>Payment is still confirming</h1><p>Your download email will arrive as soon as payment confirms.</p>"));
  }
  const origin = new URL(c.req.url).origin;
  // Fresh grants for the thank-you page; email already carries its own set.
  const links = await createGrantsAndEmail(c.env, order, origin, `thankyou:${exp}`);
  const { name, pixelId, consentEnabled, compliance } = await chrome(c.env);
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
      title: "Thank you",
      storeName: name,
      pixelId,
      consentEnabled,
      body: `<main class="wrap" id="main" tabindex="-1" style="max-width:680px;padding-top:40px;padding-bottom:48px">
        <div class="card" style="text-align:center">
          <div style="font-size:52px">🎉</div>
          <h1>Thank you! Your order is complete.</h1>
          <p class="muted">Order ${esc(order.order_number)} · Receipt and download links sent to ${esc(order.email)}</p>
          ${links.length ? links.map((l) => `<p><a class="btn" style="width:100%" href="${esc(l.url)}">⬇ Download ${esc(l.filename)}</a></p>`).join("") : "<p>Your files will arrive by email shortly.</p>"}
          <p class="muted">Links are valid for 72 hours, up to 5 downloads each.</p>
          ${invoice}
        </div>
      </main>
<script>window.__shelfstackPixel && __shelfstackPixel('track','Purchase',{value:${order.total_minor / 100},currency:${JSON.stringify(order.currency)}},{eventID:${JSON.stringify(order.id)}});</script>`
    }),
  );
});

store.get("/download/:token", async (c) => {
  const tokenHash = await sha256Hex(c.req.param("token"));
  const grant = await c.env.DB.prepare(
    `SELECT g.id, g.max_downloads, g.download_count, g.expires_at, f.r2_key, f.filename, f.content_type, o.status AS order_status
     FROM download_grants g
     JOIN product_files f ON f.id = g.product_file_id
     JOIN orders o ON o.id = g.order_id
     WHERE g.token_hash = ?`,
  )
    .bind(tokenHash)
    .first<{
      id: string;
      max_downloads: number;
      download_count: number;
      expires_at: string;
      r2_key: string;
      filename: string;
      content_type: string;
      order_status: string;
    }>();
  if (!grant) return c.html(simplePage("Invalid link", "<h1>Download link not found</h1>"), 404);
  if (grant.order_status !== "paid") {
    return c.html(simplePage("Not available", "<h1>This order is not paid</h1>"), 403);
  }
  if (grant.expires_at < new Date().toISOString().slice(0, 19).replace("T", " ")) {
    return c.html(simplePage("Link expired", "<h1>Download link expired</h1><p>Contact support and we will resend it.</p>"), 410);
  }
  if (grant.download_count >= grant.max_downloads) {
    return c.html(simplePage("Limit reached", "<h1>Download limit reached</h1><p>Contact support and we will resend your link.</p>"), 410);
  }
  const obj = await c.env.FILES.get(grant.r2_key);
  if (!obj) return c.html(simplePage("File missing", "<h1>File not found</h1><p>Contact support.</p>"), 404);
  await c.env.DB.prepare(
    "UPDATE download_grants SET download_count = download_count + 1 WHERE id = ?",
  )
    .bind(grant.id)
    .run();
  return new Response(obj.body, {
    headers: {
      "Content-Type": grant.content_type,
      "Content-Disposition": `attachment; filename="${grant.filename.replaceAll('"', "")}"`,
      "Cache-Control": "private, no-store",
    },
  });
});

// ---------- analytics ingestion ----------

const ALLOWED_EVENTS = new Set([
  "page_view",
  "view_product",
  "checkout_start",
  "bump_shown",
  "bump_taken",
]);

store.post("/api/events", async (c) => {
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
  for (const e of events) {
    const type = String(e.event_type ?? "");
    if (!ALLOWED_EVENTS.has(type)) continue;
    recorded++;
    await recordEvent(c.env, {
      event_type: type,
      session_id: String(e.session_id ?? "").slice(0, 64),
      product_id: e.product_id ? String(e.product_id) : null,
      value_minor: typeof e.value_minor === "number" ? e.value_minor : null,
      currency: String(e.currency ?? ""),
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

// ---------- policy pages ----------

function renderPolicyBody(body: string): string {
  return body
    .split(/\n{2,}/)
    .map((block) => {
      const text = block.trim();
      if (!text) return "";
      if (text.startsWith("## ")) return `<h2>${esc(text.slice(3).trim())}</h2>`;
      const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
      if (lines.length > 1 && lines.every((l) => l.startsWith("- "))) {
        return `<ul>${lines.map((l) => `<li>${esc(l.slice(2))}</li>`).join("")}</ul>`;
      }
      return `<p>${esc(text).replaceAll("\n", "<br>")}</p>`;
    })
    .join("");
}

store.get("/policies/:slug", async (c) => {
  const policy = await getPolicy(c.env, c.req.param("slug"));
  if (!policy) {
    return c.html(simplePage("Not found", "<h1>Policy not found</h1>"), 404);
  }
  const { name, pixelId, consentEnabled } = await chrome(c.env);
  return c.html(
    storePage({
      title: `${policy.title} · ${name}`,
      storeName: name,
      pixelId,
      consentEnabled,
      body: `<main class="wrap" id="main" tabindex="-1" style="max-width:760px;padding-top:36px;padding-bottom:48px">
        <h1>${esc(policy.title)}</h1>
        <p class="muted">Version ${policy.version} · Last updated ${esc(policy.updated_at)} UTC</p>
        <div class="policy-body">${renderPolicyBody(policy.body)}</div>
      </main>`,
    }),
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
  return c.html(
    simplePage(
      "Unsubscribed",
      `<h1>You are unsubscribed</h1><p>${esc(email)} will not receive marketing email from this store. Transactional order emails still arrive.</p>`,
    ),
  );
});

// ---------- webhooks ----------

async function logWebhook(
  env: Env,
  gateway: string,
  eventType: string,
  externalId: string,
  verified: boolean,
  processed: boolean,
  payload: string,
): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO webhook_log (id, gateway, event_type, external_id, verified, processed, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      crypto.randomUUID(),
      gateway,
      eventType,
      externalId,
      verified ? 1 : 0,
      processed ? 1 : 0,
      payload.slice(0, 8000),
    )
    .run();
}

store.post("/webhooks/paypal", async (c) => {
  const raw = await c.req.text();
  const verified = await paypalVerifyWebhook(c.env, c.req.raw.headers, raw);
  let event: {
    event_type?: string;
    resource?: { id?: string; custom_id?: string; status?: string };
  } = {};
  try {
    event = JSON.parse(raw);
  } catch {
    // ignore
  }
  let processed = false;
  if (verified && event.event_type === "PAYMENT.CAPTURE.COMPLETED") {
    const orderId = event.resource?.custom_id ?? "";
    if (orderId) {
      const origin = new URL(c.req.url).origin;
      await completeOrder(c.env, orderId, "paypal", event.resource?.id ?? "", origin);
      processed = true;
    }
  }
  await logWebhook(c.env, "paypal", event.event_type ?? "", event.resource?.id ?? "", verified, processed, raw);
  return c.json({ ok: true }, verified ? 200 : 400);
});

store.post("/webhooks/razorpay", async (c) => {
  const raw = await c.req.text();
  const signature = c.req.header("x-razorpay-signature") ?? "";
  const verified = await razorpayVerifyWebhook(c.env, raw, signature);
  let event: {
    event?: string;
    payload?: {
      payment?: {
        entity?: { id?: string; order_id?: string; notes?: { order_id?: string } };
      };
    };
  } = {};
  try {
    event = JSON.parse(raw);
  } catch {
    // ignore
  }
  let processed = false;
  if (verified && event.event === "payment.captured") {
    const entity = event.payload?.payment?.entity;
    let orderId = entity?.notes?.order_id ?? "";
    if (!orderId && entity?.order_id) {
      const row = await c.env.DB.prepare(
        "SELECT id FROM orders WHERE gateway = 'razorpay' AND gateway_order_id = ?",
      )
        .bind(entity.order_id)
        .first<{ id: string }>();
      orderId = row?.id ?? "";
    }
    if (orderId) {
      const origin = new URL(c.req.url).origin;
      await completeOrder(c.env, orderId, "razorpay", entity?.id ?? "", origin);
      processed = true;
    }
  }
  await logWebhook(c.env, "razorpay", event.event ?? "", event.payload?.payment?.entity?.id ?? "", verified, processed, raw);
  return c.json({ ok: true }, verified ? 200 : 400);
});

store.post("/webhooks/zeptomail", async (c) => {
  const raw = await c.req.text();
  const s = await getSettings(c.env, ["zeptomail_webhook_secret"]);
  const provided = c.req.header("x-zeptomail-secret") ?? "";
  const verified = s.zeptomail_webhook_secret
    ? timingSafeEqual(provided, s.zeptomail_webhook_secret)
    : false;
  if (s.zeptomail_webhook_secret && !verified) {
    await logWebhook(c.env, "zeptomail", "", "", false, false, raw);
    return c.json({ ok: false }, 401);
  }
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(raw);
  } catch {
    // ignore
  }
  // ZeptoMail payload shapes vary by event; extract defensively.
  const eventsRaw = (payload.events ?? payload.event_data ?? [payload]) as Array<Record<string, unknown>>;
  let processed = false;
  for (const e of Array.isArray(eventsRaw) ? eventsRaw : [payload]) {
    const type = String(e.event_name ?? e.event ?? e.type ?? payload.event_name ?? "").toLowerCase();
    const email = String(
      (e.email_address as string) ??
        (e.to as string) ??
        ((e.email as Record<string, unknown>)?.address as string) ??
        "",
    ).toLowerCase();
    const messageId = String(e.message_id ?? e.request_id ?? "");
    await c.env.DB.prepare(
      "INSERT INTO email_events (id, email, event_type, provider, provider_message_id, detail_json) VALUES (?, ?, ?, 'zeptomail', ?, ?)",
    )
      .bind(crypto.randomUUID(), email, type || "unknown", messageId, JSON.stringify(e).slice(0, 2000))
      .run();
    if (email && (type.includes("bounce") || type.includes("complaint") || type.includes("spam"))) {
      await c.env.DB.prepare(
        "INSERT OR IGNORE INTO suppressions (email, reason) VALUES (?, ?)",
      )
        .bind(email, type)
        .run();
    }
    processed = true;
  }
  await logWebhook(c.env, "zeptomail", String(payload.event_name ?? ""), "", verified, processed, raw);
  return c.json({ ok: true });
});
