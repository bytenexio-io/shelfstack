// Increment G admin: lead magnets, leads, sequence steps, analytics.
// Registered from admin.ts after the auth + CSRF guard. Magnet
// configuration itself (type, headline, stop rule, related product,
// free file) lives on the product form; this page manages the
// sequence, the lead list, exports and the embed snippet.

import { Hono } from "hono";
import { AppEnv, esc, getSettings,
  escapeLike,
} from "../lib/core";
import { adminPage, adminTabs, tabParam } from "../lib/html";
import { audit, turnstileConfig } from "../lib/security";
import {
  LeadRow,
  markLeadsUnsubscribed,
  MagnetRow,
  embedSnippet,
  leadsCsv,
  magnetStats,
  resendConfirm,
  runLeadSequences,
} from "../lib/leads";

type Admin = Hono<AppEnv>;

function actor(c: { get: (k: "admin") => { email: string } | undefined }): string {
  return c.get("admin")?.email ?? "admin";
}

function badge(text: string): string {
  const cls =
    text === "confirmed" || text === "converted"
      ? ""
      : text === "pending"
        ? "warn"
        : "bad";
  return `<span class="badge ${cls}">${esc(text)}</span>`;
}

interface LeadListRow extends LeadRow {
  magnet_title: string;
  magnet_slug: string;
}

function leadFilters(c: { req: { query: (k: string) => string | undefined } }) {
  return {
    magnet: c.req.query("magnet") ?? "",
    status: c.req.query("status") ?? "",
    q: (c.req.query("q") ?? "").trim(),
  };
}

async function queryLeads(
  env: AppEnv["Bindings"],
  filters: { magnet: string; status: string; q: string },
  limit = 500,
): Promise<LeadListRow[]> {
  const where: string[] = [];
  const binds: string[] = [];
  if (filters.magnet) {
    where.push("l.product_id = ?");
    binds.push(filters.magnet);
  }
  if (["pending", "confirmed", "unsubscribed", "converted"].includes(filters.status)) {
    where.push("l.status = ?");
    binds.push(filters.status);
  }
  if (filters.q) {
    where.push("(l.email LIKE ? ESCAPE '\\' OR l.name LIKE ? ESCAPE '\\')");
    binds.push(`%${escapeLike(filters.q)}%`, `%${escapeLike(filters.q)}%`);
  }
  const rows = await env.DB.prepare(
    `SELECT l.*, p.title AS magnet_title, p.slug AS magnet_slug
     FROM leads l JOIN products p ON p.id = l.product_id
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY l.created_at DESC, l.rowid DESC LIMIT ?`,
  )
    .bind(...binds, limit)
    .all<LeadListRow>()
    .catch(() => ({ results: [] as LeadListRow[] }));
  return rows.results;
}

export function registerAdminLeads(admin: Admin): void {
  admin.get("/admin/leads", async (c) => {
    // v0.14 IA: one job per tab. Default = the lead list only
    // (search/filter/export); magnets, sequence editor, analytics
    // and embed forms each get their own view. Old POST endpoints
    // are unchanged; edit_step deep-links into the sequence tab.
    const tab = tabParam(
      c.req.query("tab") ?? (c.req.query("edit_step") ? "sequences" : undefined),
      ["magnets", "sequences", "analytics", "forms"],
      "",
    );
    const filters = leadFilters(c);
    const [stats, leads, magnets, steps, turnstile] = await Promise.all([
      magnetStats(c.env),
      queryLeads(c.env, filters),
      c.env.DB.prepare(
        `SELECT * FROM products WHERE lead_magnet_enabled = 1
         AND status != 'archived' ORDER BY title`,
      ).all<MagnetRow>().catch(() => ({ results: [] as MagnetRow[] })),
      c.env.DB.prepare(
        `SELECT s.*, p.title AS magnet_title FROM lead_sequence_steps s
         JOIN products p ON p.id = s.product_id
         ORDER BY p.title, s.delay_days, s.sort_order`,
      ).all<{
        id: string; product_id: string; delay_days: number; subject: string;
        body: string; active: number; magnet_title: string;
      }>().catch(() => ({ results: [] as never[] })),
      turnstileConfig(c.env),
    ]);
    const origin = new URL(c.req.url).origin;
    const error = c.req.query("error") ?? "";
    const saved = c.req.query("saved") ?? "";
    const editStep = steps.results.find((s) => s.id === (c.req.query("edit_step") ?? ""));
    const pct = (v: number | null) => (v === null ? "—" : `${v.toFixed(1)}%`);
    const filterQuery = new URLSearchParams(
      Object.entries(filters).filter(([, v]) => v),
    ).toString();

    const statsHtml = stats.length
      ? `<div class="card"><h2 style="margin-top:0">Lead magnet analytics</h2>
        <p class="muted">Consented views only. Opt-in = leads / views; confirm = confirmed / leads.</p>
        <table><tr><th scope="col">Magnet</th><th scope="col">Views</th><th scope="col">Leads</th><th scope="col">Opt-in rate</th><th scope="col">Confirmed</th><th scope="col">Confirm rate</th><th scope="col">Unsubscribed</th><th scope="col">Sequence sent</th><th scope="col">Clicks</th><th scope="col">Conversions</th></tr>
        ${stats.map((s) => `<tr><td><strong>${esc(s.title)}</strong><br><span class="muted">/free/${esc(s.slug)}</span></td>
          <td>${s.views}</td><td>${s.optins}</td><td>${pct(s.optinRate)}</td>
          <td>${s.confirmed}</td><td>${pct(s.confirmRate)}</td><td>${s.unsubscribed}</td>
          <td>${s.sequenceSent}</td><td>${s.sequenceClicks}</td><td>${s.conversions}</td></tr>`).join("")}
        </table></div>`
      : `<div class="card"><h2 style="margin-top:0">No lead magnets yet</h2>
        <p class="muted">Create a product, set its type to <strong>Lead magnet (free)</strong> on the product form, attach the free file as the deliverable, and set it active. Its landing page appears at <code>/free/&lt;slug&gt;</code>.</p>
        <p><a class="btn" href="/admin/products/new">+ New product</a></p></div>`;

    const magnetsHtml = magnets.results.length ? `<div class="card">
        <table><tr><th scope="col">Magnet</th><th scope="col">Status</th><th scope="col">Landing page</th><th scope="col">Stop on purchase</th><th scope="col"></th></tr>
        ${magnets.results.map((m) => `<tr><td><strong>${esc(m.title)}</strong></td>
          <td>${m.status === "active" ? '<span class="badge">active</span>' : `<span class="badge warn">${esc(m.status)}</span>`}</td>
          <td><a href="/free/${esc(m.slug)}" target="_blank" rel="noopener">/free/${esc(m.slug)}</a></td>
          <td>${esc(m.lead_stop_mode)}</td>
          <td><a href="/admin/products/${m.id}">Edit settings</a> · <a href="/admin/leads?tab=forms">Embed form</a> · <a href="/admin/leads?tab=sequences">Sequence</a></td></tr>`).join("")}
        </table></div>`
      : `<div class="card"><h2 style="margin-top:0">No lead magnets yet</h2>
        <p class="muted">Create a product, set its type to <strong>Lead magnet (free)</strong>, attach the free file, and set it active. Its landing page appears at <code>/free/&lt;slug&gt;</code>.</p>
        <p><a class="btn" href="/admin/products/new">+ New product</a></p></div>`;

    const formsHtml = magnets.results.length ? magnets.results.map((m) => `
      <div class="card" style="margin-bottom:18px">
        <h2 style="margin-top:0">${esc(m.title)}</h2>
        <p class="muted">Hosted page: <a href="/free/${esc(m.slug)}" target="_blank" rel="noopener">${esc(origin)}/free/${esc(m.slug)}</a> — or paste this form into any website:</p>
        <label for="embed-${m.id}">Embeddable form</label>
        <textarea id="embed-${m.id}" rows="8" readonly>${esc(embedSnippet(origin, m, turnstile.enabled ? turnstile.siteKey : ""))}</textarea>
        <p style="margin-top:10px"><button class="btn secondary small" type="button" data-copy="#embed-${m.id}">Copy embed code</button></p>
      </div>`).join("")
      : `<div class="card"><p class="muted">Create a lead magnet first — its embed form will appear here.</p><p><a class="btn" href="/admin/leads?tab=magnets">Go to magnets</a></p></div>`;

    const stepForm = magnets.results.length ? `
      <div class="card">
        <h2 style="margin-top:0">${editStep ? "Edit sequence step" : "Automated sequence"}</h2>
        <p class="muted">Sends once per confirmed lead after the delay (checked every 15 minutes). Variables: <code>{{first_name}}</code> <code>{{name}}</code> <code>{{email}}</code> <code>{{store_name}}</code> <code>{{magnet_title}}</code> <code>{{magnet_url}}</code> <code>{{product_title}}</code> <code>{{product_url}}</code> <code>{{store_url}}</code>. Links are click-tracked.</p>
        <form method="post" action="${editStep ? `/admin/leads/steps/${editStep.id}` : "/admin/leads/steps"}">
          <div class="grid cols2">
            <div><label for="step-magnet">Magnet</label><select id="step-magnet" name="product_id">
              ${magnets.results.map((m) => `<option value="${m.id}" ${editStep?.product_id === m.id ? "selected" : ""}>${esc(m.title)}</option>`).join("")}
            </select></div>
            <div><label for="step-delay">Delay after confirmation (days, 0 = same day)</label>
            <input id="step-delay" name="delay_days" type="number" min="0" max="365" step="1" value="${editStep?.delay_days ?? 0}"></div>
          </div>
          <label for="step-subject">Subject</label>
          <input id="step-subject" name="subject" required maxlength="200" value="${esc(editStep?.subject ?? "")}" placeholder="Day 1: getting the most from {{magnet_title}}">
          <label for="step-body">Body (plain text)</label>
          <textarea id="step-body" name="body" rows="7" required placeholder="Hi {{first_name}},&#10;&#10;...&#10;&#10;{{product_url}}">${esc(editStep?.body ?? "")}</textarea>
          <div style="margin:12px 0"><input type="checkbox" id="step-active" name="active" value="1" ${!editStep || editStep.active ? "checked" : ""} style="width:auto">
          <label for="step-active" style="display:inline;font-weight:500;margin:0">Step active</label></div>
          <p><button class="btn" type="submit">${editStep ? "Save step" : "Add step"}</button>
          ${editStep ? '<a class="btn secondary" href="/admin/leads?tab=sequences">Cancel edit</a>' : ""}</p>
        </form>
        <table><tr><th scope="col">Magnet</th><th scope="col">Delay</th><th scope="col">Subject</th><th scope="col">Active</th><th scope="col"></th></tr>
        ${steps.results.map((s) => `<tr><td>${esc(s.magnet_title)}</td><td>${s.delay_days} day${s.delay_days === 1 ? "" : "s"}</td>
          <td>${esc(s.subject)}</td><td>${s.active ? '<span class="badge">active</span>' : '<span class="badge grey">off</span>'}</td>
          <td><a href="/admin/leads?tab=sequences&edit_step=${s.id}">Edit</a>
            <form method="post" action="/admin/leads/steps/${s.id}/toggle" style="display:inline;margin-left:8px"><button class="btn secondary small" type="submit">${s.active ? "Disable" : "Enable"}</button></form>
            <form method="post" action="/admin/leads/steps/${s.id}/delete" style="display:inline;margin-left:8px" data-confirm="Delete this sequence step? Leads who have not received it will skip it."><button class="btn danger small" type="submit">Delete</button></form>
          </td></tr>`).join("") || '<tr><td colspan="5" class="muted">No sequence steps yet. Add a day 0 / day 1 / day 3 series above.</td></tr>'}
        </table>
        <form method="post" action="/admin/leads/run-sequence" style="margin-top:16px">
          <button class="btn secondary" type="submit">Run sequence check now</button>
          <span class="muted">Sends every step that is due right now (cron also does this every 15 minutes).</span>
        </form>
      </div>` : "";

    const leadsHtml = `
      <div class="card">
        <form method="get" action="/admin/leads" class="filter-bar">
          <div><label for="f-magnet">Magnet</label><select id="f-magnet" name="magnet">
            <option value="">All magnets</option>
            ${magnets.results.map((m) => `<option value="${m.id}" ${filters.magnet === m.id ? "selected" : ""}>${esc(m.title)}</option>`).join("")}
          </select></div>
          <div><label for="f-status">Status</label><select id="f-status" name="status">
            <option value="">All statuses</option>
            ${["pending", "confirmed", "unsubscribed", "converted"].map((s) => `<option value="${s}" ${filters.status === s ? "selected" : ""}>${s}</option>`).join("")}
          </select></div>
          <div class="grow"><label for="f-q">Search email or name</label><input id="f-q" name="q" value="${esc(filters.q)}"></div>
          <button class="btn secondary" type="submit">Filter</button>
          <a class="btn secondary" href="/admin/leads/export.csv${filterQuery ? `?${filterQuery}` : ""}">Download CSV</a>
        </form>
        <table style="margin-top:14px"><tr><th scope="col">Email</th><th scope="col">Magnet</th><th scope="col">Status</th><th scope="col">Source / UTM</th><th scope="col">Signed up</th><th scope="col">Confirmed</th><th scope="col">Converted</th><th scope="col"></th></tr>
        ${leads.map((l) => `<tr>
          <td><strong>${esc(l.email)}</strong>${l.name ? `<br><span class="muted">${esc(l.name)}</span>` : ""}</td>
          <td>${esc(l.magnet_title)}</td>
          <td>${badge(l.status)}</td>
          <td>${esc([l.source, l.ref, l.utm_source, l.utm_medium, l.utm_campaign].filter(Boolean).join(" · ") || "—")}</td>
          <td>${esc(l.created_at)}</td>
          <td>${esc(l.confirmed_at ?? "—")}</td>
          <td>${l.converted_at ? `${esc(l.converted_at)}${l.converted_order_id ? `<br><a href="/admin/orders/${l.converted_order_id}">order</a>` : ""}` : "—"}</td>
          <td>${l.status === "pending" ? `<form method="post" action="/admin/leads/${l.id}/resend" style="display:inline"><button class="btn secondary small" type="submit">Resend confirm</button></form>` : ""}
            ${l.status !== "unsubscribed" ? `<form method="post" action="/admin/leads/${l.id}/unsubscribe" style="display:inline;margin-left:6px" data-confirm="Unsubscribe this lead from all marketing email?"><button class="btn secondary small" type="submit">Unsubscribe</button></form>` : ""}
            <form method="post" action="/admin/leads/${l.id}/delete" style="display:inline;margin-left:6px" data-confirm="Delete this lead? Their download links stop working."><button class="btn danger small" type="submit">Delete</button></form>
          </td></tr>`).join("") || '<tr><td colspan="8" class="muted">No leads match.</td></tr>'}
        </table>
      </div>`;

    return c.html(
      adminPage({
        title: "Leads",
        active: "leads",
        body: `${error ? `<div class="flash error" role="alert">${esc(error)}</div>` : ""}
        ${saved ? `<div class="flash success" role="status">${esc(saved)}</div>` : ""}
        ${adminTabs({ base: "/admin/leads", current: tab, label: "Leads sections", tabs: [
          { key: "", label: "Leads", count: leads.length },
          { key: "magnets", label: "Magnets", count: magnets.results.length },
          { key: "sequences", label: "Sequences", count: steps.results.length },
          { key: "analytics", label: "Analytics" },
          { key: "forms", label: "Forms & embed" },
        ] })}
        ${tab === "" ? leadsHtml : ""}
        ${tab === "magnets" ? magnetsHtml : ""}
        ${tab === "sequences" ? (stepForm || `<div class="card"><p class="muted">Create a lead magnet first — then build its follow-up sequence here.</p><p><a class="btn" href="/admin/leads?tab=magnets">Go to magnets</a></p></div>`) : ""}
        ${tab === "analytics" ? statsHtml : ""}
        ${tab === "forms" ? formsHtml : ""}`,
      }),
    );
  });

  admin.get("/admin/leads/export.csv", async (c) => {
    const leads = await queryLeads(c.env, leadFilters(c), 10000);
    await audit(c.env, actor(c), "leads_csv_export", String(leads.length));
    c.header("Content-Type", "text/csv; charset=utf-8");
    c.header("Content-Disposition", 'attachment; filename="leads.csv"');
    return c.body(
      leadsCsv(
        leads.map((l) => ({
          email: l.email, name: l.name, magnet: l.magnet_title,
          status: l.status, source: l.source, ref: l.ref,
          utm_source: l.utm_source, utm_medium: l.utm_medium,
          utm_campaign: l.utm_campaign, created_at: l.created_at,
          confirmed_at: l.confirmed_at, unsubscribed_at: l.unsubscribed_at,
          converted_at: l.converted_at,
        })),
      ),
    );
  });

  admin.post("/admin/leads/:id/delete", async (c) => {
    const id = c.req.param("id");
    const lead = await c.env.DB.prepare(
      "SELECT email FROM leads WHERE id = ?",
    ).bind(id).first<{ email: string }>();
    if (lead) {
      await c.env.DB.batch([
        c.env.DB.prepare("DELETE FROM lead_download_grants WHERE lead_id = ?").bind(id),
        c.env.DB.prepare("DELETE FROM lead_sequence_sends WHERE lead_id = ?").bind(id),
        c.env.DB.prepare("DELETE FROM leads WHERE id = ?").bind(id),
      ]);
      await audit(c.env, actor(c), "lead_deleted", lead.email);
    }
    return c.redirect("/admin/leads?saved=Lead+deleted");
  });

  admin.post("/admin/leads/:id/resend", async (c) => {
    const lead = await c.env.DB.prepare(
      `SELECT l.email, p.* FROM leads l JOIN products p ON p.id = l.product_id
       WHERE l.id = ?`,
    ).bind(c.req.param("id")).first<MagnetRow & { email: string }>();
    if (lead) {
      await resendConfirm(c.env, lead, lead.email, new URL(c.req.url).origin);
      await audit(c.env, actor(c), "lead_confirm_resent", lead.email);
    }
    return c.redirect("/admin/leads?saved=Confirmation+email+resent");
  });

  admin.post("/admin/leads/:id/unsubscribe", async (c) => {
    const lead = await c.env.DB.prepare(
      "SELECT email FROM leads WHERE id = ?",
    ).bind(c.req.param("id")).first<{ email: string }>();
    if (lead) {
      await c.env.DB.prepare(
        "INSERT OR IGNORE INTO suppressions (email, reason) VALUES (?, 'unsubscribe')",
      ).bind(lead.email).run();
      await markLeadsUnsubscribed(c.env, lead.email);
      await audit(c.env, actor(c), "lead_unsubscribed_by_admin", lead.email);
    }
    return c.redirect("/admin/leads?saved=Lead+unsubscribed");
  });

  async function stepFromForm(c: { req: { formData: () => Promise<FormData> } }) {
    const form = await c.req.formData();
    const productId = String(form.get("product_id") ?? "");
    const delayDays = Math.floor(Number(form.get("delay_days") ?? 0));
    const subject = String(form.get("subject") ?? "").trim().slice(0, 200);
    const body = String(form.get("body") ?? "").trim().slice(0, 20000);
    const active = form.get("active") === "1" ? 1 : 0;
    if (!productId) return { error: "Pick a lead magnet." };
    if (!Number.isFinite(delayDays) || delayDays < 0 || delayDays > 365) {
      return { error: "Delay must be between 0 and 365 days." };
    }
    if (!subject || !body) return { error: "Subject and body are required." };
    return { productId, delayDays, subject, body, active };
  }

  admin.post("/admin/leads/steps", async (c) => {
    const f = await stepFromForm(c);
    if ("error" in f) return c.redirect(`/admin/leads?tab=sequences&error=${encodeURIComponent(f.error!)}`);
    const magnet = await c.env.DB.prepare(
      "SELECT id FROM products WHERE id = ? AND lead_magnet_enabled = 1",
    ).bind(f.productId).first();
    if (!magnet) return c.redirect("/admin/leads?tab=sequences&error=That+product+is+not+a+lead+magnet.");
    await c.env.DB.prepare(
      `INSERT INTO lead_sequence_steps (id, product_id, delay_days, subject, body, active)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(crypto.randomUUID(), f.productId, f.delayDays, f.subject, f.body, f.active).run();
    await audit(c.env, actor(c), "lead_step_created", `day ${f.delayDays}: ${f.subject}`);
    return c.redirect("/admin/leads?tab=sequences&saved=Sequence+step+added");
  });

  admin.post("/admin/leads/steps/:id", async (c) => {
    const f = await stepFromForm(c);
    if ("error" in f) return c.redirect(`/admin/leads?tab=sequences&error=${encodeURIComponent(f.error!)}`);
    await c.env.DB.prepare(
      `UPDATE lead_sequence_steps SET product_id = ?, delay_days = ?, subject = ?,
         body = ?, active = ?, updated_at = datetime('now') WHERE id = ?`,
    ).bind(f.productId, f.delayDays, f.subject, f.body, f.active, c.req.param("id")).run();
    await audit(c.env, actor(c), "lead_step_updated", `day ${f.delayDays}: ${f.subject}`);
    return c.redirect("/admin/leads?tab=sequences&saved=Sequence+step+saved");
  });

  admin.post("/admin/leads/steps/:id/toggle", async (c) => {
    await c.env.DB.prepare(
      `UPDATE lead_sequence_steps SET active = 1 - active,
         updated_at = datetime('now') WHERE id = ?`,
    ).bind(c.req.param("id")).run();
    await audit(c.env, actor(c), "lead_step_toggled", c.req.param("id"));
    return c.redirect("/admin/leads?tab=sequences&saved=Sequence+step+updated");
  });

  admin.post("/admin/leads/steps/:id/delete", async (c) => {
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM lead_sequence_sends WHERE step_id = ?").bind(c.req.param("id")),
      c.env.DB.prepare("DELETE FROM lead_sequence_steps WHERE id = ?").bind(c.req.param("id")),
    ]);
    await audit(c.env, actor(c), "lead_step_deleted", c.req.param("id"));
    return c.redirect("/admin/leads?tab=sequences&saved=Sequence+step+deleted");
  });

  admin.post("/admin/leads/run-sequence", async (c) => {
    const result = await runLeadSequences(c.env, new URL(c.req.url).origin);
    await audit(c.env, actor(c), "lead_sequence_run", `sent ${result.sent}`);
    return c.redirect(`/admin/leads?tab=sequences&saved=${encodeURIComponent(result.note)}`);
  });

  // JSON runner for ops + smoke. Simulated clock is test-mode only,
  // exactly like the abandoned-recovery runner.
  admin.post("/admin/api/leads/run-sequence", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      simulateDaysAhead?: number;
    };
    let nowMs = Date.now();
    if (typeof body.simulateDaysAhead === "number" && body.simulateDaysAhead !== 0) {
      const s = await getSettings(c.env, ["test_mode"]);
      if (s.test_mode !== "1") {
        return c.json({ error: "Simulated clock is only available in test mode." }, 403);
      }
      nowMs += body.simulateDaysAhead * 86400_000;
    }
    const result = await runLeadSequences(
      c.env, new URL(c.req.url).origin, nowMs,
    );
    await audit(c.env, actor(c), "lead_sequence_run", `sent ${result.sent}`);
    return c.json(result);
  });
}
