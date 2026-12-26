import { esc } from "./core";

export const BASE_CSS = `
*{box-sizing:border-box}
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#faf9f7;color:#1c1917}
a{color:#b45309}
.wrap{max-width:1080px;margin:0 auto;padding:0 20px}
header.site{border-bottom:1px solid #e7e5e4;background:#fff}
header.site .wrap{display:flex;align-items:center;justify-content:space-between;padding-top:16px;padding-bottom:16px}
.logo{font-weight:800;font-size:20px;color:#1c1917;text-decoration:none}
.card{background:#fff;border:1px solid #e7e5e4;border-radius:16px;padding:28px;box-shadow:0 8px 30px rgba(0,0,0,.04)}
.btn{display:inline-block;padding:13px 22px;border:0;border-radius:10px;background:#1c1917;color:#fff;font-size:16px;font-weight:600;cursor:pointer;text-decoration:none;text-align:center}
.btn.secondary{background:#fff;color:#1c1917;border:1px solid #d6d3d1}
.btn.small{padding:8px 14px;font-size:14px}
.btn.danger{background:#b91c1c}
input,select,textarea{width:100%;padding:11px 12px;border:1px solid #d6d3d1;border-radius:10px;font-size:15px;background:#fff}
label{display:block;font-size:14px;font-weight:600;margin:16px 0 6px}
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{text-align:left;padding:10px 8px;border-bottom:1px solid #e7e5e4;vertical-align:top}
.badge{display:inline-block;padding:3px 10px;border-radius:999px;background:#ecfdf5;color:#047857;font-size:13px;font-weight:600}
.badge.warn{background:#fffbeb;color:#b45309}
.badge.bad{background:#fef2f2;color:#b91c1c}
.badge.grey{background:#f5f5f4;color:#57534e}
.grid{display:grid;gap:18px}
.grid.cols2{grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}
.grid.cols4{grid-template-columns:repeat(auto-fit,minmax(180px,1fr))}
.stat{font-size:30px;font-weight:800}
.muted{color:#78716c;font-size:14px}
.err{display:none;margin-top:16px;padding:12px;border-radius:10px;background:#fef2f2;color:#b91c1c;font-size:14px}
.ok{display:none;margin-top:16px;padding:12px;border-radius:10px;background:#ecfdf5;color:#047857;font-size:14px}
nav.admin{display:flex;gap:6px;flex-wrap:wrap}
nav.admin a{padding:8px 14px;border-radius:999px;text-decoration:none;color:#44403c;font-weight:600;font-size:14px}
nav.admin a.active{background:#1c1917;color:#fff}
.price{font-size:34px;font-weight:800}
.compare{text-decoration:line-through;color:#a8a29e;font-size:20px;margin-left:10px}
.sale{background:#b91c1c;color:#fff;border-radius:999px;padding:3px 10px;font-size:13px;font-weight:700;margin-left:10px;vertical-align:middle}
.stickybar{position:sticky;bottom:0;background:#fff;border-top:1px solid #e7e5e4;padding:14px 0}
.checkline{display:flex;gap:10px;align-items:flex-start;background:#fffbeb;border:1px dashed #f59e0b;border-radius:12px;padding:16px;margin-top:18px}
.checkline input{width:auto;margin-top:3px}
footer.site{padding:36px 0;color:#a8a29e;font-size:13px;text-align:center}
`;

export function storePage(opts: {
  title: string;
  storeName: string;
  body: string;
  pixelId?: string;
  extraHead?: string;
}): string {
  const pixel = opts.pixelId
    ? `<script>!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${esc(opts.pixelId)}');fbq('track','PageView');</script>`
    : "";
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(opts.title)}</title>
<style>${BASE_CSS}</style>${pixel}${opts.extraHead ?? ""}
</head><body>
<header class="site"><div class="wrap"><a class="logo" href="/">${esc(opts.storeName)}</a></div></header>
${opts.body}
<footer class="site">Secure checkout · Instant digital delivery<br>Powered by Shelfstack (working name)</footer>
<script>
// First-party attribution: capture ref + utm once, keep for checkout.
(function(){
  var q = new URLSearchParams(location.search);
  var keys = ['ref','utm_source','utm_medium','utm_campaign'];
  var stored = {};
  try { stored = JSON.parse(localStorage.getItem('shelfstack_attr') || '{}'); } catch(e) {}
  var changed = false;
  keys.forEach(function(k){ if (q.get(k)) { stored[k] = q.get(k); changed = true; } });
  if (changed) { try { localStorage.setItem('shelfstack_attr', JSON.stringify(stored)); } catch(e) {} }
  if (!stored.session_id) {
    stored.session_id = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());
    try { localStorage.setItem('shelfstack_attr', JSON.stringify(stored)); } catch(e) {}
  }
  window.__shelfstackAttr = stored;
  window.__shelfstackTrack = function(type, data) {
    var payload = { events: [Object.assign({ event_type: type, session_id: stored.session_id,
      ref: stored.ref || '', utm_source: stored.utm_source || '',
      utm_medium: stored.utm_medium || '', utm_campaign: stored.utm_campaign || '' }, data || {})] };
    if (navigator.sendBeacon) {
      navigator.sendBeacon('/api/events', new Blob([JSON.stringify(payload)], {type:'application/json'}));
    } else {
      fetch('/api/events', {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(payload), keepalive:true});
    }
  };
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
    ["settings", "/admin/settings", "Settings"],
  ];
  const nav = links
    .map(
      ([key, href, label]) =>
        `<a href="${href}" class="${opts.active === key ? "active" : ""}">${label}</a>`,
    )
    .join("");
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(opts.title)} · Shelfstack Admin</title>
<style>${BASE_CSS}</style>
</head><body>
<header class="site"><div class="wrap">
<a class="logo" href="/admin">Shelfstack Admin</a>
<form method="post" action="/admin/logout" style="margin:0"><button class="btn secondary small" type="submit">Log out</button></form>
</div><div class="wrap" style="padding-top:0"><nav class="admin">${nav}</nav></div></header>
<main class="wrap" style="padding-top:28px;padding-bottom:48px">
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
</head><body><main class="wrap" style="max-width:560px;margin-top:8vh">
<div class="card">${body}</div></main></body></html>`;
}
