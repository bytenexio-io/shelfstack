import { esc } from "./core";
import { POLICY_DEFS } from "./compliance";
import { ThemeSettings, themeCssVars } from "./customize";
import { RICH_TEXT_EDITOR_CSS, RICH_TEXT_EDITOR_SCRIPT } from "./richtext";
import { IMAGE_FALLBACK_SCRIPT, IMAGE_OPTIMIZER_SCRIPT } from "./media";
import type { IntegrationSnippets } from "./integrations";

export const BASE_CSS = `
*{box-sizing:border-box}
body{font-family:var(--ss-font,system-ui,-apple-system,Segoe UI,Roboto,sans-serif);margin:0;background:var(--ss-bg,#faf9f7);color:var(--ss-text,#1c1917)}
a{color:var(--ss-accent,#92400e)}
a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,[tabindex]:focus-visible{outline:3px solid var(--ss-accent,#92400e);outline-offset:2px;border-radius:4px}
.skip-link{position:absolute;left:-9999px;top:0;background:#1c1917;color:#fff;padding:10px 16px;z-index:50;border-radius:0 0 10px 0}
.skip-link:focus{left:0;color:#fff}
.wrap{max-width:1080px;margin:0 auto;padding:0 20px}
header.site{border-bottom:1px solid #e7e5e4;background:var(--ss-surface,#fff)}
header.site .wrap{display:flex;align-items:center;justify-content:space-between;padding-top:16px;padding-bottom:16px}
.logo{font-weight:800;font-size:20px;color:var(--ss-text,#1c1917);text-decoration:none;display:inline-flex;align-items:center;gap:10px}
.logo img{height:40px;width:auto;max-width:220px;object-fit:contain}
.card{background:var(--ss-surface,#fff);border:1px solid #e7e5e4;border-radius:16px;padding:28px;box-shadow:0 8px 30px rgba(0,0,0,.04)}
.btn{display:inline-block;padding:13px 22px;border:0;border-radius:10px;background:var(--ss-primary,#1c1917);color:var(--ss-on-primary,#fff);font-size:16px;font-weight:600;cursor:pointer;text-decoration:none;text-align:center}
.btn.secondary{background:var(--ss-surface,#fff);color:var(--ss-text,#1c1917);border:1px solid #a8a29e}
.btn.small{padding:8px 14px;font-size:14px}
.btn.danger{background:#b91c1c}
.btn[disabled]{opacity:.55;cursor:not-allowed}
input,select,textarea{width:100%;padding:11px 12px;border:1px solid #a8a29e;border-radius:10px;font-size:15px;background:var(--ss-surface,#fff);color:var(--ss-text,#1c1917)}
label{display:block;font-size:14px;font-weight:600;margin:16px 0 6px}
fieldset{border:1px solid #e7e5e4;border-radius:12px;padding:12px 16px;margin:16px 0 0}
legend{font-size:14px;font-weight:600;padding:0 6px}
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{text-align:left;padding:10px 8px;border-bottom:1px solid #e7e5e4;vertical-align:top}
.badge{display:inline-block;padding:3px 10px;border-radius:999px;background:#ecfdf5;color:#065f46;font-size:13px;font-weight:600}
.badge.warn{background:#fffbeb;color:#92400e}
.badge.bad{background:#fef2f2;color:#b91c1c}
.badge.grey{background:#f5f5f4;color:#44403c}
.grid{display:grid;gap:18px}
.grid.cols2{grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}
.grid.cols4{grid-template-columns:repeat(auto-fit,minmax(180px,1fr))}
.stat{font-size:30px;font-weight:800}
.muted{opacity:.72;font-size:14px}
.err{display:none;margin-top:16px;padding:12px;border-radius:10px;background:#fef2f2;color:#b91c1c;font-size:14px}
.ok{display:none;margin-top:16px;padding:12px;border-radius:10px;background:#ecfdf5;color:#065f46;font-size:14px}
nav.admin{display:flex;gap:6px;flex-wrap:wrap}
nav.admin a{padding:8px 14px;border-radius:999px;text-decoration:none;color:inherit;font-weight:600;font-size:14px}
nav.admin a.active{background:var(--ss-primary,#1c1917);color:var(--ss-on-primary,#fff)}
.price{font-size:34px;font-weight:800}
.compare{text-decoration:line-through;opacity:.65;font-size:20px;margin-left:10px}
.sale{background:#b91c1c;color:#fff;border-radius:999px;padding:3px 10px;font-size:13px;font-weight:700;margin-left:10px;vertical-align:middle}
.stickybar{position:sticky;bottom:0;background:var(--ss-surface,#fff);border-top:1px solid #e7e5e4;padding:14px 0;padding-bottom:calc(14px + env(safe-area-inset-bottom));z-index:30}
.checkline{display:flex;gap:10px;align-items:flex-start;background:#fffbeb;border:1px dashed #b45309;border-radius:12px;padding:16px;margin-top:18px}
.checkline input{width:auto;margin-top:3px}
footer.site{padding:36px 0;opacity:.85;font-size:13px;text-align:center}
footer.site nav{display:flex;gap:16px;justify-content:center;flex-wrap:wrap;margin-bottom:12px}
footer.site a{color:inherit}
.consent-banner{position:fixed;left:16px;right:16px;bottom:16px;max-width:680px;margin:0 auto;background:var(--ss-surface,#fff);color:var(--ss-text,#1c1917);border:1px solid #a8a29e;border-radius:16px;padding:20px;box-shadow:0 12px 40px rgba(0,0,0,.18);z-index:40}
.consent-banner p{margin:0 0 14px;line-height:1.55;font-size:15px}
.consent-actions{display:flex;gap:10px;flex-wrap:wrap}
.policy-body{line-height:1.7;font-size:16px}
.announcement-bar{background:var(--ss-primary,#1c1917);color:var(--ss-on-primary,#fff);text-align:center;padding:10px 16px;font-weight:600;font-size:15px}
.announcement-bar a{color:inherit;text-decoration:underline}
.ss-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.trust-badges{display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin:14px 0}
.trust-badges span{border:1px solid #a8a29e;border-radius:999px;padding:5px 12px;font-size:13px;font-weight:600}
.exit-modal{position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:60;padding:18px}
.exit-modal[hidden]{display:none}
.exit-modal .card{max-width:440px;width:100%;text-align:center}
.coupon-code{font-size:24px;font-weight:800;letter-spacing:2px;border:2px dashed var(--ss-accent,#92400e);border-radius:12px;padding:12px;margin:16px 0}
.tpl-bold-hero{text-align:center;padding:28px 0 8px}
.ss-richtext{line-height:1.65}
.ss-richtext img{max-width:100%;height:auto;border-radius:12px}
.ss-richtext blockquote{border-left:3px solid #d6d3d1;margin-left:0;padding-left:14px;opacity:.88}
.ss-richtext table{margin:14px 0}
.ss-gallery-main img{width:100%;height:auto;border-radius:16px}
.ss-gallery-thumbs{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.ss-gallery-thumbs button{border:2px solid transparent;border-radius:10px;padding:0;background:none;cursor:pointer;width:76px;height:57px;overflow:hidden}
.ss-gallery-thumbs button[aria-current="true"]{border-color:var(--ss-accent,#92400e)}
.ss-gallery-thumbs img{width:100%;height:100%;object-fit:cover;display:block}
.tpl-minimal{max-width:640px;margin:0 auto}
`;

export function policyFooterLinks(): string {
  return POLICY_DEFS.map(
    (p) => `<a href="/policies/${p.slug}">${esc(p.title)}</a>`,
  ).join("");
}

// Storefront page shell. Consent behaviour:
// - consentEnabled=false: analytics + Meta Pixel run immediately (seller
//   opted out of the banner in settings).
// - consentEnabled=true (default): nothing analytics/ads-related runs until
//   the visitor clicks Accept. Decline (or no choice yet) keeps the
//   first-party event beacon and the Pixel off, and attribution is not
//   persisted. The choice is kept in localStorage (shelfstack_consent).
export function storePage(opts: {
  title: string;
  storeName: string;
  body: string;
  pixelId?: string;
  consentEnabled?: boolean;
  extraHead?: string;
  // Milestone D theme + chrome. Admin pages never pass a theme, so a
  // broken custom stylesheet can never lock the owner out.
  theme?: ThemeSettings;
  announcementCountdownHtml?: string;
  preconnect?: string[];
  // Milestone E integrations (GA4/GTM/pixels/custom code snippets,
  // built in lib/integrations.ts) and custom-page footer links.
  integrations?: IntegrationSnippets;
  footerPageLinks?: Array<{ slug: string; title: string }>;
  // SHA-256 of the buyer email for Meta advanced matching
  // (thank-you page; only used when the owner enabled it and the
  // visitor accepted consent — enforced in the runtime).
  metaEmailHash?: string;
  imageFallback?: boolean;
}): string {
  const consentEnabled = opts.consentEnabled !== false;
  const banner = consentEnabled
    ? `<div class="consent-banner" id="shelfstack-consent" role="region" aria-label="Cookie consent" hidden>
        <p><strong>We value your privacy.</strong> We use first-party analytics${opts.pixelId ? " and the Meta Pixel" : ""}${opts.integrations?.hasAny ? " and the marketing/analytics tools listed in our Cookie Policy" : ""} to understand which products and links perform well. They only run if you accept. See our <a href="/policies/cookies">Cookie Policy</a> and <a href="/policies/privacy">Privacy Policy</a>.</p>
        <div class="consent-actions">
          <button class="btn" type="button" id="shelfstack-consent-accept">Accept</button>
          <button class="btn secondary" type="button" id="shelfstack-consent-decline">Decline</button>
        </div>
      </div>`
    : "";
  const theme = opts.theme;
  const announcement =
    theme?.announcementEnabled && theme.announcementText
      ? `<div class="announcement-bar">${theme.announcementLink ? `<a href="${esc(theme.announcementLink)}">${esc(theme.announcementText)}</a>` : esc(theme.announcementText)}</div>`
      : "";
  const logo = theme?.logoKey
    ? `<img src="/media/${esc(theme.logoKey)}" alt="${esc(opts.storeName)}" width="220" height="80">`
    : esc(opts.storeName);
  const preconnect = (opts.preconnect ?? [])
    .map(
      (origin) =>
        `<link rel="preconnect" href="${esc(origin)}" crossorigin><link rel="dns-prefetch" href="${esc(origin)}">`,
    )
    .join("");
  // Custom JS (owner code, explicit warning toggle + audit log in
  // admin) is consent-aware: it only runs after analytics consent is
  // accepted, or immediately when the owner disabled the banner. It
  // ships as inert text and is activated by the loader below.
  const customJs =
    theme?.customJsEnabled && theme.customJs.trim()
      ? `<script type="text/plain" id="shelfstack-custom-js">${theme.customJs.replaceAll("</script", "<\\/script")}</script>
<script>
(function(){
  var src = document.getElementById('shelfstack-custom-js');
  if (!src) return;
  var ran = false;
  function run(){
    if (ran) return; ran = true;
    var el = document.createElement('script');
    if (document.currentScript && document.currentScript.nonce) el.nonce = document.currentScript.nonce;
    el.textContent = src.textContent.replace(/<\\\\\\/script/g, '</' + 'script>');
    document.body.appendChild(el);
  }
  function accepted(){
    return !window.__shelfstackConsent || __shelfstackConsent() === 'accepted';
  }
  if (accepted()) { run(); return; }
  var btn = document.getElementById('shelfstack-consent-accept');
  if (btn) btn.addEventListener('click', function(){ setTimeout(run, 0); });
})();
</script>`
      : "";
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(opts.title)}</title>
${preconnect}
<script>
window.__shelfstackTrackQueue = [];
window.__shelfstackPixelQueue = [];
window.__shelfstackEventQueue = [];
window.__shelfstackIdentifyQueue = [];
window.__shelfstackTrack = function(){ __shelfstackTrackQueue.push([].slice.call(arguments)); };
window.__shelfstackPixel = function(){ __shelfstackPixelQueue.push([].slice.call(arguments)); };
window.__shelfstackEvent = function(){ __shelfstackEventQueue.push([].slice.call(arguments)); };
window.__shelfstackIdentify = function(){ __shelfstackIdentifyQueue.push([].slice.call(arguments)); };
</script>
<style>${theme ? themeCssVars(theme) : ""}${BASE_CSS}</style>${theme?.customCss ? `<style>${theme.customCss}</style>` : ""}${opts.integrations?.head ?? ""}${opts.extraHead ?? ""}
</head><body>
${opts.integrations?.bodyStart ?? ""}
<a class="skip-link" href="#main">Skip to content</a>
${announcement}${opts.announcementCountdownHtml ?? ""}
<header class="site"><div class="wrap"><a class="logo" href="/">${logo}</a></div></header>
${opts.body}
<footer class="site">
<nav aria-label="Policies">${(opts.footerPageLinks ?? []).map((pg) => `<a href="/pages/${esc(pg.slug)}">${esc(pg.title)}</a>`).join("")}${policyFooterLinks()}</nav>
${theme?.footerText ? `${esc(theme.footerText).replaceAll("\n", "<br>")}<br>` : "Secure checkout · Instant digital delivery<br>"}Powered by Shelfstack (working name)</footer>
${banner}
<script>
(function(){
  var consentEnabled = ${consentEnabled ? "true" : "false"};
  var pixelId = ${JSON.stringify(opts.pixelId ?? "")};
  var choice = null;
  try { choice = localStorage.getItem('shelfstack_consent'); } catch(e) {}
  window.__shelfstackConsent = function(){
    if (!consentEnabled) return 'accepted';
    return choice; // 'accepted' | 'declined' | null (not chosen yet)
  };
  function consentAccepted(){ return !consentEnabled || choice === 'accepted'; }

  // Meta Pixel: loaded only after consent (or immediately when the seller
  // disabled the consent banner). Pixel events fired before consent are
  // queued in memory and flushed on Accept; on Decline they are dropped.
  var pixelQueue = [];
  var pixelLoaded = false;
  function loadPixel(){
    if (!pixelId || pixelLoaded) return;
    pixelLoaded = true;
    !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');
    fbq('init', pixelId);
    fbq('track','PageView');
    pixelQueue.forEach(function(args){ fbq.apply(null, args); });
    pixelQueue = [];
  }
  window.__shelfstackPixel = function(){
    if (!pixelId) return;
    if (consentAccepted()) { loadPixel(); window.fbq && fbq.apply(null, arguments); }
    else if (choice !== 'declined') { pixelQueue.push([].slice.call(arguments)); }
  };
  if (consentAccepted()) loadPixel();

  // First-party attribution: persisted only with consent (or banner off).
  var q = new URLSearchParams(location.search);
  var keys = ['ref','utm_source','utm_medium','utm_campaign'];
  var stored = {};
  if (consentAccepted()) {
    try { stored = JSON.parse(localStorage.getItem('shelfstack_attr') || '{}'); } catch(e) {}
  }
  var changed = false;
  keys.forEach(function(k){ if (q.get(k)) { stored[k] = q.get(k); changed = true; } });
  if (!stored.session_id) {
    stored.session_id = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());
    changed = true;
  }
  function persistAttr(){
    if (!consentAccepted()) return;
    try { localStorage.setItem('shelfstack_attr', JSON.stringify(stored)); } catch(e) {}
  }
  if (changed) persistAttr();
  window.__shelfstackAttr = stored;
  // What checkout may send: attribution only travels with consent.
  window.__shelfstackCheckoutAttr = function(){
    return consentAccepted() ? stored : { session_id: stored.session_id };
  };

  window.__shelfstackTrack = function(type, data) {
    if (!consentAccepted()) return; // analytics off until Accept
    var payload = { consent: true, events: [Object.assign({ event_type: type, session_id: stored.session_id, path: location.pathname,
      ref: stored.ref || '', utm_source: stored.utm_source || '',
      utm_medium: stored.utm_medium || '', utm_campaign: stored.utm_campaign || '' }, data || {})] };
    if (navigator.sendBeacon) {
      navigator.sendBeacon('/api/events', new Blob([JSON.stringify(payload)], {type:'application/json'}));
    } else {
      fetch('/api/events', {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(payload), keepalive:true});
    }
  };

  // Consent banner wiring.
  var bannerEl = document.getElementById('shelfstack-consent');
  if (bannerEl && consentEnabled && !choice) bannerEl.hidden = false;
  function choose(value){
    choice = value;
    try { localStorage.setItem('shelfstack_consent', value); } catch(e) {}
    if (bannerEl) bannerEl.hidden = true;
    if (value === 'accepted') { persistAttr(); loadPixel(); }
    else { pixelQueue = []; }
  }
  var acceptBtn = document.getElementById('shelfstack-consent-accept');
  var declineBtn = document.getElementById('shelfstack-consent-decline');
  if (acceptBtn) acceptBtn.addEventListener('click', function(){ choose('accepted'); });
  if (declineBtn) declineBtn.addEventListener('click', function(){ choose('declined'); });
  // Drain calls queued by body inline scripts (head stubs).
  (window.__shelfstackPixelQueue || []).forEach(function(args){ window.__shelfstackPixel.apply(null, args); });
  window.__shelfstackPixelQueue = [];
  (window.__shelfstackTrackQueue || []).forEach(function(args){ window.__shelfstackTrack.apply(null, args); });
  window.__shelfstackTrackQueue = [];
})();
</script>
${customJs}
${opts.metaEmailHash ? `<script>window.__shelfstackMetaEmailHash = ${JSON.stringify(opts.metaEmailHash)};</script>` : ""}
${opts.integrations?.runtime ?? ""}
${opts.integrations?.footer ?? ""}
${opts.imageFallback ? IMAGE_FALLBACK_SCRIPT : ""}
</body></html>`;
}

export function adminPage(opts: {
  title: string;
  active: string;
  body: string;
}): string {
  const links: Array<[string, string, string]> = [
    ["dashboard", "/admin", "Dashboard"],
    ["products", "/admin/products", "Products"],
    ["orders", "/admin/orders", "Orders"],
    ["customers", "/admin/customers", "Customers"],
    ["coupons", "/admin/coupons", "Coupons"],
    ["pricing", "/admin/pricing", "Geo pricing"],
    ["licenses", "/admin/licenses", "Licenses"],
    ["leads", "/admin/leads", "Leads"],
    ["theme", "/admin/theme", "Theme"],
    ["testimonials", "/admin/testimonials", "Testimonials"],
    ["countdowns", "/admin/countdowns", "Countdowns"],
    ["analytics", "/admin/analytics", "Analytics"],
    ["integrations", "/admin/integrations", "Integrations"],
    ["pages", "/admin/pages", "Pages"],
    ["policies", "/admin/policies", "Policies"],
    ["security", "/admin/security", "Security"],
    ["data", "/admin/data", "Backup"],
    ["ops", "/admin/ops", "Ops"],
    ["demo", "/admin/demo", "Demo store"],
    ["api-keys", "/admin/api-keys", "API keys"],
    ["webhooks", "/admin/webhooks", "Webhooks"],
    ["settings", "/admin/settings", "Settings"],
  ];
  const nav = links
    .map(
      ([key, href, label]) =>
        `<a href="${href}" class="${opts.active === key ? "active" : ""}"${opts.active === key ? ' aria-current="page"' : ""}>${label}</a>`,
    )
    .join("");
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(opts.title)} · Shelfstack Admin</title>
<style>${BASE_CSS}${RICH_TEXT_EDITOR_CSS}</style>
</head><body>
<a class="skip-link" href="#main">Skip to content</a>
<header class="site"><div class="wrap">
<a class="logo" href="/admin">Shelfstack Admin</a>
<form method="post" action="/admin/logout" style="margin:0"><button class="btn secondary small" type="submit">Log out</button></form>
</div><div class="wrap" style="padding-top:0"><nav class="admin" aria-label="Admin">${nav}</nav></div></header>
<main class="wrap" id="main" tabindex="-1" style="padding-top:28px;padding-bottom:48px">
<h1 style="margin:0 0 20px">${esc(opts.title)}</h1>
${opts.body}
</main>
<script>
// CSP-safe confirm dialogs: forms carry data-confirm instead of
// inline onsubmit handlers (blocked by script-src nonce policy).
document.querySelectorAll('form[data-confirm]').forEach(function(f){
  f.addEventListener('submit', function(e){
    if (!confirm(f.getAttribute('data-confirm'))) e.preventDefault();
  });
});
</script>
${opts.body.includes("data-ss-editor") ? RICH_TEXT_EDITOR_SCRIPT : ""}
${opts.body.includes("data-ss-image-optimize") ? IMAGE_OPTIMIZER_SCRIPT : ""}
</body></html>`;
}

export function simplePage(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>${BASE_CSS}</style>
</head><body>
<a class="skip-link" href="#main">Skip to content</a>
<main class="wrap" id="main" tabindex="-1" style="max-width:560px;margin-top:8vh">
<div class="card">${body}</div></main></body></html>`;
}
