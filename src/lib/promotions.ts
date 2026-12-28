// Discount engine v1 (blueprint section 5).
//
// One promotions model for automatic offers and codes. Legacy
// coupons were migrated in as exclusive manual-code promotions
// (migration 0013); the coupons table remains the legacy alias
// surface (admin Coupons page, REST API, backup import, exit-intent,
// demo store) and every legacy write mirrors into promotions via
// syncCouponPromotion(). Evaluation reads promotions only.
//
// Evaluation is one deterministic, server-side pipeline:
//   geo/PPP price (already resolved by the caller)
//   -> automatic rules -> manual code -> gateway/payment rules last
// Sort inside a stage: priority (lower first), specificity (more
// conditions first), id. Stacking: `stackable` compounds on the
// remaining balance; `exclusive` applies then blocks lower rules in
// its scope; `best_of` rules in one scope compare against the same
// starting balance and only the winner applies. Scope is the stack
// group, or the stage when no group is named (so a coupon never
// blocks a payment-method offer unless the owner groups them).
//
// Money: integer minor units, basis-point percentages, round
// half-up once per rule, never negative, zero-decimal currencies
// quantised to whole units (minor = hundredths internally, so a
// whole unit is 100). Fixed amounts / thresholds / caps are per
// resolved currency and never FX-converted.
//
// Payment-method truth: gateway-level discounts (pay via Razorpay,
// save 5%) are enforceable because the order is bound to that
// gateway. Instrument-level discounts (UPI vs card inside one
// gateway) only apply when the gateway session is actually
// restricted to that instrument; Shelfstack does not restrict
// sessions today, so such rules are rejected with an explanation
// and the admin builder warns instead of marketing a discount the
// buyer could take and then pay by card.
//
// Abuse: limited redemptions are reserved atomically at order
// creation (conditional counter UPDATEs, 30-minute expiry),
// released on failure/abandonment, redeemed on payment. Invalid
// codes get one generic error; code attempts are throttled by the
// caller. Quotes carry a signed fingerprint binding lines, gateway,
// code, currency, country and totals; checkout verifies it and
// answers "review" instead of silently requoting when prices moved.

import {
  Env,
  ZERO_DECIMAL_CURRENCIES,
  hmacSha256Hex,
  timingSafeEqual,
} from "./core";

export type TriggerType = "automatic" | "code";
export type StackingPolicy = "exclusive" | "stackable" | "best_of";
export type Stage = "automatic" | "code" | "gateway";

export interface PromotionConditions {
  v: 1;
  productIds?: string[];
  excludeBump?: boolean;
  // Minimum pre-discount eligible subtotal, per currency minor units.
  minEligible?: Record<string, number>;
  currencies?: string[];
  countries?: string[];
  countryGroups?: string[];
  gateways?: string[];
  // Instrument inside a gateway, e.g. "upi" | "card". Only applied
  // when the session is restricted to it (see header note).
  paymentMethods?: string[];
  firstPaidOrder?: boolean;
  customerType?: "new" | "returning" | "";
  emailDomains?: string[];
}

export interface PromotionTier {
  min: Record<string, number>;
  bp?: number;
  fixed?: Record<string, number>;
}

export interface PromotionRow {
  id: string;
  name: string;
  trigger_type: string;
  code: string | null;
  status: string;
  starts_at: string | null;
  ends_at: string | null;
  priority: number;
  stacking_policy: string;
  stack_group: string;
  action_type: string;
  percent_bp: number;
  fixed_json: string;
  tiers_json: string;
  conditions_json: string;
  total_limit: number | null;
  per_email_limit: number | null;
  max_discount_json: string;
  min_remaining_json: string;
  reserved_count: number;
  redeemed_count: number;
  source_coupon_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface PromoLine {
  productId: string;
  title: string;
  priceMinor: number; // per unit, geo-resolved
  quantity: number;
  isBump: boolean;
}

export interface PromoContext {
  currency: string;
  country: string;
  countryGroup: string;
  gateway?: string;
  // Set only when the gateway session is restricted to this
  // instrument; otherwise instrument rules never apply.
  instrumentRestricted?: string;
  email?: string;
  // Paid (non-TEST) orders for this email; undefined = unknown
  // (quote without email), first-order rules then stay unapplied
  // until checkout supplies the email.
  paidOrderCount?: number;
  code?: string;
  now?: Date;
}

export interface AppliedDiscount {
  promotionId: string;
  name: string;
  code: string;
  triggerType: string;
  stackingPolicy: string;
  stage: Stage;
  amountMinor: number;
  // Per-line allocation (same order as input lines), sums exactly.
  lineAllocations: number[];
  explanation: string;
}

export interface RejectedDiscount {
  promotionId: string;
  name: string;
  code: string;
  stage: Stage;
  reason: string;
}

export interface PromoEvaluation {
  applied: AppliedDiscount[];
  rejected: RejectedDiscount[];
  totalDiscountMinor: number;
  // Remaining per line after all discounts.
  lineRemaining: number[];
  // True when the buyer-supplied code matched an applied rule.
  codeApplied: boolean;
  // True when a code was supplied but no rule accepted it. Callers
  // show ONE generic error (never which check failed).
  codeRejected: boolean;
}

export const GENERIC_CODE_ERROR = "That code is not valid for this order.";
export const RESERVATION_TTL_MINUTES = 30;

const GATEWAYS = ["stripe", "paypal", "razorpay", "phonepe", "cashfree", "test"];
const PAYMENT_METHODS = ["upi", "card", "netbanking", "wallet"];

function parseJson<T>(raw: string, fallback: T): T {
  try {
    const parsed = JSON.parse(raw || "");
    return parsed && typeof parsed === "object" ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

function moneyMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const n = Math.floor(Number(v));
      if (/^[A-Z]{3}$/.test(k) && Number.isFinite(n) && n >= 0) out[k] = n;
    }
  }
  return out;
}

function stringList(raw: unknown, max = 100): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is string => typeof x === "string" && x.trim() !== "")
    .map((x) => x.trim())
    .slice(0, max);
}

// Validate + normalise conditions JSON from admin/API input.
// Returns an error string, or the normalised conditions.
export function validateConditions(
  raw: unknown,
): { conditions: PromotionConditions } | { error: string } {
  if (raw === undefined || raw === null || raw === "") {
    return { conditions: { v: 1 } };
  }
  let obj: Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return { error: "Conditions must be valid JSON." };
    }
  } else if (typeof raw === "object" && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  } else {
    return { error: "Conditions must be a JSON object." };
  }
  if (obj.v !== undefined && obj.v !== 1) {
    return { error: `Unsupported conditions version ${String(obj.v)}.` };
  }
  const gateways = stringList(obj.gateways).map((g) => g.toLowerCase());
  for (const g of gateways) {
    if (!GATEWAYS.includes(g)) return { error: `Unknown gateway "${g}".` };
  }
  const paymentMethods = stringList(obj.paymentMethods).map((m) =>
    m.toLowerCase(),
  );
  for (const m of paymentMethods) {
    if (!PAYMENT_METHODS.includes(m)) {
      return { error: `Unknown payment method "${m}".` };
    }
  }
  const customerType = String(obj.customerType ?? "");
  if (!["", "new", "returning"].includes(customerType)) {
    return { error: "customerType must be new, returning or blank." };
  }
  const conditions: PromotionConditions = { v: 1 };
  const productIds = stringList(obj.productIds, 200);
  if (productIds.length) conditions.productIds = productIds;
  if (obj.excludeBump === true) conditions.excludeBump = true;
  const minEligible = moneyMap(obj.minEligible);
  if (Object.keys(minEligible).length) conditions.minEligible = minEligible;
  const currencies = stringList(obj.currencies)
    .map((c) => c.toUpperCase())
    .filter((c) => /^[A-Z]{3}$/.test(c));
  if (currencies.length) conditions.currencies = currencies;
  const countries = stringList(obj.countries)
    .map((c) => c.toUpperCase())
    .filter((c) => /^[A-Z]{2}$/.test(c));
  if (countries.length) conditions.countries = countries;
  const countryGroups = stringList(obj.countryGroups).map((g) =>
    g.toUpperCase(),
  );
  if (countryGroups.length) conditions.countryGroups = countryGroups;
  if (gateways.length) conditions.gateways = gateways;
  if (paymentMethods.length) conditions.paymentMethods = paymentMethods;
  if (obj.firstPaidOrder === true) conditions.firstPaidOrder = true;
  if (customerType) {
    conditions.customerType = customerType as "new" | "returning";
  }
  const emailDomains = stringList(obj.emailDomains).map((d) =>
    d.toLowerCase().replace(/^@/, ""),
  );
  if (emailDomains.length) conditions.emailDomains = emailDomains;
  return { conditions };
}

export function parseConditions(row: PromotionRow): PromotionConditions {
  const result = validateConditions(parseJson(row.conditions_json, { v: 1 }));
  return "conditions" in result ? result.conditions : { v: 1 };
}

export function parseTiers(row: PromotionRow): PromotionTier[] {
  const raw = parseJson<unknown[]>(row.tiers_json, []);
  if (!Array.isArray(raw)) return [];
  const tiers: PromotionTier[] = [];
  for (const entry of raw.slice(0, 20)) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const min = moneyMap(e.min);
    if (!Object.keys(min).length) continue;
    const tier: PromotionTier = { min };
    const bp = Math.floor(Number(e.bp));
    if (Number.isFinite(bp) && bp > 0) tier.bp = Math.min(bp, 10000);
    const fixed = moneyMap(e.fixed);
    if (Object.keys(fixed).length) tier.fixed = fixed;
    if (tier.bp || tier.fixed) tiers.push(tier);
  }
  return tiers;
}

export function validateTiers(
  raw: unknown,
): { tiers: PromotionTier[] } | { error: string } {
  if (raw === undefined || raw === null || raw === "") return { tiers: [] };
  let arr: unknown;
  if (typeof raw === "string") {
    try {
      arr = JSON.parse(raw);
    } catch {
      return { error: "Tiers must be valid JSON." };
    }
  } else {
    arr = raw;
  }
  if (!Array.isArray(arr)) return { error: "Tiers must be a JSON array." };
  if (arr.length > 20) return { error: "At most 20 tiers." };
  const tiers: PromotionTier[] = [];
  for (const entry of arr) {
    if (!entry || typeof entry !== "object") {
      return { error: "Each tier must be an object." };
    }
    const e = entry as Record<string, unknown>;
    const min = moneyMap(e.min);
    if (!Object.keys(min).length) {
      return { error: "Each tier needs a min amount per currency." };
    }
    const tier: PromotionTier = { min };
    if (e.bp !== undefined) {
      const bp = Math.floor(Number(e.bp));
      if (!Number.isFinite(bp) || bp <= 0 || bp > 10000) {
        return { error: "Tier bp must be 1..10000." };
      }
      tier.bp = bp;
    }
    const fixed = moneyMap(e.fixed);
    if (Object.keys(fixed).length) tier.fixed = fixed;
    if (!tier.bp && !tier.fixed) {
      return { error: "Each tier needs bp or a fixed amount." };
    }
    tiers.push(tier);
  }
  return { tiers };
}

export function normaliseCode(raw: string): string {
  return (raw ?? "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 64);
}

// Stage a rule runs in: gateway/payment rules always last, manual
// codes after automatic, everything else automatic.
export function stageOf(
  row: PromotionRow,
  conditions: PromotionConditions,
): Stage {
  if (conditions.gateways?.length || conditions.paymentMethods?.length) {
    return "gateway";
  }
  return row.trigger_type === "code" ? "code" : "automatic";
}

function specificity(c: PromotionConditions): number {
  let n = 0;
  if (c.productIds?.length) n++;
  if (c.excludeBump) n++;
  if (c.minEligible && Object.keys(c.minEligible).length) n++;
  if (c.currencies?.length) n++;
  if (c.countries?.length) n++;
  if (c.countryGroups?.length) n++;
  if (c.gateways?.length) n++;
  if (c.paymentMethods?.length) n++;
  if (c.firstPaidOrder) n++;
  if (c.customerType) n++;
  if (c.emailDomains?.length) n++;
  return n;
}

// Round half-up to whole minor units; zero-decimal currencies
// quantise to whole units (100 minor) so gateway amounts stay whole.
export function quantiseMinor(amount: number, currency: string): number {
  if (ZERO_DECIMAL_CURRENCIES.has(currency.toUpperCase())) {
    return Math.round(amount / 100) * 100;
  }
  return Math.round(amount);
}

function percentOf(baseMinor: number, bp: number, currency: string): number {
  // Half-up once: (base * bp + 5000) / 10000, integer math.
  const raw = Math.floor((baseMinor * bp + 5000) / 10000);
  return quantiseMinor(raw, currency);
}

// Largest-remainder allocation of `amount` across line weights;
// sums exactly, never exceeds a line's weight.
export function allocate(amount: number, weights: number[]): number[] {
  const out = weights.map(() => 0);
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  if (amount <= 0 || totalWeight <= 0) return out;
  const capped = Math.min(amount, totalWeight);
  let assigned = 0;
  const remainders: Array<{ i: number; rem: number }> = [];
  weights.forEach((w, i) => {
    const exact = (capped * w) / totalWeight;
    out[i] = Math.min(w, Math.floor(exact));
    assigned += out[i];
    remainders.push({ i, rem: exact - Math.floor(exact) });
  });
  remainders.sort((a, b) => b.rem - a.rem || a.i - b.i);
  let left = capped - assigned;
  for (const { i } of remainders) {
    if (left <= 0) break;
    if (out[i] < weights[i]) {
      out[i]++;
      left--;
    }
  }
  return out;
}

interface PreparedRule {
  row: PromotionRow;
  conditions: PromotionConditions;
  tiers: PromotionTier[];
  stage: Stage;
  scope: string;
  eligibleIdx: number[];
  eligibleSubtotal: number; // pre-discount
}

// Why a rule does not apply, or "" when it does. `usage` carries
// reserved+redeemed counts so limits show in quotes/simulator; the
// authoritative check is the atomic reservation at order creation.
function rejectionReason(
  rule: PreparedRule,
  ctx: PromoContext,
  usage: { total: number; perEmail: number | null },
): string {
  const { row, conditions: c } = rule;
  const now = ctx.now ?? new Date();
  const nowSql = now.toISOString().slice(0, 19).replace("T", " ");
  if (row.status !== "active") return `status is ${row.status}`;
  if (row.starts_at && row.starts_at > nowSql) return "not started yet";
  if (row.ends_at && row.ends_at < nowSql) return "ended";
  if (row.trigger_type === "code") {
    if (!ctx.code) return "needs a code";
    if (normaliseCode(ctx.code) !== (row.code ?? "")) return "different code";
  }
  if (c.currencies?.length && !c.currencies.includes(ctx.currency)) {
    return `currency ${ctx.currency} not eligible`;
  }
  if (c.countries?.length && !c.countries.includes(ctx.country.toUpperCase())) {
    return `country ${ctx.country || "unknown"} not eligible`;
  }
  if (
    c.countryGroups?.length &&
    !c.countryGroups.includes(ctx.countryGroup.toUpperCase())
  ) {
    return `country group ${ctx.countryGroup || "unknown"} not eligible`;
  }
  if (c.gateways?.length) {
    if (!ctx.gateway) return "payment method not chosen yet";
    if (!c.gateways.includes(ctx.gateway)) {
      return `gateway ${ctx.gateway} not eligible`;
    }
  }
  if (c.paymentMethods?.length) {
    // Instrument truth: without a session restricted to the
    // instrument, the buyer could take the discount and pay another
    // way, so the rule never applies.
    if (!ctx.instrumentRestricted) {
      return "instrument discount not enforceable (gateway session is not restricted)";
    }
    if (!c.paymentMethods.includes(ctx.instrumentRestricted)) {
      return `payment method ${ctx.instrumentRestricted} not eligible`;
    }
  }
  if (c.firstPaidOrder || c.customerType) {
    if (ctx.paidOrderCount === undefined) {
      return "needs buyer email to check order history";
    }
    if (c.firstPaidOrder && ctx.paidOrderCount > 0) {
      return "not a first paid order";
    }
    if (c.customerType === "new" && ctx.paidOrderCount > 0) {
      return "returning customer";
    }
    if (c.customerType === "returning" && ctx.paidOrderCount === 0) {
      return "new customer";
    }
  }
  if (c.emailDomains?.length) {
    const domain = (ctx.email ?? "").split("@")[1]?.toLowerCase() ?? "";
    if (!domain || !c.emailDomains.includes(domain)) {
      return "email domain not eligible";
    }
  }
  if (rule.eligibleIdx.length === 0 || rule.eligibleSubtotal <= 0) {
    return "no eligible items";
  }
  if (c.minEligible && Object.keys(c.minEligible).length) {
    const min = c.minEligible[ctx.currency];
    if (min === undefined) {
      return `no threshold configured for ${ctx.currency}`;
    }
    if (rule.eligibleSubtotal < min) return "below minimum eligible subtotal";
  }
  if (row.total_limit !== null && usage.total >= row.total_limit) {
    return "total redemption limit reached";
  }
  if (
    row.per_email_limit !== null &&
    usage.perEmail !== null &&
    usage.perEmail >= row.per_email_limit
  ) {
    return "per-email redemption limit reached";
  }
  return "";
}

// Discount this rule gives against the current remaining balances,
// before stacking decisions. Returns 0 when the action yields
// nothing in this currency (e.g. fixed amount not configured).
function ruleAmount(
  rule: PreparedRule,
  ctx: PromoContext,
  remaining: number[],
): { amount: number; note: string } {
  const { row } = rule;
  const eligibleRemaining = rule.eligibleIdx.reduce(
    (sum, i) => sum + remaining[i],
    0,
  );
  if (eligibleRemaining <= 0) return { amount: 0, note: "nothing left to discount" };
  let amount = 0;
  let note = "";
  if (rule.tiers.length) {
    // Highest qualifying tier by threshold in this currency; tier
    // conditions evaluate on the pre-discount eligible subtotal.
    const qualifying = rule.tiers
      .filter((t) => t.min[ctx.currency] !== undefined && rule.eligibleSubtotal >= t.min[ctx.currency])
      .sort((a, b) => b.min[ctx.currency] - a.min[ctx.currency]);
    const tier = qualifying[0];
    if (!tier) return { amount: 0, note: "below the lowest spend tier" };
    if (tier.bp) {
      amount = percentOf(eligibleRemaining, tier.bp, ctx.currency);
      note = `tier ${(tier.bp / 100).toFixed(tier.bp % 100 ? 2 : 0)}%`;
    } else if (tier.fixed) {
      const fixed = tier.fixed[ctx.currency];
      if (fixed === undefined) {
        return { amount: 0, note: `no tier amount for ${ctx.currency}` };
      }
      amount = quantiseMinor(fixed, ctx.currency);
      note = "tier fixed amount";
    }
  } else if (row.action_type === "percent_bp") {
    amount = percentOf(eligibleRemaining, row.percent_bp, ctx.currency);
    note = `${(row.percent_bp / 100).toFixed(row.percent_bp % 100 ? 2 : 0)}% off eligible items`;
  } else {
    const fixed = moneyMap(parseJson(row.fixed_json, {}))[ctx.currency];
    if (fixed === undefined) {
      return { amount: 0, note: `no fixed amount configured for ${ctx.currency}` };
    }
    amount = quantiseMinor(fixed, ctx.currency);
    note = "fixed amount off eligible items";
  }
  const cap = moneyMap(parseJson(row.max_discount_json, {}))[ctx.currency];
  if (cap !== undefined && amount > cap) {
    amount = cap;
    note += ", capped";
  }
  amount = Math.min(amount, eligibleRemaining);
  // Minimum remaining payable: this rule may not push the cart
  // (pre-tax) below the floor for this currency.
  const floor = moneyMap(parseJson(row.min_remaining_json, {}))[ctx.currency];
  if (floor !== undefined) {
    const cartRemaining = remaining.reduce((a, b) => a + b, 0);
    amount = Math.min(amount, Math.max(0, cartRemaining - floor));
    if (amount <= 0) return { amount: 0, note: "minimum remaining payable reached" };
  }
  return { amount: Math.max(0, amount), note };
}

// Pure deterministic evaluation. `usageById` supplies
// reserved+redeemed counts (total, and per-email when known).
export function evaluatePromotions(
  rows: PromotionRow[],
  lines: PromoLine[],
  ctx: PromoContext,
  usageById: Map<string, { total: number; perEmail: number | null }> = new Map(),
): PromoEvaluation {
  const remaining = lines.map((l) => Math.max(0, l.priceMinor * l.quantity));
  const prepared: PreparedRule[] = rows.map((row) => {
    const conditions = parseConditions(row);
    const stage = stageOf(row, conditions);
    const eligibleIdx = lines
      .map((line, i) => ({ line, i }))
      .filter(({ line }) => {
        if (conditions.excludeBump && line.isBump) return false;
        if (
          conditions.productIds?.length &&
          !conditions.productIds.includes(line.productId)
        ) {
          return false;
        }
        return true;
      })
      .map(({ i }) => i);
    return {
      row,
      conditions,
      tiers: parseTiers(row),
      stage,
      scope: row.stack_group ? `group:${row.stack_group}` : `stage:${stage}`,
      eligibleIdx,
      eligibleSubtotal: eligibleIdx.reduce(
        (sum, i) => sum + lines[i].priceMinor * lines[i].quantity,
        0,
      ),
    };
  });
  const stageOrder: Record<Stage, number> = { automatic: 0, code: 1, gateway: 2 };
  prepared.sort(
    (a, b) =>
      stageOrder[a.stage] - stageOrder[b.stage] ||
      a.row.priority - b.row.priority ||
      specificity(b.conditions) - specificity(a.conditions) ||
      (a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0),
  );

  const applied: AppliedDiscount[] = [];
  const rejected: RejectedDiscount[] = [];
  const blockedScopes = new Set<string>();
  const bestOfDone = new Set<string>();
  const reject = (rule: PreparedRule, reason: string) =>
    rejected.push({
      promotionId: rule.row.id,
      name: rule.row.name,
      code: rule.row.code ?? "",
      stage: rule.stage,
      reason,
    });
  const apply = (rule: PreparedRule, amount: number, note: string) => {
    const weights = lines.map((_, i) =>
      rule.eligibleIdx.includes(i) ? remaining[i] : 0,
    );
    const allocations = allocate(amount, weights);
    allocations.forEach((a, i) => {
      remaining[i] -= a;
    });
    applied.push({
      promotionId: rule.row.id,
      name: rule.row.name,
      code: rule.row.code ?? "",
      triggerType: rule.row.trigger_type,
      stackingPolicy: rule.row.stacking_policy,
      stage: rule.stage,
      amountMinor: amount,
      lineAllocations: allocations,
      explanation: note,
    });
    if (rule.row.stacking_policy === "exclusive") {
      blockedScopes.add(rule.scope);
    }
  };

  for (const rule of prepared) {
    const usage = usageById.get(rule.row.id) ?? {
      total: rule.row.reserved_count + rule.row.redeemed_count,
      perEmail: null,
    };
    const reason = rejectionReason(rule, ctx, usage);
    if (reason) {
      // Only surface rejections a human would ask about: the code
      // they typed, automatic/gateway rules that are live. Draft /
      // archived / other-code rules stay silent outside the
      // simulator (which passes includeAll via a flag on ctx).
      const typedCode =
        rule.row.trigger_type === "code" &&
        ctx.code &&
        normaliseCode(ctx.code) === (rule.row.code ?? "");
      if (
        (ctx as PromoContext & { explainAll?: boolean }).explainAll ||
        typedCode ||
        (rule.row.trigger_type === "automatic" && rule.row.status === "active")
      ) {
        reject(rule, reason);
      }
      continue;
    }
    if ((rule as PreparedRule & { explained?: boolean }).explained) continue;
    if (blockedScopes.has(rule.scope)) {
      reject(rule, "blocked by an exclusive rule in the same scope");
      continue;
    }
    if (rule.row.stacking_policy === "best_of") {
      if (bestOfDone.has(rule.scope)) {
        reject(rule, "best-of group already decided");
        continue;
      }
      // Compare every eligible best_of rule in this scope against
      // the same starting balance; only the winner applies.
      const candidates = prepared.filter(
        (other) =>
          other.scope === rule.scope &&
          other.row.stacking_policy === "best_of" &&
          !rejectionReason(
            other,
            ctx,
            usageById.get(other.row.id) ?? {
              total: other.row.reserved_count + other.row.redeemed_count,
              perEmail: null,
            },
          ),
      );
      bestOfDone.add(rule.scope);
      let winner: { rule: PreparedRule; amount: number; note: string } | null = null;
      for (const candidate of candidates) {
        const { amount, note } = ruleAmount(candidate, ctx, remaining);
        if (amount > 0 && (!winner || amount > winner.amount)) {
          winner = { rule: candidate, amount, note };
        }
      }
      for (const candidate of candidates) {
        if (!winner || candidate.row.id !== winner.rule.row.id) {
          reject(
            candidate,
            winner
              ? `best-of: "${winner.rule.row.name}" gave a larger discount`
              : "best-of: no rule in the group gave a discount",
          );
          (candidate as PreparedRule & { explained?: boolean }).explained = true;
        }
      }
      if (winner) {
        apply(winner.rule, winner.amount, `${winner.note} (best of group)`);
        if (winner.rule.row.id !== rule.row.id) {
          (winner.rule as PreparedRule & { explained?: boolean }).explained = true;
        }
      }
      continue;
    }
    const { amount, note } = ruleAmount(rule, ctx, remaining);
    if (amount <= 0) {
      reject(rule, note || "gives no discount");
      continue;
    }
    apply(rule, amount, note);
  }

  const code = ctx.code ? normaliseCode(ctx.code) : "";
  const codeApplied = Boolean(
    code && applied.some((a) => a.code === code),
  );
  return {
    applied,
    rejected,
    totalDiscountMinor: applied.reduce((s, a) => s + a.amountMinor, 0),
    lineRemaining: remaining,
    codeApplied,
    codeRejected: Boolean(code && !codeApplied),
  };
}

// ---------- DB access ----------

// Mirror any legacy coupon that has no promotion row yet (restore /
// direct insert / pre-0013 data). Insert-only: an existing promotion
// always wins, so editing a promotion is never silently overwritten
// by the legacy row. Explicit legacy writes call
// syncCouponPromotion() which does update the mirror.
export async function mirrorMissingCoupons(env: Env): Promise<void> {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO promotions
       (id, name, trigger_type, code, status, ends_at, priority,
        stacking_policy, action_type, percent_bp, fixed_json,
        conditions_json, total_limit, redeemed_count, source_coupon_id,
        created_at)
     SELECT 'promo-' || id, 'Coupon ' || code, 'code', UPPER(code),
       CASE WHEN active = 1 THEN 'active' ELSE 'archived' END,
       expires_at, 100, 'exclusive',
       CASE WHEN kind = 'percent' THEN 'percent_bp' ELSE 'fixed' END,
       CASE WHEN kind = 'percent' THEN MIN(value, 100) * 100 ELSE 0 END,
       CASE WHEN kind = 'fixed'
            THEN printf('{"%s":%d}', UPPER(currency), value) ELSE '{}' END,
       '{"v":1}', max_redemptions, redemptions, id, created_at
     FROM coupons
     WHERE id NOT IN (SELECT source_coupon_id FROM promotions
                      WHERE source_coupon_id IS NOT NULL)
       AND UPPER(code) NOT IN (SELECT code FROM promotions
                               WHERE code IS NOT NULL)`,
  )
    .run()
    .catch(() => undefined); // pre-0013 database: evaluation is empty
}

export async function loadPromotions(env: Env): Promise<PromotionRow[]> {
  await mirrorMissingCoupons(env);
  const rows = await env.DB.prepare(
    "SELECT * FROM promotions WHERE status = 'active' ORDER BY priority, id",
  )
    .all<PromotionRow>()
    .catch(() => ({ results: [] as PromotionRow[] }));
  return rows.results;
}

export async function loadAllPromotions(env: Env): Promise<PromotionRow[]> {
  await mirrorMissingCoupons(env);
  const rows = await env.DB.prepare(
    "SELECT * FROM promotions ORDER BY status, priority, created_at",
  )
    .all<PromotionRow>()
    .catch(() => ({ results: [] as PromotionRow[] }));
  return rows.results;
}

// Usage counts for limit checks in quotes/simulator. Total comes
// from the atomic counters; per-email from the counter table.
export async function promotionUsage(
  env: Env,
  rows: PromotionRow[],
  email?: string,
): Promise<Map<string, { total: number; perEmail: number | null }>> {
  const map = new Map<string, { total: number; perEmail: number | null }>();
  for (const row of rows) {
    map.set(row.id, {
      total: row.reserved_count + row.redeemed_count,
      perEmail: null,
    });
  }
  const cleanEmail = (email ?? "").trim().toLowerCase();
  if (cleanEmail && rows.length) {
    const counters = await env.DB.prepare(
      "SELECT promotion_id, reserved_count, redeemed_count FROM promotion_email_counters WHERE email = ?",
    )
      .bind(cleanEmail)
      .all<{ promotion_id: string; reserved_count: number; redeemed_count: number }>()
      .catch(() => ({ results: [] as never[] }));
    for (const counter of counters.results) {
      const entry = map.get(counter.promotion_id);
      if (entry) entry.perEmail = counter.reserved_count + counter.redeemed_count;
    }
    for (const entry of map.values()) {
      if (entry.perEmail === null) entry.perEmail = 0;
    }
  }
  return map;
}

export async function paidOrderCountForEmail(
  env: Env,
  email: string,
): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM orders
     WHERE email = ? AND status = 'paid' AND gateway != 'test'`,
  )
    .bind(email.trim().toLowerCase())
    .first<{ n: number }>()
    .catch(() => null);
  return row?.n ?? 0;
}

// Mirror one legacy coupon write (create / toggle / import / demo)
// into promotions, updating the linked promotion. This is the one
// path where the legacy row wins, because the owner just edited it
// through a legacy surface.
export async function syncCouponPromotion(
  env: Env,
  couponId: string,
): Promise<void> {
  const coupon = await env.DB.prepare("SELECT * FROM coupons WHERE id = ?")
    .bind(couponId)
    .first<{
      id: string; code: string; kind: string; value: number;
      currency: string; active: number; max_redemptions: number | null;
      redemptions: number; expires_at: string | null;
    }>()
    .catch(() => null);
  if (!coupon) return;
  const code = normaliseCode(coupon.code);
  const status = coupon.active === 1 ? "active" : "archived";
  const actionType = coupon.kind === "percent" ? "percent_bp" : "fixed";
  const percentBp = coupon.kind === "percent" ? Math.min(coupon.value, 100) * 100 : 0;
  const fixedJson =
    coupon.kind === "fixed"
      ? JSON.stringify({ [coupon.currency.toUpperCase()]: coupon.value })
      : "{}";
  const existing = await env.DB.prepare(
    "SELECT id FROM promotions WHERE source_coupon_id = ? OR code = ?",
  )
    .bind(coupon.id, code)
    .first<{ id: string }>()
    .catch(() => null);
  if (existing) {
    await env.DB.prepare(
      `UPDATE promotions SET code = ?, status = ?, ends_at = ?,
         action_type = ?, percent_bp = ?, fixed_json = ?,
         total_limit = ?, source_coupon_id = ?,
         updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(
        code, status, coupon.expires_at, actionType, percentBp, fixedJson,
        coupon.max_redemptions, coupon.id, existing.id,
      )
      .run()
      .catch(() => undefined);
  } else {
    await env.DB.prepare(
      `INSERT OR IGNORE INTO promotions
         (id, name, trigger_type, code, status, ends_at, priority,
          stacking_policy, action_type, percent_bp, fixed_json,
          conditions_json, total_limit, redeemed_count, source_coupon_id)
       VALUES (?, ?, 'code', ?, ?, ?, 100, 'exclusive', ?, ?, ?, '{"v":1}', ?, ?, ?)`,
    )
      .bind(
        `promo-${coupon.id}`, `Coupon ${code}`, code, status,
        coupon.expires_at, actionType, percentBp, fixedJson,
        coupon.max_redemptions, coupon.redemptions, coupon.id,
      )
      .run()
      .catch(() => undefined);
  }
}

export async function deleteCouponPromotion(
  env: Env,
  couponId: string,
): Promise<void> {
  await env.DB.prepare(
    "DELETE FROM promotion_email_counters WHERE promotion_id IN (SELECT id FROM promotions WHERE source_coupon_id = ?)",
  ).bind(couponId).run().catch(() => undefined);
  await env.DB.prepare(
    "DELETE FROM promotion_redemptions WHERE promotion_id IN (SELECT id FROM promotions WHERE source_coupon_id = ?)",
  ).bind(couponId).run().catch(() => undefined);
  await env.DB.prepare("DELETE FROM promotions WHERE source_coupon_id = ?")
    .bind(couponId).run().catch(() => undefined);
}

// ---------- atomic reservation / redemption ----------

function sqlNowPlus(minutes: number): string {
  return new Date(Date.now() + minutes * 60_000)
    .toISOString().slice(0, 19).replace("T", " ");
}

// Reserve every applied promotion for an order, atomically per
// rule: conditional counter UPDATEs claim total and per-email
// slots; any failure rolls back the slots claimed so far and the
// caller fails the order before any gateway session exists.
// Deterministic order (promotion id) keeps concurrent claims sane.
export async function reservePromotions(
  env: Env,
  orderId: string,
  email: string,
  currency: string,
  applied: AppliedDiscount[],
): Promise<{ ok: true } | { ok: false; promotionId: string }> {
  const cleanEmail = email.trim().toLowerCase();
  const sorted = [...applied].sort((a, b) =>
    a.promotionId < b.promotionId ? -1 : 1,
  );
  // Slots fully claimed (counter + email counter + redemption row)
  // roll back through releasePromotionSlot. A half-claimed slot
  // (total counter only, per-email claim failed) rolls back just
  // the total counter, so it can never steal another order's
  // per-email slot.
  const claimed: string[] = [];
  const rollback = async (halfClaimedId?: string) => {
    if (halfClaimedId) {
      await env.DB.prepare(
        `UPDATE promotions SET reserved_count = MAX(0, reserved_count - 1)
         WHERE id = ?`,
      ).bind(halfClaimedId).run().catch(() => undefined);
    }
    for (const id of claimed) {
      await releasePromotionSlot(env, id, orderId, cleanEmail, "released");
    }
  };
  for (const discount of sorted) {
    // Idempotent retry: an existing live reservation for this order
    // already holds the slot.
    const existing = await env.DB.prepare(
      "SELECT status FROM promotion_redemptions WHERE promotion_id = ? AND order_id = ?",
    )
      .bind(discount.promotionId, orderId)
      .first<{ status: string }>()
      .catch(() => null);
    if (existing && (existing.status === "reserved" || existing.status === "redeemed")) {
      continue;
    }
    const claim = await env.DB.prepare(
      `UPDATE promotions SET reserved_count = reserved_count + 1,
         updated_at = datetime('now')
       WHERE id = ? AND status = 'active'
         AND (total_limit IS NULL
              OR reserved_count + redeemed_count < total_limit)`,
    )
      .bind(discount.promotionId)
      .run()
      .catch(() => null);
    if (!claim || (claim.meta.changes ?? 0) === 0) {
      await rollback();
      return { ok: false, promotionId: discount.promotionId };
    }
    // Per-email slot.
    const promo = await env.DB.prepare(
      "SELECT per_email_limit FROM promotions WHERE id = ?",
    )
      .bind(discount.promotionId)
      .first<{ per_email_limit: number | null }>();
    if (promo?.per_email_limit !== null && promo?.per_email_limit !== undefined) {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO promotion_email_counters
           (promotion_id, email) VALUES (?, ?)`,
      ).bind(discount.promotionId, cleanEmail).run();
      const emailClaim = await env.DB.prepare(
        `UPDATE promotion_email_counters
         SET reserved_count = reserved_count + 1
         WHERE promotion_id = ? AND email = ?
           AND reserved_count + redeemed_count < ?`,
      )
        .bind(discount.promotionId, cleanEmail, promo.per_email_limit)
        .run();
      if ((emailClaim.meta.changes ?? 0) === 0) {
        await rollback(discount.promotionId);
        return { ok: false, promotionId: discount.promotionId };
      }
    } else {
      await env.DB.prepare(
        `INSERT INTO promotion_email_counters (promotion_id, email, reserved_count)
         VALUES (?, ?, 1)
         ON CONFLICT(promotion_id, email)
         DO UPDATE SET reserved_count = reserved_count + 1`,
      ).bind(discount.promotionId, cleanEmail).run();
    }
    await env.DB.prepare(
      `INSERT INTO promotion_redemptions
         (id, promotion_id, order_id, email, status, amount_minor, currency, expires_at)
       VALUES (?, ?, ?, ?, 'reserved', ?, ?, ?)
       ON CONFLICT(promotion_id, order_id) DO UPDATE SET
         status = 'reserved', email = excluded.email,
         amount_minor = excluded.amount_minor, currency = excluded.currency,
         expires_at = excluded.expires_at, updated_at = datetime('now')`,
    )
      .bind(
        crypto.randomUUID(), discount.promotionId, orderId, cleanEmail,
        discount.amountMinor, currency, sqlNowPlus(RESERVATION_TTL_MINUTES),
      )
      .run();
    claimed.push(discount.promotionId);
  }
  return { ok: true };
}

// Release one held slot (counters + redemption row). CAS on the
// redemption status makes double-release a no-op.
async function releasePromotionSlot(
  env: Env,
  promotionId: string,
  orderId: string,
  email: string,
  endStatus: "released" | "expired",
): Promise<boolean> {
  const cas = await env.DB.prepare(
    `UPDATE promotion_redemptions SET status = ?, updated_at = datetime('now')
     WHERE promotion_id = ? AND order_id = ? AND status = 'reserved'`,
  )
    .bind(endStatus, promotionId, orderId)
    .run()
    .catch(() => null);
  if (!cas || (cas.meta.changes ?? 0) === 0) {
    // No redemption row yet (rollback mid-reserve): still give the
    // counter slot back, guarded so counters never go negative.
    await env.DB.prepare(
      `UPDATE promotions SET reserved_count = MAX(0, reserved_count - 1)
       WHERE id = ?`,
    ).bind(promotionId).run().catch(() => undefined);
    await env.DB.prepare(
      `UPDATE promotion_email_counters
       SET reserved_count = MAX(0, reserved_count - 1)
       WHERE promotion_id = ? AND email = ?`,
    ).bind(promotionId, email).run().catch(() => undefined);
    return false;
  }
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE promotions SET reserved_count = MAX(0, reserved_count - 1),
         updated_at = datetime('now') WHERE id = ?`,
    ).bind(promotionId),
    env.DB.prepare(
      `UPDATE promotion_email_counters
       SET reserved_count = MAX(0, reserved_count - 1)
       WHERE promotion_id = ? AND email = ?`,
    ).bind(promotionId, email),
  ]);
  return true;
}

export async function releaseOrderPromotions(
  env: Env,
  orderId: string,
  endStatus: "released" | "expired" = "released",
): Promise<void> {
  const rows = await env.DB.prepare(
    "SELECT promotion_id, email FROM promotion_redemptions WHERE order_id = ? AND status = 'reserved'",
  )
    .bind(orderId)
    .all<{ promotion_id: string; email: string }>()
    .catch(() => ({ results: [] as never[] }));
  for (const row of rows.results) {
    await releasePromotionSlot(env, row.promotion_id, orderId, row.email, endStatus);
  }
}

// Redeem on payment. Reserved -> redeemed via CAS (counters move
// reserved -> redeemed; legacy coupon count mirrors). A late
// payment after expiry re-claims a slot if limits allow; if the
// limit is now full the payment still stands (money was taken) but
// the caller flags the order needs-attention — never silent.
// TEST orders release instead: test purchases never consume limits
// (same rule as legacy coupon redemptions).
export async function redeemOrderPromotions(
  env: Env,
  orderId: string,
  opts: { isTestOrder: boolean },
): Promise<{ needsAttention: string }> {
  if (opts.isTestOrder) {
    await releaseOrderPromotions(env, orderId, "released").catch(() => undefined);
    return { needsAttention: "" };
  }
  const rows = await env.DB.prepare(
    `SELECT pr.promotion_id, pr.email, pr.status, pr.amount_minor, pr.currency,
            p.source_coupon_id, p.code
     FROM promotion_redemptions pr
     JOIN promotions p ON p.id = pr.promotion_id
     WHERE pr.order_id = ?`,
  )
    .bind(orderId)
    .all<{
      promotion_id: string; email: string; status: string;
      amount_minor: number; currency: string;
      source_coupon_id: string | null; code: string | null;
    }>()
    .catch(() => ({ results: [] as never[] }));
  let needsAttention = "";
  for (const row of rows.results) {
    if (row.status === "redeemed") continue;
    if (row.status === "reserved") {
      const cas = await env.DB.prepare(
        `UPDATE promotion_redemptions SET status = 'redeemed',
           updated_at = datetime('now')
         WHERE promotion_id = ? AND order_id = ? AND status = 'reserved'`,
      ).bind(row.promotion_id, orderId).run();
      if ((cas.meta.changes ?? 0) > 0) {
        await env.DB.batch([
          env.DB.prepare(
            `UPDATE promotions SET reserved_count = MAX(0, reserved_count - 1),
               redeemed_count = redeemed_count + 1,
               updated_at = datetime('now') WHERE id = ?`,
          ).bind(row.promotion_id),
          env.DB.prepare(
            `UPDATE promotion_email_counters
             SET reserved_count = MAX(0, reserved_count - 1),
                 redeemed_count = redeemed_count + 1
             WHERE promotion_id = ? AND email = ?`,
          ).bind(row.promotion_id, row.email),
        ]);
        if (row.source_coupon_id) {
          await env.DB.prepare(
            "UPDATE coupons SET redemptions = redemptions + 1 WHERE id = ?",
          ).bind(row.source_coupon_id).run().catch(() => undefined);
        }
      }
      continue;
    }
    // released / expired, then payment arrived: re-claim.
    const claim = await reservePromotions(env, orderId, row.email, row.currency, [
      {
        promotionId: row.promotion_id, name: "", code: row.code ?? "",
        triggerType: "", stackingPolicy: "", stage: "automatic",
        amountMinor: row.amount_minor, lineAllocations: [], explanation: "",
      },
    ]);
    if (claim.ok) {
      // Recurse once: the row is reserved now.
      const again = await redeemOrderPromotions(env, orderId, opts);
      if (again.needsAttention) needsAttention = again.needsAttention;
    } else {
      needsAttention =
        `Promotion ${row.code || row.promotion_id} limit was full when late payment arrived; ` +
        "discount was honoured, review before fulfilling.";
    }
  }
  return { needsAttention };
}

// Cron + lazy sweep: expire reservations past their TTL on orders
// that never paid. Paid orders keep redeemed rows untouched.
export async function expirePromotionReservations(env: Env): Promise<number> {
  const rows = await env.DB.prepare(
    `SELECT pr.promotion_id, pr.order_id, pr.email
     FROM promotion_redemptions pr
     LEFT JOIN orders o ON o.id = pr.order_id
     WHERE pr.status = 'reserved'
       AND pr.expires_at IS NOT NULL AND pr.expires_at < datetime('now')
       AND (o.id IS NULL OR o.status != 'paid')
     LIMIT 200`,
  )
    .all<{ promotion_id: string; order_id: string; email: string }>()
    .catch(() => ({ results: [] as never[] }));
  let expired = 0;
  for (const row of rows.results) {
    if (await releasePromotionSlot(env, row.promotion_id, row.order_id, row.email, "expired")) {
      expired++;
    }
  }
  return expired;
}

export async function snapshotOrderDiscounts(
  env: Env,
  orderId: string,
  currency: string,
  applied: AppliedDiscount[],
): Promise<void> {
  for (const discount of applied) {
    await env.DB.prepare(
      `INSERT INTO order_discounts
         (id, order_id, promotion_id, name_snapshot, code_snapshot,
          trigger_type, stacking_policy, stage, amount_minor, currency, detail_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        crypto.randomUUID(), orderId, discount.promotionId, discount.name,
        discount.code, discount.triggerType, discount.stackingPolicy,
        discount.stage, discount.amountMinor, currency,
        JSON.stringify({
          explanation: discount.explanation,
          lineAllocations: discount.lineAllocations,
        }),
      )
      .run()
      .catch(() => undefined);
  }
}

// ---------- signed quote fingerprint ----------

export interface QuoteFingerprintInput {
  lines: Array<{ productId: string; priceMinor: number; quantity: number; isBump: boolean }>;
  gateway: string;
  code: string;
  currency: string;
  country: string;
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  applied: Array<{ promotionId: string; amountMinor: number }>;
}

const QUOTE_TTL_MS = 15 * 60_000;

function canonicalQuote(input: QuoteFingerprintInput): string {
  return JSON.stringify([
    input.lines.map((l) => [l.productId, l.priceMinor, l.quantity, l.isBump ? 1 : 0]),
    input.gateway,
    normaliseCode(input.code),
    input.currency,
    input.country.toUpperCase(),
    input.subtotalMinor,
    input.discountMinor,
    input.taxMinor,
    input.totalMinor,
    input.applied.map((a) => [a.promotionId, a.amountMinor]),
  ]);
}

// Token format: <expiryMs>.<hmac>. The fingerprint binds lines,
// gateway, code, currency, country and totals, so a price/rule
// change between quote and checkout is detected, never silently
// requoted at a different total.
export async function signQuote(
  env: Env,
  input: QuoteFingerprintInput,
): Promise<string> {
  const exp = Date.now() + QUOTE_TTL_MS;
  const sig = await hmacSha256Hex(
    env.MASTER_ENCRYPTION_KEY,
    `quote:${exp}.${canonicalQuote(input)}`,
  );
  return `${exp}.${sig}`;
}

export async function verifyQuote(
  env: Env,
  token: string,
  input: QuoteFingerprintInput,
): Promise<"ok" | "expired" | "mismatch"> {
  const [expRaw, sig] = (token ?? "").split(".");
  const exp = Number(expRaw);
  if (!sig || !Number.isFinite(exp)) return "mismatch";
  if (exp < Date.now()) return "expired";
  const expected = await hmacSha256Hex(
    env.MASTER_ENCRYPTION_KEY,
    `quote:${exp}.${canonicalQuote(input)}`,
  );
  return timingSafeEqual(expected, sig) ? "ok" : "mismatch";
}

// Admin warnings for a rule being saved: 100% / uncapped fixed /
// instrument rules that cannot be enforced yet.
export function promotionWarnings(input: {
  actionType: string;
  percentBp: number;
  fixed: Record<string, number>;
  tiers: PromotionTier[];
  maxDiscount: Record<string, number>;
  conditions: PromotionConditions;
  totalLimit: number | null;
}): string[] {
  const warnings: string[] = [];
  if (input.actionType === "percent_bp" && input.percentBp >= 10000) {
    warnings.push("This rule gives 100% off. Orders can complete free.");
  }
  if (input.tiers.some((t) => (t.bp ?? 0) >= 10000)) {
    warnings.push("A tier gives 100% off. Orders can complete free.");
  }
  if (
    input.actionType === "fixed" &&
    Object.keys(input.fixed).length &&
    !Object.keys(input.maxDiscount).length &&
    input.totalLimit === null
  ) {
    warnings.push("Fixed discount with no cap and no total limit: it applies to every order.");
  }
  if (input.conditions.paymentMethods?.length) {
    warnings.push(
      "Instrument discounts (UPI vs card inside one gateway) cannot be enforced yet: " +
        "the gateway session is not restricted to that instrument, so this rule will not apply. " +
        "Use a gateway-level condition instead (for example gateway = razorpay).",
    );
  }
  return warnings;
}
