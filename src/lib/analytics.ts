// Milestone E: analytics upgrade — date ranges, conversion funnel
// with drop-off, revenue-by-day SVG chart, traffic source/UTM table,
// device split, top pages, CSV export, daily rollup for cron.
//
// Consent is unchanged: events only exist for consented visitors
// (client gate + server gate at ingestion), so every report here is
// consented-traffic-only by construction. Queries are bounded by
// the selected date range (max 366 days) and LIMITs; the
// analytics_daily rollup (cron) keeps long-range reads cheap.

import { Env, esc, fmtMoney } from "./core";

export interface DateRange {
  from: string; // YYYY-MM-DD inclusive
  to: string; // YYYY-MM-DD inclusive
  label: string;
}

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function parseDay(value: string | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : value;
}

// Range presets (?range=7|30|90) or custom ?from=&to=. Default 30d.
// Invalid/reversed input falls back to the default rather than erroring.
export function parseDateRange(query: {
  range?: string;
  from?: string;
  to?: string;
}): DateRange {
  const today = new Date();
  const from = parseDay(query.from);
  const to = parseDay(query.to);
  if (from && to && from <= to) {
    const days = (Date.parse(to) - Date.parse(from)) / 86400_000;
    if (days <= 366) return { from, to, label: `${from} to ${to}` };
  }
  const preset = [7, 30, 90, 365].includes(Number(query.range))
    ? Number(query.range)
    : 30;
  const start = new Date(today.getTime() - (preset - 1) * 86400_000);
  return {
    from: isoDay(start),
    to: isoDay(today),
    label: `last ${preset} days`,
  };
}

// Device class from the user agent, parsed at ingestion. Coarse on
// purpose (mobile/tablet/desktop/bot) — no fingerprinting.
export function deviceFromUserAgent(ua: string): string {
  const s = (ua || "").toLowerCase();
  if (!s) return "unknown";
  if (/bot|crawler|spider|slurp|headless|lighthouse|pingdom|uptime/.test(s)) return "bot";
  if (/ipad|tablet|kindle|silk/.test(s) || (/android/.test(s) && !/mobile/.test(s))) return "tablet";
  if (/iphone|ipod|android.*mobile|windows phone|blackberry|mobile/.test(s)) return "mobile";
  return "desktop";
}

export interface FunnelStep {
  event: string;
  label: string;
  count: number;
  fromPreviousPct: number | null;
  dropOffPct: number | null;
  fromStartPct: number | null;
}

export interface AnalyticsReport {
  range: DateRange;
  funnel: FunnelStep[];
  revenueByDay: Array<{ day: string; currency: string; orders: number; revenueMinor: number }>;
  chartCurrency: string;
  sources: Array<{
    source: string;
    medium: string;
    campaign: string;
    views: number;
    checkouts: number;
    purchases: number;
    revenueMinor: number;
    currency: string;
  }>;
  devices: Array<{ device: string; events: number; pct: number }>;
  topPages: Array<{ path: string; views: number }>;
  totals: { orders: number; revenueMinor: number; currency: string };
}

const FUNNEL_DEFS: Array<[string, string]> = [
  ["page_view", "Page views"],
  ["view_product", "Product views"],
  ["checkout_start", "Checkout starts"],
  ["purchase", "Purchases"],
];

export async function analyticsReport(
  env: Env,
  range: DateRange,
): Promise<AnalyticsReport> {
  const fromTs = `${range.from} 00:00:00`;
  const toTs = `${range.to} 23:59:59`;

  const funnelRows = await env.DB.prepare(
    `SELECT event_type, COUNT(*) AS n FROM events
     WHERE created_at >= ? AND created_at <= ?
       AND event_type IN ('page_view','view_product','checkout_start','purchase')
     GROUP BY event_type`,
  )
    .bind(fromTs, toTs)
    .all<{ event_type: string; n: number }>();
  const counts = new Map(funnelRows.results.map((r) => [r.event_type, r.n]));
  const funnel: FunnelStep[] = FUNNEL_DEFS.map(([event, label], i) => {
    const count = counts.get(event) ?? 0;
    const prev = i > 0 ? (counts.get(FUNNEL_DEFS[i - 1][0]) ?? 0) : null;
    const start = counts.get(FUNNEL_DEFS[0][0]) ?? 0;
    const fromPreviousPct = prev && prev > 0 ? (count / prev) * 100 : null;
    return {
      event,
      label,
      count,
      fromPreviousPct,
      dropOffPct: fromPreviousPct === null ? null : Math.max(0, 100 - fromPreviousPct),
      fromStartPct: start > 0 ? (count / start) * 100 : null,
    };
  });

  const revenueRows = await env.DB.prepare(
    `SELECT date(COALESCE(paid_at, created_at)) AS day, currency,
       COUNT(*) AS orders, COALESCE(SUM(total_minor),0) AS revenue
     FROM orders
     WHERE status = 'paid' AND gateway != 'test' AND COALESCE(paid_at, created_at) >= ?
       AND COALESCE(paid_at, created_at) <= ?
     GROUP BY day, currency ORDER BY day LIMIT 400`,
  )
    .bind(fromTs, toTs)
    .all<{ day: string; currency: string; orders: number; revenue: number }>();
  const revenueByDay = revenueRows.results.map((r) => ({
    day: r.day,
    currency: r.currency,
    orders: r.orders,
    revenueMinor: r.revenue,
  }));
  const byCurrency = new Map<string, number>();
  for (const r of revenueByDay) {
    byCurrency.set(r.currency, (byCurrency.get(r.currency) ?? 0) + r.revenueMinor);
  }
  const chartCurrency =
    [...byCurrency.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "USD";

  const sourceRows = await env.DB.prepare(
    `SELECT COALESCE(NULLIF(utm_source,''), NULLIF(ref,''), '(direct)') AS source,
       utm_medium AS medium, utm_campaign AS campaign,
       SUM(CASE WHEN event_type IN ('page_view','view_product') THEN 1 ELSE 0 END) AS views,
       SUM(CASE WHEN event_type = 'checkout_start' THEN 1 ELSE 0 END) AS checkouts,
       SUM(CASE WHEN event_type = 'purchase' AND meta_json NOT LIKE '%"gateway":"test"%' THEN 1 ELSE 0 END) AS purchases,
       COALESCE(SUM(CASE WHEN event_type = 'purchase' AND meta_json NOT LIKE '%"gateway":"test"%' THEN value_minor ELSE 0 END),0) AS revenue,
       MAX(currency) AS currency
     FROM events
     WHERE created_at >= ? AND created_at <= ?
     GROUP BY source, medium, campaign
     ORDER BY purchases DESC, views DESC LIMIT 30`,
  )
    .bind(fromTs, toTs)
    .all<{
      source: string; medium: string; campaign: string; views: number;
      checkouts: number; purchases: number; revenue: number; currency: string;
    }>();

  const deviceRows = await env.DB.prepare(
    `SELECT COALESCE(NULLIF(device,''),'unknown') AS device, COUNT(*) AS n
     FROM events WHERE created_at >= ? AND created_at <= ?
     GROUP BY device ORDER BY n DESC LIMIT 10`,
  )
    .bind(fromTs, toTs)
    .all<{ device: string; n: number }>()
    .catch(() => ({ results: [] as Array<{ device: string; n: number }> }));
  const deviceTotal = deviceRows.results.reduce((n, r) => n + r.n, 0);
  const devices = deviceRows.results.map((r) => ({
    device: r.device,
    events: r.n,
    pct: deviceTotal > 0 ? (r.n / deviceTotal) * 100 : 0,
  }));

  const pageRows = await env.DB.prepare(
    `SELECT path, COUNT(*) AS n FROM events
     WHERE created_at >= ? AND created_at <= ? AND event_type = 'page_view'
       AND path != ''
     GROUP BY path ORDER BY n DESC LIMIT 20`,
  )
    .bind(fromTs, toTs)
    .all<{ path: string; n: number }>()
    .catch(() => ({ results: [] as Array<{ path: string; n: number }> }));

  const totalsRow = await env.DB.prepare(
    `SELECT COUNT(*) AS orders, COALESCE(SUM(total_minor),0) AS revenue
     FROM orders WHERE status = 'paid' AND gateway != 'test' AND currency = ?
       AND COALESCE(paid_at, created_at) >= ? AND COALESCE(paid_at, created_at) <= ?`,
  )
    .bind(chartCurrency, fromTs, toTs)
    .first<{ orders: number; revenue: number }>();

  return {
    range,
    funnel,
    revenueByDay,
    chartCurrency,
    sources: sourceRows.results.map((r) => ({
      source: r.source,
      medium: r.medium,
      campaign: r.campaign,
      views: r.views,
      checkouts: r.checkouts,
      purchases: r.purchases,
      revenueMinor: r.revenue,
      currency: r.currency || chartCurrency,
    })),
    devices,
    topPages: pageRows.results.map((r) => ({ path: r.path, views: r.n })),
    totals: {
      orders: totalsRow?.orders ?? 0,
      revenueMinor: totalsRow?.revenue ?? 0,
      currency: chartCurrency,
    },
  };
}

// Inline SVG bar chart of revenue by day (no chart library). Every
// day in the range gets a bar (zero days included), with <title>
// tooltips and first/last date labels. Accessible via role="img"
// and an aria-label summary; the data table sits next to it in admin.
export function revenueChartSvg(report: AnalyticsReport): string {
  const { range, chartCurrency } = report;
  const days: string[] = [];
  const start = Date.parse(`${range.from}T00:00:00Z`);
  const end = Date.parse(`${range.to}T00:00:00Z`);
  for (let t = start; t <= end && days.length <= 366; t += 86400_000) {
    days.push(isoDay(new Date(t)));
  }
  const byDay = new Map<string, number>();
  for (const r of report.revenueByDay) {
    if (r.currency === chartCurrency) byDay.set(r.day, r.revenueMinor);
  }
  const max = Math.max(0, ...days.map((d) => byDay.get(d) ?? 0));
  const width = 720;
  const height = 220;
  const padBottom = 28;
  const padTop = 18;
  const chartH = height - padBottom - padTop;
  const barW = days.length ? width / days.length : width;
  const bars = days
    .map((day, i) => {
      const value = byDay.get(day) ?? 0;
      const h = max > 0 ? Math.max(value > 0 ? 2 : 0, (value / max) * chartH) : 0;
      const x = (i * barW).toFixed(1);
      const y = (padTop + chartH - h).toFixed(1);
      const w = Math.max(1, barW - 1).toFixed(1);
      return `<rect x="${x}" y="${y}" width="${w}" height="${h.toFixed(1)}" fill="var(--ss-accent,#92400e)"><title>${esc(day)}: ${esc(fmtMoney(value, chartCurrency))}</title></rect>`;
    })
    .join("");
  const label = `Revenue by day, ${range.from} to ${range.to}, total ${fmtMoney(report.totals.revenueMinor, chartCurrency)} across ${report.totals.orders} paid orders. Peak day ${fmtMoney(max, chartCurrency)}.`;
  return `<svg data-ss-revenue-chart viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="${esc(label)}" style="display:block">
  <line x1="0" y1="${padTop + chartH}" x2="${width}" y2="${padTop + chartH}" stroke="#d6d3d1"/>
  ${bars}
  <text x="0" y="${height - 8}" font-size="12" fill="currentColor">${esc(range.from)}</text>
  <text x="${width}" y="${height - 8}" font-size="12" fill="currentColor" text-anchor="end">${esc(range.to)}</text>
  <text x="0" y="12" font-size="12" fill="currentColor">Peak ${esc(fmtMoney(max, chartCurrency))} / day</text>
</svg>`;
}

function csvCell(value: string | number): string {
  const s = String(value);
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

// Long-format daily CSV: date,metric,value,currency. Event metrics
// come from consented analytics events; revenue/orders from paid
// orders. Bounded to the selected range.
export async function analyticsCsv(env: Env, range: DateRange): Promise<string> {
  const fromTs = `${range.from} 00:00:00`;
  const toTs = `${range.to} 23:59:59`;
  const eventRows = await env.DB.prepare(
    `SELECT date(created_at) AS day, event_type, COUNT(*) AS n,
       COALESCE(SUM(value_minor),0) AS value_sum, MAX(currency) AS currency
     FROM events
     WHERE created_at >= ? AND created_at <= ?
       AND event_type IN ('page_view','view_product','checkout_start','purchase','bump_shown','bump_taken','refund')
     GROUP BY day, event_type ORDER BY day, event_type LIMIT 5000`,
  )
    .bind(fromTs, toTs)
    .all<{ day: string; event_type: string; n: number; value_sum: number; currency: string }>();
  const orderRows = await env.DB.prepare(
    `SELECT date(COALESCE(paid_at, created_at)) AS day, currency,
       COUNT(*) AS orders, COALESCE(SUM(total_minor),0) AS revenue
     FROM orders
     WHERE status = 'paid' AND gateway != 'test' AND COALESCE(paid_at, created_at) >= ?
       AND COALESCE(paid_at, created_at) <= ?
     GROUP BY day, currency ORDER BY day LIMIT 1000`,
  )
    .bind(fromTs, toTs)
    .all<{ day: string; currency: string; orders: number; revenue: number }>();

  const lines = ["date,metric,value,currency"];
  for (const r of eventRows.results) {
    lines.push([r.day, r.event_type, r.n, ""].map(csvCell).join(","));
    if (r.event_type === "purchase" && r.value_sum) {
      lines.push([r.day, "purchase_value_minor", r.value_sum, r.currency || ""].map(csvCell).join(","));
    }
  }
  for (const r of orderRows.results) {
    lines.push([r.day, "paid_orders", r.orders, r.currency].map(csvCell).join(","));
    lines.push([r.day, "revenue_minor", r.revenue, r.currency].map(csvCell).join(","));
  }
  return `${lines.join("\n")}\n`;
}

// Cron rollup: recompute one day's analytics_daily rows from events
// (idempotent delete + insert). Called for yesterday and today.
export async function rollupAnalyticsDay(env: Env, day: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM analytics_daily WHERE day = ?").bind(day),
    env.DB.prepare(
      `INSERT INTO analytics_daily (day, event_type, device, utm_source, ref, event_count, value_minor_sum)
       SELECT date(created_at), event_type, device, utm_source, ref,
              COUNT(*), COALESCE(SUM(value_minor),0)
       FROM events WHERE date(created_at) = ?
       GROUP BY event_type, device, utm_source, ref`,
    ).bind(day),
  ]);
}

export async function runAnalyticsRollup(env: Env): Promise<void> {
  const today = isoDay(new Date());
  const yesterday = isoDay(new Date(Date.now() - 86400_000));
  await rollupAnalyticsDay(env, yesterday).catch(() => undefined);
  await rollupAnalyticsDay(env, today).catch(() => undefined);
}
