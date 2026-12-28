// Milestone E: integrations — GA4, Search Console/Bing verification,
// Meta Pixel + CAPI, GTM, preset pixels (TikTok/Pinterest/Snapchat/X),
// custom code blocks and custom pixels, integration health log.
//
// Consent model (existing banner, one Accept/Decline choice):
// - necessary: always runs (verification metas, custom code/pixels
//   the owner marked necessary).
// - analytics + marketing: run after Accept, or immediately when
//   the owner disabled the consent banner. Decline keeps them off.
// - GA4 and GTM load immediately but with Consent Mode v2 defaults
//   set to denied; Accept sends a consent update granting
//   analytics_storage/ad_storage/ad_user_data/ad_personalization.
//   This is Google's documented pattern and preserves the previous
//   behaviour for every other destination (load only after Accept).
//
// CSP: known pixel domains are allow-listed only when the matching
// integration is configured. Owner custom code (and script-type
// custom pixels) are the documented exception path: enabling them
// relaxes script-src/img-src/connect-src to https: — never *, only
// while explicitly enabled, with an admin warning + audit log.

import { Env, esc, getSettings, sha256Hex } from "./core";
import { getComplianceSettings } from "./compliance";

export const INTEGRATION_SETTING_KEYS = [
  "ga4_measurement_id",
  "ga4_api_secret", // secret (encrypted, masked)
  "google_site_verification",
  "bing_site_verification",
  "meta_pixel_id",
  "meta_capi_token", // secret
  "meta_test_event_code",
  "meta_advanced_matching",
  "gtm_container_id",
  "tiktok_pixel_id",
  "pinterest_tag_id",
  "snapchat_pixel_id",
  "x_pixel_id",
  "custom_code_head",
  "custom_code_body_start",
  "custom_code_footer",
  "custom_code_enabled",
  "custom_code_consent_category",
  "cf_image_resizing_enabled",
];

export type ConsentCategory = "necessary" | "analytics" | "marketing";
export const INTEGRATION_EVENTS = [
  "page_view",
  "view_item",
  "begin_checkout",
  "add_payment_info",
  "purchase",
] as const;
export type IntegrationEvent = (typeof INTEGRATION_EVENTS)[number];

export interface CustomPixel {
  id: string;
  name: string;
  kind: "script" | "image";
  snippet: string;
  image_url: string;
  events: string;
  consent_category: ConsentCategory;
  enabled: number;
}

export interface IntegrationConfig {
  ga4MeasurementId: string;
  ga4ApiSecretSet: boolean;
  googleSiteVerification: string;
  bingSiteVerification: string;
  metaPixelId: string;
  metaCapiTokenSet: boolean;
  metaTestEventCode: string;
  metaAdvancedMatching: boolean;
  gtmContainerId: string;
  tiktokPixelId: string;
  pinterestTagId: string;
  snapchatPixelId: string;
  xPixelId: string;
  customCodeHead: string;
  customCodeBodyStart: string;
  customCodeFooter: string;
  customCodeEnabled: boolean;
  customCodeCategory: ConsentCategory;
  cfImageResizing: boolean;
  customPixels: CustomPixel[];
}

const ID_PATTERNS: Record<string, { re: RegExp; label: string }> = {
  ga4_measurement_id: { re: /^G-[A-Z0-9]{4,20}$/i, label: "GA4 Measurement ID (looks like G-XXXXXXXXXX)" },
  gtm_container_id: { re: /^GTM-[A-Z0-9]{4,20}$/i, label: "GTM container ID (looks like GTM-XXXXXXX)" },
  meta_pixel_id: { re: /^\d{5,20}$/, label: "Meta Pixel ID (numbers only)" },
  tiktok_pixel_id: { re: /^[A-Za-z0-9]{8,40}$/, label: "TikTok Pixel ID" },
  pinterest_tag_id: { re: /^\d{5,20}$/, label: "Pinterest Tag ID (numbers only)" },
  snapchat_pixel_id: { re: /^[A-Za-z0-9-]{8,60}$/, label: "Snapchat Pixel ID" },
  x_pixel_id: { re: /^[A-Za-z0-9]{4,20}$/, label: "X (Twitter) Pixel ID" },
  google_site_verification: { re: /^[A-Za-z0-9_-]{10,120}$/, label: "Google Search Console verification token" },
  bing_site_verification: { re: /^[A-Za-z0-9_-]{10,120}$/, label: "Bing Webmaster verification token" },
  meta_test_event_code: { re: /^[A-Za-z0-9_-]{3,40}$/, label: "Meta test event code (looks like TEST12345)" },
};

// Validate integration IDs on save. Empty = integration off (valid).
// Returns an error message or null.
export function validateIntegrationIds(
  values: Record<string, string>,
): string | null {
  for (const [key, spec] of Object.entries(ID_PATTERNS)) {
    const value = (values[key] ?? "").trim();
    if (value && !spec.re.test(value)) {
      return `${spec.label} does not look right: "${value.slice(0, 40)}". Check the ID, or leave it blank to keep the integration off. Nothing was saved.`;
    }
  }
  return null;
}

export async function listCustomPixels(env: Env): Promise<CustomPixel[]> {
  const rows = await env.DB.prepare(
    "SELECT * FROM custom_pixels ORDER BY created_at, rowid",
  )
    .all<CustomPixel>()
    .catch(() => ({ results: [] as CustomPixel[] }));
  return rows.results;
}

export async function getIntegrations(env: Env): Promise<IntegrationConfig> {
  const [s, pixels] = await Promise.all([
    getSettings(env, INTEGRATION_SETTING_KEYS),
    listCustomPixels(env),
  ]);
  const category = s.custom_code_consent_category;
  return {
    ga4MeasurementId: (s.ga4_measurement_id || "").trim(),
    ga4ApiSecretSet: Boolean(s.ga4_api_secret),
    googleSiteVerification: (s.google_site_verification || "").trim(),
    bingSiteVerification: (s.bing_site_verification || "").trim(),
    metaPixelId: (s.meta_pixel_id || "").trim(),
    metaCapiTokenSet: Boolean(s.meta_capi_token),
    metaTestEventCode: (s.meta_test_event_code || "").trim(),
    metaAdvancedMatching: s.meta_advanced_matching === "1",
    gtmContainerId: (s.gtm_container_id || "").trim(),
    tiktokPixelId: (s.tiktok_pixel_id || "").trim(),
    pinterestTagId: (s.pinterest_tag_id || "").trim(),
    snapchatPixelId: (s.snapchat_pixel_id || "").trim(),
    xPixelId: (s.x_pixel_id || "").trim(),
    customCodeHead: s.custom_code_head || "",
    customCodeBodyStart: s.custom_code_body_start || "",
    customCodeFooter: s.custom_code_footer || "",
    customCodeEnabled: s.custom_code_enabled === "1",
    customCodeCategory:
      category === "necessary" || category === "marketing" ? category : "analytics",
    cfImageResizing: s.cf_image_resizing_enabled === "1",
    customPixels: pixels,
  };
}

export function anyIntegrationConfigured(cfg: IntegrationConfig): boolean {
  return Boolean(
    cfg.ga4MeasurementId || cfg.gtmContainerId || cfg.metaPixelId ||
    cfg.tiktokPixelId || cfg.pinterestTagId || cfg.snapchatPixelId ||
    cfg.xPixelId || cfg.googleSiteVerification || cfg.bingSiteVerification ||
    (cfg.customCodeEnabled &&
      (cfg.customCodeHead.trim() || cfg.customCodeBodyStart.trim() || cfg.customCodeFooter.trim())) ||
    cfg.customPixels.some((p) => p.enabled === 1),
  );
}

// True when owner code will run on the storefront and CSP must take
// the documented exception path (https: instead of an allowlist).
export function customCodeActive(cfg: IntegrationConfig): boolean {
  if (
    cfg.customCodeEnabled &&
    (cfg.customCodeHead.trim() || cfg.customCodeBodyStart.trim() || cfg.customCodeFooter.trim())
  ) {
    return true;
  }
  return cfg.customPixels.some((p) => p.enabled === 1 && p.kind === "script" && p.snippet.trim());
}

export interface CspExtras {
  script: string[];
  img: string[];
  connect: string[];
  frame: string[];
  customCode: boolean;
}

// CSP allowlist additions for the integrations actually configured.
export function integrationCspExtras(cfg: IntegrationConfig): CspExtras {
  const script = new Set<string>();
  const img = new Set<string>();
  const connect = new Set<string>();
  const frame = new Set<string>();
  if (cfg.ga4MeasurementId || cfg.gtmContainerId) {
    script.add("https://www.googletagmanager.com");
    img.add("https://www.googletagmanager.com");
    img.add("https://www.google-analytics.com");
    connect.add("https://www.google-analytics.com");
    connect.add("https://*.google-analytics.com");
    connect.add("https://*.analytics.google.com");
    connect.add("https://www.googletagmanager.com");
    frame.add("https://www.googletagmanager.com");
  }
  if (cfg.tiktokPixelId) {
    script.add("https://analytics.tiktok.com");
    img.add("https://analytics.tiktok.com");
    connect.add("https://analytics.tiktok.com");
  }
  if (cfg.pinterestTagId) {
    script.add("https://s.pinimg.com");
    img.add("https://ct.pinterest.com");
    connect.add("https://ct.pinterest.com");
  }
  if (cfg.snapchatPixelId) {
    script.add("https://sc-static.net");
    img.add("https://tr.snapchat.com");
    connect.add("https://tr.snapchat.com");
  }
  if (cfg.xPixelId) {
    script.add("https://static.ads-twitter.com");
    img.add("https://analytics.twitter.com");
    img.add("https://t.co");
    connect.add("https://analytics.twitter.com");
  }
  for (const pixel of cfg.customPixels) {
    if (pixel.enabled !== 1 || pixel.kind !== "image") continue;
    try {
      const url = new URL(pixel.image_url);
      if (url.protocol === "https:") img.add(url.origin);
    } catch {
      // Invalid image URL: nothing allow-listed, pixel will not load.
    }
  }
  return {
    script: [...script],
    img: [...img],
    connect: [...connect],
    frame: [...frame],
    customCode: customCodeActive(cfg),
  };
}

// Preconnect hints for configured integration domains.
export function integrationPreconnect(cfg: IntegrationConfig): string[] {
  const out: string[] = [];
  if (cfg.ga4MeasurementId || cfg.gtmContainerId) out.push("https://www.googletagmanager.com");
  if (cfg.tiktokPixelId) out.push("https://analytics.tiktok.com");
  if (cfg.pinterestTagId) out.push("https://s.pinimg.com");
  if (cfg.snapchatPixelId) out.push("https://sc-static.net");
  if (cfg.xPixelId) out.push("https://static.ads-twitter.com");
  return out;
}

// ---------- storefront snippets ----------

function inertBlock(html: string, placement: string): string {
  // Owner code held inert until consent: stored in a <template> so
  // nothing executes or loads, activated by the runtime on Accept.
  return `<template data-ss-custom-code="${placement}">${html.replaceAll("</template", "<\\/template")}</template>`;
}

export interface IntegrationSnippets {
  head: string; // verification metas + necessary custom head code / inert template
  bodyStart: string; // GTM noscript + custom body-start code
  footer: string; // custom footer code
  runtime: string; // consent-aware loader + __shelfstackEvent ("" when nothing configured)
  hasAny: boolean;
}

export function integrationSnippets(
  cfg: IntegrationConfig,
  consentEnabled: boolean,
): IntegrationSnippets {
  const head: string[] = [];
  if (cfg.googleSiteVerification) {
    head.push(`<meta name="google-site-verification" content="${esc(cfg.googleSiteVerification)}">`);
  }
  if (cfg.bingSiteVerification) {
    head.push(`<meta name="msvalidate.01" content="${esc(cfg.bingSiteVerification)}">`);
  }
  const customNecessary = cfg.customCodeEnabled && cfg.customCodeCategory === "necessary";
  const customGated = cfg.customCodeEnabled && cfg.customCodeCategory !== "necessary";
  if (cfg.customCodeEnabled && cfg.customCodeHead.trim()) {
    head.push(customNecessary ? cfg.customCodeHead : inertBlock(cfg.customCodeHead, "head"));
  }
  const bodyStart: string[] = [];
  if (cfg.gtmContainerId) {
    // GTM noscript iframe: only meaningful with JS off, but then
    // consent cannot be collected either — include it only when the
    // banner is disabled (owner opted out of consent gating).
    if (!consentEnabled) {
      bodyStart.push(
        `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=${esc(cfg.gtmContainerId)}" height="0" width="0" style="display:none;visibility:hidden" title="Google Tag Manager"></iframe></noscript>`,
      );
    }
  }
  if (cfg.customCodeEnabled && cfg.customCodeBodyStart.trim()) {
    bodyStart.push(customNecessary ? cfg.customCodeBodyStart : inertBlock(cfg.customCodeBodyStart, "body-start"));
  }
  const footer: string[] = [];
  if (cfg.customCodeEnabled && cfg.customCodeFooter.trim()) {
    footer.push(customNecessary ? cfg.customCodeFooter : inertBlock(cfg.customCodeFooter, "footer"));
  }
  void customGated;

  const hasRuntime = Boolean(
    cfg.ga4MeasurementId || cfg.gtmContainerId || cfg.tiktokPixelId ||
    cfg.pinterestTagId || cfg.snapchatPixelId || cfg.xPixelId ||
    cfg.metaPixelId ||
    cfg.customPixels.some((p) => p.enabled === 1) ||
    (cfg.customCodeEnabled && cfg.customCodeCategory !== "necessary"),
  );
  return {
    head: head.join("\n"),
    bodyStart: bodyStart.join("\n"),
    footer: footer.join("\n"),
    runtime: hasRuntime ? integrationsRuntimeScript(cfg, consentEnabled) : "",
    hasAny: anyIntegrationConfigured(cfg),
  };
}

// The consent-aware runtime. Defines window.__shelfstackEvent(name,
// data) mapping the five standard events to every configured
// destination, plus window.__shelfstackIdentify(email) for Meta
// advanced matching. Meta itself is loaded by the existing pixel
// loader in html.ts (window.__shelfstackPixel); this runtime feeds
// it the standard events so dedup/eventID behaviour is unchanged.
function integrationsRuntimeScript(
  cfg: IntegrationConfig,
  consentEnabled: boolean,
): string {
  const clientConfig = {
    ga4: cfg.ga4MeasurementId,
    gtm: cfg.gtmContainerId,
    meta: cfg.metaPixelId,
    metaAdvancedMatching: cfg.metaAdvancedMatching,
    tiktok: cfg.tiktokPixelId,
    pinterest: cfg.pinterestTagId,
    snapchat: cfg.snapchatPixelId,
    x: cfg.xPixelId,
    consentEnabled,
    customCodeCategory: cfg.customCodeEnabled ? cfg.customCodeCategory : "",
    customPixels: cfg.customPixels
      .filter((p) => p.enabled === 1)
      .map((p) => ({
        name: p.name,
        kind: p.kind,
        snippet: p.kind === "script" ? p.snippet : "",
        imageUrl: p.kind === "image" ? p.image_url : "",
        events: p.events.split(",").map((e) => e.trim()).filter(Boolean),
        category: p.consent_category,
      })),
  };
  const json = JSON.stringify(clientConfig).replaceAll("<", "\\u003c");
  return `<script>
(function(){
  var cfg = ${json};
  function consent(){ return window.__shelfstackConsent ? __shelfstackConsent() : (cfg.consentEnabled ? null : 'accepted'); }
  function accepted(){ return consent() === 'accepted'; }
  function categoryAllowed(cat){
    if (cat === 'necessary') return true;
    return accepted();
  }

  // ---- GA4 + GTM: load now, Consent Mode v2 defaults denied ----
  window.dataLayer = window.dataLayer || [];
  function gtag(){ dataLayer.push(arguments); }
  window.gtag = window.gtag || gtag;
  var consentState = accepted() ? 'granted' : 'denied';
  if (cfg.ga4 || cfg.gtm) {
    gtag('consent', 'default', {
      ad_storage: consentState, ad_user_data: consentState,
      ad_personalization: consentState, analytics_storage: consentState,
      wait_for_update: 500
    });
    gtag('js', new Date());
  }
  if (cfg.ga4) {
    var gs = document.createElement('script');
    gs.async = true;
    gs.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(cfg.ga4);
    document.head.appendChild(gs);
    gtag('config', cfg.ga4, { send_page_view: false });
  }
  if (cfg.gtm) {
    (function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});
    var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';
    j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;
    f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer',cfg.gtm);
  }
  function grantGoogleConsent(){
    if (cfg.ga4 || cfg.gtm) {
      gtag('consent', 'update', {
        ad_storage: 'granted', ad_user_data: 'granted',
        ad_personalization: 'granted', analytics_storage: 'granted'
      });
    }
  }

  // ---- Consent-gated preset pixels ----
  var loaded = {};
  var queue = [];
  function loadScript(src){
    var el = document.createElement('script');
    el.async = true; el.src = src;
    document.head.appendChild(el);
  }
  function loadPixels(){
    if (cfg.tiktok && !loaded.tiktok) {
      loaded.tiktok = true;
      window.ttq = window.ttq || [];
      var methods = ['page','track','identify','instances','debug','on','off','once','ready','alias','group','enableCookie','disableCookie'];
      methods.forEach(function(m){ if (!ttq[m]) ttq[m] = function(){ ttq.push([m].concat([].slice.call(arguments))); }; });
      ttq.load = function(id){ ttq._i = ttq._i || {}; ttq._i[id] = []; ttq._t = ttq._t || {}; ttq._t[id] = +new Date(); loadScript('https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=' + encodeURIComponent(id) + '&lib=ttq'); };
      ttq.load(cfg.tiktok);
      ttq.page();
    }
    if (cfg.pinterest && !loaded.pinterest) {
      loaded.pinterest = true;
      window.pintrk = window.pintrk || function(){ window.pintrk.queue.push([].slice.call(arguments)); };
      window.pintrk.queue = window.pintrk.queue || [];
      window.pintrk.version = '3.0';
      loadScript('https://s.pinimg.com/ct/core.js');
      pintrk('load', cfg.pinterest);
      pintrk('page');
    }
    if (cfg.snapchat && !loaded.snapchat) {
      loaded.snapchat = true;
      window.snaptr = window.snaptr || function(){ window.snaptr.handleRequest ? window.snaptr.handleRequest.apply(window.snaptr, arguments) : window.snaptr.queue.push(arguments); };
      window.snaptr.queue = window.snaptr.queue || [];
      loadScript('https://sc-static.net/scevent.min.js');
      snaptr('init', cfg.snapchat);
      snaptr('track', 'PAGE_VIEW');
    }
    if (cfg.x && !loaded.x) {
      loaded.x = true;
      window.twq = window.twq || function(){ window.twq.exe ? window.twq.exe.apply(window.twq, arguments) : window.twq.queue.push(arguments); };
      window.twq.version = '1.1';
      window.twq.queue = [];
      loadScript('https://static.ads-twitter.com/uwt.js');
      twq('config', cfg.x);
    }
  }

  // ---- Custom code + custom pixels ----
  var customActivated = false;
  function activateCustomCode(){
    if (customActivated) return;
    if (cfg.customCodeCategory && !categoryAllowed(cfg.customCodeCategory)) return;
    customActivated = true;
    document.querySelectorAll('template[data-ss-custom-code]').forEach(function(tpl){
      var placement = tpl.getAttribute('data-ss-custom-code');
      var holder = document.createElement('div');
      holder.innerHTML = tpl.innerHTML;
      var target = placement === 'head' ? document.head : document.body;
      Array.prototype.slice.call(holder.childNodes).forEach(function(node){
        if (node.tagName === 'SCRIPT') {
          var el = document.createElement('script');
          Array.prototype.slice.call(node.attributes).forEach(function(attr){ el.setAttribute(attr.name, attr.value); });
          if (document.currentScript && document.currentScript.nonce) el.nonce = document.currentScript.nonce;
          el.textContent = node.textContent;
          target.appendChild(el);
        } else {
          target.appendChild(node);
        }
      });
      tpl.remove();
    });
  }
  var firedScriptPixels = {};
  function fireCustomPixels(eventName, data){
    (cfg.customPixels || []).forEach(function(pixel, idx){
      if (pixel.events.indexOf(eventName) === -1) return;
      if (!categoryAllowed(pixel.category)) {
        if (consent() !== 'declined') queue.push({ custom: idx, eventName: eventName, data: data });
        return;
      }
      if (pixel.kind === 'image' && pixel.imageUrl) {
        var img = new Image(1, 1);
        img.alt = '';
        img.src = pixel.imageUrl.replace(/\\{\\{event\\}\\}/g, encodeURIComponent(eventName)) +
          (pixel.imageUrl.indexOf('?') === -1 ? '?' : '&') + 'ss_event=' + encodeURIComponent(eventName) +
          (data && data.value ? '&ss_value=' + encodeURIComponent(data.value) : '') +
          (data && data.currency ? '&ss_currency=' + encodeURIComponent(data.currency) : '');
      } else if (pixel.kind === 'script' && pixel.snippet) {
        var el = document.createElement('script');
        if (document.currentScript && document.currentScript.nonce) el.nonce = document.currentScript.nonce;
        el.textContent = 'window.__shelfstackCustomEvent = ' +
          JSON.stringify({ name: eventName, data: data || {} }).replace(/</g, '\\\\u003c') + ';\\n' + pixel.snippet;
        document.body.appendChild(el);
        firedScriptPixels[idx] = true;
      }
    });
  }

  // ---- Standard event mapping ----
  var META_EVENTS = { view_item: 'ViewContent', begin_checkout: 'InitiateCheckout', add_payment_info: 'AddPaymentInfo', purchase: 'Purchase' };
  var TIKTOK_EVENTS = { view_item: 'ViewContent', begin_checkout: 'InitiateCheckout', add_payment_info: 'AddPaymentInfo', purchase: 'CompletePayment' };
  var PINTEREST_EVENTS = { view_item: 'pagevisit', begin_checkout: 'checkout', add_payment_info: 'checkout', purchase: 'checkout' };
  var SNAP_EVENTS = { view_item: 'VIEW_CONTENT', begin_checkout: 'START_CHECKOUT', add_payment_info: 'ADD_BILLING', purchase: 'PURCHASE' };
  function dispatch(name, data){
    data = data || {};
    var value = typeof data.value === 'number' ? data.value : undefined;
    var currency = data.currency || undefined;
    var items = data.items || [];
    // GA4 (Consent Mode governs storage; events are cookieless pings while denied)
    if (cfg.ga4) {
      gtag('event', name, {
        currency: currency, value: value, items: items,
        transaction_id: data.transaction_id || undefined
      });
    }
    // GTM dataLayer
    if (cfg.gtm) {
      dataLayer.push({ event: name, ecommerce: { currency: currency, value: value, items: items, transaction_id: data.transaction_id || undefined } });
    }
    // Meta via the existing consent-gated loader (page_view = its PageView)
    if (cfg.meta && META_EVENTS[name] && window.__shelfstackPixel) {
      var metaData = { value: value, currency: currency };
      if (items.length) {
        metaData.content_ids = items.map(function(i){ return i.item_id; });
        metaData.content_type = 'product';
        metaData.num_items = items.length;
      }
      if (data.event_id) __shelfstackPixel('track', META_EVENTS[name], metaData, { eventID: data.event_id });
      else __shelfstackPixel('track', META_EVENTS[name], metaData);
    }
    // Preset pixels are consent-gated: queue until Accept, drop on Decline.
    if (!accepted()) {
      if (consent() !== 'declined' && name !== 'page_view') queue.push({ eventName: name, data: data });
    } else {
      loadPixels();
      if (cfg.tiktok && window.ttq && TIKTOK_EVENTS[name]) {
        ttq.track(TIKTOK_EVENTS[name], { value: value, currency: currency,
          contents: items.map(function(i){ return { content_id: i.item_id, content_name: i.item_name, price: i.price, quantity: i.quantity || 1 }; }) });
      }
      if (cfg.pinterest && window.pintrk && PINTEREST_EVENTS[name]) {
        pintrk('track', PINTEREST_EVENTS[name], { value: value, currency: currency,
          line_items: items.map(function(i){ return { product_id: i.item_id, product_name: i.item_name, product_price: i.price, product_quantity: i.quantity || 1 }; }) });
      }
      if (cfg.snapchat && window.snaptr && SNAP_EVENTS[name]) {
        snaptr('track', SNAP_EVENTS[name], { price: value, currency: currency,
          item_ids: items.map(function(i){ return i.item_id; }) });
      }
      if (cfg.x && window.twq && name === 'purchase') {
        twq('track', 'Purchase', { value: value, currency: currency,
          contents: items.map(function(i){ return { content_id: i.item_id, content_name: i.item_name, price: i.price, quantity: i.quantity || 1 }; }) });
      }
    }
    fireCustomPixels(name, data);
  }
  window.__shelfstackEvent = dispatch;

  // Meta advanced matching: hashed email, only when the owner
  // enabled it AND the visitor accepted consent.
  window.__shelfstackIdentify = function(email){
    if (!cfg.meta || !cfg.metaAdvancedMatching || !accepted() || !email) return;
    if (!window.crypto || !crypto.subtle) return;
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(email).trim().toLowerCase()))
      .then(function(buf){
        var hex = Array.prototype.map.call(new Uint8Array(buf), function(b){ return b.toString(16).padStart(2, '0'); }).join('');
        if (window.__shelfstackPixel) __shelfstackPixel('init', cfg.meta, { em: hex });
      }).catch(function(){});
  };
  if (window.__shelfstackMetaEmailHash && cfg.meta && cfg.metaAdvancedMatching && accepted() && window.__shelfstackPixel) {
    __shelfstackPixel('init', cfg.meta, { em: window.__shelfstackMetaEmailHash });
  }

  function onAccept(){
    grantGoogleConsent();
    loadPixels();
    activateCustomCode();
    var pending = queue; queue = [];
    pending.forEach(function(item){
      if (item.custom !== undefined) {
        var pixel = (cfg.customPixels || [])[item.custom];
        if (pixel) fireCustomPixels(item.eventName, item.data);
      } else {
        dispatch(item.eventName, item.data);
      }
    });
  }
  if (accepted()) {
    grantGoogleConsent();
    loadPixels();
    activateCustomCode();
  } else {
    var btn = document.getElementById('shelfstack-consent-accept');
    if (btn) btn.addEventListener('click', function(){ setTimeout(onAccept, 0); });
    var declineBtn = document.getElementById('shelfstack-consent-decline');
    if (declineBtn) declineBtn.addEventListener('click', function(){ queue = []; });
  }
  // Page view for GA4/GTM/custom pixels (Meta/TikTok/Pinterest/Snap
  // fire their own page view on load; X config covers it).
  dispatch('page_view', {});
  // Drain events queued by body inline scripts (head stubs), in order.
  (window.__shelfstackEventQueue || []).forEach(function(args){ dispatch(args[0], args[1]); });
  window.__shelfstackEventQueue = [];
  (window.__shelfstackIdentifyQueue || []).forEach(function(args){ window.__shelfstackIdentify(args[0]); });
  window.__shelfstackIdentifyQueue = [];
})();
</script>`;
}

// ---------- server-side purchase dispatch + health log ----------

export async function logIntegrationEvent(
  env: Env,
  destination: string,
  eventName: string,
  orderId: string | null,
  status: string,
  detail = "",
): Promise<void> {
  try {
    await env.DB.prepare(
      "INSERT INTO integration_event_log (id, destination, event_name, order_id, status, detail) VALUES (?, ?, ?, ?, ?, ?)",
    )
      .bind(crypto.randomUUID(), destination, eventName, orderId, status, detail.slice(0, 300))
      .run();
  } catch {
    // Health logging must never break order completion (e.g. table
    // missing before migration 0007 on an upgrading install).
  }
}

export interface PurchaseOrder {
  id: string;
  order_number: string;
  email: string;
  total_minor: number;
  currency: string;
  consent_given: number | null;
  ga_client_id?: string;
  gateway?: string;
}

// Server-side Purchase to Meta CAPI (deduped with the browser Pixel
// by event_id = order id) and GA4 Measurement Protocol. Consent:
// with the banner enabled, only buyers who accepted are measured.
// In TEST MODE nothing is sent — the dispatch is logged as
// test_mode so the health panel still shows the wiring works.
export async function dispatchServerPurchase(
  env: Env,
  order: PurchaseOrder,
): Promise<void> {
  const cfg = await getIntegrations(env).catch(() => null);
  if (!cfg) return;
  const metaConfigured = Boolean(cfg.metaPixelId && cfg.metaCapiTokenSet);
  const ga4Configured = Boolean(cfg.ga4MeasurementId && cfg.ga4ApiSecretSet);
  if (!metaConfigured && !ga4Configured) return;

  const compliance = await getComplianceSettings(env);
  const consentOk = !compliance.consentBannerEnabled || order.consent_given === 1;
  const settings = await getSettings(env, ["test_mode", "meta_capi_token", "ga4_api_secret"]);
  const testMode = settings.test_mode === "1" || order.gateway === "test";

  const items = await env.DB.prepare(
    "SELECT product_id, title_snapshot, price_minor, quantity FROM order_items WHERE order_id = ?",
  )
    .bind(order.id)
    .all<{ product_id: string | null; title_snapshot: string; price_minor: number; quantity: number }>()
    .catch(() => ({ results: [] as Array<{ product_id: string | null; title_snapshot: string; price_minor: number; quantity: number }> }));

  if (!consentOk) {
    if (metaConfigured) await logIntegrationEvent(env, "meta_capi", "Purchase", order.id, "skipped_consent", "buyer did not accept consent");
    if (ga4Configured) await logIntegrationEvent(env, "ga4_mp", "purchase", order.id, "skipped_consent", "buyer did not accept consent");
    return;
  }
  if (testMode) {
    if (metaConfigured) await logIntegrationEvent(env, "meta_capi", "Purchase", order.id, "test_mode", "TEST MODE on — event logged, not sent");
    if (ga4Configured) await logIntegrationEvent(env, "ga4_mp", "purchase", order.id, "test_mode", "TEST MODE on — event logged, not sent");
    return;
  }

  if (metaConfigured) {
    try {
      const body: Record<string, unknown> = {
        data: [
          {
            event_name: "Purchase",
            event_time: Math.floor(Date.now() / 1000),
            event_id: order.id,
            action_source: "website",
            user_data: { em: [await sha256Hex(order.email.trim().toLowerCase())] },
            custom_data: {
              currency: order.currency,
              value: order.total_minor / 100,
              order_id: order.order_number,
              content_ids: items.results.map((i) => i.product_id).filter(Boolean),
              content_type: "product",
              num_items: items.results.reduce((n, i) => n + i.quantity, 0),
            },
          },
        ],
      };
      if (cfg.metaTestEventCode) body.test_event_code = cfg.metaTestEventCode;
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(cfg.metaPixelId)}/events?access_token=${encodeURIComponent(settings.meta_capi_token)}`,
        {
          method: "POST",
          signal: AbortSignal.timeout(15000),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      await logIntegrationEvent(
        env, "meta_capi", "Purchase", order.id,
        res.ok ? "sent" : "failed",
        res.ok ? "CAPI accepted the event" : `Meta returned HTTP ${res.status}`,
      );
    } catch (err) {
      await logIntegrationEvent(env, "meta_capi", "Purchase", order.id, "failed", err instanceof Error ? err.message : "network error");
    }
  }

  if (ga4Configured) {
    try {
      // client_id joins the browser GA4 user when captured at
      // checkout; otherwise a stable pseudonymous id from the order
      // (event still counts, attribution is weaker — documented).
      const clientId =
        order.ga_client_id || `ss.${(await sha256Hex(order.email.trim().toLowerCase())).slice(0, 24)}`;
      const res = await fetch(
        `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(cfg.ga4MeasurementId)}&api_secret=${encodeURIComponent(settings.ga4_api_secret)}`,
        {
          method: "POST",
          signal: AbortSignal.timeout(15000),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            client_id: clientId,
            events: [
              {
                name: "purchase",
                params: {
                  transaction_id: order.order_number,
                  currency: order.currency,
                  value: order.total_minor / 100,
                  items: items.results.map((i) => ({
                    item_id: i.product_id ?? i.title_snapshot,
                    item_name: i.title_snapshot,
                    price: i.price_minor / 100,
                    quantity: i.quantity,
                  })),
                },
              },
            ],
          }),
        },
      );
      await logIntegrationEvent(
        env, "ga4_mp", "purchase", order.id,
        res.ok ? "sent" : "failed",
        res.ok ? "Measurement Protocol accepted the event" : `GA4 returned HTTP ${res.status}`,
      );
    } catch (err) {
      await logIntegrationEvent(env, "ga4_mp", "purchase", order.id, "failed", err instanceof Error ? err.message : "network error");
    }
  }
}

export interface IntegrationHealth {
  destination: string;
  label: string;
  configured: boolean;
  serverEvents: boolean;
  lastStatus: string;
  lastAt: string;
  lastDetail: string;
}

export async function integrationHealth(
  env: Env,
  cfg: IntegrationConfig,
): Promise<IntegrationHealth[]> {
  const rows = await env.DB.prepare(
    `SELECT destination, status, detail, created_at FROM integration_event_log
     WHERE id IN (SELECT id FROM integration_event_log l2
                  WHERE l2.destination = integration_event_log.destination
                  ORDER BY created_at DESC, rowid DESC LIMIT 1)`,
  )
    .all<{ destination: string; status: string; detail: string; created_at: string }>()
    .catch(() => ({ results: [] as Array<{ destination: string; status: string; detail: string; created_at: string }> }));
  const latest = new Map(rows.results.map((r) => [r.destination, r]));
  const entry = (
    destination: string,
    label: string,
    configured: boolean,
    serverEvents: boolean,
  ): IntegrationHealth => {
    const last = latest.get(destination);
    return {
      destination,
      label,
      configured,
      serverEvents,
      lastStatus: last?.status ?? "",
      lastAt: last?.created_at ?? "",
      lastDetail: last?.detail ?? "",
    };
  };
  return [
    entry("ga4_mp", "Google Analytics 4 (browser + Measurement Protocol)", Boolean(cfg.ga4MeasurementId), cfg.ga4ApiSecretSet),
    entry("meta_capi", "Meta Pixel + Conversions API", Boolean(cfg.metaPixelId), cfg.metaCapiTokenSet),
    entry("gtm", "Google Tag Manager", Boolean(cfg.gtmContainerId), false),
    entry("tiktok", "TikTok Pixel", Boolean(cfg.tiktokPixelId), false),
    entry("pinterest", "Pinterest Tag", Boolean(cfg.pinterestTagId), false),
    entry("snapchat", "Snapchat Pixel", Boolean(cfg.snapchatPixelId), false),
    entry("x", "X (Twitter) Pixel", Boolean(cfg.xPixelId), false),
    entry("search_console", "Google Search Console verification", Boolean(cfg.googleSiteVerification), false),
    entry("bing", "Bing Webmaster verification", Boolean(cfg.bingSiteVerification), false),
    entry("custom_code", "Custom code blocks", cfg.customCodeEnabled, false),
    entry(
      "custom_pixels",
      `Custom pixels (${cfg.customPixels.filter((p) => p.enabled === 1).length} enabled)`,
      cfg.customPixels.some((p) => p.enabled === 1),
      false,
    ),
  ];
}
