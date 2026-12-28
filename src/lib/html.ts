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
/* ===== v0.11 design language: "independent shop counter" =====
   Warm paper / ink / deep ochre; shelf amber highlights only.
   Owner theme vars (--ss-*) still win on the storefront. */
:root{
  --paper:#FAF7F0;--ink:#1C1917;--ochre:#92400E;--amber:#F59E0B;--sage:#3F6212;
  --sp-1:4px;--sp-2:8px;--sp-3:12px;--sp-4:16px;--sp-5:20px;--sp-6:24px;--sp-8:32px;--sp-10:40px;--sp-12:48px;
  --r-sm:6px;--r-md:8px;--r-lg:12px;--r-xl:16px;
  --shadow-xs:0 1px 2px rgba(28,25,23,.06);--shadow-sm:0 1px 3px rgba(28,25,23,.07),0 4px 14px rgba(28,25,23,.05);
  --shadow-md:0 4px 10px rgba(28,25,23,.08),0 12px 32px rgba(28,25,23,.10);--shadow-lg:0 16px 48px rgba(28,25,23,.18);
  --ease:cubic-bezier(.22,1,.36,1);--t-fast:120ms;--t-med:180ms;--t-slow:240ms;
  --font-display:Georgia,"Times New Roman",serif;
  --ss-bg:var(--paper);--ss-surface:#FFFDF8;--ss-text:var(--ink);--ss-accent:var(--ochre);
  --ss-border:#E7DFD2;--ss-border-strong:#CFC4B0;--ss-muted-text:#5C554B;
  --ss-success:#3F6212;--ss-success-bg:#EFF4E2;--ss-warn:#92400E;--ss-warn-bg:#FBF0DC;
  --ss-danger:#B91C1C;--ss-danger-bg:#FBEAEA;--ss-radius:var(--r-lg);--ss-radius-sm:var(--r-md);
  --ss-shadow:var(--shadow-sm);--ss-shadow-lg:var(--shadow-lg);
}
body{line-height:1.55;-webkit-font-smoothing:antialiased}
.display,.home-hero h1,.buy-box h1,.tpl-bold-hero h1,.creator-name{font-family:var(--font-display);font-weight:600;letter-spacing:-.01em}
a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,[tabindex]:focus-visible,summary:focus-visible{
  outline:none;box-shadow:0 0 0 2px var(--ss-bg,#FAF7F0),0 0 0 4.5px var(--ss-accent,#92400E);border-radius:var(--r-sm)}
.ss-richtext a,.policy-body a,footer.site a{text-underline-offset:3px;text-decoration:underline}
.btn{border-radius:var(--r-md);font-weight:600;min-height:44px;padding:11px 20px;transition:background var(--t-fast) var(--ease),border-color var(--t-fast) var(--ease),transform var(--t-fast) var(--ease),box-shadow var(--t-fast) var(--ease)}
.btn.small{min-height:36px;padding:7px 14px;font-size:14px}
.btn:active{transform:scale(.985)}
.btn.secondary{border-color:#A89C88}
@media (hover:hover){.btn:hover{filter:brightness(1.07)}.btn.secondary:hover{filter:none;border-color:var(--ss-accent)}}
input,select,textarea{border:1px solid #78716C;border-radius:var(--r-md);font-size:16px;padding:11px 12px;background:var(--ss-surface)}
input[type="checkbox"],input[type="radio"]{width:19px;height:19px;flex:none;accent-color:var(--ochre);margin:0;cursor:pointer}
input[type="file"]{padding:9px 12px}
label{font-size:14px;font-weight:600}
.card{border-radius:var(--r-lg);box-shadow:var(--shadow-xs)}
.badge{display:inline-flex;align-items:center;gap:6px;border-radius:999px;font-size:12.5px;font-weight:600;padding:3px 10px;background:var(--ss-success-bg);color:var(--ss-success)}
.badge .dot{width:7px;height:7px;border-radius:50%;background:currentColor;flex:none}
.badge.warn{background:var(--ss-warn-bg);color:var(--ss-warn)}.badge.bad{background:var(--ss-danger-bg);color:var(--ss-danger)}
.badge.grey,.badge.off{background:#EFEAE0;color:#57534E}.badge.info{background:#E8EEF7;color:#1E40AF}
.badge.live{background:var(--ss-success-bg);color:var(--ss-success)}.badge.test{background:var(--ss-warn-bg);color:var(--ss-warn)}
.sale{background:var(--amber);color:var(--ink);border-radius:999px}
.checkline{background:var(--ss-warn-bg);border:1px dashed color-mix(in srgb,var(--ss-warn) 55%,transparent);border-radius:var(--r-lg)}
.checkline.plain{background:var(--ss-surface);border:1px solid var(--ss-border-strong)}
.empty-state{padding:40px 24px}
.empty-disc{width:56px;height:56px;margin:0 auto 14px;border-radius:50%;background:var(--ss-warn-bg);color:var(--ochre);display:grid;place-items:center}
.empty-disc svg{width:26px;height:26px}
.empty-state h3{font-size:17px;margin:0 0 6px}
.empty-state .empty-why{color:var(--ss-muted-text);max-width:420px;margin:0 auto 18px;line-height:1.6}
.empty-actions{display:flex;gap:10px;justify-content:center;flex-wrap:wrap}
.logo-mark{display:inline-grid;place-items:center;flex:none}
.wordmark{font-weight:700;letter-spacing:-.02em;text-transform:lowercase}
.field-hint{color:var(--ss-muted-text)}
.check{display:flex;gap:11px;align-items:flex-start;min-height:44px;padding:10px 12px;border:1px solid var(--ss-border);border-radius:var(--r-md);cursor:pointer;background:var(--ss-surface)}
.check:hover{border-color:var(--ss-border-strong)}
.check input{margin-top:1px}
.check .check-body{flex:1;min-width:0}.check .check-title{font-weight:600;font-size:14.5px}
.check .check-sub{color:var(--ss-muted-text);font-size:13px;line-height:1.5;margin-top:2px}
.field-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:0 18px}
.seg{display:inline-flex;background:#EFEAE0;border:1px solid var(--ss-border);border-radius:10px;padding:3px;gap:2px}
.seg a,.seg button,.seg label{padding:7px 14px;border-radius:7px;font-size:13.5px;font-weight:600;color:var(--ss-muted-text);text-decoration:none;border:0;background:none;cursor:pointer;font:inherit;display:inline-flex;align-items:center;min-height:34px;margin:0}
.seg .on{background:var(--ss-surface);color:var(--ss-text);box-shadow:var(--shadow-xs)}
.seg input{position:absolute;opacity:0;pointer-events:none}
.seg label:has(input:checked){background:var(--ss-surface);color:var(--ss-text);box-shadow:var(--shadow-xs)}
.seg label:has(input:focus-visible){box-shadow:0 0 0 2px var(--ss-bg),0 0 0 4.5px var(--ss-accent)}
/* tables */
.table-wrap{overflow-x:auto;-webkit-overflow-scrolling:touch;border-radius:var(--r-md)}
.table-wrap table{min-width:560px}
thead th{position:sticky;top:0;background:var(--ss-surface);z-index:2}
th,td{padding:11px 12px;border-bottom:1px solid var(--ss-border)}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
td .row-primary{font-weight:600;color:inherit;text-decoration:none}
td .row-primary:hover{text-decoration:underline;text-underline-offset:3px}
.list-toolbar{display:flex;gap:10px;flex-wrap:wrap;align-items:end;margin:0 0 16px}
.list-toolbar .grow{flex:1;min-width:200px}
.list-toolbar label{margin-top:0}
.pagination{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:16px;font-size:14px;color:var(--ss-muted-text)}
@media (max-width:720px){
  table.table-cards{min-width:0}table.table-cards thead{display:none}
  table.table-cards tr{display:block;border:1px solid var(--ss-border);border-radius:var(--r-lg);padding:8px 14px;margin-bottom:12px;background:var(--ss-surface)}
  table.table-cards td{display:flex;justify-content:space-between;gap:16px;border-bottom:1px dashed var(--ss-border);padding:9px 0;text-align:right}
  table.table-cards td:last-child{border-bottom:0}
  table.table-cards td::before{content:attr(data-label);font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--ss-muted-text);text-align:left;padding-top:2px}
  table.table-cards td.num{text-align:right}
}
/* admin shell v2 */
body.admin{
  --ss-bg:#F7F3EA;--ss-surface:#FFFDF8;--ss-text:#1C1917;--ss-primary:#1C1917;--ss-on-primary:#FAF7F0;
  --ss-accent:#92400E;--ss-border:#E7DFD2;--ss-border-strong:#CFC4B0;--ss-muted-text:#5C554B;
  --ss-success:#3F6212;--ss-success-bg:#EFF4E2;--ss-warn:#92400E;--ss-warn-bg:#FBF0DC;
  --ss-danger:#B91C1C;--ss-danger-bg:#FBEAEA;
  --a-sidebar-bg:#F1EBDD;--a-sidebar-text:#3A352E;--a-sidebar-muted:#7A7264;
  --a-sidebar-active:#E4DAC4;--a-sidebar-hover:rgba(28,25,23,.055);
  font-size:14px;background:var(--ss-bg);color:var(--ss-text)}
html[data-theme="dark"] body.admin{color-scheme:dark;
  --ss-bg:#171410;--ss-surface:#211D17;--ss-text:#F3EDE1;--ss-primary:#F3EDE1;--ss-on-primary:#1C1917;
  --ss-accent:#E8A15C;--ss-border:#38312A;--ss-border-strong:#554A3E;--ss-muted-text:#B7AC9B;
  --ss-success:#A3C585;--ss-success-bg:#26331A;--ss-warn:#F2C078;--ss-warn-bg:#3A2C14;
  --ss-danger:#F0A3A3;--ss-danger-bg:#3D1D1D;
  --a-sidebar-bg:#1D1913;--a-sidebar-text:#E3DACB;--a-sidebar-muted:#9C9180;
  --a-sidebar-active:#33291B;--a-sidebar-hover:rgba(243,237,225,.07)}
@media (prefers-color-scheme:dark){
  html[data-theme="system"] body.admin,html:not([data-theme]) body.admin{color-scheme:dark;
    --ss-bg:#171410;--ss-surface:#211D17;--ss-text:#F3EDE1;--ss-primary:#F3EDE1;--ss-on-primary:#1C1917;
    --ss-accent:#E8A15C;--ss-border:#38312A;--ss-border-strong:#554A3E;--ss-muted-text:#B7AC9B;
    --ss-success:#A3C585;--ss-success-bg:#26331A;--ss-warn:#F2C078;--ss-warn-bg:#3A2C14;
    --ss-danger:#F0A3A3;--ss-danger-bg:#3D1D1D;
    --a-sidebar-bg:#1D1913;--a-sidebar-text:#E3DACB;--a-sidebar-muted:#9C9180;
    --a-sidebar-active:#33291B;--a-sidebar-hover:rgba(243,237,225,.07)}
}
body.admin .badge.off,body.admin .badge.grey{background:color-mix(in srgb,var(--ss-text) 9%,transparent);color:var(--ss-muted-text)}
body.admin .badge.info{background:color-mix(in srgb,#3B82F6 16%,transparent);color:color-mix(in srgb,#2563EB 72%,var(--ss-text))}
body.admin .btn.danger{background:#B91C1C;color:#FFF7ED}
body.admin code{background:color-mix(in srgb,var(--ss-text) 9%,transparent)}
body.admin .card{box-shadow:none;border:1px solid var(--ss-border);padding:22px}
body.admin input,body.admin select,body.admin textarea{font-size:14px;min-height:38px;padding:8px 11px}
body.admin .btn{min-height:38px;padding:8px 16px;font-size:14px}
body.admin .btn.small{min-height:34px}
body.admin label{font-size:13.5px}
.admin-shell{grid-template-columns:240px minmax(0,1fr)}
.admin-sidebar{background:var(--a-sidebar-bg);color:var(--a-sidebar-text);border-right:1px solid var(--ss-border);padding:16px 12px 14px}
.admin-brand{color:var(--ss-text);padding:2px 8px 14px;gap:10px}
.admin-brand-name{color:var(--ss-text);font-size:15px}
.admin-brand-sub{color:var(--a-sidebar-muted);font-size:12px}
.admin-nav-group{margin-top:16px}
.admin-nav-group>h2,.admin-nav-group>summary{font-size:11px;text-transform:uppercase;letter-spacing:.09em;color:var(--a-sidebar-muted);margin:0 10px 6px;font-weight:700;list-style:none;cursor:pointer;display:flex;justify-content:space-between;align-items:center;min-height:24px}
.admin-nav-group>summary::-webkit-details-marker{display:none}
.admin-nav-group>summary::after{content:"";width:7px;height:7px;border-right:1.8px solid currentColor;border-bottom:1.8px solid currentColor;transform:rotate(45deg);transition:transform var(--t-med) var(--ease)}
.admin-nav-group:not([open])>summary::after{transform:rotate(-45deg)}
.admin-nav a{color:var(--a-sidebar-text);font-size:14px;font-weight:500;padding:8px 10px;border-radius:var(--r-md);min-height:38px;position:relative}
.admin-nav a svg{width:18px;height:18px}
@media (hover:hover){.admin-nav a:hover{background:var(--a-sidebar-hover);color:var(--ss-text)}}
.admin-nav a.active{background:var(--a-sidebar-active);color:var(--ss-text);font-weight:700;box-shadow:none}
.admin-nav a.active::before{content:"";position:absolute;left:-12px;top:8px;bottom:8px;width:3px;border-radius:3px;background:var(--amber)}
.admin-nav a.active svg{color:var(--ss-accent)}
.nav-badge{margin-left:auto;background:var(--amber);color:var(--ink);font-size:11px;font-weight:700;border-radius:999px;padding:1px 7px;min-width:20px;text-align:center}
.nav-dot{margin-left:auto;width:8px;height:8px;border-radius:50%;background:var(--amber);flex:none}
.admin-sidebar-foot{border-top:1px solid var(--ss-border)}
.admin-sidebar-foot a,.admin-sidebar-foot button{color:var(--a-sidebar-text);font-size:14px;border-radius:var(--r-md);min-height:38px}
@media (hover:hover){.admin-sidebar-foot a:hover,.admin-sidebar-foot button:hover{background:var(--a-sidebar-hover);color:var(--ss-text)}}
.admin-version{color:var(--a-sidebar-muted)}
.admin-topbar{min-height:56px;padding:8px 24px;gap:12px;background:color-mix(in srgb,var(--ss-surface) 90%,transparent)}
.store-identity{display:flex;align-items:center;gap:9px;min-width:0;font-weight:700;font-size:14.5px}
.store-identity .store-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:220px}
.mode-pill{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:700;border-radius:999px;padding:3px 10px;background:var(--ss-success-bg);color:var(--ss-success);flex:none}
.mode-pill .dot{width:7px;height:7px;border-radius:50%;background:currentColor}
.mode-pill.test{background:var(--ss-warn-bg);color:var(--ss-warn)}
.cmdk-trigger{display:flex;align-items:center;gap:9px;flex:1;max-width:420px;margin:0 auto;min-height:38px;padding:7px 12px;border:1px solid var(--ss-border-strong);border-radius:var(--r-md);background:var(--ss-bg);color:var(--ss-muted-text);font:inherit;font-size:13.5px;cursor:pointer;text-align:left}
.cmdk-trigger svg{width:16px;height:16px;flex:none}
.cmdk-trigger kbd{margin-left:auto;font-family:inherit;font-size:11.5px;border:1px solid var(--ss-border-strong);border-bottom-width:2px;border-radius:5px;padding:1px 6px;background:var(--ss-surface);color:var(--ss-muted-text)}
.icon-btn{display:inline-grid;place-items:center;width:38px;height:38px;border-radius:var(--r-md);border:1px solid var(--ss-border-strong);background:var(--ss-surface);color:inherit;cursor:pointer;flex:none}
.icon-btn svg{width:18px;height:18px}
body.admin main.admin-main{max-width:1220px;padding:26px 28px 72px}
.admin-page-head h1{font-size:24px;font-weight:700}
.admin-page-purpose{font-size:14px}
.admin-bottom-nav{display:none}
.admin-scrim{display:none}
.cmdk{border:1px solid var(--ss-border-strong);border-radius:var(--r-xl);padding:0;width:min(560px,calc(100vw - 32px));background:var(--ss-surface);color:var(--ss-text);box-shadow:var(--shadow-lg);margin-top:12vh}
.cmdk::backdrop{background:rgba(28,25,23,.45);backdrop-filter:blur(2px)}
.cmdk-head{display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid var(--ss-border)}
.cmdk-head svg{width:18px;height:18px;color:var(--ss-muted-text);flex:none}
.cmdk-head input{border:0;background:none;font-size:16px;padding:2px;min-height:0}
.cmdk-head input:focus{box-shadow:none}
.cmdk-list{list-style:none;margin:0;padding:8px;max-height:min(52vh,440px);overflow-y:auto}
.cmdk-list li{margin:0}
.cmdk-item{display:flex;align-items:center;gap:11px;width:100%;padding:10px 12px;border:0;background:none;font:inherit;font-size:14.5px;color:inherit;text-align:left;border-radius:var(--r-md);cursor:pointer;min-height:44px;text-decoration:none}
.cmdk-item svg{width:18px;height:18px;color:var(--ss-muted-text);flex:none}
.cmdk-item .cmdk-group{margin-left:auto;font-size:12px;color:var(--ss-muted-text)}
.cmdk-item[aria-selected="true"]{background:var(--a-sidebar-active,#E4DAC4)}
.cmdk-empty{padding:22px;text-align:center;color:var(--ss-muted-text);font-size:14px}
.cmdk-foot{padding:10px 16px;border-top:1px solid var(--ss-border);font-size:12px;color:var(--ss-muted-text);display:flex;gap:14px;flex-wrap:wrap}
/* dashboard */
.dash-toolbar{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;margin-bottom:16px}
.kpi-band{display:grid;grid-template-columns:repeat(4,1fr);gap:14px}
.kpi-card{padding:18px}
.kpi-label{font-size:12px}
.kpi-value{font-size:28px;font-weight:700;font-variant-numeric:tabular-nums}
.kpi-delta{display:inline-flex;align-items:center;gap:4px;font-size:12.5px;font-weight:700;border-radius:999px;padding:2px 8px;background:var(--ss-success-bg);color:var(--ss-success)}
.kpi-delta.down{background:var(--ss-danger-bg);color:var(--ss-danger)}
.kpi-delta.flat{background:color-mix(in srgb,var(--ss-text) 8%,transparent);color:var(--ss-muted-text)}
.kpi-foot{display:flex;align-items:flex-end;justify-content:space-between;gap:10px;margin-top:8px}
.sparkline{flex:none;max-width:45%;height:auto}
.kpi-card{overflow:hidden;min-width:0}
.kpi-label{overflow-wrap:anywhere}
.exception-banner{display:flex;gap:12px;align-items:flex-start;border:1px solid color-mix(in srgb,var(--ss-warn) 45%,transparent);background:var(--ss-warn-bg);color:var(--ss-text);border-radius:var(--r-lg);padding:14px 16px;margin-bottom:14px;font-size:14px;line-height:1.55}
.exception-banner svg{width:20px;height:20px;flex:none;color:var(--ss-warn);margin-top:1px}
.exception-banner>div{flex:1;min-width:0}
.onboarding-next{border:1.5px solid var(--ss-accent);border-radius:var(--r-lg);padding:16px;background:color-mix(in srgb,var(--ss-warn-bg) 55%,var(--ss-surface));display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-bottom:6px}
.onboarding-next .grow{flex:1;min-width:220px}
.req-tag{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--ss-warn)}
.opt-tag{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--ss-muted-text)}
.ghost-preview{position:relative;overflow:hidden;border-radius:var(--r-lg)}
.ghost-preview .ghost-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;filter:blur(3px);opacity:.45;pointer-events:none}
.ghost-bar{height:12px;border-radius:6px;background:color-mix(in srgb,var(--ss-text) 16%,transparent);margin:8px 0}
.kept-counter{display:flex;gap:14px;align-items:center;flex-wrap:wrap}
.kept-counter .big{font-size:24px;font-weight:700;font-variant-numeric:tabular-nums}
.funnel-row{grid-template-columns:140px 1fr 90px}
.funnel-row .bar{height:24px;border-radius:var(--r-sm)}
.funnel-row .bar>span{background:linear-gradient(90deg,var(--ochre),var(--amber))}
.funnel-row .n{font-variant-numeric:tabular-nums}
.chart-wrap{position:relative}
.chart-legend{display:flex;gap:16px;font-size:12.5px;color:var(--ss-muted-text);margin-top:8px;flex-wrap:wrap}
.chart-legend .sw{display:inline-block;width:18px;height:0;border-top:2.5px solid var(--ochre);vertical-align:middle;margin-right:6px}
.chart-legend .sw.prev{border-top-style:dashed;border-color:var(--ss-muted-text)}
/* editor */
.editor-grid{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:18px;align-items:start}
.editor-rail{position:sticky;top:72px;display:flex;flex-direction:column;gap:14px}
.editor-rail .card{padding:18px}
.rail-label{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--ss-muted-text);margin:0 0 8px}
.slug-field{display:flex;align-items:stretch;border:1px solid #78716C;border-radius:var(--r-md);overflow:hidden;background:var(--ss-surface)}
.slug-field .prefix{display:flex;align-items:center;padding:0 4px 0 11px;color:var(--ss-muted-text);font-size:14px;background:color-mix(in srgb,var(--ss-text) 5%,transparent)}
.slug-field input{border:0;flex:1;min-width:0}
.slug-field input:focus{box-shadow:none}
.slug-field:focus-within{box-shadow:0 0 0 2px var(--ss-bg),0 0 0 4.5px var(--ss-accent)}
.copy-btn{border:0;background:none;cursor:pointer;padding:0 12px;color:var(--ss-muted-text);display:grid;place-items:center}
.copy-btn svg{width:16px;height:16px}
.seo-preview{border:1px solid var(--ss-border);border-radius:var(--r-md);padding:12px 14px;background:var(--ss-surface)}
.seo-preview .seo-url{font-size:12.5px;color:var(--ss-success);word-break:break-all}
.seo-preview .seo-title{font-size:16px;color:#1A0DAB;margin:3px 0;line-height:1.35}
html[data-theme="dark"] .seo-preview .seo-title{color:#9DB8F2}
.seo-preview .seo-desc{font-size:13px;color:var(--ss-muted-text);line-height:1.5}
details.adv{border:1px solid var(--ss-border);border-radius:var(--r-lg);background:var(--ss-surface);margin-top:14px}
details.adv>summary{cursor:pointer;list-style:none;display:flex;align-items:center;gap:10px;padding:16px 20px;font-weight:700;font-size:15px;min-height:52px}
details.adv>summary::-webkit-details-marker{display:none}
details.adv>summary .chev{margin-left:auto;width:8px;height:8px;border-right:2px solid var(--ss-muted-text);border-bottom:2px solid var(--ss-muted-text);transform:rotate(45deg);transition:transform var(--t-med) var(--ease);flex:none}
details.adv[open]>summary .chev{transform:rotate(225deg)}
details.adv .adv-body{padding:0 20px 20px}
.price-field{display:flex;align-items:stretch;border:1px solid #78716C;border-radius:var(--r-md);overflow:hidden;background:var(--ss-surface)}
.price-field .cur{display:flex;align-items:center;padding:0 6px 0 12px;font-weight:700;color:var(--ss-muted-text);background:color-mix(in srgb,var(--ss-text) 5%,transparent)}
.price-field input{border:0;flex:1;min-width:0;font-variant-numeric:tabular-nums}
.price-field input:focus{box-shadow:none}
.price-field:focus-within{box-shadow:0 0 0 2px var(--ss-bg),0 0 0 4.5px var(--ss-accent)}
.discount-hint{font-size:13px;color:var(--ss-success);font-weight:600;margin-top:6px}
.sticky-save-bar{bottom:16px}
.sticky-save-bar[hidden]{display:none}
/* settings */
.settings-layout{display:grid;grid-template-columns:216px minmax(0,1fr);gap:22px;align-items:start}
.settings-subnav{position:sticky;top:72px;display:flex;flex-direction:column;gap:2px}
.settings-subnav a{padding:9px 12px;border-radius:var(--r-md);color:var(--ss-muted-text);text-decoration:none;font-weight:600;font-size:14px;min-height:40px;display:flex;align-items:center}
@media (hover:hover){.settings-subnav a:hover{background:color-mix(in srgb,var(--ss-text) 6%,transparent);color:var(--ss-text)}}
.settings-subnav a.on{background:var(--a-sidebar-active,#E4DAC4);color:var(--ss-text)}
.settings-tabs{display:none}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;margin-bottom:6px}
.card-head h2{margin:0;font-size:17px}
.card-foot{border-top:1px solid var(--ss-border);margin-top:20px;padding-top:16px}
.danger-zone{border:1.5px solid color-mix(in srgb,var(--ss-danger) 55%,transparent)}
.danger-zone h2{color:var(--ss-danger)}
.secret-status{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;margin:6px 0 0}
.secret-status.saved{color:var(--ss-success)}.secret-status.unset{color:var(--ss-muted-text)}
.secret-wrap{position:relative}
.secret-wrap input{padding-right:84px}
.secret-show{position:absolute;right:6px;top:50%;transform:translateY(-50%);border:0;background:none;font:inherit;font-size:13px;font-weight:700;color:var(--ss-muted-text);cursor:pointer;padding:8px 10px;border-radius:var(--r-sm)}
/* storefront v2 */
header.site{border-bottom:1px solid var(--ss-border);background:color-mix(in srgb,var(--ss-surface) 92%,transparent);backdrop-filter:blur(8px);position:sticky;top:0;z-index:35}
header.site .wrap{padding-top:12px;padding-bottom:12px;gap:14px}
.creator-head{display:flex;flex-direction:column;align-items:center;text-align:center;padding:52px 0 30px;max-width:720px;margin:0 auto}
.creator-avatar{width:72px;height:72px;border-radius:50%;background:var(--ink);color:var(--paper);display:grid;place-items:center;font-family:var(--font-display);font-size:30px;font-weight:600;overflow:hidden;box-shadow:var(--shadow-md)}
.creator-avatar img{width:100%;height:100%;object-fit:cover}
.creator-name{font-size:clamp(32px,5vw,46px);margin:18px 0 8px;line-height:1.12}
.creator-bio{font-size:17px;line-height:1.65;color:var(--ss-muted-text);margin:0 auto;max-width:600px}
.product-grid>.featured-card{grid-column:1/-1}
.featured-card{display:grid;grid-template-columns:1.15fr 1fr;gap:0;overflow:hidden;padding:0;text-decoration:none;color:inherit;margin-bottom:26px}
.featured-card .fc-media{min-height:260px;background:var(--ss-warn-bg)}
.featured-card .fc-media img{width:100%;height:100%;object-fit:cover;display:block}
.featured-card .fc-body{padding:30px;display:flex;flex-direction:column;gap:10px;justify-content:center}
.eyebrow{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.1em;color:var(--ss-accent)}
.product-grid{grid-template-columns:repeat(auto-fill,minmax(258px,1fr));gap:22px}
.product-card{border-radius:var(--r-xl);box-shadow:var(--shadow-xs);transition:transform var(--t-med) var(--ease),box-shadow var(--t-med) var(--ease)}
@media (hover:hover){.product-card:hover{transform:translateY(-4px);box-shadow:var(--shadow-md)}}
.product-card:active{transform:scale(.99)}
.product-card-body{padding:20px;gap:9px}
.price-pill{display:inline-flex;align-items:baseline;gap:8px;background:color-mix(in srgb,var(--amber) 18%,var(--ss-surface));border:1px solid color-mix(in srgb,var(--amber) 45%,transparent);border-radius:999px;padding:5px 14px;font-weight:700}
.price-pill .price{font-size:19px}
.price-pill .compare{font-size:14px;margin:0}
.card-cta{display:inline-flex;align-items:center;gap:7px;font-weight:700;color:var(--ss-accent)}
.card-cta svg{width:16px;height:16px;transition:transform var(--t-med) var(--ease)}
@media (hover:hover){.product-card:hover .card-cta svg{transform:translateX(3px)}}
.rating-line{display:flex;align-items:center;gap:8px;font-size:14px;margin:6px 0}
.stars{display:inline-flex;gap:2px;color:var(--amber)}
.stars svg{width:17px;height:17px}
.stars .off{color:color-mix(in srgb,var(--ss-text) 22%,transparent)}
.pdp-grid{grid-template-columns:minmax(0,1fr) 380px;gap:clamp(26px,4vw,52px);padding:34px 0 56px}
.buy-box{top:84px;border-radius:var(--r-xl);padding:28px;box-shadow:var(--shadow-sm)}
.buy-box h1{font-size:clamp(27px,3.4vw,36px);line-height:1.16}
.pdp-subhead{color:var(--ss-muted-text);font-size:16.5px;line-height:1.6;margin:0 0 6px}
.spec-rows{margin:18px 0 0;border-top:1px solid var(--ss-border)}
.spec-row{display:flex;justify-content:space-between;gap:16px;padding:10px 0;border-bottom:1px solid var(--ss-border);font-size:14px}
.spec-row .k{color:var(--ss-muted-text)}.spec-row .v{font-weight:600;text-align:right}
.guarantee-line{display:flex;gap:9px;align-items:flex-start;font-size:14px;line-height:1.55;margin:16px 0 0}
.guarantee-line svg{width:19px;height:19px;flex:none;color:var(--ss-success);margin-top:1px}
.guarantee-line a{text-underline-offset:3px}
.pdp-mobile-head{display:none}
.closing-cta{max-width:640px;margin:44px auto;text-align:center;background:var(--ss-surface);border:1px solid var(--ss-border);border-radius:var(--r-xl);padding:32px 26px;box-shadow:var(--shadow-xs)}
.stickybar{display:none}
@media (max-width:860px){
  .pdp-grid,.checkout-grid{grid-template-columns:1fr}
  .buy-box,.summary-card{position:static}
  .pdp-mobile-head{display:block;margin-bottom:6px}
  .buy-box .pdp-desk-head{display:none}
  .pdp-media{order:2}.buy-box{order:1}
  .pdp-grid{display:flex;flex-direction:column}
  .stickybar{display:block;position:fixed;left:0;right:0;bottom:0;transform:translateY(110%);transition:transform var(--t-slow) var(--ease);box-shadow:0 -8px 30px rgba(28,25,23,.14);z-index:38}
  .stickybar.show{transform:translateY(0)}
  .featured-card{grid-template-columns:1fr}
  .featured-card .fc-media{min-height:200px}
  .creator-head{padding:36px 0 22px}
}
/* checkout v2 */
.checkout-grid{grid-template-columns:minmax(0,1fr) 380px}
.summary-card{top:84px;border-radius:var(--r-xl);box-shadow:var(--shadow-sm)}
.mobile-summary{display:none}
.pay-methods{display:flex;flex-direction:column;gap:10px;margin-top:8px}
.pay-method{display:flex;gap:12px;align-items:flex-start;border:1.5px solid var(--ss-border-strong);border-radius:var(--r-lg);padding:15px 16px;cursor:pointer;background:var(--ss-surface);min-height:56px;margin:0;font-weight:400}
.pay-method:has(input:checked){border-color:var(--ss-accent);background:color-mix(in srgb,var(--ss-warn-bg) 45%,var(--ss-surface));box-shadow:0 0 0 1px var(--ss-accent)}
.pay-method:has(input:focus-visible){box-shadow:0 0 0 2px var(--ss-bg),0 0 0 4.5px var(--ss-accent)}
.pay-method input{margin-top:2px}
.pay-method .pm-title{font-weight:700;font-size:15.5px;display:block}
.pay-method .pm-sub{color:var(--ss-muted-text);font-size:13.5px;line-height:1.5;display:block;margin-top:2px}
details.coupon-box{border:1px dashed var(--ss-border-strong);border-radius:var(--r-lg);padding:4px 16px;margin-top:16px}
details.coupon-box>summary{cursor:pointer;font-weight:700;padding:12px 0;list-style:none;min-height:44px;display:flex;align-items:center}
details.coupon-box>summary::-webkit-details-marker{display:none}
.trust-stack{display:flex;flex-direction:column;gap:8px;align-items:center;text-align:center;margin-top:14px;font-size:13.5px;color:var(--ss-muted-text);line-height:1.55}
.trust-stack .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:center}
.terms-line{font-size:13.5px;line-height:1.6}
.checkout-sticky-pay{display:none}
@media (max-width:860px){
  .checkout-grid{grid-template-columns:minmax(0,1fr)}
  .mobile-summary{display:block;margin-bottom:16px}
  .mobile-summary details{border:1px solid var(--ss-border);border-radius:var(--r-lg);background:var(--ss-surface);padding:4px 18px}
  .mobile-summary summary{cursor:pointer;font-weight:700;padding:14px 0;list-style:none;display:flex;justify-content:space-between;gap:14px;min-height:48px;align-items:center}
  .mobile-summary summary::-webkit-details-marker{display:none}
  .checkout-grid .summary-card{display:none}
  .checkout-sticky-pay{display:flex;position:fixed;left:0;right:0;bottom:0;z-index:38;gap:14px;align-items:center;background:color-mix(in srgb,var(--ss-surface) 96%,transparent);backdrop-filter:blur(8px);border-top:1px solid var(--ss-border);padding:12px 16px;padding-bottom:calc(12px + env(safe-area-inset-bottom));box-shadow:0 -8px 30px rgba(28,25,23,.12)}
  .checkout-sticky-pay .total{font-weight:700;font-size:17px;font-variant-numeric:tabular-nums}
  .checkout-sticky-pay .btn{flex:1}
  body.has-checkout-bar{padding-bottom:92px}
}
.thankyou-trio{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-top:22px;text-align:left}
.thankyou-trio .trio-card{border:1px solid var(--ss-border);border-radius:var(--r-lg);padding:18px;background:var(--ss-surface)}
.thankyou-trio h3{margin:10px 0 5px;font-size:15.5px}
.thankyou-trio p{margin:0 0 14px;color:var(--ss-muted-text);font-size:13.5px;line-height:1.55}
.trio-icon{width:40px;height:40px;border-radius:50%;background:var(--ss-warn-bg);color:var(--ochre);display:grid;place-items:center}
.trio-icon svg{width:20px;height:20px}
.license-key-box{display:flex;gap:10px;align-items:stretch;margin-top:8px}
.license-key-box code{flex:1;display:block;padding:12px 14px;background:color-mix(in srgb,var(--ss-text) 6%,transparent);border:1px dashed var(--ss-border-strong);border-radius:var(--r-md);font-size:15px;font-weight:700;word-break:break-all;user-select:all}
.simple-shell{min-height:100dvh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:28px 18px;background:radial-gradient(720px 420px at 50% -8%,color-mix(in srgb,var(--amber) 16%,transparent),transparent 70%),var(--paper)}
.simple-brand{display:flex;flex-direction:column;align-items:center;gap:12px;margin-bottom:24px;text-decoration:none;color:var(--ink)}
.simple-card{width:100%;max-width:440px;background:#FFFDF8;border:1px solid var(--ss-border);border-radius:var(--r-xl);padding:32px 30px;box-shadow:var(--shadow-md)}
.simple-card h1{font-size:24px;margin:0 0 8px}
@media (max-width:920px){
  .admin-shell{grid-template-columns:minmax(0,1fr)}
  [data-mobile-only]{display:inline-grid!important}
  .admin-breadcrumb{padding:12px 16px 0!important}
  body.admin input,body.admin select,body.admin textarea{font-size:16px;min-height:46px}
  body.admin .btn{min-height:46px}
  body.admin main.admin-main{padding:20px 16px 110px}
  .admin-topbar{padding:8px 14px}
  .cmdk-trigger{max-width:none;flex:0 1 auto}
  .store-identity .store-name{display:none}
  .admin-topbar-actions .btn{display:none}
  .pdp-desk-only{display:none}
  .cmdk-trigger .cmdk-hint,.cmdk-trigger kbd{display:none}
  .store-identity .store-name{max-width:110px}
  .admin-sidebar{width:min(300px,86vw);z-index:60;transition:transform var(--t-slow) var(--ease)}
  .admin-scrim{display:block;position:fixed;inset:0;background:rgba(28,25,23,.45);z-index:55;opacity:0;pointer-events:none;transition:opacity var(--t-med) var(--ease)}
  .admin-scrim.show{opacity:1;pointer-events:auto}
  body.nav-open{overflow:hidden}
  .admin-bottom-nav{display:grid;grid-template-columns:repeat(5,1fr);position:fixed;left:0;right:0;bottom:0;z-index:50;background:color-mix(in srgb,var(--ss-surface) 97%,transparent);backdrop-filter:blur(10px);border-top:1px solid var(--ss-border);padding-bottom:env(safe-area-inset-bottom)}
  .admin-bottom-nav a,.admin-bottom-nav button{display:flex;flex-direction:column;align-items:center;gap:3px;padding:9px 2px 7px;font-size:11px;font-weight:600;color:var(--ss-muted-text);text-decoration:none;background:none;border:0;font:inherit;cursor:pointer;min-height:56px;position:relative}
  .admin-bottom-nav svg{width:21px;height:21px}
  .admin-bottom-nav .on{color:var(--ss-text)}
  .admin-bottom-nav .on::before{content:"";position:absolute;top:0;width:26px;height:3px;border-radius:3px;background:var(--amber)}
  .ss-toast{bottom:calc(84px + env(safe-area-inset-bottom))}
  .sticky-save-bar{bottom:calc(72px + env(safe-area-inset-bottom))}
  .kpi-band{grid-template-columns:1fr 1fr}
  .editor-grid{grid-template-columns:1fr}
  .editor-rail{position:static;order:-1}
  .settings-layout{grid-template-columns:1fr}
  .settings-subnav{position:sticky;top:56px;z-index:30;flex-direction:row;overflow-x:auto;scroll-snap-type:x mandatory;background:color-mix(in srgb,var(--ss-bg) 94%,transparent);backdrop-filter:blur(8px);padding:8px 2px;margin:0 -4px}
  .settings-subnav a{scroll-snap-align:start;white-space:nowrap;border:1px solid var(--ss-border);background:var(--ss-surface)}
  body.admin .card{overflow-x:visible}
}
@media (max-width:520px){.steps{flex-wrap:nowrap}.steps li{gap:6px;font-size:13px}.steps li+li::before{width:14px;margin:0 7px}.kpi-band{grid-template-columns:1fr 1fr}.kpi-value{font-size:23px}.funnel-row{grid-template-columns:104px 1fr 64px}}

/* Shared tab bar: one page, one job. Scrollable on mobile. */
.admin-tabs{display:flex;gap:2px;overflow-x:auto;-webkit-overflow-scrolling:touch;scrollbar-width:none;border-bottom:1px solid var(--ss-border);margin:0 0 20px;padding:0}
.admin-tabs::-webkit-scrollbar{display:none}
.admin-tabs a{flex:none;padding:10px 14px;font-size:14px;font-weight:550;color:var(--ss-muted-text);text-decoration:none;border-bottom:2px solid transparent;margin-bottom:-1px;white-space:nowrap;border-radius:8px 8px 0 0}
.admin-tabs a:hover{color:var(--ss-text);background:color-mix(in srgb,var(--ss-text) 4%,transparent)}
.admin-tabs a.on{color:var(--ss-accent);border-bottom-color:var(--ss-accent);font-weight:650}
.admin-tabs .tab-count{display:inline-block;margin-left:6px;font-size:11.5px;font-weight:700;background:color-mix(in srgb,var(--ss-text) 8%,transparent);color:var(--ss-muted-text);border-radius:999px;padding:1px 7px;vertical-align:1px}
.filter-bar{display:flex;gap:10px;flex-wrap:wrap;align-items:end;margin:0 0 16px}
.filter-bar .grow{flex:1;min-width:200px}
.filter-bar label{margin-top:0}
body.admin .card table{display:block;width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch;max-width:100%}
@media (max-width:760px){.filter-bar>*{flex:1 1 100%}.filter-bar .btn{flex:0 1 auto}.filter-bar select,.filter-bar input{width:100%}}
[data-tab-panel][hidden]{display:none!important}
.simple-shell{background:#F6F7F9}
.simple-card{background:#fff;border:1px solid #E2E8F0;border-radius:12px;box-shadow:0 1px 3px rgba(15,23,42,.08)}
.simple-brand{color:#0F172A}
/* Theme gallery + customizer */
.theme-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:16px}
.theme-card{border:1px solid var(--ss-border);border-radius:10px;background:var(--ss-surface);overflow:hidden;display:flex;flex-direction:column}
.theme-card.current{border-color:var(--ss-accent);box-shadow:0 0 0 1px var(--ss-accent)}
.theme-mock{height:118px;padding:14px;display:flex;flex-direction:column;gap:8px}
.theme-mock .mock-bar{height:10px;border-radius:5px;width:46%}
.theme-mock .mock-line{height:8px;border-radius:4px;width:78%;opacity:.55}
.theme-mock .mock-btn{margin-top:auto;align-self:flex-start;padding:6px 14px;font-size:12px;font-weight:700}
.theme-card-body{padding:14px 16px;display:flex;flex-direction:column;gap:8px;flex:1}
.theme-card-body h3{margin:0;font-size:15.5px}
.palette-row{display:flex;align-items:center;gap:8px;width:100%;text-align:left;background:none;border:1px solid var(--ss-border);border-radius:8px;padding:7px 10px;cursor:pointer;font:inherit;font-size:13px;color:inherit}
.palette-row:hover{border-color:var(--ss-border-strong)}
.palette-row.on{border-color:var(--ss-accent);background:var(--a-sidebar-active)}
.swatches{display:inline-flex;flex:none}
.swatches span{width:16px;height:16px;border-radius:50%;border:2px solid var(--ss-surface);margin-left:-5px}
.swatches span:first-child{margin-left:0}
.customizer-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.1fr);gap:18px;align-items:start}
.preview-frame{width:100%;height:560px;border:1px solid var(--ss-border-strong);border-radius:10px;background:#fff}
.color-field{display:flex;gap:8px;align-items:center}
.color-field input[type="color"]{width:46px;min-height:38px;padding:3px;flex:none;cursor:pointer}
.color-field input[type="text"]{flex:1;min-width:0;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px}
@media (max-width:920px){.customizer-grid{grid-template-columns:1fr}.preview-frame{height:440px}body.admin main.admin-main{padding-bottom:110px}}
/* ===== Storefront themes (layout + typography; colours are vars) ===== */
body[class*="theme-"] .btn{border-radius:var(--ss-btn-radius,var(--r-md))}
body[data-button-style="pill"] .btn{border-radius:999px}
body[data-button-style="outline"] .btn{background:transparent;color:var(--ss-primary);border:2px solid var(--ss-primary)}
body[data-button-style="outline"] .btn.secondary{color:var(--ss-text);border-color:var(--ss-border-strong)}
body[data-card-style="flat"] .product-card,body[data-card-style="flat"] .card{box-shadow:none;border-color:transparent}
body[data-card-style="bordered"] .product-card,body[data-card-style="bordered"] .card{box-shadow:none;border:1.5px solid var(--ss-border-strong)}
body[data-card-style="shadow"] .product-card,body[data-card-style="shadow"] .card{border-color:transparent;box-shadow:0 10px 34px rgba(15,23,42,.13)}
body[data-density="compact"] .section{padding:26px 0}
body[data-density="compact"] .product-card-body{padding:14px}
body[data-density="compact"] .home-hero,body[data-density="compact"] .creator-head{padding-top:30px;padding-bottom:18px}
body[data-header-style="centered"] header.site .wrap{justify-content:center;text-align:center}
body[data-header-style="minimal"] header.site{border-bottom:0;background:transparent;backdrop-filter:none;position:static}
body.theme-classic .home-hero h1,body.theme-classic .creator-name,body.theme-classic h2,body.theme-classic .buy-box h1,body.theme-classic .product-card h3{font-family:var(--ss-heading-font,var(--font-display))}
body.theme-minimal{--ss-radius:6px}
body.theme-minimal .wrap{max-width:880px}
body.theme-minimal .home-hero,body.theme-minimal .creator-head{text-align:left;margin-left:0;padding-top:44px}
body.theme-minimal .creator-head{align-items:flex-start}
body.theme-minimal .creator-bio{margin:0}
body.theme-minimal h1,body.theme-minimal h2,body.theme-minimal .creator-name{font-family:var(--ss-heading-font,system-ui,sans-serif);font-weight:650;letter-spacing:-.03em}
body.theme-minimal .product-grid{grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:28px}
body.theme-minimal .product-card{border:0;box-shadow:none;background:transparent}
body.theme-minimal .product-card img{border-radius:6px}
body.theme-minimal .price-pill{background:none;border:0;padding:0}
body.theme-minimal .buy-box{box-shadow:none;border:0;padding:0}
body.theme-bold h2,body.theme-bold .buy-box h1,body.theme-bold .product-card h3{font-family:var(--ss-heading-font,system-ui,sans-serif);font-weight:800;letter-spacing:-.025em;text-transform:uppercase}
body.theme-bold .home-hero h1,body.theme-bold .creator-name{font-family:var(--ss-heading-font,system-ui,sans-serif);font-weight:850;letter-spacing:-.035em;text-transform:uppercase;font-size:clamp(36px,6.4vw,64px);line-height:1.02}
body.theme-bold .btn{font-weight:800;text-transform:uppercase;letter-spacing:.04em;padding:15px 26px}
body.theme-bold .product-card{border:2px solid var(--ss-text);box-shadow:6px 6px 0 var(--ss-text)}
body.theme-bold .product-card:hover{transform:translate(-2px,-2px);box-shadow:9px 9px 0 var(--ss-text)}
body.theme-bold .eyebrow{background:var(--ss-accent);color:#fff;padding:3px 10px;border-radius:4px;display:inline-block}
body.theme-bold .announcement-bar{font-weight:800;text-transform:uppercase;letter-spacing:.05em}
body.theme-editorial .wrap{max-width:960px}
body.theme-editorial h1,body.theme-editorial h2,body.theme-editorial .creator-name,body.theme-editorial .product-card h3{font-family:var(--ss-heading-font,Georgia,'Times New Roman',serif);font-weight:550}
body.theme-editorial .home-hero{border-top:3px double var(--ss-border-strong);border-bottom:1px solid var(--ss-border);padding:48px 0 36px}
body.theme-editorial .product-grid{grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:34px 26px}
body.theme-editorial .product-card{border:0;border-top:2px solid var(--ss-text);border-radius:0;box-shadow:none;background:transparent}
body.theme-editorial .product-card-body{padding:16px 2px}
body.theme-editorial .price-pill{background:none;border:0;padding:0;font-family:Georgia,serif}
body.theme-editorial .buy-box{box-shadow:none}
body.theme-editorial .ss-richtext,body.theme-editorial .policy-body{font-size:17px;line-height:1.75}
/* ===== v0.15 admin: Shopify-grade patterns (no Shopify assets) =====
   Dark near-black sidebar, white canvas, neutral grays, black
   primary buttons, green only as small success/status accent,
   13-14px type, dense tables, custom thin scrollbars everywhere.
   Storefront themes/customizer are untouched (body.admin scope). */
/* Custom scrollbars: no default chunky grey bar anywhere. */
*{scrollbar-width:thin;scrollbar-color:rgba(97,97,97,.45) transparent}
*::-webkit-scrollbar{width:10px;height:10px}
*::-webkit-scrollbar-track{background:transparent}
*::-webkit-scrollbar-thumb{background:rgba(97,97,97,.45);border-radius:999px;border:3px solid transparent;background-clip:padding-box}
*::-webkit-scrollbar-thumb:hover{background:rgba(97,97,97,.7);border:3px solid transparent;background-clip:padding-box}
*::-webkit-scrollbar-corner{background:transparent}
/* Sidebar scrolls invisibly; a hairline thumb appears on hover. */
.admin-sidebar{scrollbar-width:none}
.admin-sidebar::-webkit-scrollbar{width:6px}
.admin-sidebar::-webkit-scrollbar-thumb{background:transparent;border:0}
.admin-sidebar:hover::-webkit-scrollbar-thumb{background:rgba(255,255,255,.28);border:0}
body.admin{--ss-bg:#F1F1F1;--ss-surface:#FFFFFF;--ss-text:#1A1A1A;
  --ss-primary:#1A1A1A;--ss-on-primary:#FFFFFF;--ss-accent:#005BD3;
  --ss-border:#E3E3E3;--ss-border-strong:#C9C9C9;--ss-muted-text:#616161;
  --ss-success:#0C5132;--ss-success-bg:#CDFEE1;--ss-warn:#7A4A00;--ss-warn-bg:#FFF3CD;
  --ss-danger:#8E1F0B;--ss-danger-bg:#FEE8E3;
  --a-sidebar-bg:#1A1A1A;--a-sidebar-text:#E3E3E3;--a-sidebar-muted:#9E9E9E;
  --a-sidebar-active:#2E2E2E;--a-sidebar-hover:#262626;
  --ss-radius:12px;--ss-radius-sm:8px;
  --ss-shadow:0 1px 0 rgba(26,26,26,.05);--ss-shadow-lg:0 16px 40px rgba(26,26,26,.18);
  font-size:13.5px;background:var(--ss-bg);color:var(--ss-text)}
html[data-theme="dark"] body.admin{color-scheme:dark;
  --ss-bg:#111111;--ss-surface:#1A1A1A;--ss-text:#E3E3E3;
  --ss-primary:#E3E3E3;--ss-on-primary:#1A1A1A;--ss-accent:#7AB8FF;
  --ss-border:#2E2E2E;--ss-border-strong:#4A4A4A;--ss-muted-text:#A3A3A3;
  --ss-success:#7EE2B8;--ss-success-bg:#123524;--ss-warn:#F5C66B;--ss-warn-bg:#3A2C10;
  --ss-danger:#F5A08F;--ss-danger-bg:#3D1D14;
  --a-sidebar-bg:#0A0A0A;--a-sidebar-text:#E3E3E3;--a-sidebar-muted:#8A8A8A;
  --a-sidebar-active:#262626;--a-sidebar-hover:#1C1C1C;
  --ss-shadow:0 1px 0 rgba(0,0,0,.4);--ss-shadow-lg:0 16px 40px rgba(0,0,0,.55)}
@media (prefers-color-scheme:dark){
  html[data-theme="system"] body.admin,html:not([data-theme]) body.admin{color-scheme:dark;
    --ss-bg:#111111;--ss-surface:#1A1A1A;--ss-text:#E3E3E3;
    --ss-primary:#E3E3E3;--ss-on-primary:#1A1A1A;--ss-accent:#7AB8FF;
    --ss-border:#2E2E2E;--ss-border-strong:#4A4A4A;--ss-muted-text:#A3A3A3;
    --ss-success:#7EE2B8;--ss-success-bg:#123524;--ss-warn:#F5C66B;--ss-warn-bg:#3A2C10;
    --ss-danger:#F5A08F;--ss-danger-bg:#3D1D14;
    --a-sidebar-bg:#0A0A0A;--a-sidebar-text:#E3E3E3;--a-sidebar-muted:#8A8A8A;
    --a-sidebar-active:#262626;--a-sidebar-hover:#1C1C1C;
    --ss-shadow:0 1px 0 rgba(0,0,0,.4);--ss-shadow-lg:0 16px 40px rgba(0,0,0,.55)}}
/* Sidebar: dark rail, light text, subtle active pill. */
body.admin .admin-shell{grid-template-columns:232px minmax(0,1fr)}
body.admin .admin-sidebar{background:var(--a-sidebar-bg);color:var(--a-sidebar-text);border-right:0;padding:14px 10px 12px}
body.admin .admin-brand{padding:4px 8px 14px}
body.admin .admin-brand-name{color:#FFFFFF;font-size:14.5px;font-weight:650}
body.admin .admin-brand-sub{color:var(--a-sidebar-muted);font-size:12px}
body.admin .admin-nav-group{margin-top:14px}
body.admin .admin-nav-group>h2,body.admin .admin-nav-group>summary{color:var(--a-sidebar-muted);font-size:11px;font-weight:650;letter-spacing:.04em;text-transform:none;margin:0 8px 4px}
body.admin .admin-nav a{color:var(--a-sidebar-text);font-size:13.5px;font-weight:500;padding:7px 8px;border-radius:8px;min-height:34px;gap:9px;transition:background .12s ease,color .12s ease}
body.admin .admin-nav a svg{width:17px;height:17px;opacity:.8}
@media (hover:hover){body.admin .admin-nav a:hover{background:var(--a-sidebar-hover);color:#FFFFFF}}
body.admin .admin-nav a.active{background:var(--a-sidebar-active);color:#FFFFFF;font-weight:650;box-shadow:none}
body.admin .admin-nav a.active::before{display:none}
body.admin .admin-nav a.active svg{color:#FFFFFF;opacity:1}
body.admin .nav-badge{background:#E3E3E3;color:#1A1A1A}
body.admin .nav-dot{background:#4ADE80}
body.admin .admin-sidebar-foot{border-top:1px solid rgba(255,255,255,.12)}
body.admin .admin-sidebar-foot a,body.admin .admin-sidebar-foot button{color:var(--a-sidebar-text);font-size:13.5px;border-radius:8px;min-height:34px;padding:7px 8px}
@media (hover:hover){body.admin .admin-sidebar-foot a:hover,body.admin .admin-sidebar-foot button:hover{background:var(--a-sidebar-hover);color:#FFFFFF}}
body.admin .admin-version{color:var(--a-sidebar-muted)}
/* Topbar: white bar, store switcher identity, centred search. */
body.admin .admin-topbar{background:var(--ss-surface);border-bottom:1px solid var(--ss-border);min-height:52px;padding:6px 20px}
body.admin .store-identity{gap:8px;font-size:13.5px}
body.admin .store-avatar{width:26px;height:26px;border-radius:7px;background:#1A1A1A;color:#FFFFFF;display:grid;place-items:center;font-size:12.5px;font-weight:700;flex:none}
html[data-theme="dark"] body.admin .store-avatar{background:#E3E3E3;color:#1A1A1A}
body.admin .mode-pill{background:var(--ss-success-bg);color:var(--ss-success);font-size:11.5px;padding:2px 8px}
body.admin .mode-pill.test{background:var(--ss-warn-bg);color:var(--ss-warn)}
body.admin .cmdk-trigger{background:var(--ss-bg);border:1px solid var(--ss-border);border-radius:8px;min-height:34px;font-size:13px;max-width:480px;transition:border-color .12s ease,background .12s ease}
body.admin .cmdk-trigger:hover{border-color:var(--ss-border-strong);background:var(--ss-surface)}
body.admin .cmdk-trigger kbd{border-color:var(--ss-border-strong);background:var(--ss-surface)}
body.admin .icon-btn{width:34px;height:34px;border-radius:8px;border-color:var(--ss-border);background:var(--ss-surface)}
body.admin .icon-btn:hover{background:var(--ss-bg)}
body.admin .admin-breadcrumb{font-size:13px;color:var(--ss-muted-text)}
body.admin main.admin-main{max-width:1200px;padding:20px 24px 64px}
body.admin .admin-page-head h1{font-size:20px;font-weight:700;letter-spacing:-.01em}
body.admin .admin-page-purpose{font-size:13px;color:var(--ss-muted-text)}
/* Cards, buttons, forms. */
body.admin .card{background:var(--ss-surface);border:1px solid var(--ss-border);border-radius:12px;box-shadow:var(--ss-shadow);padding:16px}
body.admin .card h2{font-size:15px;font-weight:650}
body.admin .btn{background:var(--ss-primary);color:var(--ss-on-primary);border-radius:8px;min-height:34px;padding:6px 14px;font-size:13.5px;font-weight:600;box-shadow:0 1px 0 rgba(26,26,26,.12);transition:background .12s ease,box-shadow .12s ease,transform .05s ease}
body.admin .btn:hover{filter:none;background:color-mix(in srgb,var(--ss-primary) 88%,var(--ss-surface))}
body.admin .btn.secondary{background:var(--ss-surface);color:var(--ss-text);border:1px solid var(--ss-border-strong);box-shadow:0 1px 0 rgba(26,26,26,.06)}
body.admin .btn.secondary:hover{background:var(--ss-bg);border-color:var(--ss-muted-text)}
body.admin .btn.ghost{background:transparent;color:var(--ss-muted-text);border-color:transparent;box-shadow:none}
body.admin .btn.ghost:hover{background:var(--ss-bg);color:var(--ss-text)}
body.admin .btn.danger{background:#C4320A;color:#FFFFFF}
body.admin a{color:var(--ss-accent)}
body.admin .admin-nav a,body.admin .admin-sidebar-foot a{color:var(--a-sidebar-text)}
body.admin label{font-size:13px;font-weight:550}
body.admin input,body.admin select,body.admin textarea{background:var(--ss-surface);color:var(--ss-text);border:1px solid var(--ss-border-strong);border-radius:8px;min-height:34px;padding:6px 10px;font-size:13.5px}
body.admin input:hover,body.admin select:hover,body.admin textarea:hover{border-color:var(--ss-muted-text)}
body.admin input:focus,body.admin select:focus,body.admin textarea:focus{border-color:var(--ss-text);box-shadow:0 0 0 2px color-mix(in srgb,var(--ss-accent) 35%,transparent)}
body.admin input[type="checkbox"],body.admin input[type="radio"]{accent-color:#1A1A1A;min-height:0}
body.admin :focus-visible{outline:2px solid var(--ss-accent);outline-offset:2px}
/* Dense tables with status pills. */
body.admin table{font-size:13px}
body.admin th{background:var(--ss-bg);color:var(--ss-muted-text);font-size:11.5px;font-weight:600;text-transform:none;letter-spacing:0;padding:8px 12px;border-bottom:1px solid var(--ss-border)}
body.admin td{padding:9px 12px;border-bottom:1px solid var(--ss-border);vertical-align:middle}
body.admin tbody tr{transition:background .1s ease}
body.admin tbody tr:hover{background:color-mix(in srgb,var(--ss-bg) 65%,transparent)}
body.admin td img{border-radius:6px;border:1px solid var(--ss-border)}
body.admin .badge{background:var(--ss-success-bg);color:var(--ss-success);border-radius:999px;font-size:11.5px;font-weight:600;padding:2px 8px}
body.admin .badge.warn{background:var(--ss-warn-bg);color:var(--ss-warn)}
body.admin .badge.bad{background:var(--ss-danger-bg);color:var(--ss-danger)}
body.admin .badge.grey,body.admin .badge.off{background:#E3E3E3;color:#303030}
html[data-theme="dark"] body.admin .badge.grey,html[data-theme="dark"] body.admin .badge.off{background:#2E2E2E;color:#C9C9C9}
body.admin .badge.info{background:#E0EEFF;color:#003A8C}
html[data-theme="dark"] body.admin .badge.info{background:#12325E;color:#9CC8FF}
body.admin .badge.live{background:var(--ss-success-bg);color:var(--ss-success)}
body.admin .badge.test{background:var(--ss-warn-bg);color:var(--ss-warn)}
/* Tabs, filter/search bar, settings nav + grouped rows. */
body.admin .admin-tabs{border-bottom:1px solid var(--ss-border);gap:4px}
body.admin .admin-tabs a{font-size:13.5px;color:var(--ss-muted-text);padding:8px 12px;border-radius:8px 8px 0 0}
body.admin .admin-tabs a:hover{color:var(--ss-text);background:var(--ss-bg)}
body.admin .admin-tabs a.on{color:var(--ss-text);border-bottom-color:var(--ss-text);font-weight:650}
body.admin .filter-bar{gap:8px}
body.admin .filter-bar input[type="search"],body.admin .filter-bar input:not([type]){border-radius:8px;background:var(--ss-surface)}
body.admin .settings-layout{grid-template-columns:208px minmax(0,1fr);gap:20px}
body.admin .settings-subnav a{font-size:13.5px;font-weight:500;color:var(--ss-text);border-radius:8px;min-height:34px;padding:7px 10px}
@media (hover:hover){body.admin .settings-subnav a:hover{background:#E9E9E9;color:var(--ss-text)}}
body.admin .settings-subnav a.on{background:#E3E3E3;color:var(--ss-text);font-weight:650}
html[data-theme="dark"] body.admin .settings-subnav a.on{background:#2E2E2E}
html[data-theme="dark"] body.admin .settings-subnav a:hover{background:#262626}
body.admin .settings-section{scroll-margin-top:68px}
body.admin .settings-row{display:flex;align-items:center;gap:12px;padding:12px 4px;border-bottom:1px solid var(--ss-border);color:inherit;text-decoration:none}
body.admin .settings-row:last-child{border-bottom:0}
body.admin .settings-row:hover{background:var(--ss-bg)}
body.admin .settings-row .chev{margin-left:auto;color:var(--ss-muted-text);flex:none}
/* Dashboard KPI row, deltas, bars. */
body.admin .kpi-card{padding:14px 16px}
body.admin .kpi-label{font-size:12.5px;color:var(--ss-muted-text);font-weight:550}
body.admin .kpi-value{font-size:24px;font-weight:700}
body.admin .kpi-delta{background:none;padding:0;font-size:12.5px;color:var(--ss-success)}
body.admin .kpi-delta.down{background:none;color:var(--ss-danger)}
body.admin .kpi-delta.flat{background:none;color:var(--ss-muted-text)}
body.admin .sparkline polyline{stroke:#2C6ECB}
body.admin .sparkline circle{fill:#2C6ECB}
body.admin .funnel-row .bar{background:var(--ss-bg)}
body.admin .funnel-row .bar>span{background:#2C6ECB}
body.admin .progress{background:var(--ss-bg)}
body.admin .progress>span{background:#1A1A1A}
html[data-theme="dark"] body.admin .progress>span{background:#E3E3E3}
body.admin .onboarding-next{border:1px solid var(--ss-border);background:var(--ss-surface);border-radius:12px}
body.admin .seg{background:var(--ss-bg);border-color:var(--ss-border);border-radius:8px}
body.admin .cmdk{border-radius:12px;border-color:var(--ss-border)}
body.admin .cmdk-item[aria-selected="true"]{background:var(--ss-bg)}
body.admin .empty-disc{background:var(--ss-bg);color:var(--ss-muted-text)}
body.admin .checkline{background:var(--ss-warn-bg);border-color:color-mix(in srgb,var(--ss-warn) 40%,transparent)}
body.admin .theme-card{border-radius:12px}
body.admin .theme-card.current{border-color:var(--ss-text);box-shadow:0 0 0 1px var(--ss-text)}
body.admin .palette-row.on{border-color:var(--ss-text);background:var(--ss-bg)}
body.admin .admin-bottom-nav{background:var(--ss-surface);border-top:1px solid var(--ss-border)}
body.admin .admin-bottom-nav .on{color:var(--ss-text)}
body.admin .admin-bottom-nav .on::before{background:var(--ss-text)}
body.admin .ss-toast{background:#1A1A1A;color:#FFFFFF;border-radius:10px;box-shadow:var(--ss-shadow-lg)}
.ss-skeleton{border-radius:8px;background:linear-gradient(90deg,var(--ss-bg) 25%,color-mix(in srgb,var(--ss-border) 70%,transparent) 50%,var(--ss-bg) 75%);background-size:200% 100%;animation:ss-shimmer 1.4s ease infinite;min-height:14px}
@keyframes ss-shimmer{to{background-position:-200% 0}}
.simple-shell{background:#F1F1F1}
.simple-card{background:#FFFFFF;border:1px solid #E3E3E3;border-radius:12px;box-shadow:0 1px 0 rgba(26,26,26,.06)}
.simple-brand{color:#1A1A1A}
@media (max-width:920px){
  body.admin .admin-shell{grid-template-columns:minmax(0,1fr)}
  body.admin .admin-sidebar{width:min(280px,86vw)}
  body.admin main.admin-main{padding:16px 14px 110px}
  body.admin .admin-topbar{padding:6px 12px}
  body.admin .settings-layout{grid-template-columns:1fr}
  body.admin .settings-subnav{flex-direction:row;overflow-x:auto;background:color-mix(in srgb,var(--ss-bg) 94%,transparent)}
  body.admin .settings-subnav a{white-space:nowrap;border:1px solid var(--ss-border);background:var(--ss-surface)}
  body.admin .settings-subnav a.on{background:#E3E3E3}
}
`;


// ---------- v0.11 brand + components ----------

/** Shelfstack mark: three shelf planks + one amber book in an ink tile. */
export function logoMark(size = 36): string {
  return `<svg class="logo-mark" width="${size}" height="${size}" viewBox="0 0 48 48" role="img" aria-label="shelfstack" focusable="false"><rect width="48" height="48" rx="11" fill="#1A1A1A"/><rect x="10" y="13" width="28" height="3.4" rx="1.7" fill="#FFFFFF"/><rect x="10" y="23" width="28" height="3.4" rx="1.7" fill="#FFFFFF"/><rect x="10" y="33" width="28" height="3.4" rx="1.7" fill="#FFFFFF"/><rect x="29" y="15.5" width="5.4" height="7.5" rx="1.2" fill="#4ADE80" transform="rotate(9 31.7 19.2)"/><rect x="14" y="25.5" width="4.6" height="7.5" rx="1.2" fill="#FAF7F0" opacity=".55"/></svg>`;
}

export const FAVICON_LINK = `<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 48 48'%3E%3Crect width='48' height='48' rx='11' fill='%231A1A1A'/%3E%3Crect x='10' y='13' width='28' height='3.4' rx='1.7' fill='%23FFFFFF'/%3E%3Crect x='10' y='23' width='28' height='3.4' rx='1.7' fill='%23FFFFFF'/%3E%3Crect x='10' y='33' width='28' height='3.4' rx='1.7' fill='%23FFFFFF'/%3E%3Crect x='29' y='15.5' width='5.4' height='7.5' rx='1.2' fill='%234ADE80' transform='rotate(9 31.7 19.2)'/%3E%3C/svg%3E">`;

/** One icon system: 24 grid, stroke 1.8, round caps. */
export const ICON_PATHS: Record<string, string> = {
  search: `<circle cx="11" cy="11" r="7"/><path d="m20.5 20.5-4.6-4.6"/>`,
  sun: `<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.4M12 19.1v2.4M2.5 12h2.4M19.1 12h2.4M5 5l1.7 1.7M17.3 17.3 19 19M19 5l-1.7 1.7M6.7 17.3 5 19"/>`,
  moon: `<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z"/>`,
  contrast: `<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none"/>`,
  plus: `<path d="M12 5v14M5 12h14"/>`,
  copy: `<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>`,
  download: `<path d="M12 4v11M7 11l5 5 5-5M4.5 20h15"/>`,
  mail: `<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 7l8.5 6 8.5-6"/>`,
  key: `<circle cx="8" cy="15.5" r="4.5"/><path d="M11.3 12.2 20 3.5M16.5 7l3 3"/>`,
  check: `<path d="M4.5 12.5 9.5 17.5 19.5 6.5"/>`,
  alert: `<path d="M12 4 2.8 20h18.4z"/><path d="M12 10v4.5"/><circle cx="12" cy="17.4" r=".6" fill="currentColor"/>`,
  box: `<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>`,
  chart: `<path d="M4 20h17"/><path d="M7 20v-6M12 20V5M17 20v-9"/>`,
  shield: `<path d="M12 3l7 2.8V12c0 4.4-3 7.4-7 9-4-1.6-7-4.6-7-9V5.8z"/><path d="M9 11.8l2.2 2.2L15.5 9.5"/>`,
  lock: `<rect x="5" y="11" width="14" height="9.5" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>`,
  bolt: `<path d="M13 2.5 4.5 14H11l-1 7.5L18.5 10H12z"/>`,
  arrow: `<path d="M4.5 12h15M14 6l6 6-6 6"/>`,
  external: `<path d="M14 4h6v6M20 4L11 13M19 13.5V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5.5"/>`,
  logout: `<path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3"/>`,
  menu: `<path d="M4 7h16M4 12h16M4 17h16"/>`,
  grid: `<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>`,
  receipt: `<path d="M6 3h12v18l-2-1.6L14 21l-2-1.6L10 21l-2-1.6L6 21z"/><path d="M9 8h6M9 12h6"/>`,
  tag: `<path d="M20.6 13.4 11 3H4v7l9.6 10.4a2 2 0 0 0 2.8 0l4.2-4.2a2 2 0 0 0 0-2.8z"/><circle cx="8" cy="7.5" r="1.4"/>`,
  database: `<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>`,
  inbox: `<path d="M3.5 13.5 6 5h12l2.5 8.5V19a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19z"/><path d="M3.5 13.5H9l1.2 2h3.6l1.2-2h5.5"/>`,
  star: `<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z"/>`,
  book: `<path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.7A1.7 1.7 0 0 0 5 19.7z"/><path d="M5 18V4.5M19 18v3H6.5A1.5 1.5 0 0 1 5 19.5"/>`,
};

export function icon(name: string, size = 18): string {
  const inner = ICON_PATHS[name] ?? ICON_PATHS.box;
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${inner}</svg>`;
}

/** Empty state: icon disc + title + why + CTA tiers. */
export function emptyState(opts: {
  icon?: string;
  title: string;
  why: string;
  ctaHref?: string;
  ctaLabel?: string;
  secondaryHref?: string;
  secondaryLabel?: string;
}): string {
  return `<div class="empty-state"><div class="empty-disc" aria-hidden="true">${icon(opts.icon ?? "inbox", 26)}</div>
    <h3>${esc(opts.title)}</h3><p class="empty-why">${esc(opts.why)}</p>
    ${opts.ctaHref && opts.ctaLabel ? `<div class="empty-actions"><a class="btn" href="${esc(opts.ctaHref)}">${esc(opts.ctaLabel)}</a>${opts.secondaryHref && opts.secondaryLabel ? `<a class="btn secondary" href="${esc(opts.secondaryHref)}">${esc(opts.secondaryLabel)}</a>` : ""}</div>` : ""}
  </div>`;
}

/** Status dot-pill, sentence case. */
export function statusPill(status: string): string {
  const label = status.replace(/_/g, " ").replace(/^./, (ch) => ch.toUpperCase());
  const cls =
    ["paid", "active", "ready", "sent", "delivered", "completed", "confirmed"].includes(status) ? ""
    : ["pending", "draft", "processing", "queued", "trial"].includes(status) ? "warn"
    : ["refunded", "failed", "bounced", "revoked", "expired"].includes(status) ? "bad"
    : "grey";
  return `<span class="badge ${cls}"><span class="dot" aria-hidden="true"></span>${esc(label)}</span>`;
}



/** Shared tab bar (v0.14 IA): one page, one job. Tabs are plain links
 * (?tab=...) so they work without JS, deep-link, and survive refresh.
 * Panels rendered in the same form use data-tab-panel + the admin UX
 * script; index/detail/configure/report splits render server-side. */
export function adminTabs(opts: {
  base: string;
  current: string;
  tabs: Array<{ key: string; label: string; count?: number; href?: string }>;
  label?: string;
}): string {
  const links = opts.tabs.map((t) => {
    const href = t.href ?? (t.key ? `${opts.base}?tab=${encodeURIComponent(t.key)}` : opts.base);
    const on = t.key === opts.current;
    return `<a href="${esc(href)}" class="${on ? "on" : ""}"${on ? ' aria-current="page"' : ""} data-tab-link="${esc(t.key)}">${esc(t.label)}${t.count !== undefined ? `<span class="tab-count">${t.count}</span>` : ""}</a>`;
  }).join("");
  return `<nav class="admin-tabs" aria-label="${esc(opts.label ?? "Sections")}">${links}</nav>`;
}

/** Validates a ?tab= value against an allowlist (no 500s on junk). */
export function tabParam(raw: string | undefined, allowed: string[], fallback = ""): string {
  return raw && allowed.includes(raw) ? raw : fallback;
}

// Versioned external stylesheet: base CSS is served from
// /assets/shelfstack.css?v=<content hash> with immutable caching, so
// page styling never depends on the per-request CSP nonce. (Root
// cause of the "unstyled PDP after admin save" bug: an ETag 304
// revalidation paired a fresh CSP nonce header with the cached body
// carrying the old nonce, and the browser blocked the inline style
// element. External CSS + no HTML 304s removes that class entirely.)
function cssContentHash(css: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < css.length; i++) {
    const ch = css.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  return h1.toString(36) + h2.toString(36);
}
export const CSS_VERSION = cssContentHash(BASE_CSS);
export const STYLESHEET_LINK =
  `<link rel="stylesheet" href="/assets/shelfstack.css?v=${CSS_VERSION}">`;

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
  /** Checkout: slim header, no distractions. */
  minimalChrome?: boolean;
  /**
   * Sensitive surface (checkout, thank-you, download, funnel):
   * owner custom code/JS/CSS, GTM, GA4 and every pixel (Meta,
   * preset, custom) are stripped, whatever the caller passed.
   * PCI SAQ-A posture: no third-party/owner script near payment
   * or delivery. Server-side purchase events still fire.
   */
  sensitive?: boolean;
}): string {
  if (opts.sensitive) {
    opts = {
      ...opts,
      pixelId: "",
      integrations: undefined,
      metaEmailHash: undefined,
      theme: opts.theme
        ? { ...opts.theme, customJs: "", customJsEnabled: false, customCss: "" }
        : opts.theme,
    };
  }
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
    : `<span class="creator-avatar" style="width:38px;height:38px;font-size:17px" aria-hidden="true">${esc((opts.storeName.trim().charAt(0) || "S").toUpperCase())}</span><span>${esc(opts.storeName)}</span>`;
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
<meta name="theme-color" content="#FFFFFF">${FAVICON_LINK}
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
${STYLESHEET_LINK}${theme ? `<style>${themeCssVars(theme)}</style>` : ""}${theme?.customCss ? `<style>${theme.customCss}</style>` : ""}${opts.integrations?.head ?? ""}${opts.extraHead ?? ""}
</head><body${theme ? ` class="theme-${esc(theme.themeId)}" data-button-style="${esc(theme.buttonStyle)}" data-header-style="${esc(theme.headerStyle)}" data-card-style="${esc(theme.cardStyle)}" data-density="${esc(theme.density)}"` : ""}>
${opts.integrations?.bodyStart ?? ""}
<a class="skip-link" href="#main">Skip to content</a>
${announcement}${opts.announcementCountdownHtml ?? ""}
<header class="site"><div class="wrap"><a class="logo" href="/" aria-label="${esc(opts.storeName)} home">${logo}</a>${opts.minimalChrome ? `<span class="muted" style="display:inline-flex;align-items:center;gap:7px;font-weight:600">${icon("lock", 16)}Secure checkout</span>` : ""}</div></header>
${opts.body}
<footer class="site">
<nav aria-label="Policies">${(opts.footerPageLinks ?? []).map((pg) => `<a href="/pages/${esc(pg.slug)}">${esc(pg.title)}</a>`).join("")}${policyFooterLinks()}</nav>
${theme?.footerText ? `${esc(theme.footerText).replaceAll("\n", "<br>")}<br>` : "Secure checkout · Instant digital delivery<br>"}Powered by <span class="wordmark">shelfstack</span></footer>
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
  // ---- mobile drawer (scrim, inert, focus trap, scroll-lock) ----
  var menuBtns = document.querySelectorAll('[data-admin-menu-btn]');
  var sidebar = document.querySelector('[data-admin-sidebar]');
  var scrim = document.querySelector('[data-admin-scrim]');
  var mainCol = document.querySelector('.admin-main-col');
  var lastFocus = null;
  function setDrawer(open){
    if (!sidebar) return;
    sidebar.classList.toggle('open', open);
    document.body.classList.toggle('nav-open', open);
    if (scrim) scrim.classList.toggle('show', open);
    menuBtns.forEach(function(b){ b.setAttribute('aria-expanded', open ? 'true' : 'false'); });
    if (mainCol) { if (open) mainCol.setAttribute('inert',''); else mainCol.removeAttribute('inert'); }
    if (open) {
      lastFocus = document.activeElement;
      var first = sidebar.querySelector('a,button');
      if (first) first.focus();
    } else if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  menuBtns.forEach(function(b){
    b.addEventListener('click', function(){ setDrawer(!sidebar.classList.contains('open')); });
  });
  if (scrim) scrim.addEventListener('click', function(){ setDrawer(false); });
  if (sidebar) {
    sidebar.addEventListener('click', function(e){
      if (e.target.closest('a') && window.innerWidth <= 920) setDrawer(false);
    });
    sidebar.addEventListener('keydown', function(e){
      if (e.key === 'Escape') { setDrawer(false); return; }
      if (e.key !== 'Tab' || !sidebar.classList.contains('open')) return;
      var items = Array.prototype.filter.call(
        sidebar.querySelectorAll('a[href],button:not([disabled]),summary'),
        function(el){ return el.offsetParent !== null; });
      if (!items.length) return;
      var first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
  }
  // ---- dark-mode tri-state toggle (system -> light -> dark) ----
  var themeBtn = document.querySelector('[data-theme-toggle]');
  function currentTheme(){
    var m = document.cookie.match(/(?:^|; )shelfstack_admin_theme=(system|light|dark)/);
    return m ? m[1] : (document.documentElement.getAttribute('data-theme') || 'system');
  }
  function paintThemeBtn(mode){
    if (!themeBtn) return;
    themeBtn.setAttribute('aria-label', 'Admin theme: ' + mode + '. Activate to change.');
    themeBtn.setAttribute('title', 'Theme: ' + mode);
    themeBtn.querySelectorAll('[data-theme-icon]').forEach(function(el){
      el.style.display = el.getAttribute('data-theme-icon') === mode ? '' : 'none';
    });
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      var dark = mode === 'dark' || (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
      meta.setAttribute('content', dark ? '#0B1220' : '#FFFFFF');
    }
  }
  paintThemeBtn(currentTheme());
  if (themeBtn) themeBtn.addEventListener('click', function(){
    var order = ['system','light','dark'];
    var next = order[(order.indexOf(currentTheme()) + 1) % 3];
    document.documentElement.setAttribute('data-theme', next);
    document.cookie = 'shelfstack_admin_theme=' + next + '; Path=/; Max-Age=31536000; SameSite=Lax' +
      (location.protocol === 'https:' ? '; Secure' : '');
    paintThemeBtn(next);
  });
  // ---- command palette ----
  var palette = document.querySelector('[data-cmdk]');
  var paletteInput = palette ? palette.querySelector('[data-cmdk-input]') : null;
  var paletteItems = palette ? Array.prototype.slice.call(palette.querySelectorAll('[data-cmdk-item]')) : [];
  var paletteEmpty = palette ? palette.querySelector('[data-cmdk-empty]') : null;
  var selected = 0;
  function visibleItems(){ return paletteItems.filter(function(el){ return !el.hidden; }); }
  function paintSelection(){
    var vis = visibleItems();
    paletteItems.forEach(function(el){ el.setAttribute('aria-selected','false'); });
    if (vis.length) {
      selected = Math.max(0, Math.min(selected, vis.length - 1));
      vis[selected].setAttribute('aria-selected','true');
      vis[selected].scrollIntoView({ block: 'nearest' });
      if (paletteInput) paletteInput.setAttribute('aria-activedescendant', vis[selected].id);
    }
    if (paletteEmpty) paletteEmpty.hidden = vis.length > 0;
  }
  function filterPalette(){
    var q = (paletteInput.value || '').trim().toLowerCase();
    paletteItems.forEach(function(el){
      el.hidden = q !== '' && (el.getAttribute('data-cmdk-search') || '').indexOf(q) === -1;
    });
    selected = 0;
    paintSelection();
  }
  function openPalette(){
    if (!palette || palette.open) return;
    paletteInput.value = '';
    filterPalette();
    if (palette.showModal) palette.showModal(); else palette.setAttribute('open','');
    paletteInput.focus();
  }
  function closePalette(){
    if (!palette) return;
    if (palette.close) palette.close(); else palette.removeAttribute('open');
  }
  document.querySelectorAll('[data-cmdk-open]').forEach(function(b){
    b.addEventListener('click', openPalette);
  });
  document.addEventListener('keydown', function(e){
    if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      if (palette && palette.open) closePalette(); else openPalette();
    }
  });
  if (palette) {
    paletteInput.addEventListener('input', filterPalette);
    paletteInput.addEventListener('keydown', function(e){
      var vis = visibleItems();
      if (e.key === 'ArrowDown') { e.preventDefault(); selected = Math.min(selected + 1, vis.length - 1); paintSelection(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); selected = Math.max(selected - 1, 0); paintSelection(); }
      else if (e.key === 'Enter') { e.preventDefault(); if (vis[selected]) vis[selected].click(); }
      else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
    });
    palette.addEventListener('click', function(e){ if (e.target === palette) closePalette(); });
    paletteItems.forEach(function(el, i){
      el.addEventListener('mouseenter', function(){
        var vis = visibleItems();
        var idx = vis.indexOf(el);
        if (idx >= 0) { selected = idx; paintSelection(); }
      });
      el.addEventListener('click', function(){ closePalette(); });
    });
  }
  // ---- secret field show-typed toggles ----
  document.querySelectorAll('[data-secret-show]').forEach(function(btn){
    btn.addEventListener('click', function(){
      var input = document.getElementById(btn.getAttribute('data-secret-show') || '');
      if (!input) return;
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? 'Hide' : 'Show';
    });
  });
  // ---- settings subnav scroll-spy ----
  var subnav = document.querySelector('[data-settings-subnav]');
  if (subnav && 'IntersectionObserver' in window) {
    var links = {};
    subnav.querySelectorAll('a[href^="#"]').forEach(function(a){ links[a.getAttribute('href').slice(1)] = a; });
    var spy = new IntersectionObserver(function(entries){
      entries.forEach(function(en){
        if (en.isIntersecting && links[en.target.id]) {
          subnav.querySelectorAll('a').forEach(function(a){ a.classList.remove('on'); });
          links[en.target.id].classList.add('on');
        }
      });
    }, { rootMargin: '-20% 0px -70% 0px' });
    Object.keys(links).forEach(function(id){
      var el = document.getElementById(id);
      if (el) spy.observe(el);
    });
  }
  // ---- in-form tab panels (editor tabs keep one POST intact) ----
  var tabLinks = document.querySelectorAll('[data-tab-link]');
  var tabPanels = document.querySelectorAll('[data-tab-panel]');
  if (tabPanels.length) {
    // Only links whose key has a panel are managed here; cross-page tab bars
    // (e.g. API keys / Webhooks / Demo) keep their server-rendered state.
    var panelKeys = {};
    tabPanels.forEach(function(el){
      (el.getAttribute('data-tab-panel') || '').split(' ').forEach(function(k){ panelKeys[k] = true; });
    });
    var managedLinks = Array.prototype.filter.call(tabLinks, function(a){
      return panelKeys[a.getAttribute('data-tab-link')];
    });
    var applyTab = function(key){
      tabPanels.forEach(function(el){
        var keys = (el.getAttribute('data-tab-panel') || '').split(' ');
        el.hidden = keys.indexOf(key) === -1;
      });
      managedLinks.forEach(function(a){
        var on = a.getAttribute('data-tab-link') === key;
        a.classList.toggle('on', on);
        if (on) a.setAttribute('aria-current','page'); else a.removeAttribute('aria-current');
      });
    };
    tabLinks.forEach(function(a){
      a.addEventListener('click', function(e){
        var key = a.getAttribute('data-tab-link');
        var hasPanel = Array.prototype.some.call(tabPanels, function(el){
          return (el.getAttribute('data-tab-panel') || '').split(' ').indexOf(key) !== -1;
        });
        if (!hasPanel) return; // server-rendered tab: follow the link
        e.preventDefault();
        applyTab(key);
        try {
          var u = new URL(location.href);
          if (key) u.searchParams.set('tab', key); else u.searchParams.delete('tab');
          history.replaceState(null, '', u.toString());
        } catch (err) {}
      });
    });
    var initial = new URLSearchParams(location.search).get('tab') || '';
    var known = Array.prototype.some.call(tabPanels, function(el){
      return (el.getAttribute('data-tab-panel') || '').split(' ').indexOf(initial) !== -1;
    });
    var serverOn = managedLinks.filter(function(a){ return a.classList.contains('on'); })[0];
    applyTab(known ? initial : (serverOn ? serverOn.getAttribute('data-tab-link') : (managedLinks[0] ? managedLinks[0].getAttribute('data-tab-link') : '')));
  }
  // ---- dismissible blocks (remembered per browser) ----
  document.querySelectorAll('[data-dismiss-key]').forEach(function(el){
    var key = 'shelfstack_dismissed_' + el.getAttribute('data-dismiss-key');
    try { if (localStorage.getItem(key) === '1') el.hidden = true; } catch (e) {}
    el.querySelectorAll('[data-dismiss]').forEach(function(btn){
      btn.addEventListener('click', function(ev){
        ev.preventDefault(); ev.stopPropagation();
        el.hidden = true;
        try { localStorage.setItem(key, '1'); } catch (e) {}
      });
    });
  });
  // ---- copy buttons (slug, keys, links) ----
  document.querySelectorAll('[data-copy]').forEach(function(btn){
    btn.addEventListener('click', function(){
      var target = document.querySelector(btn.getAttribute('data-copy') || '');
      var text = target ? (target.value !== undefined ? target.value : target.textContent) : '';
      function done(){
        var old = btn.getAttribute('aria-label') || '';
        btn.setAttribute('aria-label', 'Copied');
        setTimeout(function(){ btn.setAttribute('aria-label', old); }, 1600);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function(){});
      } else if (target && target.select) { target.select(); document.execCommand('copy'); done(); }
    });
  });
  // ---- toast / flash from ?saved=1 / ?msg= / ?error= ----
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
  // ---- dirty state: unsaved warning + sticky save bars ----
  var dirtyForms = new Set();
  document.querySelectorAll('form[data-unsaved-warn]').forEach(function(f){
    function markDirty(){
      dirtyForms.add(f);
      f.querySelectorAll('[data-dirty-bar]').forEach(function(bar){ bar.hidden = false; });
      var note = f.querySelector('[data-dirty-note]');
      if (note) note.textContent = 'Unsaved changes';
    }
    f.addEventListener('input', markDirty);
    f.addEventListener('change', markDirty);
  });
  window.addEventListener('beforeunload', function(e){
    if (dirtyForms.size) { e.preventDefault(); e.returnValue = ''; }
  });
  document.querySelectorAll('form').forEach(function(f){
    f.addEventListener('submit', function(e){
      if (e.defaultPrevented) return;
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
  promotions: `<path d="M20.6 13.4 11 3H4v7l9.6 10.4a2 2 0 0 0 2.8 0l4.2-4.2a2 2 0 0 0 0-2.8z"/><circle cx="8" cy="7.5" r="1.4"/>`,
  inventory: `<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>`,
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
      ["coupons", "/admin/coupons", "Discount codes"],
      ["promotions", "/admin/promotions", "Automatic discounts"],
      ["inventory", "/admin/inventory", "Inventory"],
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
  coupons: "Codes buyers type at checkout. Automatic offers live under Automatic discounts.",
  promotions: "Offers that apply on their own: spend tiers, payment offers, stacking and limits. Typed codes live under Discount codes.",
  inventory: "Opt-in stock per product: SKU/GTIN, reservations, low-stock alerts and the movement ledger.",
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
  /** Store name shown in the sidebar/topbar; defaults to "Shelfstack". */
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
  const navLink = ([key, href, label]: [string, string, string]) =>
    `<a href="${href}" class="${opts.active === key ? "active" : ""}"${opts.active === key ? ' aria-current="page"' : ""}>${adminIcon(key)}<span>${esc(label)}</span><span data-nav-badge="${key}"></span></a>`;
  const nav = ADMIN_NAV.map((section) => {
    const links = section.links.map(navLink).join("");
    const collapsible = section.group === "Configure" || section.group === "System";
    if (!collapsible) {
      return `<div class="admin-nav-group"><h2>${esc(section.group)}</h2><nav class="admin-nav" aria-label="${esc(section.group)}">${links}</nav></div>`;
    }
    const containsActive = section.links.some(([key]) => key === opts.active);
    return `<details class="admin-nav-group" ${containsActive ? "open" : ""}><summary>${esc(section.group)}</summary><nav class="admin-nav" aria-label="${esc(section.group)}">${links}</nav></details>`;
  }).join("");
  // Command palette: every admin page + key actions.
  const palettePages = ADMIN_NAV.flatMap((section) =>
    section.links.map(([key, href, label]) => ({ key, href, label, group: section.group })),
  );
  const paletteActions: Array<{ href: string; label: string; group: string; iconName: string }> = [
    { href: "/admin/products/new", label: "New product", group: "Action", iconName: "plus" },
    { href: "/admin/coupons", label: "New coupon", group: "Action", iconName: "tag" },
    { href: "/admin/promotions/new", label: "New promotion", group: "Action", iconName: "tag" },
    { href: "/admin/inventory", label: "Inventory", group: "Action", iconName: "box" },
    { href: "/", label: "View store", group: "Action", iconName: "external" },
    { href: "/admin/data", label: "Backup & export", group: "Action", iconName: "database" },
    { href: "/admin/settings#payments", label: "Payment settings", group: "Action", iconName: "receipt" },
    { href: "/admin/settings#email", label: "Email settings", group: "Action", iconName: "mail" },
  ];
  const paletteItems = [
    ...paletteActions.map((a, i) =>
      `<li><a class="cmdk-item" id="cmdk-a${i}" role="option" aria-selected="false" data-cmdk-item data-cmdk-search="${esc((a.label + " " + a.group).toLowerCase())}" href="${a.href}"${a.href === "/" ? ' target="_blank" rel="noopener"' : ""}>${icon(a.iconName, 18)}<span>${esc(a.label)}</span><span class="cmdk-group">${esc(a.group)}</span></a></li>`),
    ...palettePages.map((pg, i) =>
      `<li><a class="cmdk-item" id="cmdk-p${i}" role="option" aria-selected="false" data-cmdk-item data-cmdk-search="${esc((pg.label + " " + pg.group).toLowerCase())}" href="${pg.href}">${adminIcon(pg.key)}<span>${esc(pg.label)}</span><span class="cmdk-group">${esc(pg.group)}</span></a></li>`),
    `<li><form method="post" action="/admin/logout" style="margin:0"><button class="cmdk-item" id="cmdk-logout" role="option" aria-selected="false" data-cmdk-item data-cmdk-search="log out sign out" type="submit">${icon("logout", 18)}<span>Log out</span><span class="cmdk-group">Action</span></button></form></li>`,
  ].join("");
  const bottomNav = [
    ["dashboard", "/admin", "Dashboard"],
    ["products", "/admin/products", "Products"],
    ["orders", "/admin/orders", "Orders"],
    ["analytics", "/admin/analytics", "Analytics"],
  ] as Array<[string, string, string]>;
  return `<!doctype html>
<html lang="en" data-theme="system"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#FFFFFF">${FAVICON_LINK}
<title>${esc(opts.title)} · shelfstack admin</title>
${STYLESHEET_LINK}<style>${RICH_TEXT_EDITOR_CSS}</style>
</head><body class="admin">
<a class="skip-link" href="#main">Skip to content</a>
<div class="admin-shell">
<aside class="admin-sidebar" data-admin-sidebar id="admin-sidebar" aria-label="Admin navigation">
  <a class="admin-brand" href="/admin">${logoMark(34)}<span><span class="admin-brand-name">${esc(storeName)}</span><span class="admin-brand-sub" style="display:block"><span class="wordmark">shelfstack</span> admin</span></span></a>
  ${nav}
  <div class="admin-sidebar-foot">
    <a href="/" target="_blank" rel="noopener">${icon("external", 18)}<span>View store</span></a>
    <form method="post" action="/admin/logout"><button type="submit">${icon("logout", 18)}<span>Log out</span></button></form>
    ${opts.version ? `<div class="admin-version">shelfstack v${esc(opts.version)}</div>` : ""}
  </div>
</aside>
<div class="admin-scrim" data-admin-scrim aria-hidden="true"></div>
<div class="admin-main-col">
<header class="admin-topbar">
  <button type="button" class="icon-btn" data-admin-menu-btn aria-expanded="false" aria-controls="admin-sidebar" aria-label="Open navigation" style="display:none" data-mobile-only>${icon("menu", 18)}</button>
  <div class="store-identity"><span class="store-avatar" aria-hidden="true">${esc((storeName.trim().charAt(0) || "S").toUpperCase())}</span><span class="store-name">${esc(storeName)}</span><!--ss-mode-pill--></div>
  <button type="button" class="cmdk-trigger" data-cmdk-open aria-haspopup="dialog" aria-label="Search admin pages and actions (Command K)">${icon("search", 16)}<span class="cmdk-hint">Search pages and actions…</span><kbd>⌘K</kbd></button>
  <div class="admin-topbar-actions">
    <button type="button" class="icon-btn" data-theme-toggle aria-label="Admin theme: system. Activate to change." title="Theme: system"><span data-theme-icon="system">${icon("contrast", 18)}</span><span data-theme-icon="light" style="display:none">${icon("sun", 18)}</span><span data-theme-icon="dark" style="display:none">${icon("moon", 18)}</span></button>
    <a class="btn secondary small" href="/" target="_blank" rel="noopener">View store</a>
  </div>
</header>
<nav class="admin-breadcrumb" aria-label="Breadcrumb" style="padding:14px 28px 0;max-width:1220px;margin:0 auto;width:100%"><a href="/admin">Admin</a><span class="sep" aria-hidden="true">/</span><span class="current" aria-current="page">${esc(opts.title)}</span></nav>
<main class="admin-main" id="main" tabindex="-1">
<div class="admin-page-head"><div><h1>${esc(opts.title)}</h1>${purpose ? `<p class="admin-page-purpose">${esc(purpose)}</p>` : ""}</div>${opts.actionHtml ? `<div class="admin-page-action">${opts.actionHtml}</div>` : ""}</div>
${opts.body}
</main>
</div>
</div>
<nav class="admin-bottom-nav" aria-label="Primary">
  ${bottomNav.map(([key, href, label]) => `<a href="${href}" class="${opts.active === key ? "on" : ""}"${opts.active === key ? ' aria-current="page"' : ""}>${adminIcon(key)}<span>${label}</span></a>`).join("")}
  <button type="button" data-admin-menu-btn aria-expanded="false" aria-controls="admin-sidebar" aria-label="More admin pages">${icon("grid", 21)}<span>More</span></button>
</nav>
<dialog class="cmdk" data-cmdk aria-label="Search admin pages and actions">
  <div class="cmdk-head">${icon("search", 18)}<input type="search" data-cmdk-input placeholder="Search pages and actions…" aria-label="Search admin pages and actions" role="combobox" aria-expanded="true" aria-controls="cmdk-list" autocomplete="off"><kbd style="font-size:11.5px;color:var(--ss-muted-text)">esc</kbd></div>
  <ul class="cmdk-list" id="cmdk-list" role="listbox" aria-label="Results">${paletteItems}</ul>
  <p class="cmdk-empty" data-cmdk-empty hidden>No matches. Try "orders", "settings" or "new product".</p>
  <div class="cmdk-foot"><span>↑↓ navigate</span><span>↵ open</span><span>esc close</span></div>
</dialog>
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
<meta name="theme-color" content="#FFFFFF">${FAVICON_LINK}
<title>${esc(title)}</title>${STYLESHEET_LINK}
</head><body>
<a class="skip-link" href="#main">Skip to content</a>
<main class="simple-shell" id="main" tabindex="-1">
<a class="simple-brand" href="/" aria-label="shelfstack home">${logoMark(52)}<span class="wordmark" style="font-size:21px">shelfstack</span></a>
<div class="simple-card">${body}</div>
</main>
${body.includes("data-password-field") ? PASSWORD_UX_SCRIPT : ""}
</body></html>`;
}
