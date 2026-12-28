// Admin: Promotions (discount engine v1) + Inventory (light
// inventory v1). Registered from admin.ts after the auth + CSRF
// guard. The builder is plain-language When / Then / Limits /
// Stacking; the simulator runs the exact server evaluation pipeline
// and explains every applied and rejected rule.

import { Hono } from "hono";
import { AppEnv, esc, fmtMoney, parseMoneyToMinor } from "../lib/core";
import { adminPage, adminTabs, emptyState, statusPill } from "../lib/html";
import { audit } from "../lib/security";
import { bumpCacheVersion } from "../lib/customize";
import {
  PromotionConditions,
  PromotionRow,
  PromotionTier,
  evaluatePromotions,
  loadAllPromotions,
  normaliseCode,
  paidOrderCountForEmail,
  parseConditions,
  parseTiers,
  promotionUsage,
  promotionWarnings,
  validateConditions,
  validateTiers,
} from "../lib/promotions";
import {
  adjustStock,
  availableStock,
  isSoldOut,
  lowStockProducts,
} from "../lib/inventory";

type Admin = Hono<AppEnv>;

function actor(c: { get: (k: "admin") => { email: string } | undefined }): string {
  return c.get("admin")?.email ?? "admin";
}

const CURRENCIES = [
  "USD", "INR", "EUR", "GBP", "AUD", "CAD", "SGD", "AED", "JPY", "CHF",
  "NZD", "ZAR", "BRL", "MXN", "PLN", "SEK", "NOK", "DKK", "HKD", "KRW",
];
const GATEWAYS = ["stripe", "paypal", "razorpay", "phonepe", "cashfree", "test"];
const PAYMENT_METHODS = ["upi", "card", "netbanking", "wallet"];
const COUNTRY_GROUPS = ["IN", "US", "EU", "REST"];

function moneyMapOf(json: string): Record<string, number> {
  try {
    const parsed = JSON.parse(json || "{}") as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const n = Math.floor(Number(v));
      if (/^[A-Z]{3}$/.test(k) && Number.isFinite(n)) out[k] = n;
    }
    return out;
  } catch {
    return {};
  }
}

function firstMoney(json: string): { currency: string; amount: string } {
  const map = moneyMapOf(json);
  const entries = Object.entries(map);
  if (!entries.length) return { currency: "USD", amount: "" };
  const [currency, minor] = entries[0];
  return { currency, amount: (minor / 100).toFixed(2) };
}

// Merge one currency amount from the form into an existing
// per-currency map, preserving other currencies configured earlier.
function mergeMoneyField(
  existingJson: string,
  currency: string,
  amountRaw: string,
): Record<string, number> {
  const map = moneyMapOf(existingJson);
  const cur = currency.toUpperCase();
  if (!/^[A-Z]{3}$/.test(cur)) return map;
  if (!amountRaw.trim()) {
    delete map[cur];
    return map;
  }
  const minor = parseMoneyToMinor(amountRaw);
  if (minor !== null) map[cur] = minor;
  return map;
}

function tiersToLines(tiers: PromotionTier[]): string {
  return tiers
    .map((t) => {
      const [currency, min] = Object.entries(t.min)[0] ?? ["USD", 0];
      if (t.bp) return `${currency} ${(min / 100).toFixed(2)} ${(t.bp / 100)}%`;
      const fixed = t.fixed?.[currency] ?? 0;
      return `${currency} ${(min / 100).toFixed(2)} fixed ${(fixed / 100).toFixed(2)}`;
    })
    .join("\n");
}

// Tier lines: "USD 50 10%" or "USD 100 fixed 15".
function linesToTiers(lines: string): { tiers: PromotionTier[] } | { error: string } {
  const tiers: PromotionTier[] = [];
  for (const line of lines.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const parts = line.split(/\s+/);
    const currency = (parts[0] ?? "").toUpperCase();
    const min = parseMoneyToMinor(parts[1] ?? "");
    if (!/^[A-Z]{3}$/.test(currency) || min === null) {
      return { error: `Tier line "${line}" must start with a currency and amount, e.g. USD 50 10%.` };
    }
    if ((parts[2] ?? "").endsWith("%")) {
      const pct = Number(parts[2].slice(0, -1));
      if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
        return { error: `Tier line "${line}" has an invalid percent.` };
      }
      tiers.push({ min: { [currency]: min }, bp: Math.round(pct * 100) });
    } else if ((parts[2] ?? "").toLowerCase() === "fixed") {
      const fixed = parseMoneyToMinor(parts[3] ?? "");
      if (fixed === null || fixed <= 0) {
        return { error: `Tier line "${line}" needs a fixed amount, e.g. USD 100 fixed 15.` };
      }
      tiers.push({ min: { [currency]: min }, fixed: { [currency]: fixed } });
    } else {
      return { error: `Tier line "${line}" must end with a percent or "fixed <amount>".` };
    }
  }
  return validateTiers(tiers);
}

function describeRule(row: PromotionRow): string {
  const conditions = parseConditions(row);
  const tiers = parseTiers(row);
  const then = tiers.length
    ? `spend tiers (${tiers.length})`
    : row.action_type === "percent_bp"
      ? `${row.percent_bp / 100}% off`
      : Object.entries(moneyMapOf(row.fixed_json))
          .map(([cur, minor]) => `${fmtMoney(minor, cur)} off`)
          .join(", ") || "fixed amount off";
  const when: string[] = [];
  if (row.trigger_type === "code") when.push(`code ${row.code ?? ""}`);
  else when.push("automatic");
  if (conditions.gateways?.length) when.push(`via ${conditions.gateways.join("/")}`);
  if (conditions.paymentMethods?.length) {
    when.push(`instrument ${conditions.paymentMethods.join("/")}`);
  }
  if (conditions.countries?.length) when.push(`in ${conditions.countries.join(", ")}`);
  if (conditions.countryGroups?.length) {
    when.push(`group ${conditions.countryGroups.join(", ")}`);
  }
  if (conditions.firstPaidOrder) when.push("first paid order");
  if (conditions.customerType) when.push(`${conditions.customerType} customers`);
  if (conditions.minEligible) {
    when.push(
      "min " +
        Object.entries(conditions.minEligible)
          .map(([cur, minor]) => fmtMoney(minor, cur))
          .join(", "),
    );
  }
  return `${then} · ${when.join(" · ")} · ${row.stacking_policy.replace("_", " ")}${row.stack_group ? ` (${row.stack_group})` : ""}`;
}

function ruleWarnings(row: PromotionRow, all: PromotionRow[]): string[] {
  const warnings = promotionWarnings({
    actionType: row.action_type,
    percentBp: row.percent_bp,
    fixed: moneyMapOf(row.fixed_json),
    tiers: parseTiers(row),
    maxDiscount: moneyMapOf(row.max_discount_json),
    conditions: parseConditions(row),
    totalLimit: row.total_limit,
  });
  if (row.status === "active" && row.stacking_policy === "exclusive") {
    const rivals = all.filter(
      (other) =>
        other.id !== row.id &&
        other.status === "active" &&
        other.stacking_policy === "exclusive" &&
        other.stack_group === row.stack_group &&
        other.stack_group !== "",
    );
    if (rivals.length) {
      warnings.push(
        `Exclusive conflict in group "${row.stack_group}" with ${rivals.map((r) => `"${r.name}"`).join(", ")}: only the first by priority applies.`,
      );
    }
  }
  return warnings;
}

interface PromoFormValues {
  row: Partial<PromotionRow> | null;
  template: string;
}

async function promotionForm(
  env: AppEnv["Bindings"],
  { row, template }: PromoFormValues,
  error = "",
): Promise<string> {
  const products = await env.DB.prepare(
    "SELECT id, title FROM products WHERE status != 'archived' ORDER BY title",
  ).all<{ id: string; title: string }>();
  const conditions: PromotionConditions = row
    ? parseConditions(row as PromotionRow)
    : template === "payment"
      ? { v: 1, gateways: ["razorpay"] }
      : { v: 1 };
  const tiers = row ? parseTiers(row as PromotionRow) : [];
  const isNew = !row?.id;
  const trigger = row?.trigger_type ?? (template === "percent_code" ? "code" : "automatic");
  const fixed = firstMoney(row?.fixed_json ?? "{}");
  const minEligible = firstMoney(JSON.stringify(conditions.minEligible ?? {}));
  const maxDiscount = firstMoney(row?.max_discount_json ?? "{}");
  const minRemaining = firstMoney(row?.min_remaining_json ?? "{}");
  const currencySelect = (name: string, selected: string) =>
    `<select id="${name}" name="${name}">${CURRENCIES.map((cur) => `<option value="${cur}" ${cur === selected ? "selected" : ""}>${cur}</option>`).join("")}</select>`;
  const check = (name: string, label: string, checked: boolean, value = "1") =>
    `<div style="margin:8px 0"><input type="checkbox" id="${name}-${value}" name="${name}" value="${value}" ${checked ? "checked" : ""} style="width:auto"> <label for="${name}-${value}" style="display:inline;font-weight:500;margin:0">${label}</label></div>`;
  const warnings = row?.id
    ? ruleWarnings(row as PromotionRow, await loadAllPromotions(env))
    : [];
  return `${error ? `<p class="flash error" role="alert">${esc(error)}</p>` : ""}
  ${warnings.length ? `<div class="flash warn" role="alert"><strong>Warnings:</strong><ul style="margin:8px 0 0;padding-left:20px">${warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></div>` : ""}
  <form method="post" action="${isNew ? "/admin/promotions" : `/admin/promotions/${row!.id}`}">
    <div class="card">
      <h2 style="margin-top:0">${isNew ? "New promotion" : "Edit promotion"}</h2>
      <label for="name">Name (shown to buyers in the order summary)</label>
      <input id="name" name="name" required value="${esc(row?.name ?? (template === "percent_code" ? "10% off" : template === "tiers" ? "Spend more, save more" : template === "payment" ? "Payment offer" : ""))}" placeholder="Launch offer">
      <div class="grid cols2">
        <div><label for="trigger_type">Trigger</label>
        <select id="trigger_type" name="trigger_type">
          <option value="automatic" ${trigger === "automatic" ? "selected" : ""}>Automatic (no code)</option>
          <option value="code" ${trigger === "code" ? "selected" : ""}>Discount code</option>
        </select></div>
        <div><label for="code">Code (for code trigger)</label>
        <input id="code" name="code" value="${esc(row?.code ?? "")}" placeholder="SAVE10" autocapitalize="characters"></div>
        <div><label for="status">Status</label>
        <select id="status" name="status">
          ${["draft", "active", "archived"].map((st) => `<option value="${st}" ${(row?.status ?? "draft") === st ? "selected" : ""}>${st}</option>`).join("")}
        </select></div>
        <div><label for="priority">Priority (lower runs first)</label>
        <input id="priority" name="priority" type="number" step="1" value="${row?.priority ?? 100}"></div>
        <div><label for="starts_at">Starts (UTC, optional)</label>
        <input id="starts_at" name="starts_at" type="datetime-local" value="${esc((row?.starts_at ?? "").replace(" ", "T").slice(0, 16))}"></div>
        <div><label for="ends_at">Ends (UTC, optional)</label>
        <input id="ends_at" name="ends_at" type="datetime-local" value="${esc((row?.ends_at ?? "").replace(" ", "T").slice(0, 16))}"></div>
      </div>
    </div>
    <div class="card" style="margin-top:18px">
      <h2 style="margin-top:0">When — conditions</h2>
      <p class="muted">All conditions must match. Blank means "any". Tier and minimum checks use the pre-discount eligible subtotal after geo/PPP pricing.</p>
      <fieldset><legend>Products (none ticked = all products)</legend>
      ${products.results.map((prod) => check("product_ids", esc(prod.title), (conditions.productIds ?? []).includes(prod.id), prod.id)).join("") || '<p class="muted">No products yet.</p>'}
      </fieldset>
      ${check("exclude_bump", "Exclude the order bump from this discount", Boolean(conditions.excludeBump))}
      <div class="grid cols2">
        <div><label for="min_eligible_amount">Minimum eligible subtotal (optional)</label>
        <input id="min_eligible_amount" name="min_eligible_amount" inputmode="decimal" value="${esc(minEligible.amount)}" placeholder="50.00"></div>
        <div><label for="min_eligible_currency">…in currency</label>${currencySelect("min_eligible_currency", minEligible.currency)}</div>
        <div><label for="currencies">Currencies (comma list, blank = any)</label>
        <input id="currencies" name="currencies" value="${esc((conditions.currencies ?? []).join(", "))}" placeholder="USD, INR"></div>
        <div><label for="countries">Countries (comma list of codes, blank = any)</label>
        <input id="countries" name="countries" value="${esc((conditions.countries ?? []).join(", "))}" placeholder="IN, US"></div>
      </div>
      <fieldset><legend>Country groups</legend>
      ${COUNTRY_GROUPS.map((g) => check("country_groups", g, (conditions.countryGroups ?? []).includes(g), g)).join("")}
      </fieldset>
      <fieldset><legend>Payment gateway (runs last, after codes)</legend>
      ${GATEWAYS.map((g) => check("gateways", g, (conditions.gateways ?? []).includes(g), g)).join("")}
      </fieldset>
      <fieldset><legend>Payment instrument inside a gateway</legend>
      <p class="muted">UPI-vs-card discounts cannot be enforced yet — the gateway session is not restricted to one instrument, so a buyer could take the UPI price and pay by card. Rules with an instrument condition are saved but will not apply; use a gateway condition above for payment offers that work today.</p>
      ${PAYMENT_METHODS.map((m) => check("payment_methods", m, (conditions.paymentMethods ?? []).includes(m), m)).join("")}
      </fieldset>
      ${check("first_paid_order", "First paid order only", Boolean(conditions.firstPaidOrder))}
      <label for="customer_type">Customer type</label>
      <select id="customer_type" name="customer_type">
        <option value="" ${!conditions.customerType ? "selected" : ""}>Any customer</option>
        <option value="new" ${conditions.customerType === "new" ? "selected" : ""}>New (no paid orders)</option>
        <option value="returning" ${conditions.customerType === "returning" ? "selected" : ""}>Returning (has paid before)</option>
      </select>
      <label for="email_domains">Email domains (comma list, blank = any)</label>
      <input id="email_domains" name="email_domains" value="${esc((conditions.emailDomains ?? []).join(", "))}" placeholder="example.com">
    </div>
    <div class="card" style="margin-top:18px">
      <h2 style="margin-top:0">Then — discount</h2>
      <div class="grid cols2">
        <div><label for="action_type">Discount type</label>
        <select id="action_type" name="action_type">
          <option value="percent_bp" ${(row?.action_type ?? "percent_bp") === "percent_bp" ? "selected" : ""}>Percent off</option>
          <option value="fixed" ${row?.action_type === "fixed" ? "selected" : ""}>Fixed amount off</option>
        </select></div>
        <div><label for="percent">Percent off</label>
        <input id="percent" name="percent" inputmode="decimal" value="${row ? row.percent_bp! / 100 : template === "percent_code" ? 10 : template === "payment" ? 5 : ""}" placeholder="10"></div>
        <div><label for="fixed_amount">Fixed amount off</label>
        <input id="fixed_amount" name="fixed_amount" inputmode="decimal" value="${esc(fixed.amount)}" placeholder="5.00"></div>
        <div><label for="fixed_currency">…in currency</label>${currencySelect("fixed_currency", fixed.currency)}</div>
      </div>
      <label for="tiers">Spend tiers (optional, one per line — overrides the discount above; highest qualifying tier wins)</label>
      <textarea id="tiers" name="tiers" rows="3" placeholder="USD 50 10%&#10;USD 100 20%">${esc(tiers.length ? tiersToLines(tiers) : template === "tiers" ? "USD 50 10%\nUSD 100 20%" : "")}</textarea>
      <p class="muted">Format: <code>USD 50 10%</code> or <code>USD 100 fixed 15</code>. Amounts are per currency and never converted.</p>
      <div class="grid cols2">
        <div><label for="max_discount_amount">Maximum discount cap (optional)</label>
        <input id="max_discount_amount" name="max_discount_amount" inputmode="decimal" value="${esc(maxDiscount.amount)}" placeholder="20.00"></div>
        <div><label for="max_discount_currency">…in currency</label>${currencySelect("max_discount_currency", maxDiscount.currency)}</div>
      </div>
    </div>
    <div class="card" style="margin-top:18px">
      <h2 style="margin-top:0">Limits</h2>
      <div class="grid cols2">
        <div><label for="total_limit">Total redemptions (blank = unlimited)</label>
        <input id="total_limit" name="total_limit" type="number" min="1" step="1" value="${row?.total_limit ?? ""}"></div>
        <div><label for="per_email_limit">Redemptions per email (blank = unlimited)</label>
        <input id="per_email_limit" name="per_email_limit" type="number" min="1" step="1" value="${row?.per_email_limit ?? ""}"></div>
        <div><label for="min_remaining_amount">Minimum remaining payable (optional)</label>
        <input id="min_remaining_amount" name="min_remaining_amount" inputmode="decimal" value="${esc(minRemaining.amount)}" placeholder="1.00"></div>
        <div><label for="min_remaining_currency">…in currency</label>${currencySelect("min_remaining_currency", minRemaining.currency)}</div>
      </div>
      <p class="muted">Limited redemptions are reserved atomically at checkout for 30 minutes, so concurrent buyers cannot oversell a limited offer.</p>
    </div>
    <div class="card" style="margin-top:18px">
      <h2 style="margin-top:0">Stacking</h2>
      <div class="grid cols2">
        <div><label for="stacking_policy">Policy</label>
        <select id="stacking_policy" name="stacking_policy">
          <option value="stackable" ${(row?.stacking_policy ?? "stackable") === "stackable" ? "selected" : ""}>Stackable (compounds with others)</option>
          <option value="exclusive" ${row?.stacking_policy === "exclusive" ? "selected" : ""}>Exclusive (blocks lower rules in its scope)</option>
          <option value="best_of" ${row?.stacking_policy === "best_of" ? "selected" : ""}>Best of (only the biggest in its scope applies)</option>
        </select></div>
        <div><label for="stack_group">Stack group (blank = automatic / code / gateway scopes stay separate)</label>
        <input id="stack_group" name="stack_group" value="${esc(row?.stack_group ?? "")}" placeholder="launch"></div>
      </div>
      <p style="margin-top:18px"><button class="btn" type="submit">${isNew ? "Create promotion" : "Save promotion"}</button>
      <a class="btn secondary" href="/admin/promotions">Back to promotions</a></p>
    </div>
  </form>`;
}

function parsePromotionForm(form: FormData, existing: PromotionRow | null) {
  const get = (name: string) => String(form.get(name) ?? "").trim();
  const getAll = (name: string) =>
    form.getAll(name).map((v) => String(v)).filter(Boolean);
  const name = get("name").slice(0, 120);
  const trigger = get("trigger_type") === "code" ? "code" : "automatic";
  const code = trigger === "code" ? normaliseCode(get("code")) : "";
  const status = ["draft", "active", "archived"].includes(get("status"))
    ? get("status")
    : "draft";
  const priorityRaw = Math.floor(Number(get("priority")));
  const priority = Number.isFinite(priorityRaw) ? priorityRaw : 100;
  const toSql = (v: string) =>
    v ? `${v.replace("T", " ").slice(0, 16)}:00` : null;
  const startsAt = toSql(get("starts_at"));
  const endsAt = toSql(get("ends_at"));
  const stacking = ["exclusive", "stackable", "best_of"].includes(get("stacking_policy"))
    ? get("stacking_policy")
    : "stackable";
  const stackGroup = get("stack_group").slice(0, 60);
  const actionType = get("action_type") === "fixed" ? "fixed" : "percent_bp";
  const percent = Number(get("percent"));
  const percentBp =
    actionType === "percent_bp" && Number.isFinite(percent)
      ? Math.min(10000, Math.max(0, Math.round(percent * 100)))
      : 0;
  const fixed = mergeMoneyField(
    existing?.fixed_json ?? "{}",
    get("fixed_currency") || "USD",
    get("fixed_amount"),
  );
  const tiersResult = linesToTiers(get("tiers"));
  if ("error" in tiersResult) return { error: tiersResult.error };
  const existingConditions = existing ? parseConditions(existing) : { v: 1 as const };
  const conditionsInput: PromotionConditions = { v: 1 };
  const productIds = getAll("product_ids");
  if (productIds.length) conditionsInput.productIds = productIds;
  if (form.get("exclude_bump") === "1") conditionsInput.excludeBump = true;
  const minEligible = mergeMoneyField(
    JSON.stringify(existingConditions.minEligible ?? {}),
    get("min_eligible_currency") || "USD",
    get("min_eligible_amount"),
  );
  if (Object.keys(minEligible).length) conditionsInput.minEligible = minEligible;
  const list = (v: string) =>
    v.split(",").map((x) => x.trim()).filter(Boolean);
  const currencies = list(get("currencies")).map((c) => c.toUpperCase());
  if (currencies.length) conditionsInput.currencies = currencies;
  const countries = list(get("countries")).map((c) => c.toUpperCase());
  if (countries.length) conditionsInput.countries = countries;
  const countryGroups = getAll("country_groups");
  if (countryGroups.length) conditionsInput.countryGroups = countryGroups;
  const gateways = getAll("gateways");
  if (gateways.length) conditionsInput.gateways = gateways;
  const paymentMethods = getAll("payment_methods");
  if (paymentMethods.length) conditionsInput.paymentMethods = paymentMethods;
  if (form.get("first_paid_order") === "1") conditionsInput.firstPaidOrder = true;
  const customerType = get("customer_type");
  if (customerType === "new" || customerType === "returning") {
    conditionsInput.customerType = customerType;
  }
  const emailDomains = list(get("email_domains")).map((d) => d.toLowerCase());
  if (emailDomains.length) conditionsInput.emailDomains = emailDomains;
  const validated = validateConditions(conditionsInput);
  if ("error" in validated) return { error: validated.error };
  const limit = (v: string) => {
    const n = Math.floor(Number(v));
    return v && Number.isFinite(n) && n > 0 ? n : null;
  };
  const maxDiscount = mergeMoneyField(
    existing?.max_discount_json ?? "{}",
    get("max_discount_currency") || "USD",
    get("max_discount_amount"),
  );
  const minRemaining = mergeMoneyField(
    existing?.min_remaining_json ?? "{}",
    get("min_remaining_currency") || "USD",
    get("min_remaining_amount"),
  );
  if (!name) return { error: "Name is required." };
  if (trigger === "code" && !code) {
    return { error: "A code-trigger promotion needs a code." };
  }
  if (startsAt && endsAt && endsAt <= startsAt) {
    return { error: "End must be after start." };
  }
  if (!tiersResult.tiers.length) {
    if (actionType === "percent_bp" && percentBp <= 0) {
      return { error: "Percent off must be above 0 (or add spend tiers)." };
    }
    if (actionType === "fixed" && !Object.keys(fixed).length) {
      return { error: "Fixed discount needs an amount (or add spend tiers)." };
    }
  }
  return {
    values: {
      name, trigger, code, status, priority, startsAt, endsAt,
      stacking, stackGroup, actionType, percentBp,
      fixedJson: JSON.stringify(fixed),
      tiersJson: JSON.stringify(tiersResult.tiers),
      conditionsJson: JSON.stringify(validated.conditions),
      totalLimit: limit(get("total_limit")),
      perEmailLimit: limit(get("per_email_limit")),
      maxDiscountJson: JSON.stringify(maxDiscount),
      minRemainingJson: JSON.stringify(minRemaining),
    },
  };
}

export function registerAdminPromotions(admin: Admin): void {
  admin.get("/admin/promotions", async (c) => {
    const promotions = await loadAllPromotions(c.env);
    const body = `${adminTabs({ base: "/admin/promotions", current: "automatic", label: "Discount sections", tabs: [
        { key: "automatic", label: "Automatic discounts", href: "/admin/promotions" },
        { key: "codes", label: "Discount codes", href: "/admin/coupons" },
        { key: "simulator", label: "Simulator", href: "/admin/promotions/simulator" },
      ] })}
    <div class="card">
      <h2 style="margin-top:0">Templates</h2>
      <p style="display:flex;gap:10px;flex-wrap:wrap;margin:0">
        <a class="btn secondary" href="/admin/promotions/new?template=percent_code">Percent code</a>
        <a class="btn secondary" href="/admin/promotions/new?template=tiers">Spend tiers</a>
        <a class="btn secondary" href="/admin/promotions/new?template=payment">Payment offer</a>
        <a class="btn secondary" href="/admin/promotions/simulator">Simulator</a>
      </p>
      <p class="muted">Order: geo price → automatic rules → buyer code → payment offers.</p>
    </div>
    <div class="card" style="margin-top:18px">
    ${promotions.length ? `<div class="table-wrap"><table class="table-cards"><thead><tr><th scope="col">Promotion</th><th scope="col">Rule</th><th scope="col">Status</th><th scope="col">Used</th><th scope="col">Actions</th></tr></thead><tbody>
      ${promotions.map((row) => {
        const warnings = ruleWarnings(row, promotions);
        return `<tr><td data-label="Promotion"><a class="row-primary" href="/admin/promotions/${row.id}">${esc(row.name)}</a>${row.source_coupon_id ? ' <span class="badge grey">coupon</span>' : ""}${warnings.length ? ` <span class="badge warn" title="${esc(warnings.join(" "))}">warning</span>` : ""}</td>
        <td data-label="Rule">${esc(describeRule(row))}</td>
        <td data-label="Status">${statusPill(row.status)}</td>
        <td data-label="Used">${row.redeemed_count}${row.total_limit ? ` / ${row.total_limit}` : ""}${row.reserved_count ? ` (${row.reserved_count} reserved)` : ""}</td>
        <td data-label="Actions"><a class="btn secondary small" href="/admin/promotions/${row.id}">Edit</a>
        <form method="post" action="/admin/promotions/${row.id}/duplicate" style="display:inline;margin:0"><button class="btn ghost small" type="submit">Duplicate</button></form>
        ${row.status !== "archived" ? `<form method="post" action="/admin/promotions/${row.id}/archive" style="display:inline;margin:0"><button class="btn ghost small" type="submit">Archive</button></form>` : ""}</td></tr>`;
      }).join("")}
    </tbody></table></div>` : emptyState({
      icon: "tag",
      title: "No promotions yet",
      why: "Create an automatic offer, a discount code, spend tiers or a payment-method offer from a template above.",
      ctaHref: "/admin/promotions/new?template=percent_code",
      ctaLabel: "Create a percent code",
    })}
    </div>`;
    return c.html(adminPage({
      title: "Automatic discounts",
      active: "promotions",
      actionHtml: `<a class="btn" href="/admin/promotions/new">New automatic discount</a>`,
      body,
    }));
  });

  admin.get("/admin/promotions/new", async (c) => {
    const template = c.req.query("template") ?? "";
    return c.html(adminPage({
      title: "New promotion",
      active: "promotions",
      body: await promotionForm(c.env, { row: null, template }),
    }));
  });

  admin.get("/admin/promotions/simulator", async (c) => {
    const products = await c.env.DB.prepare(
      "SELECT id, title, price_minor, currency, bump_product_id, bump_price_minor FROM products WHERE status = 'active' ORDER BY title",
    ).all<{
      id: string; title: string; price_minor: number; currency: string;
      bump_product_id: string | null; bump_price_minor: number | null;
    }>();
    const q = (name: string) => (c.req.query(name) ?? "").trim();
    let resultHtml = "";
    if (q("product")) {
      const product = products.results.find((prod) => prod.id === q("product"));
      if (product) {
        const currency = (q("currency") || product.currency).toUpperCase();
        const subtotalOverride = q("subtotal") ? parseMoneyToMinor(q("subtotal")) : null;
        const lines = [{
          productId: product.id, title: product.title,
          priceMinor: subtotalOverride ?? product.price_minor,
          quantity: 1, isBump: false,
        }];
        if (q("bump") === "1" && product.bump_product_id) {
          const bump = await c.env.DB.prepare(
            "SELECT id, title, price_minor FROM products WHERE id = ?",
          ).bind(product.bump_product_id)
            .first<{ id: string; title: string; price_minor: number }>();
          if (bump) {
            lines.push({
              productId: bump.id, title: bump.title,
              priceMinor: product.bump_price_minor ?? bump.price_minor,
              quantity: 1, isBump: true,
            });
          }
        }
        const promotions = await loadAllPromotions(c.env);
        const email = q("email").toLowerCase();
        const evaluation = evaluatePromotions(promotions, lines, {
          currency,
          country: q("country").toUpperCase(),
          countryGroup: q("country_group").toUpperCase(),
          gateway: q("gateway").toLowerCase(),
          email,
          paidOrderCount: email
            ? await paidOrderCountForEmail(c.env, email)
            : q("paid_orders") !== ""
              ? Math.max(0, Math.floor(Number(q("paid_orders"))) || 0)
              : undefined,
          code: q("code"),
          explainAll: true,
        } as Parameters<typeof evaluatePromotions>[2], await promotionUsage(c.env, promotions, email));
        const subtotal = lines.reduce((s, l) => s + l.priceMinor, 0);
        resultHtml = `<div class="card" style="margin-top:18px">
          <h2 style="margin-top:0">Simulation result</h2>
          <p>Subtotal <strong>${fmtMoney(subtotal, currency)}</strong> → discount <strong>-${fmtMoney(evaluation.totalDiscountMinor, currency)}</strong> → <strong>${fmtMoney(subtotal - evaluation.totalDiscountMinor, currency)}</strong> before tax.</p>
          <h3>Applied</h3>
          ${evaluation.applied.length ? `<table><tr><th scope="col">Rule</th><th scope="col">Stage</th><th scope="col">Discount</th><th scope="col">Why</th></tr>
            ${evaluation.applied.map((a) => `<tr><td><strong>${esc(a.name)}</strong>${a.code ? ` (${esc(a.code)})` : ""}</td><td>${esc(a.stage)}</td><td>-${fmtMoney(a.amountMinor, currency)}</td><td>${esc(a.explanation)}</td></tr>`).join("")}</table>`
            : '<p class="muted">No rules applied.</p>'}
          <h3>Rejected</h3>
          ${evaluation.rejected.length ? `<table><tr><th scope="col">Rule</th><th scope="col">Stage</th><th scope="col">Reason</th></tr>
            ${evaluation.rejected.map((r) => `<tr><td>${esc(r.name)}${r.code ? ` (${esc(r.code)})` : ""}</td><td>${esc(r.stage)}</td><td>${esc(r.reason)}</td></tr>`).join("")}</table>`
            : '<p class="muted">No rules rejected.</p>'}
        </div>`;
      }
    }
    const body = `<div class="card">
      <h2 style="margin-top:0">Promotion simulator</h2>
      <p class="muted">Runs the exact checkout evaluation pipeline (automatic → code → gateway) and explains every applied and rejected rule. Prices here are the product base price unless you override the subtotal; checkout re-prices with geo/PPP first.</p>
      <form method="get" action="/admin/promotions/simulator">
        <label for="sim-product">Product</label>
        <select id="sim-product" name="product" required>
          ${products.results.map((prod) => `<option value="${prod.id}" ${q("product") === prod.id ? "selected" : ""}>${esc(prod.title)} — ${fmtMoney(prod.price_minor, prod.currency)}</option>`).join("")}
        </select>
        <div class="grid cols2">
          <div><label for="sim-subtotal">Subtotal override (optional)</label>
          <input id="sim-subtotal" name="subtotal" inputmode="decimal" value="${esc(q("subtotal"))}" placeholder="120.00"></div>
          <div><label for="sim-currency">Currency</label>
          <input id="sim-currency" name="currency" value="${esc(q("currency"))}" placeholder="USD" autocapitalize="characters"></div>
          <div><label for="sim-code">Code</label>
          <input id="sim-code" name="code" value="${esc(q("code"))}" placeholder="SAVE10" autocapitalize="characters"></div>
          <div><label for="sim-gateway">Gateway</label>
          <select id="sim-gateway" name="gateway">
            <option value="">Not chosen</option>
            ${GATEWAYS.map((g) => `<option value="${g}" ${q("gateway") === g ? "selected" : ""}>${g}</option>`).join("")}
          </select></div>
          <div><label for="sim-country">Country code</label>
          <input id="sim-country" name="country" value="${esc(q("country"))}" placeholder="IN" autocapitalize="characters"></div>
          <div><label for="sim-group">Country group</label>
          <select id="sim-group" name="country_group">
            <option value="">Unknown</option>
            ${COUNTRY_GROUPS.map((g) => `<option value="${g}" ${q("country_group") === g ? "selected" : ""}>${g}</option>`).join("")}
          </select></div>
          <div><label for="sim-email">Buyer email (checks order history + per-email limits)</label>
          <input id="sim-email" name="email" type="email" value="${esc(q("email"))}" placeholder="buyer@example.com"></div>
          <div><label for="sim-paid">…or paid order count</label>
          <input id="sim-paid" name="paid_orders" type="number" min="0" step="1" value="${esc(q("paid_orders"))}" placeholder="0"></div>
        </div>
        <div style="margin:10px 0"><input type="checkbox" id="sim-bump" name="bump" value="1" ${q("bump") === "1" ? "checked" : ""} style="width:auto">
        <label for="sim-bump" style="display:inline;font-weight:500;margin:0">Include order bump</label></div>
        <p><button class="btn" type="submit">Simulate</button>
        <a class="btn secondary" href="/admin/promotions">Back to promotions</a></p>
      </form>
    </div>${resultHtml}`;
    return c.html(adminPage({ title: "Discount simulator", active: "promotions", body: `${adminTabs({ base: "/admin/promotions", current: "simulator", label: "Discount sections", tabs: [
        { key: "automatic", label: "Automatic discounts", href: "/admin/promotions" },
        { key: "codes", label: "Discount codes", href: "/admin/coupons" },
        { key: "simulator", label: "Simulator", href: "/admin/promotions/simulator" },
      ] })}${body}` }));
  });

  admin.get("/admin/promotions/:id", async (c) => {
    const row = await c.env.DB.prepare("SELECT * FROM promotions WHERE id = ?")
      .bind(c.req.param("id")).first<PromotionRow>();
    if (!row) {
      return c.html(adminPage({ title: "Not found", active: "promotions", body: "<p>Promotion not found.</p>" }), 404);
    }
    return c.html(adminPage({
      title: `Edit: ${row.name}`,
      active: "promotions",
      body: await promotionForm(c.env, { row, template: "" }),
    }));
  });

  admin.post("/admin/promotions", async (c) => {
    const form = await c.req.formData();
    const parsed = parsePromotionForm(form, null);
    if ("error" in parsed) {
      return c.html(adminPage({
        title: "New promotion", active: "promotions",
        body: await promotionForm(c.env, { row: null, template: "" }, parsed.error),
      }), 400);
    }
    const v = parsed.values;
    const id = crypto.randomUUID();
    try {
      await c.env.DB.prepare(
        `INSERT INTO promotions
           (id, name, trigger_type, code, status, starts_at, ends_at, priority,
            stacking_policy, stack_group, action_type, percent_bp, fixed_json,
            tiers_json, conditions_json, total_limit, per_email_limit,
            max_discount_json, min_remaining_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        id, v.name, v.trigger, v.code || null, v.status, v.startsAt, v.endsAt,
        v.priority, v.stacking, v.stackGroup, v.actionType, v.percentBp,
        v.fixedJson, v.tiersJson, v.conditionsJson, v.totalLimit,
        v.perEmailLimit, v.maxDiscountJson, v.minRemainingJson,
      ).run();
    } catch {
      return c.html(adminPage({
        title: "New promotion", active: "promotions",
        body: await promotionForm(c.env, { row: null, template: "" }, "That code is already used by another promotion or coupon."),
      }), 400);
    }
    await audit(c.env, actor(c), "promotion_created", v.name);
    await bumpCacheVersion(c.env);
    return c.redirect(`/admin/promotions/${id}`);
  });

  admin.post("/admin/promotions/:id", async (c) => {
    const id = c.req.param("id");
    const existing = await c.env.DB.prepare("SELECT * FROM promotions WHERE id = ?")
      .bind(id).first<PromotionRow>();
    if (!existing) return c.redirect("/admin/promotions");
    const form = await c.req.formData();
    const parsed = parsePromotionForm(form, existing);
    if ("error" in parsed) {
      return c.html(adminPage({
        title: `Edit: ${existing.name}`, active: "promotions",
        body: await promotionForm(c.env, { row: existing, template: "" }, parsed.error),
      }), 400);
    }
    const v = parsed.values;
    try {
      await c.env.DB.prepare(
        `UPDATE promotions SET name = ?, trigger_type = ?, code = ?, status = ?,
           starts_at = ?, ends_at = ?, priority = ?, stacking_policy = ?,
           stack_group = ?, action_type = ?, percent_bp = ?, fixed_json = ?,
           tiers_json = ?, conditions_json = ?, total_limit = ?,
           per_email_limit = ?, max_discount_json = ?, min_remaining_json = ?,
           updated_at = datetime('now')
         WHERE id = ?`,
      ).bind(
        v.name, v.trigger, v.code || null, v.status, v.startsAt, v.endsAt,
        v.priority, v.stacking, v.stackGroup, v.actionType, v.percentBp,
        v.fixedJson, v.tiersJson, v.conditionsJson, v.totalLimit,
        v.perEmailLimit, v.maxDiscountJson, v.minRemainingJson, id,
      ).run();
    } catch {
      return c.html(adminPage({
        title: `Edit: ${existing.name}`, active: "promotions",
        body: await promotionForm(c.env, { row: existing, template: "" }, "That code is already used by another promotion or coupon."),
      }), 400);
    }
    await audit(c.env, actor(c), "promotion_updated", v.name);
    await bumpCacheVersion(c.env);
    return c.redirect(`/admin/promotions/${id}`);
  });

  admin.post("/admin/promotions/:id/archive", async (c) => {
    const id = c.req.param("id");
    await c.env.DB.prepare(
      "UPDATE promotions SET status = 'archived', updated_at = datetime('now') WHERE id = ?",
    ).bind(id).run();
    await audit(c.env, actor(c), "promotion_archived", id);
    await bumpCacheVersion(c.env);
    return c.redirect("/admin/promotions");
  });

  admin.post("/admin/promotions/:id/duplicate", async (c) => {
    const row = await c.env.DB.prepare("SELECT * FROM promotions WHERE id = ?")
      .bind(c.req.param("id")).first<PromotionRow>();
    if (!row) return c.redirect("/admin/promotions");
    const id = crypto.randomUUID();
    await c.env.DB.prepare(
      `INSERT INTO promotions
         (id, name, trigger_type, code, status, starts_at, ends_at, priority,
          stacking_policy, stack_group, action_type, percent_bp, fixed_json,
          tiers_json, conditions_json, total_limit, per_email_limit,
          max_discount_json, min_remaining_json)
       VALUES (?, ?, ?, NULL, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id, `${row.name} (copy)`, row.trigger_type, row.starts_at, row.ends_at,
      row.priority, row.stacking_policy, row.stack_group, row.action_type,
      row.percent_bp, row.fixed_json, row.tiers_json, row.conditions_json,
      row.total_limit, row.per_email_limit, row.max_discount_json,
      row.min_remaining_json,
    ).run();
    await audit(c.env, actor(c), "promotion_duplicated", row.name);
    return c.redirect(`/admin/promotions/${id}`);
  });

  // ---------- inventory ----------

  admin.get("/admin/inventory", async (c) => {
    const products = await c.env.DB.prepare(
      `SELECT id, title, slug, status, sku, gtin, track_stock, stock_on_hand,
              stock_reserved, low_stock_threshold, allow_backorder,
              show_available_stock
       FROM products WHERE status != 'archived'
       ORDER BY track_stock DESC, title`,
    ).all<{
      id: string; title: string; slug: string; status: string;
      sku: string | null; gtin: string | null; track_stock: number;
      stock_on_hand: number; stock_reserved: number;
      low_stock_threshold: number | null; allow_backorder: number;
      show_available_stock: number;
    }>().catch(() => ({ results: [] as never[] }));
    const low = await lowStockProducts(c.env);
    const movements = await c.env.DB.prepare(
      `SELECT m.created_at, m.delta_on_hand, m.delta_reserved, m.reason,
              m.actor, m.note, p.title
       FROM stock_movements m JOIN products p ON p.id = m.product_id
       ORDER BY m.created_at DESC, m.rowid DESC LIMIT 30`,
    ).all<{
      created_at: string; delta_on_hand: number; delta_reserved: number;
      reason: string; actor: string; note: string; title: string;
    }>().catch(() => ({ results: [] as never[] }));
    const tracked = products.results.filter((prod) => prod.track_stock);
    const adjustError = c.req.query("error") ?? "";
    const body = `${adjustError ? `<div class="flash error" role="alert">${esc(adjustError)}</div>` : ""}
    ${adminTabs({ base: "/admin/inventory", current: "stock", label: "Inventory sections", tabs: [
      { key: "stock", label: "Stock", count: tracked.length },
      { key: "movements", label: "Movements", count: movements.results.length },
    ] })}
    ${low.length ? `<div class="flash warn" role="alert"><strong>Low stock:</strong> ${low.map((prod) => `${esc(prod.title)} (${prod.available} available)`).join(", ")}. One email alert is sent per downward threshold crossing.</div>` : ""}
    <div class="card" data-tab-panel="stock">
      <h2 style="margin-top:0">Stock</h2>
      <p class="muted">Opt-in per product. Available = on hand − reserved; checkout reserves for 30 minutes.</p>
      ${products.results.length ? `<div class="table-wrap"><table class="table-cards"><thead><tr><th scope="col">Product</th><th scope="col">SKU / GTIN</th><th scope="col" class="num">On hand</th><th scope="col" class="num">Reserved</th><th scope="col" class="num">Available</th><th scope="col">State</th><th scope="col">Adjust on hand</th></tr></thead><tbody>
      ${products.results.map((prod) => {
        const available = availableStock(prod);
        const state = !prod.track_stock
          ? '<span class="badge grey">untracked</span>'
          : isSoldOut(prod)
            ? '<span class="badge bad">sold out</span>'
            : prod.low_stock_threshold !== null && available !== null && available <= prod.low_stock_threshold
              ? '<span class="badge warn">low stock</span>'
              : '<span class="badge">in stock</span>';
        return `<tr><td data-label="Product"><a class="row-primary" href="/admin/products/${prod.id}">${esc(prod.title)}</a></td>
        <td data-label="SKU / GTIN">${esc(prod.sku ?? "—")}${prod.gtin ? `<br><span class="muted">${esc(prod.gtin)}</span>` : ""}</td>
        <td data-label="On hand" class="num">${prod.track_stock ? prod.stock_on_hand : "—"}</td>
        <td data-label="Reserved" class="num">${prod.track_stock ? prod.stock_reserved : "—"}</td>
        <td data-label="Available" class="num">${available === null ? "∞" : available}</td>
        <td data-label="State">${state}${prod.allow_backorder ? ' <span class="badge grey">backorder</span>' : ""}</td>
        <td data-label="Adjust"><form method="post" action="/admin/inventory/${prod.id}/adjust" style="display:flex;gap:6px;flex-wrap:wrap;margin:0">
          <input name="set_on_hand" type="number" step="1" value="${prod.stock_on_hand}" aria-label="Set on hand for ${esc(prod.title)}" style="width:90px">
          <input name="reason" placeholder="Reason" aria-label="Adjustment reason" style="width:130px">
          <button class="btn secondary small" type="submit">Set</button></form></td></tr>`;
      }).join("")}
      </tbody></table></div>` : emptyState({
        icon: "box", title: "No products yet",
        why: "Add a product, then turn on stock tracking in its Inventory section.",
        ctaHref: "/admin/products/new", ctaLabel: "New product",
      })}
      ${tracked.length === 0 && products.results.length ? '<p class="muted">No product tracks stock yet — everything is unlimited until you opt a product in.</p>' : ""}
    </div>
    <div class="card" data-tab-panel="movements">
      <h2 style="margin-top:0">Recent stock movements</h2>
      ${movements.results.length ? `<table><tr><th scope="col">When (UTC)</th><th scope="col">Product</th><th scope="col">On hand</th><th scope="col">Reserved</th><th scope="col">Reason</th><th scope="col">By</th></tr>
      ${movements.results.map((m) => `<tr><td>${esc(m.created_at)}</td><td>${esc(m.title)}</td><td>${m.delta_on_hand > 0 ? "+" : ""}${m.delta_on_hand}</td><td>${m.delta_reserved > 0 ? "+" : ""}${m.delta_reserved}</td><td>${esc(m.reason)}${m.note ? ` — ${esc(m.note)}` : ""}</td><td>${esc(m.actor)}</td></tr>`).join("")}</table>`
      : '<p class="muted">No movements yet. Reservations, commits, releases and manual adjustments append here.</p>'}
    </div>`;
    return c.html(adminPage({ title: "Inventory", active: "inventory", body }));
  });

  admin.post("/admin/inventory/:id/adjust", async (c) => {
    const form = await c.req.formData();
    const setOnHand = Math.floor(Number(form.get("set_on_hand")));
    const reason = String(form.get("reason") ?? "").trim().slice(0, 200) || "manual adjustment";
    if (!Number.isFinite(setOnHand)) return c.redirect("/admin/inventory");
    const result = await adjustStock(c.env, c.req.param("id"), {
      setOnHand, reason, actor: actor(c),
    });
    if ("error" in result) {
      return c.redirect(`/admin/inventory?error=${encodeURIComponent(result.error)}`);
    }
    await audit(c.env, actor(c), "stock_adjusted", `${c.req.param("id")}: on_hand=${result.onHand} (${reason})`);
    return c.redirect("/admin/inventory");
  });
}
