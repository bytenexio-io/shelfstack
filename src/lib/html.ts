import { esc } from "./core";
import { POLICY_DEFS } from "./compliance";

export const BASE_CSS = `
*{box-sizing:border-box}
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#faf9f7;color:#1c1917}
a{color:#92400e}
a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,[tabindex]:focus-visible{outline:3px solid #92400e;outline-offset:2px;border-radius:4px}
.skip-link{position:absolute;left:-9999px;top:0;background:#1c1917;color:#fff;padding:10px 16px;z-index:50;border-radius:0 0 10px 0}
.skip-link:focus{left:0;color:#fff}
.wrap{max-width:1080px;margin:0 auto;padding:0 20px}
header.site{border-bottom:1px solid #e7e5e4;background:#fff}
header.site .wrap{display:flex;align-items:center;justify-content:space-between;padding-top:16px;padding-bottom:16px}
.logo{font-weight:800;font-size:20px;color:#1c1917;text-decoration:none}
.card{background:#fff;border:1px solid #e7e5e4;border-radius:16px;padding:28px;box-shadow:0 8px 30px rgba(0,0,0,.04)}
.btn{display:inline-block;padding:13px 22px;border:0;border-radius:10px;background:#1c1917;color:#fff;font-size:16px;font-weight:600;cursor:pointer;text-decoration:none;text-align:center}
.btn.secondary{background:#fff;color:#1c1917;border:1px solid #a8a29e}
.btn.small{padding:8px 14px;font-size:14px}
.btn.danger{background:#b91c1c}
.btn[disabled]{opacity:.55;cursor:not-allowed}
input,select,textarea{width:100%;padding:11px 12px;border:1px solid #a8a29e;border-radius:10px;font-size:15px;background:#fff;color:#1c1917}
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
.muted{color:#57534e;font-size:14px}
.err{display:none;margin-top:16px;padding:12px;border-radius:10px;background:#fef2f2;color:#b91c1c;font-size:14px}
.ok{display:none;margin-top:16px;padding:12px;border-radius:10px;background:#ecfdf5;color:#065f46;font-size:14px}
nav.admin{display:flex;gap:6px;flex-wrap:wrap}
nav.admin a{padding:8px 14px;border-radius:999px;text-decoration:none;color:#292524;font-weight:600;font-size:14px}
nav.admin a.active{background:#1c1917;color:#fff}
.price{font-size:34px;font-weight:800}
.compare{text-decoration:line-through;color:#57534e;font-size:20px;margin-left:10px}
.sale{background:#b91c1c;color:#fff;border-radius:999px;padding:3px 10px;font-size:13px;font-weight:700;margin-left:10px;vertical-align:middle}
.stickybar{position:sticky;bottom:0;background:#fff;border-top:1px solid #e7e5e4;padding:14px 0}
.checkline{display:flex;gap:10px;align-items:flex-start;background:#fffbeb;border:1px dashed #b45309;border-radius:12px;padding:16px;margin-top:18px}
.checkline input{width:auto;margin-top:3px}
footer.site{padding:36px 0;color:#57534e;font-size:13px;text-align:center}
footer.site nav{display:flex;gap:16px;justify-content:center;flex-wrap:wrap;margin-bottom:12px}
footer.site a{color:#44403c}
.consent-banner{position:fixed;left:16px;right:16px;bottom:16px;max-width:680px;margin:0 auto;background:#fff;border:1px solid #a8a29e;border-radius:16px;padding:20px;box-shadow:0 12px 40px rgba(0,0,0,.18);z-index:40}
.consent-banner p{margin:0 0 14px;line-height:1.55;font-size:15px}
.consent-actions{display:flex;gap:10px;flex-wrap:wrap}
.policy-body{line-height:1.7;font-size:16px}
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
}): string {
  const consentEnabled = opts.consentEnabled !== false;
  const banner = consentEnabled
    ? `<div class="consent-banner" id="shelfstack-consent" role="region" aria-label="Cookie consent" hidden>
        <p><strong>We value your privacy.</strong> We use first-party analytics${opts.pixelId ? " and the Meta Pixel" : ""} to understand which products and links perform well. They only run if you accept. See our <a href="/policies/cookies">Cookie Policy</a> and <a href="/policies/privacy">Privacy Policy</a>.</p>
        <div class="consent-actions">
          <button class="btn" type="button" id="shelfstack-consent-accept">Accept</button>
          <button class="btn secondary" type="button" id="shelfstack-consent-decline">Decline</button>
        </div>
      </div>`
    : "";
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(opts.title)}</title>
<style>${BASE_CSS}</style>${opts.extraHead ?? ""}
</head><body>
<a class="skip-link" href="#main">Skip to content</a>
<header class="site"><div class="wrap"><a class="logo" href="/">${esc(opts.storeName)}</a></div></header>
${opts.body}
<footer class="site">
<nav aria-label="Policies">${policyFooterLinks()}</nav>
Secure checkout · Instant digital delivery<br>Powered by Shelfstack (working name)</footer>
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
    var payload = { consent: true, events: [Object.assign({ event_type: type, session_id: stored.session_id,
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
})();
</script>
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
    ["analytics", "/admin/analytics", "Analytics"],
    ["policies", "/admin/policies", "Policies"],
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
<style>${BASE_CSS}</style>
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
