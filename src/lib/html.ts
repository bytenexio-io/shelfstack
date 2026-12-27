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

/* ===== Shelfstack design system (v0.10) =====
   Tokens: storefront keeps --ss-* theme vars (owner theme wins).
   Admin redefines the same vars under body.admin, so every existing
   component (.card/.btn/input/table/.badge) restyles for admin —
   including dark mode — without touching storefront pages. */
:root{
  --ss-radius:14px;--ss-radius-sm:10px;
  --ss-border:#e7e5e4;--ss-border-strong:#d6d3d1;
  --ss-muted-text:#57534e;--ss-success:#065f46;--ss-success-bg:#ecfdf5;
  --ss-warn:#92400e;--ss-warn-bg:#fffbeb;--ss-danger:#b91c1c;--ss-danger-bg:#fef2f2;
  --ss-shadow:0 1px 2px rgba(28,25,23,.05),0 8px 30px rgba(28,25,23,.04);
  --ss-shadow-lg:0 12px 40px rgba(28,25,23,.16);
}
html{scroll-behavior:smooth}
@media (prefers-reduced-motion:reduce){
  html{scroll-behavior:auto}
  *,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important}
}
h1{letter-spacing:-.02em;line-height:1.15}
h2{letter-spacing:-.01em}
.card{border-color:var(--ss-border);border-radius:var(--ss-radius);box-shadow:var(--ss-shadow)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;transition:background .15s ease,border-color .15s ease,transform .05s ease}
.btn:hover{filter:brightness(1.06)}
.btn:active{transform:translateY(1px)}
.btn.secondary:hover{filter:none;border-color:var(--ss-border-strong)}
.btn.ghost{background:transparent;color:inherit;border:1px solid transparent}
.btn.ghost:hover{background:rgba(127,127,127,.12);filter:none}
.btn.is-loading{opacity:.75;cursor:wait}
.btn.is-loading::after{content:"";width:14px;height:14px;border:2px solid currentColor;border-top-color:transparent;border-radius:50%;animation:ss-spin .7s linear infinite}
@keyframes ss-spin{to{transform:rotate(360deg)}}
input,select,textarea{transition:border-color .15s ease,box-shadow .15s ease}
input:hover,select:hover,textarea:hover{border-color:var(--ss-border-strong)}
input:focus,select:focus,textarea:focus{outline:none;border-color:var(--ss-accent,#92400e);box-shadow:0 0 0 3px color-mix(in srgb,var(--ss-accent,#92400e) 25%,transparent)}
input[aria-invalid="true"]{border-color:var(--ss-danger);box-shadow:0 0 0 3px color-mix(in srgb,var(--ss-danger) 18%,transparent)}
th{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--ss-muted-text);font-weight:700}
tbody tr{transition:background .1s ease}
tbody tr:hover{background:rgba(127,127,127,.06)}
.badge{white-space:nowrap}
.badge.info{background:#eff6ff;color:#1d4ed8}
.badge.live{background:var(--ss-success-bg);color:var(--ss-success)}
.badge.test{background:var(--ss-warn-bg);color:var(--ss-warn)}
.badge.off{background:#f5f5f4;color:#57534e}
.empty-state{text-align:center;padding:36px 20px;color:var(--ss-muted-text)}
.empty-state h3{margin:0 0 6px;color:var(--ss-text,#1c1917);font-size:17px}
.empty-state p{margin:0 auto 16px;max-width:440px;line-height:1.55}
.flash{padding:13px 16px;border-radius:var(--ss-radius-sm);margin:0 0 18px;font-size:15px;line-height:1.5;border:1px solid transparent}
.flash.success{background:var(--ss-success-bg);color:var(--ss-success);border-color:color-mix(in srgb,var(--ss-success) 30%,transparent)}
.flash.error{background:var(--ss-danger-bg);color:var(--ss-danger);border-color:color-mix(in srgb,var(--ss-danger) 30%,transparent)}
.flash.warn{background:var(--ss-warn-bg);color:var(--ss-warn);border-color:color-mix(in srgb,var(--ss-warn) 30%,transparent)}
.ss-toast{position:fixed;left:50%;bottom:24px;transform:translate(-50%,16px);z-index:90;background:#1c1917;color:#fafaf9;padding:13px 20px;border-radius:999px;font-size:15px;font-weight:600;box-shadow:var(--ss-shadow-lg);opacity:0;pointer-events:none;transition:opacity .25s ease,transform .25s ease;max-width:min(92vw,560px);text-align:center}
.ss-toast.show{opacity:1;transform:translate(-50%,0)}
.ss-toast.error{background:var(--ss-danger)}
.sticky-save-bar{position:sticky;bottom:0;z-index:35;display:flex;align-items:center;gap:14px;flex-wrap:wrap;background:color-mix(in srgb,var(--ss-surface,#fff) 92%,transparent);backdrop-filter:blur(8px);border:1px solid var(--ss-border);border-radius:var(--ss-radius);padding:14px 18px;margin-top:22px;box-shadow:var(--ss-shadow-lg);padding-bottom:calc(14px + env(safe-area-inset-bottom))}
.sticky-save-bar .muted{margin:0;flex:1;min-width:180px}
.progress{height:10px;border-radius:999px;background:rgba(127,127,127,.18);overflow:hidden}
.progress>span{display:block;height:100%;border-radius:999px;background:var(--ss-accent,#92400e);transition:width .4s ease}
.section{padding:44px 0}
.section-head{max-width:680px;margin:0 auto 28px;text-align:center}
.section-head h2{font-size:clamp(24px,4vw,34px);margin:0 0 10px}
.section-head p{color:var(--ss-muted-text);line-height:1.6;margin:0}

/* Password UX (setup / login / security) */
.pw-field{margin-top:2px}
.pw-wrap{position:relative}
.pw-wrap input{padding-right:104px}
.pw-toggle{position:absolute;right:6px;top:50%;transform:translateY(-50%);display:inline-flex;align-items:center;gap:6px;border:0;background:transparent;color:var(--ss-muted-text);font:inherit;font-size:13px;font-weight:700;padding:8px 10px;border-radius:8px;cursor:pointer}
.pw-toggle:hover{background:rgba(127,127,127,.12);color:inherit}
.pw-toggle svg{width:18px;height:18px;flex:none}
.caps-warning{display:flex;align-items:center;gap:8px;margin:8px 0 0;padding:9px 12px;border-radius:var(--ss-radius-sm);background:var(--ss-warn-bg);color:var(--ss-warn);font-size:14px;font-weight:600}
.caps-warning[hidden]{display:none}
.field-error{margin:8px 0 0;color:var(--ss-danger);font-size:14px;font-weight:600}
.field-error[hidden]{display:none}
.field-hint{margin:7px 0 0;color:var(--ss-muted-text);font-size:13px;line-height:1.5}
.pw-strength{display:flex;align-items:center;gap:12px;margin-top:10px}
.pw-meter{flex:1;height:8px;border-radius:999px;background:rgba(127,127,127,.2);overflow:hidden}
.pw-meter>span{display:block;height:100%;width:0;border-radius:999px;background:var(--ss-danger);transition:width .25s ease,background .25s ease}
.pw-meter>span[data-score="1"]{width:25%;background:#ea580c}
.pw-meter>span[data-score="2"]{width:50%;background:#d97706}
.pw-meter>span[data-score="3"]{width:75%;background:#65a30d}
.pw-meter>span[data-score="4"]{width:100%;background:#059669}
.pw-strength-label{font-size:13px;font-weight:700;color:var(--ss-muted-text);min-width:76px}
.pw-checklist{list-style:none;margin:10px 0 0;padding:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px 16px;font-size:13.5px;color:var(--ss-muted-text)}
.pw-checklist li{display:flex;gap:8px;align-items:center;min-width:0}
.pw-checklist li::before{content:"";width:16px;height:16px;flex:none;border-radius:50%;border:1.5px solid var(--ss-border-strong);background:transparent}
.pw-checklist li.done{color:var(--ss-success);font-weight:600}
.pw-checklist li.done::before{border-color:var(--ss-success);background:var(--ss-success) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M2.5 6.5 5 9 9.5 3' fill='none' stroke='white' stroke-width='2' stroke-linecap='round'/%3E%3C/svg%3E") center/10px no-repeat}

/* ===== Admin shell ===== */
body.admin{
  --ss-bg:#f6f5f2;--ss-surface:#fff;--ss-text:#1c1917;
  --ss-primary:#1c1917;--ss-on-primary:#fff;--ss-accent:#92400e;
  --ss-border:#e7e2da;--ss-border-strong:#c9c2b8;--ss-muted-text:#6b655d;
  --a-sidebar-bg:#1c1917;--a-sidebar-text:#d6d3d1;--a-sidebar-muted:#a8a29e;
  --a-sidebar-active:#292524;--a-sidebar-hover:rgba(255,255,255,.07);
  background:var(--ss-bg);color:var(--ss-text);
}
@media (prefers-color-scheme:dark){
  body.admin{
    --ss-bg:#131110;--ss-surface:#1e1b19;--ss-text:#f5f2ee;
    --ss-primary:#f5f2ee;--ss-on-primary:#1c1917;--ss-accent:#f0b26b;
    --ss-border:#332e2a;--ss-border-strong:#4a433d;--ss-muted-text:#b3aaa1;
    --ss-success:#6ee7b7;--ss-success-bg:#0c2b21;--ss-warn:#fcd34d;--ss-warn-bg:#33270a;
    --ss-danger:#fca5a5;--ss-danger-bg:#3a1414;
    --ss-shadow:0 1px 2px rgba(0,0,0,.4);--ss-shadow-lg:0 12px 40px rgba(0,0,0,.55);
    --a-sidebar-bg:#0d0b0a;--a-sidebar-active:#292524;
    color-scheme:dark;
  }
  body.admin .badge.off{background:#292524;color:#d6d3d1}
  body.admin .badge.info{background:#172a4a;color:#93c5fd}
  body.admin .btn.danger{background:#991b1b;color:#fff}
  body.admin code{background:#292524}
}
.admin-shell{display:grid;grid-template-columns:252px minmax(0,1fr);min-height:100vh;align-items:start}
.admin-sidebar{position:sticky;top:0;height:100vh;height:100dvh;overflow-y:auto;background:var(--a-sidebar-bg);color:var(--a-sidebar-text);padding:20px 14px 16px;display:flex;flex-direction:column;gap:4px;z-index:45}
.admin-brand{display:flex;align-items:center;gap:11px;padding:2px 10px 16px;color:#fff;text-decoration:none}
.admin-brand-mark{width:36px;height:36px;flex:none;border-radius:10px;background:var(--ss-accent);color:#fff;display:grid;place-items:center;font-weight:800;font-size:18px}
@media (prefers-color-scheme:dark){.admin-brand-mark{color:#1c1917}}
.admin-brand-name{font-weight:800;font-size:16px;line-height:1.2;color:#fff;overflow-wrap:anywhere}
.admin-brand-sub{font-size:12px;color:var(--a-sidebar-muted);margin-top:2px}
.admin-nav-group{margin-top:14px}
.admin-nav-group>h2{font-size:11px;text-transform:uppercase;letter-spacing:.09em;color:var(--a-sidebar-muted);margin:0 10px 6px;font-weight:700}
.admin-nav{display:flex;flex-direction:column;gap:2px}
.admin-nav a{display:flex;align-items:center;gap:11px;padding:9px 10px;border-radius:10px;color:var(--a-sidebar-text);text-decoration:none;font-size:14.5px;font-weight:550;line-height:1.25}
.admin-nav a svg{width:19px;height:19px;flex:none;opacity:.85}
.admin-nav a:hover{background:var(--a-sidebar-hover);color:#fff}
.admin-nav a.active{background:var(--a-sidebar-active);color:#fff;font-weight:700;box-shadow:inset 3px 0 0 var(--ss-accent)}
.admin-nav a.active svg{opacity:1;color:var(--ss-accent)}
.admin-sidebar-foot{margin-top:auto;padding-top:18px;border-top:1px solid rgba(255,255,255,.12);display:flex;flex-direction:column;gap:4px}
.admin-sidebar-foot a,.admin-sidebar-foot button{display:flex;align-items:center;gap:11px;width:100%;padding:9px 10px;border-radius:10px;color:var(--a-sidebar-text);text-decoration:none;font:inherit;font-size:14.5px;font-weight:550;background:none;border:0;cursor:pointer;text-align:left}
.admin-sidebar-foot a:hover,.admin-sidebar-foot button:hover{background:var(--a-sidebar-hover);color:#fff}
.admin-sidebar-foot svg{width:19px;height:19px;flex:none;opacity:.85}
.admin-sidebar-foot form{margin:0}
.admin-version{padding:8px 10px 0;font-size:12px;color:var(--a-sidebar-muted)}
.admin-main-col{min-width:0;display:flex;flex-direction:column;min-height:100vh}
.admin-topbar{position:sticky;top:0;z-index:40;display:flex;align-items:center;gap:14px;padding:12px 28px;background:color-mix(in srgb,var(--ss-bg) 88%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--ss-border)}
.admin-menu-btn{display:none;align-items:center;gap:8px;border:1px solid var(--ss-border-strong);background:var(--ss-surface);color:inherit;border-radius:10px;padding:9px 13px;font:inherit;font-size:14px;font-weight:700;cursor:pointer}
.admin-menu-btn svg{width:18px;height:18px}
.admin-breadcrumb{display:flex;align-items:center;gap:8px;font-size:14px;color:var(--ss-muted-text);min-width:0;flex:1}
.admin-breadcrumb a{color:inherit;text-decoration:none;font-weight:600}
.admin-breadcrumb a:hover{text-decoration:underline}
.admin-breadcrumb .sep{opacity:.55}
.admin-breadcrumb .current{color:var(--ss-text);font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.admin-topbar-actions{display:flex;align-items:center;gap:10px;flex:none}
body.admin main.admin-main{width:100%;max-width:1180px;margin:0 auto;padding:30px 28px 64px}
.admin-page-head{display:flex;align-items:flex-start;justify-content:space-between;gap:18px;flex-wrap:wrap;margin-bottom:24px}
.admin-page-head h1{margin:0;font-size:clamp(26px,3.4vw,34px)}
.admin-page-purpose{margin:7px 0 0;color:var(--ss-muted-text);font-size:15.5px;line-height:1.55;max-width:680px}
.admin-page-action{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
body.admin .card{padding:24px}
body.admin .card h2{margin-top:0}
body.admin code{background:rgba(127,127,127,.14);padding:1px 6px;border-radius:6px;font-size:.92em;overflow-wrap:anywhere}
body.admin .muted{color:var(--ss-muted-text);opacity:1;line-height:1.55}
.kpi-card{padding:20px 22px}
.kpi-label{font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--ss-muted-text)}
.kpi-value{font-size:30px;font-weight:800;letter-spacing:-.02em;margin:6px 0 4px;line-height:1.1}
.kpi-sub{font-size:13.5px;color:var(--ss-muted-text);line-height:1.45}
.onboarding-list{list-style:none;margin:16px 0 0;padding:0;display:flex;flex-direction:column}
.onboarding-list li{display:flex;gap:13px;align-items:flex-start;padding:13px 2px;border-top:1px solid var(--ss-border)}
.onboarding-list li:first-child{border-top:0}
.onboarding-check{width:24px;height:24px;flex:none;border-radius:50%;border:2px solid var(--ss-border-strong);display:grid;place-items:center;margin-top:1px;color:#fff}
.onboarding-check svg{width:13px;height:13px}
li.done .onboarding-check{background:#059669;border-color:#059669}
.onboarding-body{flex:1;min-width:0}
.onboarding-body strong{display:block;font-size:15px}
li.done .onboarding-body strong{color:var(--ss-muted-text)}
.onboarding-body span{font-size:13.5px;color:var(--ss-muted-text);line-height:1.5}
.quick-actions{display:flex;gap:10px;flex-wrap:wrap}
.health-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:11px;font-size:14.5px}
.health-list li{display:flex;align-items:center;justify-content:space-between;gap:14px}
.funnel-bars{display:flex;flex-direction:column;gap:12px;margin-top:6px}
.funnel-row{display:grid;grid-template-columns:130px 1fr 74px;align-items:center;gap:12px;font-size:14px}
.funnel-row .bar{height:22px;border-radius:7px;background:rgba(127,127,127,.15);overflow:hidden}
.funnel-row .bar>span{display:block;height:100%;background:var(--ss-accent);border-radius:7px;min-width:0}
.funnel-row .n{font-weight:800;text-align:right}
.settings-tabs{position:sticky;top:61px;z-index:30;display:flex;gap:6px;flex-wrap:wrap;padding:10px;margin:0 0 20px;background:color-mix(in srgb,var(--ss-surface) 94%,transparent);backdrop-filter:blur(8px);border:1px solid var(--ss-border);border-radius:var(--ss-radius);box-shadow:var(--ss-shadow)}
.settings-tabs a{padding:8px 14px;border-radius:999px;text-decoration:none;color:inherit;font-weight:650;font-size:14px}
.settings-tabs a:hover{background:rgba(127,127,127,.12)}
.settings-section{scroll-margin-top:140px}
.settings-section-head{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
.settings-section-head h2{margin:0}
@media (max-width:920px){
  .admin-shell{grid-template-columns:minmax(0,1fr)}
  .admin-sidebar{position:fixed;inset:0 auto 0 0;width:min(300px,86vw);transform:translateX(-105%);transition:transform .25s ease;box-shadow:var(--ss-shadow-lg)}
  .admin-sidebar.open{transform:translateX(0)}
  .admin-menu-btn{display:inline-flex}
  .admin-topbar{padding:10px 16px}
  body.admin main.admin-main{padding:22px 16px 52px}
  .settings-tabs{top:57px}
  body.admin .card{overflow-x:auto;-webkit-overflow-scrolling:touch}
}
@media (min-width:921px){.admin-sidebar{transform:none!important}}

/* ===== Storefront layout classes (PDP / home / checkout) ===== */
.store-header-actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.currency-switcher{display:inline-flex;align-items:center;gap:7px;font-size:14px;font-weight:600}
.currency-switcher select{width:auto;padding:8px 10px;border-radius:999px;font-size:14px;font-weight:600}
.home-hero{text-align:center;padding:56px 0 40px;max-width:760px;margin:0 auto}
.home-hero h1{font-size:clamp(32px,5.4vw,52px);margin:0 0 16px}
.home-hero p{font-size:clamp(16px,2.2vw,19px);line-height:1.65;color:var(--ss-muted-text);margin:0 auto 26px;max-width:620px}
.product-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:20px}
.product-card{display:flex;flex-direction:column;background:var(--ss-surface,#fff);border:1px solid var(--ss-border);border-radius:var(--ss-radius);overflow:hidden;box-shadow:var(--ss-shadow);text-decoration:none;color:inherit;transition:transform .15s ease,box-shadow .15s ease}
.product-card:hover{transform:translateY(-3px);box-shadow:var(--ss-shadow-lg)}
.product-card img{width:100%;aspect-ratio:4/3;object-fit:cover;display:block}
.product-card-body{padding:18px;display:flex;flex-direction:column;gap:8px;flex:1}
.product-card h3{margin:0;font-size:18px;line-height:1.3}
.product-card .muted{flex:1}
.product-card .price{font-size:22px}
.pdp-grid{display:grid;grid-template-columns:1.05fr .95fr;gap:clamp(24px,4vw,48px);align-items:start;padding:36px 0 56px}
.pdp-media img{width:100%;height:auto;border-radius:var(--ss-radius);display:block}
.buy-box{position:sticky;top:24px;background:var(--ss-surface,#fff);border:1px solid var(--ss-border);border-radius:var(--ss-radius);padding:26px;box-shadow:var(--ss-shadow)}
.buy-box h1{font-size:clamp(26px,3.6vw,36px);margin:0 0 12px}
.buy-box .btn{width:100%}
.benefit-list{list-style:none;margin:18px 0;padding:0;display:flex;flex-direction:column;gap:10px;line-height:1.55}
.benefit-list li{display:flex;gap:11px;align-items:flex-start}
.benefit-list li::before{content:"";width:20px;height:20px;flex:none;margin-top:2px;border-radius:50%;background:var(--ss-success-bg) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M2.5 6.5 5 9 9.5 3' fill='none' stroke='%23065f46' stroke-width='2' stroke-linecap='round'/%3E%3C/svg%3E") center/11px no-repeat}
.guarantee-box{display:flex;gap:14px;align-items:flex-start;background:var(--ss-warn-bg);border:1px dashed color-mix(in srgb,var(--ss-warn) 55%,transparent);border-radius:var(--ss-radius);padding:18px;line-height:1.6}
.guarantee-box h3{margin:0 0 5px;font-size:16px}
.guarantee-box p{margin:0}
.faq-item{border:1px solid var(--ss-border);border-radius:var(--ss-radius-sm);background:var(--ss-surface,#fff);margin-bottom:10px;overflow:hidden}
.faq-item summary{cursor:pointer;padding:16px 18px;font-weight:700;list-style:none;display:flex;justify-content:space-between;gap:14px;align-items:center}
.faq-item summary::-webkit-details-marker{display:none}
.faq-item summary::after{content:"+";font-size:20px;font-weight:600;color:var(--ss-muted-text);flex:none}
.faq-item[open] summary::after{content:"–"}
.faq-item .faq-answer{padding:0 18px 16px;line-height:1.65;color:var(--ss-muted-text)}
.checkout-grid{display:grid;grid-template-columns:1.1fr .9fr;gap:clamp(20px,3.5vw,36px);align-items:start;padding:32px 0 56px}
.summary-card{position:sticky;top:24px;background:var(--ss-surface,#fff);border:1px solid var(--ss-border);border-radius:var(--ss-radius);padding:24px;box-shadow:var(--ss-shadow)}
.summary-card h2,.summary-card h3{margin-top:0}
.summary-row{display:flex;justify-content:space-between;gap:16px;padding:9px 0;border-bottom:1px solid var(--ss-border);font-size:15px}
.summary-row.total{border-bottom:0;font-weight:800;font-size:17px;padding-top:14px}
.steps{display:flex;gap:0;list-style:none;margin:0 0 26px;padding:0;flex-wrap:wrap}
.steps li{display:flex;align-items:center;gap:9px;font-size:14px;font-weight:650;color:var(--ss-muted-text)}
.steps li+li::before{content:"";width:26px;height:2px;background:var(--ss-border-strong);margin:0 12px;border-radius:2px}
.steps .step-n{width:26px;height:26px;border-radius:50%;border:2px solid var(--ss-border-strong);display:grid;place-items:center;font-size:13px;font-weight:800;background:var(--ss-surface,#fff)}
.steps li.active{color:inherit}
.steps li.active .step-n{border-color:var(--ss-accent,#92400e);background:var(--ss-accent,#92400e);color:#fff}
.steps li.done .step-n{border-color:#059669;background:#059669;color:#fff}
@media (max-width:860px){
  .pdp-grid,.checkout-grid{grid-template-columns:1fr}
  .buy-box,.summary-card{position:static}
  .home-hero{padding:36px 0 26px}
  .section{padding:30px 0}
}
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

// ---------- password UX ----------

const EYE_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/></svg>`;

/**
 * Password input with show/hide toggle, Caps Lock warning and —
 * for new passwords — a strength meter + requirements checklist.
 * Pass `confirmFor` (the primary field's id) on the confirm field to
 * get inline mismatch errors and submit blocking. Behaviour is wired
 * by PASSWORD_UX_SCRIPT, which adminPage/simplePage include
 * automatically whenever the body contains a password field.
 * No inline handlers (CSP-safe).
 */
export function passwordField(opts: {
  id: string;
  label: string;
  name?: string;
  autocomplete?: "current-password" | "new-password";
  required?: boolean;
  minLength?: number;
  hint?: string;
  placeholder?: string;
  /** Show strength meter + checklist (new passwords). */
  strength?: boolean;
  /** Id of the primary password field this one must match. */
  confirmFor?: string;
}): string {
  const min = opts.minLength ?? 10;
  const describedBy = [
    `${opts.id}-caps`,
    opts.confirmFor ? `${opts.id}-error` : "",
    opts.hint ? `${opts.id}-hint` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const strength = opts.strength
    ? `<div class="pw-strength"><div class="pw-meter" aria-hidden="true"><span data-strength-bar data-score="0"></span></div><span class="pw-strength-label" data-strength-label aria-live="polite"></span></div>
       <ul class="pw-checklist" data-password-checklist>
         <li data-rule="length">At least ${min} characters</li>
         <li data-rule="upper">An uppercase letter</li>
         <li data-rule="lower">A lowercase letter</li>
         <li data-rule="number">A number</li>
         <li data-rule="symbol">A symbol (recommended)</li>
       </ul>`
    : "";
  return `<div class="pw-field" data-password-field>
    <label for="${esc(opts.id)}">${esc(opts.label)}</label>
    <div class="pw-wrap">
      <input id="${esc(opts.id)}"${opts.name ? ` name="${esc(opts.name)}"` : ""} type="password"
        data-password-input${opts.confirmFor ? ` data-confirm-for="${esc(opts.confirmFor)}"` : ""}${opts.strength ? ` data-strength-min="${min}"` : ""}
        autocomplete="${opts.autocomplete ?? "current-password"}"
        ${opts.required ? "required" : ""}${opts.minLength ? ` minlength="${opts.minLength}"` : ""}
        ${opts.placeholder ? `placeholder="${esc(opts.placeholder)}"` : ""}
        aria-describedby="${describedBy}">
      <button type="button" class="pw-toggle" data-password-toggle aria-controls="${esc(opts.id)}" aria-pressed="false" aria-label="Show password">${EYE_SVG}<span>Show</span></button>
    </div>
    <p class="caps-warning" id="${esc(opts.id)}-caps" data-caps-warning hidden role="status">Caps Lock is on — passwords are case-sensitive.</p>
    ${opts.confirmFor ? `<p class="field-error" id="${esc(opts.id)}-error" data-confirm-error hidden role="alert">Passwords do not match yet.</p>` : ""}
    ${strength}
    ${opts.hint ? `<p class="field-hint" id="${esc(opts.id)}-hint">${esc(opts.hint)}</p>` : ""}
  </div>`;
}

export const PASSWORD_UX_SCRIPT = `<script>
(function(){
  if (window.__ssPasswordUx) return; window.__ssPasswordUx = true;
  function capsWarningFor(input){
    var field = input.closest('[data-password-field]');
    return field ? field.querySelector('[data-caps-warning]') : null;
  }
  document.querySelectorAll('[data-password-toggle]').forEach(function(btn){
    btn.addEventListener('click', function(){
      var input = document.getElementById(btn.getAttribute('aria-controls') || '');
      if (!input) return;
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.setAttribute('aria-pressed', show ? 'true' : 'false');
      btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      var label = btn.querySelector('span');
      if (label) label.textContent = show ? 'Hide' : 'Show';
      input.focus();
    });
  });
  document.querySelectorAll('[data-password-input]').forEach(function(input){
    function caps(e){
      var warn = capsWarningFor(input);
      if (!warn || !e.getModifierState) return;
      warn.hidden = !e.getModifierState('CapsLock');
    }
    input.addEventListener('keydown', caps);
    input.addEventListener('keyup', caps);
    input.addEventListener('blur', function(){
      var warn = capsWarningFor(input);
      if (warn) warn.hidden = true;
    });
  });
  // Strength meter + checklist.
  document.querySelectorAll('[data-strength-min]').forEach(function(input){
    var field = input.closest('[data-password-field]');
    if (!field) return;
    var bar = field.querySelector('[data-strength-bar]');
    var label = field.querySelector('[data-strength-label]');
    var items = field.querySelectorAll('[data-password-checklist] [data-rule]');
    var min = parseInt(input.getAttribute('data-strength-min') || '10', 10);
    function update(){
      var v = input.value;
      var rules = {
        length: v.length >= min,
        upper: /[A-Z]/.test(v),
        lower: /[a-z]/.test(v),
        number: /[0-9]/.test(v),
        symbol: /[^A-Za-z0-9]/.test(v)
      };
      items.forEach(function(li){ li.classList.toggle('done', !!rules[li.getAttribute('data-rule')]); });
      var score = 0;
      if (v.length >= min) score++;
      if (v.length >= min + 4) score++;
      if (rules.upper && rules.lower) score++;
      if (rules.number && rules.symbol) score++;
      if (!v) score = 0;
      if (bar) bar.setAttribute('data-score', String(score));
      if (label) label.textContent = !v ? '' : ['Too weak','Weak','Fair','Good','Strong'][score];
    }
    input.addEventListener('input', update);
    update();
  });
  // Confirm pairing: inline error + submit block.
  function checkConfirm(confirm, showError){
    var primary = document.getElementById(confirm.getAttribute('data-confirm-for') || '');
    if (!primary) return true;
    var field = confirm.closest('[data-password-field]');
    var err = field ? field.querySelector('[data-confirm-error]') : null;
    var mismatch = confirm.value !== primary.value;
    var visible = mismatch && (showError || confirm.value.length > 0);
    if (err) err.hidden = !visible;
    confirm.setAttribute('aria-invalid', visible ? 'true' : 'false');
    confirm.setCustomValidity(mismatch && confirm.value ? 'Passwords do not match.' : '');
    return !mismatch;
  }
  document.querySelectorAll('[data-confirm-for]').forEach(function(confirm){
    var primary = document.getElementById(confirm.getAttribute('data-confirm-for') || '');
    confirm.addEventListener('input', function(){ checkConfirm(confirm, false); });
    if (primary) primary.addEventListener('input', function(){ checkConfirm(confirm, false); });
    var form = confirm.closest('form');
    if (form) form.addEventListener('submit', function(e){
      if (!checkConfirm(confirm, true)) {
        e.preventDefault();
        confirm.focus();
      }
    });
  });
})();
</script>`;

// Admin shell behaviour: mobile nav, confirm dialogs, toast from
// ?saved=1 / ?msg=…, unsaved-changes warning, submit loading state.
// Registered after PASSWORD_UX_SCRIPT so a password mismatch (which
// calls preventDefault first) never triggers the loading state.
const ADMIN_UX_SCRIPT = `<script>
(function(){
  var menuBtn = document.querySelector('[data-admin-menu-btn]');
  var sidebar = document.querySelector('[data-admin-sidebar]');
  if (menuBtn && sidebar) {
    menuBtn.addEventListener('click', function(){
      var open = sidebar.classList.toggle('open');
      menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    sidebar.addEventListener('click', function(e){
      if (e.target.closest('a')) {
        sidebar.classList.remove('open');
        menuBtn.setAttribute('aria-expanded', 'false');
      }
    });
    document.addEventListener('keydown', function(e){
      if (e.key === 'Escape' && sidebar.classList.contains('open')) {
        sidebar.classList.remove('open');
        menuBtn.setAttribute('aria-expanded', 'false');
        menuBtn.focus();
      }
    });
  }
  // Toast / flash: ?saved=1, ?msg=Text, ?error=Text (textContent only,
  // never HTML), then strip the params so a refresh stays quiet.
  try {
    var q = new URLSearchParams(location.search);
    var msg = q.get('msg') || (q.get('saved') ? 'Saved.' : '');
    var err = q.get('error') || '';
    if (msg || err) {
      var toast = document.createElement('div');
      toast.className = 'ss-toast' + (err ? ' error' : '');
      toast.setAttribute('role', err ? 'alert' : 'status');
      toast.textContent = err || msg;
      document.body.appendChild(toast);
      requestAnimationFrame(function(){ toast.classList.add('show'); });
      setTimeout(function(){ toast.classList.remove('show'); }, 4200);
      q.delete('saved'); q.delete('msg'); q.delete('error');
      var rest = q.toString();
      history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '') + location.hash);
    }
  } catch (e) { /* toast is best-effort */ }
  document.querySelectorAll('[data-share-link]').forEach(function(input){
    input.addEventListener('click', function(){ input.select(); });
  });
  // Unsaved-changes warning for opted-in forms.
  var dirtyForms = new Set();
  document.querySelectorAll('form[data-unsaved-warn]').forEach(function(f){
    f.addEventListener('input', function(){ dirtyForms.add(f); });
    f.addEventListener('change', function(){ dirtyForms.add(f); });
  });
  window.addEventListener('beforeunload', function(e){
    if (dirtyForms.size) { e.preventDefault(); e.returnValue = ''; }
  });
  // Confirm dialogs (data-confirm, CSP-safe) + submit loading state.
  document.querySelectorAll('form').forEach(function(f){
    f.addEventListener('submit', function(e){
      if (e.defaultPrevented) return; // e.g. password mismatch above
      var confirmText = f.getAttribute('data-confirm');
      if (confirmText && !confirm(confirmText)) { e.preventDefault(); return; }
      dirtyForms.delete(f);
      if ((f.method || 'get').toLowerCase() !== 'post' || f.hasAttribute('data-no-loading')) return;
      f.setAttribute('aria-busy', 'true');
      f.querySelectorAll('button[type="submit"], button:not([type])').forEach(function(btn){
        if (btn.disabled) return;
        btn.disabled = true;
        btn.classList.add('is-loading');
      });
    });
  });
})();
</script>`;

// ---------- admin shell ----------

const ADMIN_ICONS: Record<string, string> = {
  dashboard: `<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>`,
  products: `<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>`,
  orders: `<path d="M6 3h12v18l-2-1.6L14 21l-2-1.6L10 21l-2-1.6L6 21z"/><path d="M9 8h6M9 12h6"/>`,
  customers: `<circle cx="9" cy="8" r="3.5"/><path d="M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16.2 4.9a3.5 3.5 0 0 1 0 6.4M20.8 20c-.2-2.7-1.9-4.6-4.3-5.2"/>`,
  coupons: `<path d="M20.6 13.4 11 3H4v7l9.6 10.4a2 2 0 0 0 2.8 0l4.2-4.2a2 2 0 0 0 0-2.8z"/><circle cx="8" cy="7.5" r="1.4"/>`,
  analytics: `<path d="M4 20h17"/><path d="M7 20v-6M12 20V5M17 20v-9"/>`,
  leads: `<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 7l8.5 6 8.5-6"/>`,
  testimonials: `<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z"/>`,
  countdowns: `<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>`,
  pricing: `<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.2 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.2-3.6-8.5s1.2-6.2 3.6-8.5z"/>`,
  pages: `<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h5M10 17h5"/>`,
  policies: `<path d="M12 3l7 2.8V12c0 4.4-3 7.4-7 9-4-1.6-7-4.6-7-9V5.8z"/><path d="M9 11.8l2.2 2.2L15.5 9.5"/>`,
  theme: `<path d="M12 3s6 6.6 6 11a6 6 0 1 1-12 0c0-4.4 6-11 6-11z"/>`,
  integrations: `<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/><path d="M10.5 7h6a3 3 0 0 1 3 3v3.5M13.5 17h-6a3 3 0 0 1-3-3v-3.5"/>`,
  licenses: `<circle cx="8" cy="15.5" r="4.5"/><path d="M11.3 12.2 20 3.5M16.5 7l3 3M13.8 9.7l2.2 2.2"/>`,
  "api-keys": `<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9.5l3 2.5-3 2.5M13 15h4"/>`,
  webhooks: `<circle cx="6" cy="12" r="2.6"/><circle cx="18" cy="5" r="2.6"/><circle cx="18" cy="19" r="2.6"/><path d="M8.3 10.7l7.4-4.4M8.3 13.3l7.4 4.4"/>`,
  settings: `<path d="M4 7h9M17.5 7H20M4 12h3.5M12 12h8M4 17h11M19.5 17H20"/><circle cx="15" cy="7" r="2.2"/><circle cx="9.5" cy="12" r="2.2"/><circle cx="17" cy="17" r="2.2"/>`,
  security: `<rect x="5" y="11" width="14" height="9.5" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/><circle cx="12" cy="15.8" r="1.4"/>`,
  data: `<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>`,
  ops: `<path d="M3 12h4l2.5-7 4 14L16 12h5"/>`,
  demo: `<path d="M9.5 3h5M10.5 3v5.5L5.2 18a2 2 0 0 0 1.8 3h10a2 2 0 0 0 1.8-3l-5.3-9.5V3"/><path d="M7.6 15h8.8"/>`,
};

function adminIcon(key: string): string {
  const inner = ADMIN_ICONS[key] ?? ADMIN_ICONS.dashboard;
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}

const ADMIN_NAV: Array<{ group: string; links: Array<[string, string, string]> }> = [
  {
    group: "Sell",
    links: [
      ["dashboard", "/admin", "Dashboard"],
      ["products", "/admin/products", "Products"],
      ["orders", "/admin/orders", "Orders"],
      ["customers", "/admin/customers", "Customers"],
      ["coupons", "/admin/coupons", "Coupons"],
    ],
  },
  {
    group: "Grow",
    links: [
      ["analytics", "/admin/analytics", "Analytics"],
      ["leads", "/admin/leads", "Leads"],
      ["testimonials", "/admin/testimonials", "Testimonials"],
      ["countdowns", "/admin/countdowns", "Countdowns"],
      ["pricing", "/admin/pricing", "Geo pricing"],
    ],
  },
  {
    group: "Content",
    links: [
      ["pages", "/admin/pages", "Pages"],
      ["policies", "/admin/policies", "Policies"],
      ["theme", "/admin/theme", "Theme"],
    ],
  },
  {
    group: "Configure",
    links: [
      ["integrations", "/admin/integrations", "Integrations"],
      ["licenses", "/admin/licenses", "Licenses"],
      ["api-keys", "/admin/api-keys", "API keys"],
      ["webhooks", "/admin/webhooks", "Webhooks"],
      ["settings", "/admin/settings", "Settings"],
    ],
  },
  {
    group: "System",
    links: [
      ["security", "/admin/security", "Security"],
      ["data", "/admin/data", "Backup"],
      ["ops", "/admin/ops", "Ops"],
      ["demo", "/admin/demo", "Demo store"],
    ],
  },
];

// One-line "what is this page for" under every admin title.
const ADMIN_PURPOSE: Record<string, string> = {
  dashboard: "Your store at a glance: setup progress, sales, funnel and what needs attention next.",
  products: "Create and edit the digital products you sell, their prices, files and offers.",
  orders: "Every order, its payment status, delivery and refunds.",
  customers: "Buyers who have ordered or joined your list, with export and privacy tools.",
  coupons: "Discount codes buyers can apply at checkout.",
  analytics: "Traffic, funnel conversion and revenue over time.",
  leads: "Free-download leads and the follow-up email sequences that convert them.",
  testimonials: "Customer quotes shown on product pages to build trust.",
  countdowns: "Deadline timers for launches and offers.",
  pricing: "Location-based prices and currency conversion for buyers in different countries.",
  pages: "Extra storefront pages like About or FAQ.",
  policies: "Privacy, terms, refunds, delivery and cookie policies shown in your store footer.",
  theme: "Storefront colours, fonts, logo and layout.",
  integrations: "Analytics pixels, search verification and custom code snippets.",
  licenses: "License keys issued with orders, seats and revocation.",
  "api-keys": "Keys for the Shelfstack API, for your own scripts and tools.",
  webhooks: "Outbound event notifications sent to your other tools.",
  settings: "Store details, email, payment gateways, tax and advanced options. One save button at the bottom.",
  security: "Your admin password, two-factor authentication, active sessions and the audit log.",
  data: "Export a full backup, download CSVs, or import products and coupons.",
  ops: "Webhook deliveries, payment reconciliation and the error log.",
  demo: "Sample products and orders to explore safely — no real money moves.",
};

export function adminPage(opts: {
  title: string;
  active: string;
  body: string;
  /** Store name shown in the sidebar; defaults to "Shelfstack". */
  storeName?: string;
  /** App version shown in the sidebar footer, when the caller has it. */
  version?: string;
  /** Overrides the default one-line page purpose for `active`. */
  subtitle?: string;
  /** Primary action HTML (e.g. a button) shown beside the title. */
  actionHtml?: string;
}): string {
  const storeName = opts.storeName?.trim() || "Shelfstack";
  const purpose = opts.subtitle ?? ADMIN_PURPOSE[opts.active] ?? "";
  const nav = ADMIN_NAV.map(
    (section) => `<div class="admin-nav-group"><h2>${esc(section.group)}</h2>
      <nav class="admin-nav" aria-label="${esc(section.group)}">${section.links
        .map(
          ([key, href, label]) =>
            `<a href="${href}" class="${opts.active === key ? "active" : ""}"${opts.active === key ? ' aria-current="page"' : ""}>${adminIcon(key)}<span>${esc(label)}</span></a>`,
        )
        .join("")}</nav></div>`,
  ).join("");
  const viewStoreIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4L11 13M19 13.5V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5.5"/></svg>`;
  const logoutIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3"/></svg>`;
  const menuIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>`;
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(opts.title)} · Shelfstack Admin</title>
<style>${BASE_CSS}${RICH_TEXT_EDITOR_CSS}</style>
</head><body class="admin">
<a class="skip-link" href="#main">Skip to content</a>
<div class="admin-shell">
<aside class="admin-sidebar" data-admin-sidebar id="admin-sidebar">
  <a class="admin-brand" href="/admin"><span class="admin-brand-mark" aria-hidden="true">${esc(storeName.charAt(0).toUpperCase() || "S")}</span><span><span class="admin-brand-name">${esc(storeName)}</span><span class="admin-brand-sub" style="display:block">Shelfstack Admin</span></span></a>
  ${nav}
  <div class="admin-sidebar-foot">
    <a href="/" target="_blank" rel="noopener">${viewStoreIcon}<span>View store</span></a>
    <form method="post" action="/admin/logout"><button type="submit">${logoutIcon}<span>Log out</span></button></form>
    ${opts.version ? `<div class="admin-version">Shelfstack v${esc(opts.version)}</div>` : ""}
  </div>
</aside>
<div class="admin-main-col">
<header class="admin-topbar">
  <button type="button" class="admin-menu-btn" data-admin-menu-btn aria-expanded="false" aria-controls="admin-sidebar">${menuIcon}<span>Menu</span></button>
  <nav class="admin-breadcrumb" aria-label="Breadcrumb"><a href="/admin">Admin</a><span class="sep" aria-hidden="true">/</span><span class="current" aria-current="page">${esc(opts.title)}</span></nav>
  <div class="admin-topbar-actions"><a class="btn secondary small" href="/" target="_blank" rel="noopener">View store</a></div>
</header>
<main class="admin-main" id="main" tabindex="-1">
<div class="admin-page-head"><div><h1>${esc(opts.title)}</h1>${purpose ? `<p class="admin-page-purpose">${esc(purpose)}</p>` : ""}</div>${opts.actionHtml ? `<div class="admin-page-action">${opts.actionHtml}</div>` : ""}</div>
${opts.body}
</main>
</div>
</div>
${opts.body.includes("data-password-field") ? PASSWORD_UX_SCRIPT : ""}
${ADMIN_UX_SCRIPT}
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
<main class="wrap" id="main" tabindex="-1" style="max-width:560px;margin-top:8vh;margin-bottom:8vh">
<div class="card">${body}</div></main>
${body.includes("data-password-field") ? PASSWORD_UX_SCRIPT : ""}
</body></html>`;
}
