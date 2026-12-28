// Milestone D: theme, testimonials, countdown timers, conversion
// settings, SEO helpers and edge-cache plumbing.
//
// Compliance stance (also shown in admin + docs): testimonials and
// countdowns are owner-controlled tools. Nothing is seeded — no fake
// reviews, no default countdown. Owners should only publish genuine
// reviews they have permission to use, and countdowns should reflect
// a real offer end. The owner is responsible for how they use them.

import {
  Env,
  KV_MIRROR_KEYS,
  esc,
  getSettings,
  HTML_CACHE_BUILD,
  hmacSha256Hex,
  kvMirrorGet,
  kvMirrorSet,
  sha256Hex,
  timingSafeEqual,
} from "./core";
import { getIntegrations, integrationCspExtras } from "./integrations";

// ---------- theme ----------

export const THEME_SETTING_KEYS = [
  "theme_id",
  "theme_palette",
  "theme_heading_font",
  "theme_radius",
  "theme_button_style",
  "theme_header_style",
  "theme_card_style",
  "theme_density",
  "theme_logo_key",
  "theme_primary_color",
  "theme_accent_color",
  "theme_background_color",
  "theme_text_color",
  "theme_font",
  "announcement_enabled",
  "announcement_text",
  "announcement_link",
  "footer_text",
  "store_tagline",
  "custom_css",
  "custom_js",
  "custom_js_enabled",
  "aggregate_rating_enabled",
  "exit_intent_enabled",
  "exit_intent_coupon",
  "exit_intent_headline",
  "exit_intent_text",
  "social_proof_enabled",
  "social_proof_threshold",
  "robots_txt",
  "cache_version",
];

// System font stacks only: no external font dependency by default, so
// the storefront makes zero third-party requests for typography.
export const FONT_STACKS: Record<string, { label: string; stack: string }> = {
  system: {
    label: "System (default)",
    stack: "system-ui,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif",
  },
  serif: {
    label: "Serif (Georgia)",
    stack: "Georgia,'Times New Roman',Times,serif",
  },
  humanist: {
    label: "Humanist (Verdana)",
    stack: "Verdana,Geneva,Tahoma,sans-serif",
  },
  geometric: {
    label: "Geometric (Futura / Avenir)",
    stack: "Futura,'Avenir Next',Avenir,'Century Gothic',sans-serif",
  },
  rounded: {
    label: "Rounded",
    stack: "ui-rounded,'SF Pro Rounded',system-ui,sans-serif",
  },
  mono: {
    label: "Monospace",
    stack: "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace",
  },
};


// ---------- storefront themes + palettes (v0.14) ----------
// A theme is layout + typography (body class theme-<id> in html.ts);
// a palette is a curated colour set applied in one click. Switching
// theme or palette never touches products, content or custom CSS:
// colours live in the same theme_*_color settings the customizer
// edits, so a palette is just a starting point the owner can tweak.
export interface ThemePalette {
  id: string;
  label: string;
  primary: string;
  accent: string;
  background: string;
  text: string;
}
export interface StoreTheme {
  id: string;
  label: string;
  blurb: string;
  headingFont: string;
  font: string;
  radius: string;
  buttonStyle: string;
  headerStyle: string;
  cardStyle: string;
  density: string;
  palettes: ThemePalette[];
}
export const STORE_THEMES: StoreTheme[] = [
  {
    id: "classic", label: "Classic",
    blurb: "Warm, trustworthy shop counter. Serif headlines, soft cards.",
    headingFont: "serif", font: "system", radius: "soft",
    buttonStyle: "solid", headerStyle: "standard", cardStyle: "shadow", density: "comfortable",
    palettes: [
      { id: "classic-ochre", label: "Ochre paper", primary: "#1c1917", accent: "#92400e", background: "#faf7f0", text: "#1c1917" },
      { id: "classic-forest", label: "Forest", primary: "#14532d", accent: "#166534", background: "#f7faf5", text: "#14231a" },
      { id: "classic-navy", label: "Navy", primary: "#1e3a5f", accent: "#1d4ed8", background: "#f6f8fc", text: "#16233a" },
      { id: "classic-plum", label: "Plum", primary: "#581c4b", accent: "#9d2c7a", background: "#fdf6fa", text: "#2b1225" },
      { id: "classic-clay", label: "Clay", primary: "#7c2d12", accent: "#c2410c", background: "#fdf8f4", text: "#2a1810" },
    ],
  },
  {
    id: "minimal", label: "Minimal",
    blurb: "Quiet, gallery-like. Narrow column, lots of white space.",
    headingFont: "system", font: "system", radius: "sharp",
    buttonStyle: "solid", headerStyle: "minimal", cardStyle: "flat", density: "comfortable",
    palettes: [
      { id: "minimal-mono", label: "Mono", primary: "#111111", accent: "#111111", background: "#ffffff", text: "#171717" },
      { id: "minimal-slate", label: "Slate", primary: "#0f172a", accent: "#4338ca", background: "#f8fafc", text: "#0f172a" },
      { id: "minimal-sage", label: "Sage", primary: "#365314", accent: "#4d7c0f", background: "#fbfdf8", text: "#1c2611" },
      { id: "minimal-sand", label: "Sand", primary: "#44403c", accent: "#78716c", background: "#faf9f7", text: "#292524" },
      { id: "minimal-night", label: "Night", primary: "#e2e8f0", accent: "#a5b4fc", background: "#0b1220", text: "#e2e8f0" },
    ],
  },
  {
    id: "bold", label: "Bold",
    blurb: "Loud launch energy. Heavy headlines, hard shadows, big buttons.",
    headingFont: "geometric", font: "system", radius: "sharp",
    buttonStyle: "solid", headerStyle: "standard", cardStyle: "bordered", density: "compact",
    palettes: [
      { id: "bold-volt", label: "Volt", primary: "#111111", accent: "#d97706", background: "#fffbeb", text: "#111111" },
      { id: "bold-cobalt", label: "Cobalt", primary: "#1e40af", accent: "#2563eb", background: "#eff6ff", text: "#0b1c3f" },
      { id: "bold-crimson", label: "Crimson", primary: "#991b1b", accent: "#dc2626", background: "#fff7f7", text: "#2b0d0d" },
      { id: "bold-lime", label: "Lime punch", primary: "#1a2e05", accent: "#65a30d", background: "#f7fee7", text: "#1a2e05" },
      { id: "bold-violet", label: "Violet", primary: "#4c1d95", accent: "#7c3aed", background: "#f5f3ff", text: "#22104a" },
    ],
  },
  {
    id: "editorial", label: "Editorial",
    blurb: "Magazine feel. Serif type, ruled lines, reading-first pages.",
    headingFont: "serif", font: "serif", radius: "sharp",
    buttonStyle: "outline", headerStyle: "centered", cardStyle: "flat", density: "comfortable",
    palettes: [
      { id: "editorial-ink", label: "Ink & cream", primary: "#1c1917", accent: "#92400e", background: "#fcfaf5", text: "#1c1917" },
      { id: "editorial-burgundy", label: "Burgundy", primary: "#5b1220", accent: "#881337", background: "#fdf8f8", text: "#2b1015" },
      { id: "editorial-teal", label: "Deep teal", primary: "#134e4a", accent: "#0f766e", background: "#f6fbfb", text: "#102826" },
      { id: "editorial-ochre", label: "Ochre", primary: "#713f12", accent: "#a16207", background: "#fefce8", text: "#2b2008" },
      { id: "editorial-charcoal", label: "Charcoal", primary: "#27272a", accent: "#52525b", background: "#fafafa", text: "#18181b" },
    ],
  },
];
export const THEME_IDS = STORE_THEMES.map((t) => t.id);
export function storeTheme(id: string): StoreTheme {
  return STORE_THEMES.find((t) => t.id === id) ?? STORE_THEMES[0];
}
export function themePalette(themeId: string, paletteId: string): ThemePalette | null {
  return storeTheme(themeId).palettes.find((pl) => pl.id === paletteId) ?? null;
}
export const RADIUS_OPTIONS: Record<string, { label: string; radius: string; btnRadius: string }> = {
  sharp: { label: "Sharp (4px)", radius: "4px", btnRadius: "4px" },
  soft: { label: "Soft (12px)", radius: "12px", btnRadius: "8px" },
  round: { label: "Round (20px)", radius: "20px", btnRadius: "999px" },
};
export const BUTTON_STYLES = ["solid", "outline", "pill"];
export const HEADER_STYLES = ["standard", "centered", "minimal"];
export const CARD_STYLES = ["shadow", "bordered", "flat"];
export const DENSITIES = ["comfortable", "compact"];

export interface ThemeSettings {
  themeId: string;
  palette: string;
  headingFont: string;
  headingFontStack: string;
  radius: string;
  buttonStyle: string;
  headerStyle: string;
  cardStyle: string;
  density: string;
  logoKey: string;
  primary: string;
  accent: string;
  background: string;
  text: string;
  font: string;
  fontStack: string;
  announcementEnabled: boolean;
  announcementText: string;
  announcementLink: string;
  footerText: string;
  tagline: string;
  customCss: string;
  customJs: string;
  customJsEnabled: boolean;
  aggregateRatingEnabled: boolean;
  exitIntentEnabled: boolean;
  exitIntentCoupon: string;
  exitIntentHeadline: string;
  exitIntentText: string;
  socialProofEnabled: boolean;
  socialProofThreshold: number;
  robotsTxt: string;
  cacheVersion: string;
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function validHexColor(value: string, fallback: string): string {
  return HEX_RE.test((value ?? "").trim()) ? value.trim().toLowerCase() : fallback;
}

// Only same-site paths or http(s) URLs may be linked from the
// announcement bar; javascript:/data: links are dropped.
export function safeLink(value: string): string {
  const v = (value ?? "").trim();
  if (!v) return "";
  if (v.startsWith("/") && !v.startsWith("//")) return v;
  try {
    const url = new URL(v);
    if (url.protocol === "https:" || url.protocol === "http:") return v;
  } catch {
    return "";
  }
  return "";
}

export async function getTheme(env: Env): Promise<ThemeSettings> {
  const s = await getSettings(env, THEME_SETTING_KEYS);
  const font = FONT_STACKS[s.theme_font] ? s.theme_font : "system";
  const themeId = THEME_IDS.includes(s.theme_id) ? s.theme_id : "classic";
  const headingFont = FONT_STACKS[s.theme_heading_font]
    ? s.theme_heading_font
    : storeTheme(themeId).headingFont;
  const threshold = Math.round(Number(s.social_proof_threshold));
  return {
    themeId,
    palette: s.theme_palette || "",
    headingFont,
    headingFontStack: FONT_STACKS[headingFont].stack,
    radius: RADIUS_OPTIONS[s.theme_radius] ? s.theme_radius : storeTheme(themeId).radius,
    buttonStyle: BUTTON_STYLES.includes(s.theme_button_style) ? s.theme_button_style : storeTheme(themeId).buttonStyle,
    headerStyle: HEADER_STYLES.includes(s.theme_header_style) ? s.theme_header_style : storeTheme(themeId).headerStyle,
    cardStyle: CARD_STYLES.includes(s.theme_card_style) ? s.theme_card_style : storeTheme(themeId).cardStyle,
    density: DENSITIES.includes(s.theme_density) ? s.theme_density : storeTheme(themeId).density,
    logoKey: s.theme_logo_key || "",
    primary: validHexColor(s.theme_primary_color, "#1c1917"),
    accent: validHexColor(s.theme_accent_color, "#92400e"),
    background: validHexColor(s.theme_background_color, "#faf9f7"),
    text: validHexColor(s.theme_text_color, "#1c1917"),
    font,
    fontStack: FONT_STACKS[font].stack,
    announcementEnabled: s.announcement_enabled === "1",
    announcementText: s.announcement_text || "",
    announcementLink: safeLink(s.announcement_link || ""),
    footerText: s.footer_text || "",
    tagline: s.store_tagline || "",
    // Sanitised again on the way out: defence in depth if a value was
    // written straight into the settings table.
    customCss: sanitizeCustomCss(s.custom_css || "").css,
    customJs: s.custom_js || "",
    customJsEnabled: s.custom_js_enabled === "1",
    aggregateRatingEnabled: s.aggregate_rating_enabled === "1",
    exitIntentEnabled: s.exit_intent_enabled === "1",
    exitIntentCoupon: (s.exit_intent_coupon || "").trim().toUpperCase(),
    exitIntentHeadline: s.exit_intent_headline || "",
    exitIntentText: s.exit_intent_text || "",
    socialProofEnabled: s.social_proof_enabled === "1",
    socialProofThreshold:
      Number.isFinite(threshold) && threshold > 0 ? threshold : 25,
    robotsTxt: s.robots_txt || "",
    cacheVersion: s.cache_version || "1",
  };
}

// WCAG relative-luminance contrast ratio between two #rrggbb colours.
export function contrastRatio(a: string, b: string): number {
  const lum = (hex: string) => {
    const channels = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Foreground that stays readable on the primary colour (buttons,
// announcement bar): whichever of near-black / white contrasts more.
export function onPrimaryColor(primary: string): string {
  return contrastRatio(primary, "#ffffff") >= contrastRatio(primary, "#1c1917")
    ? "#ffffff"
    : "#1c1917";
}

export function themeContrastWarnings(t: {
  primary: string;
  accent: string;
  background: string;
  text: string;
}): string[] {
  const warnings: string[] = [];
  const textRatio = contrastRatio(t.text, t.background);
  if (textRatio < 4.5) {
    warnings.push(
      `Body text on background contrast is ${textRatio.toFixed(1)}:1 (WCAG AA wants 4.5:1) — many visitors will struggle to read it.`,
    );
  }
  const primaryRatio = contrastRatio(t.primary, t.background);
  if (primaryRatio < 3) {
    warnings.push(
      `Primary colour on background contrast is ${primaryRatio.toFixed(1)}:1 (want at least 3:1) — buttons may blend into the page.`,
    );
  }
  const accentRatio = contrastRatio(t.accent, t.background);
  if (accentRatio < 3) {
    warnings.push(
      `Accent/link colour on background contrast is ${accentRatio.toFixed(1)}:1 (want at least 3:1) — links may be hard to spot.`,
    );
  }
  return warnings;
}

// CSS custom properties applied to storefront + checkout + policies.
// The admin deliberately does NOT load theme/custom code, so a bad
// colour or stylesheet can never lock the owner out of the panel.
// Card/header surface derived from the background so dark themes stay
// readable: light backgrounds get white cards, dark ones get a
// slightly lightened shade of the background.
export function surfaceColor(background: string): string {
  if (contrastRatio(background, "#ffffff") < 2.2) return "#ffffff";
  const mix = (i: number) => {
    const c = parseInt(background.slice(i, i + 2), 16);
    return Math.round(c + (255 - c) * 0.14).toString(16).padStart(2, "0");
  };
  return `#${mix(1)}${mix(3)}${mix(5)}`;
}

export function themeCssVars(t: ThemeSettings): string {
  const radius = RADIUS_OPTIONS[t.radius] ?? RADIUS_OPTIONS.soft;
  // Border/muted derived from text so dark palettes stay readable.
  const dark = contrastRatio(t.background, "#ffffff") >= 2.2;
  return (
    `:root{--ss-primary:${t.primary};--ss-on-primary:${onPrimaryColor(t.primary)};` +
    `--ss-accent:${t.accent};--ss-bg:${t.background};--ss-text:${t.text};` +
    `--ss-surface:${surfaceColor(t.background)};--ss-font:${t.fontStack};` +
    `--ss-heading-font:${t.headingFontStack};--ss-radius:${radius.radius};` +
    `--ss-radius-sm:${radius.btnRadius};--ss-btn-radius:${radius.btnRadius};` +
    `--ss-border:${dark ? "rgba(255,255,255,.16)" : "rgba(15,23,42,.12)"};` +
    `--ss-border-strong:${dark ? "rgba(255,255,255,.34)" : "rgba(15,23,42,.28)"};` +
    `--ss-muted-text:${dark ? "rgba(255,255,255,.72)" : "rgba(15,23,42,.66)"}}` +
    `body{font-family:var(--ss-font)}`
  );
}

// Custom CSS is admin-only and audit-logged on save. It is sanitised
// on save AND on render: anything that can load external resources or
// execute script from CSS is stripped (@import, url(javascript:…),
// expression(), behavior/behaviour, -moz-binding, script/style breakouts).
export function sanitizeCustomCss(input: string): {
  css: string;
  removed: string[];
} {
  const removed: string[] = [];
  let css = String(input ?? "").slice(0, 20000);
  const strip = (re: RegExp, label: string) => {
    if (re.test(css)) {
      removed.push(label);
      css = css.replace(re, "");
    }
  };
  strip(/<\/?\s*(style|script)[^>]*>/gi, "style/script tags");
  strip(/@import\b[^;}]*(;|(?=\}))/gi, "@import rules");
  strip(/@charset\b[^;]*;/gi, "@charset rules");
  strip(/url\s*\(\s*['"]?\s*(javascript|vbscript|data\s*:\s*text\/html)[^)]*\)/gi, "scriptable url()");
  strip(/expression\s*\([^)]*\)/gi, "expression()");
  strip(/-moz-binding\s*:[^;}]+;?/gi, "-moz-binding");
  strip(/\bbehaviou?r\s*:[^;}]+;?/gi, "behavior property");
  strip(/javascript\s*:/gi, "javascript: scheme");
  strip(/vbscript\s*:/gi, "vbscript: scheme");
  return { css: css.trim(), removed };
}

// ---------- testimonials ----------

export interface TestimonialRow {
  id: string;
  product_id: string | null;
  name: string;
  location: string;
  stars: number;
  body: string;
  review_date: string | null;
  photo_key: string | null;
  verified_buyer: number;
  visible: number;
  sort_order: number;
  import_key: string | null;
  created_at: string;
  updated_at: string;
}

export interface RatingSummary {
  count: number;
  average: number; // 0 when count is 0
}

// Visible testimonials for a product page: the product's own first,
// then store-wide ones. Home passes productId=null and gets store-wide
// first, then product ones, so a store with only product reviews still
// shows something real.
export async function listVisibleTestimonials(
  env: Env,
  productId: string | null,
  limit = 12,
): Promise<TestimonialRow[]> {
  if (productId) {
    const rows = await env.DB.prepare(
      `SELECT * FROM testimonials
       WHERE visible = 1 AND (product_id = ? OR product_id IS NULL)
       ORDER BY (product_id IS NULL) ASC, sort_order ASC, created_at ASC
       LIMIT ?`,
    )
      .bind(productId, limit)
      .all<TestimonialRow>();
    return rows.results;
  }
  const rows = await env.DB.prepare(
    `SELECT * FROM testimonials WHERE visible = 1
     ORDER BY (product_id IS NOT NULL) ASC, sort_order ASC, created_at ASC
     LIMIT ?`,
  )
    .bind(limit)
    .all<TestimonialRow>();
  return rows.results;
}

export function ratingSummary(rows: TestimonialRow[]): RatingSummary {
  if (!rows.length) return { count: 0, average: 0 };
  const total = rows.reduce((sum, r) => sum + r.stars, 0);
  return { count: rows.length, average: total / rows.length };
}

export function starsHtml(stars: number): string {
  const full = Math.max(0, Math.min(5, Math.round(stars)));
  const star = (on: boolean) =>
    `<svg class="${on ? "" : "off"}" viewBox="0 0 24 24" fill="${on ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z"/></svg>`;
  return `<span class="stars" role="img" aria-label="${full} out of 5 stars">${star(true).repeat(full)}${star(false).repeat(5 - full)}</span>`;
}

export function testimonialsSectionHtml(
  rows: TestimonialRow[],
  heading = "What buyers say",
): string {
  if (!rows.length) return "";
  const summary = ratingSummary(rows);
  const cards = rows
    .map(
      (r) => `<figure class="card" style="margin:0">
        ${starsHtml(r.stars)}
        <blockquote style="margin:10px 0;line-height:1.65">“${esc(r.body)}”</blockquote>
        <figcaption style="display:flex;gap:10px;align-items:center">
          ${r.photo_key ? `<img src="/media/${esc(r.photo_key)}" alt="" width="44" height="44" loading="lazy" style="width:44px;height:44px;border-radius:50%;object-fit:cover">` : ""}
          <span><strong>${esc(r.name)}</strong>${r.location ? ` <span class="muted">· ${esc(r.location)}</span>` : ""}
          ${r.verified_buyer ? ` <span class="badge">Verified buyer</span>` : ""}
          ${r.review_date ? `<div class="muted">${esc(r.review_date)}</div>` : ""}</span>
        </figcaption>
      </figure>`,
    )
    .join("");
  return `<section aria-label="Customer reviews" style="margin:44px auto;max-width:980px">
    <h2 style="text-align:center">${esc(heading)}</h2>
    <p style="text-align:center">${starsHtml(Math.round(summary.average))}
      <strong>${summary.average.toFixed(1)} out of 5</strong>
      <span class="muted">from ${summary.count} review${summary.count === 1 ? "" : "s"}</span></p>
    <div class="grid cols2" style="margin-top:18px">${cards}</div>
  </section>`;
}

// Minimal RFC-4180-ish CSV parser (quoted fields, embedded commas and
// newlines, doubled quotes). Returns rows of cells; header handling is
// the caller's job.
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = String(text ?? "").replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

export async function testimonialImportKey(
  name: string,
  body: string,
  productId: string | null,
  reviewDate: string | null,
): Promise<string> {
  return sha256Hex(
    `testimonial:${name.trim().toLowerCase()}|${body.trim()}|${productId ?? ""}|${reviewDate ?? ""}`,
  );
}

// ---------- countdown timers ----------

export type CountdownPlacement = "announcement" | "pdp" | "sticky" | "checkout";

export interface CountdownRow {
  id: string;
  product_id: string | null;
  enabled: number;
  mode: string; // fixed | evergreen
  ends_at: string | null; // UTC 'YYYY-MM-DD HH:MM:SS' for fixed mode
  duration_minutes: number;
  reset_policy: string; // never | daily | every_visit (evergreen)
  placements: string; // comma list
  headline: string;
  subtext: string;
  bg_color: string;
  fg_color: string;
  expiry_behavior: string; // hide | message | restart
  expired_message: string;
  sale_price_minor: number | null;
}

export function countdownPlacements(row: CountdownRow): CountdownPlacement[] {
  const allowed: CountdownPlacement[] = ["announcement", "pdp", "sticky", "checkout"];
  return row.placements
    .split(",")
    .map((p) => p.trim())
    .filter((p): p is CountdownPlacement =>
      allowed.includes(p as CountdownPlacement),
    );
}

export async function getCountdownForProduct(
  env: Env,
  productId: string | null,
): Promise<CountdownRow | null> {
  if (productId) {
    const own = await env.DB.prepare(
      "SELECT * FROM countdown_configs WHERE product_id = ? AND enabled = 1",
    )
      .bind(productId)
      .first<CountdownRow>();
    if (own) return own;
  }
  return env.DB.prepare(
    "SELECT * FROM countdown_configs WHERE product_id IS NULL AND enabled = 1",
  ).first<CountdownRow>();
}

export function countdownEndsAtMs(row: CountdownRow): number | null {
  if (row.mode !== "fixed" || !row.ends_at) return null;
  const ms = Date.parse(`${row.ends_at.replace(" ", "T")}Z`);
  return Number.isFinite(ms) ? ms : null;
}

export function countdownExpired(row: CountdownRow, nowMs = Date.now()): boolean {
  const ends = countdownEndsAtMs(row);
  return ends !== null && ends <= nowMs;
}

// The price actually charged. A product countdown with a sale price
// makes that the price while the offer is live:
// - fixed mode: live until ends_at; after that the normal price
//   applies again, enforced server-side at quote/checkout time.
// - evergreen mode: the timer is per-visitor (browser storage), so
//   the server cannot know when one visitor's timer ends. The sale
//   price therefore applies to everyone while the countdown is
//   enabled — documented in admin + docs; owners who want a hard
//   price revert should use fixed mode.
// An A/B variant B price, when set, wins over the sale price so an
// experiment's charged price stays exactly what the variant says.
export function effectivePriceMinor(opts: {
  basePriceMinor: number;
  variantPriceMinor: number;
  variant: string;
  countdown: CountdownRow | null;
  productId: string;
  nowMs?: number;
}): number {
  const cd = opts.countdown;
  if (
    cd &&
    cd.product_id === opts.productId &&
    cd.sale_price_minor !== null &&
    cd.sale_price_minor >= 0 &&
    !(opts.variant === "B" && opts.variantPriceMinor !== opts.basePriceMinor)
  ) {
    if (cd.mode === "evergreen") return cd.sale_price_minor;
    if (!countdownExpired(cd, opts.nowMs)) return cd.sale_price_minor;
  }
  return opts.variantPriceMinor;
}

function formatRemaining(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return d > 0
    ? `${d}d ${pad(h)}:${pad(m)}:${pad(sec)}`
    : `${pad(h)}:${pad(m)}:${pad(sec)}`;
}

// Server-rendered countdown block. The initial remaining time is
// rendered server-side (fixed mode) so there is no layout shift and
// the block still reads sensibly without JS; the inline timer script
// (countdownScript) then ticks it. Space is reserved with min-height
// and tabular numbers. Screen readers are not spammed: digits are
// aria-hidden, a visually-hidden summary updates at most once a
// minute, and the container is aria-live="off".
export function countdownHtml(
  row: CountdownRow,
  placement: CountdownPlacement,
  nowMs = Date.now(),
): string {
  if (!countdownPlacements(row).includes(placement)) return "";
  const expired = countdownExpired(row, nowMs);
  if (expired && row.expiry_behavior === "hide") return "";
  const bg = validHexColor(row.bg_color, "#1c1917");
  const fg = validHexColor(row.fg_color, "#ffffff");
  const endsMs = countdownEndsAtMs(row);
  const initial =
    row.mode === "fixed" && endsMs !== null
      ? formatRemaining((endsMs - nowMs) / 1000)
      : formatRemaining(row.duration_minutes * 60);
  const compact = placement === "announcement" || placement === "sticky";
  const expiredText = row.expired_message || "This offer has ended.";
  return `<div class="ss-countdown" data-countdown
    data-countdown-id="${esc(row.id)}" data-mode="${esc(row.mode)}"
    ${endsMs !== null ? `data-ends-at="${endsMs}"` : ""}
    data-duration-seconds="${Math.max(60, row.duration_minutes * 60)}"
    data-reset-policy="${esc(row.reset_policy)}"
    data-expiry-behavior="${esc(row.expiry_behavior)}"
    data-expired-message="${esc(expiredText)}"
    data-placement="${placement}"
    role="timer" aria-live="off"
    style="background:${bg};color:${fg};border-radius:${compact ? "0" : "12px"};padding:${compact ? "8px 14px" : "14px 18px"};text-align:center;min-height:${compact ? "38px" : "64px"};${placement === "pdp" || placement === "checkout" ? "margin:16px 0;" : ""}">
    ${row.headline ? `<strong>${esc(row.headline)}</strong> ` : ""}
    <span data-countdown-digits aria-hidden="true" style="font-variant-numeric:tabular-nums;font-weight:800">${expired && row.expiry_behavior === "message" ? esc(expiredText) : initial}</span>
    <span class="ss-sr-only" data-countdown-sr>${expired ? esc(expiredText) : "Offer countdown running"}</span>
    ${row.subtext && !compact ? `<div style="opacity:.85;font-size:14px;margin-top:4px">${esc(row.subtext)}</div>` : ""}
  </div>`;
}

// Lightweight ticking script, included once per page that renders a
// countdown. Evergreen start times live in localStorage per config id:
// 'never' keeps the first start forever (once expired, stays expired),
// 'daily' restarts on a new calendar day, 'every_visit' restarts on
// each page load. Expiry: hide / show expired message / restart
// (evergreen only; fixed+restart is rejected in admin).
export const COUNTDOWN_SCRIPT = `<script>
(function(){
  var els = document.querySelectorAll('[data-countdown]');
  if (!els.length) return;
  function fmt(s){ s=Math.max(0,Math.floor(s)); var d=Math.floor(s/86400),h=Math.floor(s%86400/3600),m=Math.floor(s%3600/60),x=s%60;
    function p(n){return String(n).padStart(2,'0');}
    return d>0 ? d+'d '+p(h)+':'+p(m)+':'+p(x) : p(h)+':'+p(m)+':'+p(x); }
  els.forEach(function(el){
    var digits = el.querySelector('[data-countdown-digits]');
    var sr = el.querySelector('[data-countdown-sr]');
    var mode = el.getAttribute('data-mode');
    var behavior = el.getAttribute('data-expiry-behavior') || 'hide';
    var expiredMsg = el.getAttribute('data-expired-message') || 'This offer has ended.';
    var duration = parseInt(el.getAttribute('data-duration-seconds') || '3600', 10);
    var key = 'shelfstack_cd_' + el.getAttribute('data-countdown-id');
    var endsAt = null;
    if (mode === 'fixed') {
      endsAt = parseInt(el.getAttribute('data-ends-at') || '0', 10);
    } else {
      var reset = el.getAttribute('data-reset-policy') || 'never';
      var now = Date.now();
      var stored = null;
      try { stored = JSON.parse(localStorage.getItem(key) || 'null'); } catch(e) {}
      var today = new Date().toDateString();
      if (reset === 'every_visit' || !stored || !stored.start ||
          (reset === 'daily' && stored.day !== today)) {
        stored = { start: now, day: today };
        try { localStorage.setItem(key, JSON.stringify(stored)); } catch(e) {}
      }
      endsAt = stored.start + duration * 1000;
    }
    var lastSrMinute = -1;
    function expire(){
      if (behavior === 'restart' && mode !== 'fixed') {
        var now = Date.now();
        try { localStorage.setItem(key, JSON.stringify({start: now, day: new Date().toDateString()})); } catch(e) {}
        endsAt = now + duration * 1000;
        return false;
      }
      if (behavior === 'message') {
        if (digits) digits.textContent = expiredMsg;
        if (sr) sr.textContent = expiredMsg;
      } else {
        el.style.display = 'none';
      }
      return true;
    }
    function tick(){
      var remaining = (endsAt - Date.now()) / 1000;
      if (remaining <= 0) { if (expire()) return; remaining = (endsAt - Date.now()) / 1000; }
      if (digits) digits.textContent = fmt(remaining);
      var minute = Math.ceil(remaining / 60);
      if (sr && minute !== lastSrMinute) {
        lastSrMinute = minute;
        sr.textContent = 'Offer ends in about ' + minute + (minute === 1 ? ' minute' : ' minutes');
      }
      setTimeout(tick, 1000);
    }
    tick();
  });
})();
</script>`;

// ---------- edge cache ----------

// Bump on any product/settings/theme/policy/testimonial/countdown/
// coupon change. The version is part of every cache key, so a bump
// orphans all previously cached pages at once (they expire on their
// own); no purge API call is needed and it works on workers.dev too.
export async function bumpCacheVersion(env: Env): Promise<void> {
  try {
    const row = await env.DB.prepare(
      `INSERT INTO settings (key, value) VALUES ('cache_version', '2')
       ON CONFLICT(key) DO UPDATE SET
         value = CAST(CAST(settings.value AS INTEGER) + 1 AS TEXT),
         updated_at = datetime('now')
       RETURNING value`,
    ).first<{ value: string }>();
    if (row?.value) {
      await kvMirrorSet(env, KV_MIRROR_KEYS.cacheVersion, row.value);
    }
    await refreshChromeMirrors(env);
  } catch {
    // Cache invalidation must never break the write it follows; the
    // short TTL + stale-while-revalidate bounds staleness anyway.
  }
}

// Refresh the KV mirrors the zero-D1 HIT path reads (demo banner,
// integration CSP extras, geo personalisation possibility). Called
// on every cache-version bump, which already follows every admin
// write that can change these.
export async function refreshChromeMirrors(env: Env): Promise<void> {
  try {
    const s = await getSettings(env, [
      "demo_active",
      "geo_pricing_enabled",
      "currency_switcher_enabled",
      "geo_default_charm",
      "test_mode",
    ]);
    const [extras, ruleGroups] = await Promise.all([
      getIntegrations(env)
        .then((cfg) => integrationCspExtras(cfg))
        .catch(() => ({})),
      env.DB.prepare(
        "SELECT DISTINCT country_group FROM geo_pricing_rules WHERE active = 1",
      )
        .all<{ country_group: string }>()
        .then((r) => r.results.map((x) => x.country_group))
        .catch(() => [] as string[]),
    ]);
    await Promise.all([
      kvMirrorSet(env, KV_MIRROR_KEYS.demoActive, s.demo_active === "1" ? "1" : "0"),
      kvMirrorSet(env, KV_MIRROR_KEYS.cspExtras, JSON.stringify(extras)),
      kvMirrorSet(
        env,
        KV_MIRROR_KEYS.geo,
        JSON.stringify({
          enabled: s.geo_pricing_enabled !== "0",
          switcherEnabled: s.currency_switcher_enabled !== "0",
          defaultCharm: s.geo_default_charm || "none",
          testMode: s.test_mode === "1",
          hasActiveRules: ruleGroups.length > 0,
          activeRuleGroups: ruleGroups,
        }),
      ),
    ]);
  } catch {
    // Mirrors are an optimisation; readers fall back to D1.
  }
}

export async function cacheVersion(env: Env): Promise<string> {
  const mirrored = await kvMirrorGet(env, KV_MIRROR_KEYS.cacheVersion);
  if (mirrored) return mirrored;
  const s = await getSettings(env, ["cache_version"]);
  const version = s.cache_version || "1";
  await kvMirrorSet(env, KV_MIRROR_KEYS.cacheVersion, version);
  return version;
}

// Cache-safety rules (documented in docs/SETTINGS.md, asserted in
// smoke): only home / PDP / policy GETs are shared-cacheable, and
// only when the HTML is identical for every visitor.
// - Consent banner: markup is identical; the choice lives in
//   localStorage and gates scripts client-side. Safe.
// - Evergreen countdown: start lives in localStorage; markup is
//   identical. Safe. Fixed countdown: absolute end, identical.
// - A/B variant: price/headline differ per visitor -> PDP bypasses
//   the shared cache entirely while an experiment runs.
// - Template preview (?preview_template=, admin session): bypass.
// - Currency is per-product, not per-visitor. Safe.
// - Exit-intent coupon, social-proof counts, testimonials: same for
//   everyone; freshness bounded by TTL + version bump on change.
// - Checkout / admin / account / download / thank-you / funnel:
//   never cached (private, no-store).
export const PAGE_CACHE_CONTROL =
  "public, max-age=60, stale-while-revalidate=300";
export const NO_STORE_CACHE_CONTROL = "private, no-store";

export async function etagFor(html: string): Promise<string> {
  return `"${(await sha256Hex(html)).slice(0, 32)}"`;
}

function edgeCache(): Cache | null {
  try {
    const c = (globalThis as { caches?: CacheStorage }).caches;
    return c?.default ?? null;
  } catch {
    return null;
  }
}

export function pageCacheKey(version: string, path: string): Request {
  return new Request(
    `https://cache.shelfstack.internal/b${HTML_CACHE_BUILD}/v${encodeURIComponent(version)}${path}`,
  );
}

export async function edgeCacheGet(
  version: string,
  path: string,
): Promise<Response | null> {
  const cache = edgeCache();
  if (!cache) return null;
  try {
    return (await cache.match(pageCacheKey(version, path))) ?? null;
  } catch {
    return null;
  }
}

export async function edgeCachePut(
  version: string,
  path: string,
  html: string,
  etag: string,
  ttlSeconds = 3600,
): Promise<void> {
  const cache = edgeCache();
  if (!cache) return;
  try {
    await cache.put(
      pageCacheKey(version, path),
      new Response(html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": `public, max-age=${ttlSeconds}`,
          ETag: etag,
        },
      }),
    );
  } catch {
    // Best effort: a cache write failure just means the next request
    // renders fresh.
  }
}

// KV catalog cache for the home product list, keyed by cache version
// so any catalogue change (which bumps the version) misses cleanly.
export async function kvCatalogGet<T>(
  env: Env,
  version: string,
): Promise<T | null> {
  try {
    const raw = await env.CACHE.get(`catalog:v${version}`);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export async function kvCatalogPut(
  env: Env,
  version: string,
  value: unknown,
): Promise<void> {
  try {
    await env.CACHE.put(`catalog:v${version}`, JSON.stringify(value), {
      expirationTtl: 300,
    });
  } catch {
    // KV is an optimisation only.
  }
}

// ---------- SEO ----------

export function siteOrigin(env: Env, requestUrl: string, siteUrlSetting: string): string {
  const configured = (siteUrlSetting || "").trim().replace(/\/+$/, "");
  if (/^https?:\/\/[^/]+/.test(configured)) return configured;
  return new URL(requestUrl).origin;
}

export function seoHead(opts: {
  title: string;
  description: string;
  canonical: string;
  imageUrl?: string;
  type?: string;
  priceMinor?: number;
  currency?: string;
  jsonLd?: Record<string, unknown> | null;
}): string {
  const desc = opts.description.replace(/\s+/g, " ").trim().slice(0, 300);
  const lines = [
    `<meta name="description" content="${esc(desc)}">`,
    `<link rel="canonical" href="${esc(opts.canonical)}">`,
    `<meta property="og:title" content="${esc(opts.title)}">`,
    `<meta property="og:description" content="${esc(desc)}">`,
    `<meta property="og:type" content="${esc(opts.type ?? "website")}">`,
    `<meta property="og:url" content="${esc(opts.canonical)}">`,
    opts.imageUrl
      ? `<meta property="og:image" content="${esc(opts.imageUrl)}">`
      : "",
    `<meta name="twitter:card" content="${opts.imageUrl ? "summary_large_image" : "summary"}">`,
    `<meta name="twitter:title" content="${esc(opts.title)}">`,
    `<meta name="twitter:description" content="${esc(desc)}">`,
    opts.imageUrl
      ? `<meta name="twitter:image" content="${esc(opts.imageUrl)}">`
      : "",
    opts.priceMinor !== undefined && opts.currency
      ? `<meta property="product:price:amount" content="${(opts.priceMinor / 100).toFixed(2)}"><meta property="product:price:currency" content="${esc(opts.currency)}">`
      : "",
  ].filter(Boolean);
  if (opts.jsonLd) {
    // Escape '<' so owner text can never break out of the script tag.
    const json = JSON.stringify(opts.jsonLd).replaceAll("<", "\\u003c");
    lines.push(`<script type="application/ld+json">${json}</script>`);
  }
  return lines.join("\n");
}

// Product JSON-LD with the real (effective) price. aggregateRating is
// included only when visible reviews exist AND the owner enabled it
// in Admin -> Theme — never fabricated, never on by default.
export function productJsonLd(opts: {
  name: string;
  description: string;
  url: string;
  imageUrl?: string;
  sku: string;
  gtin?: string;
  availability?: "InStock" | "OutOfStock" | "PreOrder";
  priceMinor: number;
  currency: string;
  rating: RatingSummary;
  aggregateRatingEnabled: boolean;
}): Record<string, unknown> {
  const data: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: opts.name,
    description: opts.description.replace(/\s+/g, " ").trim().slice(0, 500),
    sku: opts.sku,
    url: opts.url,
    offers: {
      "@type": "Offer",
      url: opts.url,
      priceCurrency: opts.currency,
      price: (opts.priceMinor / 100).toFixed(2),
      availability: "https://schema.org/" + (opts.availability ?? "InStock"),
    },
  };
  if (opts.imageUrl) data.image = opts.imageUrl;
  if (opts.gtin) {
    // schema.org GTIN property by length: 8/12/13/14.
    const key = ({ 8: "gtin8", 12: "gtin12", 13: "gtin13", 14: "gtin14" } as Record<number, string>)[opts.gtin.length];
    if (key) data[key] = opts.gtin;
  }
  if (opts.aggregateRatingEnabled && opts.rating.count > 0) {
    data.aggregateRating = {
      "@type": "AggregateRating",
      ratingValue: opts.rating.average.toFixed(1),
      reviewCount: opts.rating.count,
    };
  }
  return data;
}

export const DEFAULT_ROBOTS_TXT = `User-agent: *
Allow: /
Disallow: /admin
Disallow: /api/
Disallow: /checkout/
Disallow: /download/
Disallow: /thank-you/
Disallow: /funnel/
Disallow: /setup`;

// Compliance note shown wherever testimonials/countdowns are managed.
export const SOCIAL_PROOF_COMPLIANCE_NOTE =
  "Compliance note: only publish genuine reviews from real customers, " +
  "with their permission, and only mark a review “verified buyer” when " +
  "they actually bought from you. Countdowns should reflect a real " +
  "offer end — a timer that resets forever or a sale price that never " +
  "actually ends can breach advertising/consumer law in many places. " +
  "Shelfstack seeds no reviews and no countdown; what you publish " +
  "here is your responsibility as the seller.";

// ---------- one-click reorder link (delivery email) ----------
// Signed, expiring link back to a prefilled checkout for the same
// product. It never charges anything by itself: payment still happens
// at checkout, with the buyer's email prefilled from the order.

export async function reorderUrl(
  env: Env,
  origin: string,
  orderId: string,
): Promise<string> {
  const exp = Date.now() + 90 * 86400_000;
  const sig = await hmacSha256Hex(
    env.MASTER_ENCRYPTION_KEY,
    `reorder:${orderId}.${exp}`,
  );
  return `${origin}/reorder/${orderId}?exp=${exp}&sig=${sig}`;
}

export async function verifyReorderLink(
  env: Env,
  orderId: string,
  exp: string,
  sig: string,
): Promise<boolean> {
  const expMs = Number(exp);
  if (!orderId || !sig || !Number.isFinite(expMs) || expMs < Date.now()) {
    return false;
  }
  const expected = await hmacSha256Hex(
    env.MASTER_ENCRYPTION_KEY,
    `reorder:${orderId}.${expMs}`,
  );
  return timingSafeEqual(expected, sig);
}
