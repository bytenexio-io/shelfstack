// Geo / PPP pricing (Increment F).
//
// Country detection: Cloudflare's request.cf.country first, then the
// CF-IPCountry header, else unknown. A ?country=XX override is honoured
// ONLY while test_mode is on (smoke tests / owner preview); in live
// mode the query parameter is ignored, so buyers cannot talk their way
// into another region's price.
//
// Pricing model:
// - Rules are per product or store-wide, keyed by country group
//   (IN | US | EU | REST) and currency, with an explicit price OR a
//   percent discount. Product rules beat store-wide rules; the exact
//   group beats REST.
// - Unknown country gets the base price (never a PPP discount): a
//   missing geo signal must not become a discount oracle. REST only
//   applies to a known country outside IN/US/EU.
// - The manual currency switcher (cookie) changes the charge currency
//   but NOT discount eligibility: a US buyer switching to INR pays the
//   converted price (or a US/REST rule priced in INR if one exists),
//   never the India PPP price. Switcher options are only currencies
//   the buyer can actually be priced in.
// - Resolution input is the already-effective base price (A/B variant
//   / countdown sale applied, in the product's base currency). Percent
//   rules discount that effective price; explicit rules are stated for
//   the normal price and scaled by effective/base so a sale or variant
//   still moves the regional price proportionally. Charm rounding is
//   applied last.
// - With no applicable rule, a switcher currency converts via the
//   owner-maintained exchange-rate table. The converted price is the
//   charged price (display == charge, never display-only bait).
// - Everything resolves server-side at PDP/checkout/quote/create; the
//   client never sends a price or a currency that is trusted.

import { Env, KV_MIRROR_KEYS, esc, getSettings, kvMirrorGet, parseCookies } from "./core";

export const GEO_SETTING_KEYS = [
  "geo_pricing_enabled",
  "currency_switcher_enabled",
  "geo_default_charm",
];

export type CountryGroup = "IN" | "US" | "EU" | "REST" | "UNKNOWN";

// EU-27. EEA/EFTA (NO, IS, LI, CH) and the UK fall into REST unless
// the owner prices them via a REST rule.
export const EU_COUNTRIES = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE",
  "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT",
  "RO", "SK", "SI", "ES", "SE",
]);

export const COUNTRY_GROUPS: Array<{ id: string; label: string }> = [
  { id: "IN", label: "India (IN)" },
  { id: "US", label: "United States (US)" },
  { id: "EU", label: "European Union (EU-27)" },
  { id: "REST", label: "Rest of world (known country, not IN/US/EU)" },
];

export const CHARM_OPTIONS: Array<{ id: string; label: string }> = [
  { id: "none", label: "No rounding" },
  { id: "charm_99", label: "Charm .99 (nearest x.99)" },
  { id: "charm_95", label: "Charm .95 (nearest x.95)" },
  { id: "whole", label: "Whole units (nearest 1)" },
  { id: "nearest_10", label: "Nearest 10" },
  { id: "nearest_100", label: "Nearest 100" },
];

export function countryGroup(country: string): CountryGroup {
  const cc = (country || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc) || cc === "XX" || cc === "T1") return "UNKNOWN";
  if (cc === "IN") return "IN";
  if (cc === "US") return "US";
  if (EU_COUNTRIES.has(cc)) return "EU";
  return "REST";
}

export interface GeoContext {
  country: string; // ISO 3166-1 alpha-2, '' when unknown
  group: CountryGroup;
  chosenCurrency: string; // switcher cookie, '' when not chosen
  source: "cf" | "header" | "test_override" | "unknown";
}

export const CURRENCY_COOKIE = "shelfstack_currency";

export function validCurrency(code: string): boolean {
  return /^[A-Z]{3}$/.test(code);
}

// Detect the buyer country for this request. The ?country= override is
// test-mode only; callers pass the already-loaded test_mode flag so
// this stays synchronous for page renders.
export function detectGeo(
  request: Request,
  opts: { testMode: boolean; switcherEnabled: boolean },
): GeoContext {
  const url = new URL(request.url);
  let country = "";
  let source: GeoContext["source"] = "unknown";
  const override = (url.searchParams.get("country") ?? "").trim().toUpperCase();
  if (opts.testMode && /^[A-Z]{2}$/.test(override)) {
    country = override === "XX" ? "" : override;
    source = "test_override";
  } else {
    const cf = (request as Request & { cf?: { country?: string } }).cf;
    const cfCountry = (cf?.country ?? "").trim().toUpperCase();
    const headerCountry = (request.headers.get("cf-ipcountry") ?? "")
      .trim()
      .toUpperCase();
    if (/^[A-Z]{2}$/.test(cfCountry) && cfCountry !== "XX" && cfCountry !== "T1") {
      country = cfCountry;
      source = "cf";
    } else if (
      /^[A-Z]{2}$/.test(headerCountry) &&
      headerCountry !== "XX" &&
      headerCountry !== "T1"
    ) {
      country = headerCountry;
      source = "header";
    }
  }
  const cookieCurrency = (
    parseCookies(request.headers.get("cookie") ?? undefined)[CURRENCY_COOKIE] ?? ""
  )
    .trim()
    .toUpperCase();
  return {
    country,
    group: countryGroup(country),
    chosenCurrency:
      opts.switcherEnabled && validCurrency(cookieCurrency) ? cookieCurrency : "",
    source,
  };
}

export interface GeoSettings {
  enabled: boolean;
  switcherEnabled: boolean;
  defaultCharm: string;
  testMode: boolean;
  // From the KV mirror: any active geo rule exists (HIT-path check).
  hasActiveRules?: boolean;
  activeRuleGroups?: string[];
}

export async function getGeoSettings(env: Env): Promise<GeoSettings> {
  // KV mirror first (zero-D1 cache HIT path); D1 fallback re-mirrors
  // on the next cache bump.
  const mirrored = await kvMirrorGet(env, KV_MIRROR_KEYS.geo);
  if (mirrored) {
    try {
      const parsed = JSON.parse(mirrored) as GeoSettings;
      return {
        enabled: parsed.enabled !== false,
        switcherEnabled: parsed.switcherEnabled !== false,
        defaultCharm: CHARM_OPTIONS.some((o) => o.id === parsed.defaultCharm)
          ? parsed.defaultCharm
          : "none",
        testMode: parsed.testMode === true,
        hasActiveRules: parsed.hasActiveRules === true,
        activeRuleGroups: Array.isArray(parsed.activeRuleGroups) ? parsed.activeRuleGroups : undefined,
      };
    } catch {
      // fall through to D1
    }
  }
  const s = await getSettings(env, [...GEO_SETTING_KEYS, "test_mode"]);
  return {
    // Default on: inert until the owner adds a rule or a rate.
    enabled: s.geo_pricing_enabled !== "0",
    switcherEnabled: s.currency_switcher_enabled !== "0",
    defaultCharm: CHARM_OPTIONS.some((o) => o.id === s.geo_default_charm)
      ? s.geo_default_charm
      : "none",
    testMode: s.test_mode === "1",
  };
}

export async function geoContextFor(
  env: Env,
  request: Request,
): Promise<{ geo: GeoContext; settings: GeoSettings }> {
  const settings = await getGeoSettings(env);
  return {
    settings,
    geo: detectGeo(request, {
      testMode: settings.testMode,
      switcherEnabled: settings.enabled && settings.switcherEnabled,
    }),
  };
}

// Charm rounding in minor units (hundredths). "Nearest" semantics: the
// closest value with the requested ending wins, ties round down, so a
// price already at x.99 stays put and x.00 drops one minor unit to
// x-1.99 rather than jumping up. Zero/negative prices pass through.
export function applyCharm(minor: number, charm: string): number {
  if (!Number.isFinite(minor) || minor <= 0) return Math.max(0, Math.round(minor));
  const value = Math.round(minor);
  const nearestEnding = (ending: number): number => {
    const base = Math.floor(value / 100) * 100;
    const candidates = [base - 100 + ending, base + ending, base + 100 + ending]
      .filter((n) => n > 0);
    let best = candidates[0] ?? value;
    for (const candidate of candidates) {
      if (Math.abs(candidate - value) < Math.abs(best - value)) best = candidate;
    }
    return best;
  };
  switch (charm) {
    case "charm_99":
      return nearestEnding(99);
    case "charm_95":
      return nearestEnding(95);
    case "whole":
      return Math.max(100, Math.round(value / 100) * 100);
    case "nearest_10":
      return Math.max(1000, Math.round(value / 1000) * 1000);
    case "nearest_100":
      return Math.max(10000, Math.round(value / 10000) * 10000);
    default:
      return value;
  }
}

export interface GeoRule {
  id: string;
  product_id: string | null;
  country_group: string;
  currency: string;
  mode: string;
  price_minor: number | null;
  percent_off: number | null;
  charm_rounding: string;
  active: number;
}

export interface ResolvedPrice {
  priceMinor: number;
  currency: string;
  ruleId: string | null;
  // base | rule_explicit | rule_percent | exchange
  source: string;
  // True when this differs from simply charging the base price, i.e.
  // the page showing it is geo-personalised and must not be shared-
  // cached under the plain URL.
  personalised: boolean;
}

export interface PricedProduct {
  id: string;
  price_minor: number;
  currency: string;
}

async function loadRules(env: Env, productId: string): Promise<GeoRule[]> {
  const rows = await env.DB.prepare(
    `SELECT * FROM geo_pricing_rules
     WHERE active = 1 AND (product_id = ? OR product_id IS NULL)`,
  )
    .bind(productId)
    .all<GeoRule>()
    .catch(() => ({ results: [] as GeoRule[] }));
  return rows.results;
}

export async function exchangeRate(
  env: Env,
  from: string,
  to: string,
): Promise<number | null> {
  if (from === to) return 1;
  const direct = await env.DB.prepare(
    "SELECT rate FROM exchange_rates WHERE from_currency = ? AND to_currency = ?",
  )
    .bind(from, to)
    .first<{ rate: number }>()
    .catch(() => null);
  if (direct && direct.rate > 0) return direct.rate;
  const reverse = await env.DB.prepare(
    "SELECT rate FROM exchange_rates WHERE from_currency = ? AND to_currency = ?",
  )
    .bind(to, from)
    .first<{ rate: number }>()
    .catch(() => null);
  if (reverse && reverse.rate > 0) return 1 / reverse.rate;
  return null;
}

// Convert minor units between currencies. Both sides are hundredths,
// so the unit rate applies directly to minor amounts.
export async function convertMinor(
  env: Env,
  minor: number,
  from: string,
  to: string,
): Promise<number | null> {
  const rate = await exchangeRate(env, from, to);
  if (rate === null) return null;
  return Math.round(minor * rate);
}

// Rule precedence: product-specific before store-wide, exact group
// only (REST never applies to IN/US/EU). When the buyer picked a
// switcher currency only rules
// in that currency qualify; otherwise any currency qualifies and the
// rule's currency becomes the charge currency.
function pickRule(
  rules: GeoRule[],
  group: CountryGroup,
  chosenCurrency: string,
): GeoRule | null {
  if (group === "UNKNOWN") return null;
  const applicable = rules.filter(
    (r) =>
      r.country_group === group &&
      (!chosenCurrency || r.currency === chosenCurrency),
  );
  const rank = (r: GeoRule) => (r.product_id ? 0 : 1);
  applicable.sort((a, b) => rank(a) - rank(b));
  return applicable[0] ?? null;
}

// Resolve the price one buyer pays for one product. `effectiveMinor`
// is the base-currency price after A/B variant + countdown sale;
// `normalMinor` is the product's list price (for explicit scaling).
export async function resolvePrice(
  env: Env,
  settings: GeoSettings,
  geo: GeoContext,
  product: PricedProduct,
  effectiveMinor: number,
  opts: { forceCurrency?: string } = {},
): Promise<ResolvedPrice> {
  const base: ResolvedPrice = {
    priceMinor: effectiveMinor,
    currency: product.currency,
    ruleId: null,
    source: "base",
    personalised: false,
  };
  if (!settings.enabled) {
    // Geo off: only a forced currency (funnel child inheriting the
    // parent order currency) can still convert, via rates.
    if (opts.forceCurrency && opts.forceCurrency !== product.currency) {
      const converted = await convertMinor(
        env, effectiveMinor, product.currency, opts.forceCurrency,
      );
      if (converted === null) return { ...base, currency: opts.forceCurrency, priceMinor: -1 };
      return {
        priceMinor: converted,
        currency: opts.forceCurrency,
        ruleId: null,
        source: "exchange",
        personalised: true,
      };
    }
    return base;
  }
  const chosen = opts.forceCurrency ?? geo.chosenCurrency;
  const rules = await loadRules(env, product.id);
  const rule = pickRule(rules, geo.group, chosen);
  if (rule) {
    let price: number | null = null;
    if (rule.mode === "explicit" && rule.price_minor !== null) {
      // Scale by the sale/variant ratio so promotions still apply.
      const ratio =
        product.price_minor > 0 ? effectiveMinor / product.price_minor : 1;
      price = Math.round(rule.price_minor * ratio);
    } else if (rule.mode === "percent" && rule.percent_off !== null) {
      const inRuleCurrency =
        rule.currency === product.currency
          ? effectiveMinor
          : await convertMinor(env, effectiveMinor, product.currency, rule.currency);
      if (inRuleCurrency !== null) {
        price = Math.round(inRuleCurrency * (1 - rule.percent_off / 100));
      }
    }
    if (price !== null) {
      return {
        priceMinor: applyCharm(Math.max(0, price), rule.charm_rounding),
        currency: rule.currency,
        ruleId: rule.id,
        source: rule.mode === "explicit" ? "rule_explicit" : "rule_percent",
        personalised: true,
      };
    }
    // Percent rule without an exchange rate to its currency: fall
    // through to conversion/base rather than guessing a price.
  }
  if (chosen && chosen !== product.currency) {
    const converted = await convertMinor(env, effectiveMinor, product.currency, chosen);
    if (converted !== null) {
      return {
        priceMinor: applyCharm(converted, settings.defaultCharm),
        currency: chosen,
        ruleId: null,
        source: "exchange",
        personalised: true,
      };
    }
    if (opts.forceCurrency) {
      // Caller requires this currency (bump/funnel inside an order
      // already priced in it) and we cannot price in it: signal with
      // priceMinor -1 so the offer is excluded, never charged wrong.
      return { ...base, currency: chosen, priceMinor: -1, personalised: true };
    }
    // Switcher picked a currency we cannot price: base price stands.
  }
  if (chosen && chosen === product.currency) {
    // Buyer explicitly switched back to base currency: no rule in that
    // currency applied above, so base price, but the page is still
    // personalised by the cookie.
    return { ...base, personalised: Boolean(geo.chosenCurrency) };
  }
  return base;
}

// Currencies this buyer may switch to for this product: the base
// currency, currencies with an applicable rule for their group, and
// currencies reachable via an exchange rate from the base. Currencies
// priced only for other regions (e.g. an IN-only INR price shown to a
// US buyer) are deliberately not offered.
export async function switcherCurrencies(
  env: Env,
  settings: GeoSettings,
  geo: GeoContext,
  product: PricedProduct,
): Promise<string[]> {
  if (!settings.enabled || !settings.switcherEnabled) return [product.currency];
  const out = new Set<string>([product.currency]);
  const rules = await loadRules(env, product.id);
  for (const rule of rules) {
    if (geo.group !== "UNKNOWN" && rule.country_group === geo.group) {
      out.add(rule.currency);
    }
  }
  const rates = await env.DB.prepare(
    `SELECT from_currency, to_currency FROM exchange_rates
     WHERE from_currency = ? OR to_currency = ?`,
  )
    .bind(product.currency, product.currency)
    .all<{ from_currency: string; to_currency: string }>()
    .catch(() => ({ results: [] as Array<{ from_currency: string; to_currency: string }> }));
  for (const rate of rates.results) {
    out.add(
      rate.from_currency === product.currency
        ? rate.to_currency
        : rate.from_currency,
    );
  }
  return [...out].sort((a, b) =>
    a === product.currency ? -1 : b === product.currency ? 1 : a.localeCompare(b),
  );
}

// Manual currency switcher markup for PDP/checkout. A plain GET form:
// works without JS, sets the cookie server-side, returns to the page.
export function currencySwitcherHtml(opts: {
  currencies: string[];
  current: string;
  nextPath: string;
}): string {
  if (opts.currencies.length < 2) return "";
  const options = opts.currencies
    .map(
      (cur) =>
        `<option value="${esc(cur)}" ${cur === opts.current ? "selected" : ""}>${esc(cur)}</option>`,
    )
    .join("");
  return `<form method="get" action="/currency" data-currency-switcher style="display:flex;gap:8px;align-items:end;margin-top:14px">
    <div><label for="currency-switcher" style="margin-top:0">Currency</label>
    <select id="currency-switcher" name="currency" style="width:auto">${options}</select></div>
    <input type="hidden" name="next" value="${esc(opts.nextPath)}">
    <button class="btn secondary small" type="submit">Switch</button>
  </form>`;
}

export function currencyCookie(currency: string, secure: boolean): string {
  return `${CURRENCY_COOKIE}=${currency}; Path=/; SameSite=Lax; Max-Age=${180 * 86400}${secure ? "; Secure" : ""}`;
}

export function clearCurrencyCookie(secure: boolean): string {
  return `${CURRENCY_COOKIE}=; Path=/; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}

// Gateway currency constraints, in one place: Razorpay, PhonePe
// and Cashfree settle INR only; PayPal, Stripe and the TEST gateway are treated as
// multi-currency (the gateway itself rejects currencies it does not
// support, surfaced as a checkout error).
export function gatewaySupportsCurrency(gateway: string, currency: string): boolean {
  if (gateway === "razorpay" || gateway === "phonepe" || gateway === "cashfree") return currency === "INR";
  return true;
}
