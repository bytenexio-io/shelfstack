// Increment I admin: demo store seed/remove, REST API keys, outbound
// webhook subscriptions + delivery log. Registered from admin.ts after
// the auth + CSRF guard, so every route here inherits both.
//
// Secrets shown once: API key plaintext and webhook signing secrets are
// rendered exactly once in the POST response that creates/rotates them
// (never in a redirect URL, never again afterwards — lists show only
// prefixes).

import { Context, Hono } from "hono";
import { AppEnv, esc, getSettings } from "../lib/core";
import { adminPage, adminTabs, tabParam } from "../lib/html";
import { audit } from "../lib/security";
import {
  DEMO_COUPON_CODE,
  DEMO_SLUGS,
  demoStatus,
  removeDemo,
  seedDemo,
} from "../lib/demo";
import { ApiKeyRow, createApiKey, parseScopes } from "../lib/api_keys";
import {
  WEBHOOK_EVENT_LABELS,
  WEBHOOK_EVENT_TYPES,
  WebhookSubscription,
  generateWebhookSecret,
  parseSubscriptionEvents,
  replayWebhookDelivery,
  sendWebhookPing,
  validateWebhookUrl,
} from "../lib/outbound";

type Admin = Hono<AppEnv>;

function actor(c: {
  get: (k: "admin") => { email: string } | undefined;
}): string {
  return c.get("admin")?.email ?? "admin";
}

function flash(c: { req: { query: (k: string) => string | undefined } }): string {
  const saved = c.req.query("saved") ?? "";
  const error = c.req.query("error") ?? "";
  return `${saved ? `<p class="badge" role="status">${esc(saved)}</p>` : ""}
    ${error ? `<p class="badge bad" role="alert">${esc(error)}</p>` : ""}`;
}

function redirectWith(
  path: string,
  kind: "saved" | "error",
  message: string,
): string {
  return `${path}?${kind}=${encodeURIComponent(message)}`;
}

const COPY_SCRIPT = `<script>
document.querySelectorAll('[data-copy]').forEach(function(btn){
  btn.addEventListener('click', function(){
    var el = document.getElementById(btn.getAttribute('data-copy'));
    if (!el) return;
    el.select && el.select();
    if (navigator.clipboard) navigator.clipboard.writeText(el.value || el.textContent || '');
    btn.textContent = 'Copied';
  });
});
</script>`;

export function registerAdminDeveloper(admin: Admin): void {
  // ---------- demo store ----------

  admin.get("/admin/demo", async (c) => {
    const status = await demoStatus(c.env);
    const settings = await getSettings(c.env, ["test_mode"]);
    const countsHtml = Object.entries(status.counts)
      .map(
        ([kind, n]) =>
          `<tr><td>${esc(kind.replaceAll("_", " "))}</td><td>${n}</td></tr>`,
      )
      .join("");
    return c.html(
      adminPage({
        title: "Demo store",
        active: "demo",
        body: `${flash(c)}
        ${adminTabs({ base: "/admin/api-keys", current: "demo", label: "Developer sections", tabs: [
          { key: "keys", label: "API keys", href: "/admin/api-keys" },
          { key: "webhooks", label: "Webhooks", href: "/admin/webhooks" },
          { key: "demo", label: "Demo store", href: "/admin/demo" },
        ] })}
        <div class="card">
          <h2 style="margin-top:0">Sample data, one click</h2>
          <p class="muted">Seed a complete sample store to explore Shelfstack before adding real products:
          a main product with an <strong>order bump</strong> and <strong>post-purchase upsell</strong>,
          a <strong>lead magnet</strong> with a follow-up sequence step, a <strong>license-key product</strong>,
          a <strong>geo pricing rule</strong> (India group), <strong>testimonials</strong> clearly labelled as sample text,
          a <strong>countdown</strong>, the <strong>${DEMO_COUPON_CODE}</strong> coupon (10% off) and generated cover artwork.
          Seeding turns <strong>test mode on</strong> (TEST gateway — no real money) and shows a DEMO banner
          on the storefront and in admin while demo data is active.</p>
          <p class="muted">Everything seeded is recorded in a registry. Removal deletes exactly those
          rows and files — your own products, orders and settings are never touched. If a demo product
          was bought in a test checkout it is archived instead of deleted so order history stays intact.</p>
          ${
            status.active
              ? `<p><span class="badge warn">Demo data is active</span>
                 <span class="muted">Seeded ${esc(status.seededAt)} UTC · test mode ${settings.test_mode === "1" ? "on" : "off"}</span></p>
                 <table><tr><th scope="col">Seeded</th><th scope="col">Count</th></tr>${countsHtml}</table>
                 <p style="margin-top:14px">
                   <a class="btn secondary" href="/p/${DEMO_SLUGS.main}" target="_blank" rel="noopener">View sample product</a>
                   <a class="btn secondary" href="/free/${DEMO_SLUGS.magnet}" target="_blank" rel="noopener">View sample lead magnet</a>
                   <a class="btn secondary" href="/" target="_blank" rel="noopener">View storefront</a>
                 </p>
                 <form method="post" action="/admin/demo/remove" data-confirm="Remove all demo data? Only seeded sample rows/files are deleted; your own data is untouched.">
                   <label for="demo-confirm">Type REMOVE DEMO to confirm removal</label>
                   <input id="demo-confirm" name="confirm" autocomplete="off" placeholder="REMOVE DEMO">
                   <p style="margin-top:14px"><button class="btn danger" type="submit">Remove demo data</button></p>
                 </form>`
              : `<p><span class="badge grey">No demo data</span>
                 <span class="muted">Test mode is currently ${settings.test_mode === "1" ? "on" : "off"}; seeding turns it on and removal restores it.</span></p>
                 <form method="post" action="/admin/demo/seed">
                   <button class="btn" type="submit">Seed demo store</button>
                 </form>`
          }
        </div>`,
      }),
    );
  });

  admin.post("/admin/demo/seed", async (c) => {
    const result = await seedDemo(c.env);
    await audit(
      c.env,
      actor(c),
      "demo_seeded",
      result.alreadyActive
        ? "already active"
        : JSON.stringify(result.created),
    );
    const message = result.alreadyActive
      ? "Demo data is already active — nothing was seeded twice."
      : `Demo store seeded (${Object.entries(result.created)
          .map(([k, n]) => `${n} ${k.replaceAll("_", " ")}`)
          .join(", ")}). Test mode is on; the DEMO banner is showing.${
          result.skipped.length ? ` Skipped: ${result.skipped.join(" ")}` : ""
        }`;
    return c.redirect(redirectWith("/admin/demo", "saved", message));
  });

  admin.post("/admin/demo/remove", async (c) => {
    const form = await c.req.formData().catch(() => null);
    const confirm = String(form?.get("confirm") ?? "").trim();
    if (confirm !== "REMOVE DEMO") {
      return c.redirect(
        redirectWith(
          "/admin/demo",
          "error",
          "Type REMOVE DEMO exactly to confirm demo removal. Nothing was deleted.",
        ),
      );
    }
    const result = await removeDemo(c.env);
    await audit(c.env, actor(c), "demo_removed", JSON.stringify(result.removed));
    const removedText = Object.entries(result.removed)
      .map(([k, n]) => `${n} ${k.replaceAll("_", " ")}`)
      .join(", ");
    return c.redirect(
      redirectWith(
        "/admin/demo",
        "saved",
        `Demo data removed${removedText ? ` (${removedText})` : ""}. ${result.notes.join(" ")}`.trim(),
      ),
    );
  });

  // ---------- API keys ----------

  admin.get("/admin/api-keys", async (c) => {
    const keys = await c.env.DB.prepare(
      "SELECT * FROM api_keys ORDER BY created_at DESC, rowid DESC",
    ).all<ApiKeyRow>();
    const origin = new URL(c.req.url).origin;
    const rows = keys.results
      .map((k) => {
        const state = k.revoked_at
          ? '<span class="badge bad">revoked</span>'
          : k.expires_at &&
              k.expires_at <=
                new Date().toISOString().replace("T", " ").slice(0, 19)
            ? '<span class="badge bad">expired</span>'
            : '<span class="badge">active</span>';
        return `<tr>
          <td><strong>${esc(k.name)}</strong><br><code>${esc(k.key_prefix)}…</code></td>
          <td>${parseScopes(k.scopes).map(esc).join(", ")}</td>
          <td>${state}</td>
          <td>${esc(k.expires_at?.slice(0, 10) ?? "never")}</td>
          <td>${esc(k.last_used_at ?? "never")}</td>
          <td>${esc(k.created_at.slice(0, 10))}</td>
          <td>${k.revoked_at ? "" : `<form method="post" action="/admin/api-keys/${k.id}/revoke" data-confirm="Revoke this API key? Integrations using it will stop working immediately." style="margin:0"><button class="btn secondary small" type="submit">Revoke</button></form>`}</td>
        </tr>`;
      })
      .join("");
    return c.html(
      adminPage({
        title: "API keys",
        active: "api-keys",
        body: `${flash(c)}
        ${adminTabs({ base: "/admin/api-keys", current: "keys", label: "Developer sections", tabs: [
          { key: "keys", label: "API keys", href: "/admin/api-keys" },
          { key: "webhooks", label: "Webhooks", href: "/admin/webhooks" },
          { key: "demo", label: "Demo store", href: "/admin/demo" },
        ] })}
        <div class="card" data-tab-panel="keys">
          <h2 style="margin-top:0">REST API v1</h2>
          <p class="muted">Use API keys from your own scripts and integrations:
          <code>Authorization: Bearer ss_live_…</code> against <code>${esc(origin)}/api/v1/…</code>
          (products, orders, customers, coupons). <strong>Read</strong> keys can GET;
          <strong>read + write</strong> keys can also create products and coupons.
          Limit: 120 requests/minute per key. Keys are stored hashed and shown
          <strong>once</strong> at creation — copy yours then; it cannot be shown again.</p>
          <pre style="overflow:auto;background:#f5f5f4;padding:14px;border-radius:10px">curl ${esc(origin)}/api/v1/products?limit=5 \\
  -H "Authorization: Bearer ss_live_YOUR_KEY"</pre>
        </div>
        <div class="card" style="margin-top:18px" data-tab-panel="keys">
          <h2 style="margin-top:0">Create a key</h2>
          <form method="post" action="/admin/api-keys">
            <label for="key-name">Name (what will use this key?)</label>
            <input id="key-name" name="name" required maxlength="80" placeholder="Accounting sync">
            <label for="key-scopes">Scopes</label>
            <select id="key-scopes" name="scopes">
              <option value="read">Read only</option>
              <option value="read,write">Read + write</option>
            </select>
            <label for="key-expires">Expires (optional)</label>
            <input id="key-expires" name="expires_at" type="date">
            <p style="margin-top:16px"><button class="btn" type="submit">Create API key</button></p>
          </form>
        </div>
        <div class="card" style="margin-top:18px" data-tab-panel="keys">
          <h2 style="margin-top:0">Keys</h2>
          ${keys.results.length ? `<table><tr><th scope="col">Key</th><th scope="col">Scopes</th><th scope="col">Status</th><th scope="col">Expires</th><th scope="col">Last used (UTC)</th><th scope="col">Created</th><th scope="col"></th></tr>${rows}</table>` : '<p class="muted">No API keys yet.</p>'}
        </div>`,
      }),
    );
  });

  admin.post("/admin/api-keys", async (c) => {
    const form = await c.req.formData().catch(() => null);
    const name = String(form?.get("name") ?? "").trim();
    const scopesRaw = String(form?.get("scopes") ?? "read");
    const scopes = scopesRaw === "read,write" ? ["read", "write"] : ["read"];
    const expiresRaw = String(form?.get("expires_at") ?? "").trim();
    let expiresAt: string | null = null;
    if (expiresRaw) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresRaw)) {
        return c.redirect(
          redirectWith("/admin/api-keys", "error", "Expiry must be a valid date."),
        );
      }
      expiresAt = `${expiresRaw} 23:59:59`;
    }
    if (!name) {
      return c.redirect(
        redirectWith("/admin/api-keys", "error", "Give the key a name."),
      );
    }
    const created = await createApiKey(c.env, {
      name,
      scopes,
      expiresAt,
      createdBy: actor(c),
    });
    await audit(
      c.env,
      actor(c),
      "api_key_created",
      `${name} (${scopes.join(",")}) ${created.prefix}`,
    );
    return c.html(
      adminPage({
        title: "API key created",
        active: "api-keys",
        body: `<div class="card">
          <h2 style="margin-top:0">Copy your API key now</h2>
          <p class="muted">This is the only time the full key is shown. It is stored hashed,
          so it cannot be recovered later — if you lose it, revoke it and create a new one.
          Treat it like a password: anyone with it can ${scopes.includes("write") ? "read your store data and create products/coupons" : "read your store data"}.</p>
          <label for="new-api-key">API key (${esc(name)}, ${scopes.join(" + ")})</label>
          <input id="new-api-key" readonly value="${esc(created.plaintext)}">
          <p style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap">
            <button class="btn" type="button" data-copy="new-api-key">Copy key</button>
            <a class="btn secondary" href="/admin/api-keys">Done</a>
          </p>
        </div>${COPY_SCRIPT}`,
      }),
    );
  });

  admin.post("/admin/api-keys/:id/revoke", async (c) => {
    const result = await c.env.DB.prepare(
      `UPDATE api_keys SET revoked_at = datetime('now')
       WHERE id = ? AND revoked_at IS NULL`,
    )
      .bind(c.req.param("id"))
      .run();
    if ((result.meta.changes ?? 0) > 0) {
      await audit(c.env, actor(c), "api_key_revoked", c.req.param("id"));
    }
    return c.redirect(
      redirectWith("/admin/api-keys", "saved", "API key revoked."),
    );
  });

  // ---------- outbound webhooks ----------

  const eventCheckboxes = (selected: string[]): string =>
    WEBHOOK_EVENT_TYPES.map(
      (eventType) => `<div style="margin:8px 0">
        <input type="checkbox" id="ev-${eventType}" name="events" value="${eventType}" ${selected.includes(eventType) ? "checked" : ""} style="width:auto">
        <label for="ev-${eventType}" style="display:inline;font-weight:500;margin:0">
          <code>${eventType}</code> — ${esc(WEBHOOK_EVENT_LABELS[eventType])}
        </label>
      </div>`,
    ).join("");

  admin.get("/admin/webhooks", async (c) => {
    const subs = await c.env.DB.prepare(
      "SELECT * FROM webhook_subscriptions ORDER BY created_at DESC, rowid DESC",
    ).all<WebhookSubscription>();
    const deliveries = await c.env.DB.prepare(
      `SELECT d.*, s.name AS sub_name, s.url AS sub_url
       FROM webhook_deliveries d
       JOIN webhook_subscriptions s ON s.id = d.subscription_id
       ORDER BY d.created_at DESC, d.rowid DESC LIMIT 50`,
    ).all<Record<string, unknown>>();
    const settings = await getSettings(c.env, ["test_mode"]);
    const editId = c.req.query("edit") ?? "";
    const editing = subs.results.find((s) => s.id === editId) ?? null;

    const subRows = subs.results
      .map((s) => {
        const events = parseSubscriptionEvents(s.events_json);
        return `<tr>
          <td><strong>${esc(s.name || "(unnamed)")}</strong><br><code>${esc(s.url)}</code><br>
              <span class="muted">secret ${esc(s.secret_prefix)}…</span></td>
          <td>${events.map((e) => `<code>${esc(e)}</code>`).join("<br>") || '<span class="muted">none</span>'}</td>
          <td>${s.enabled ? '<span class="badge">enabled</span>' : '<span class="badge grey">disabled</span>'}</td>
          <td style="white-space:nowrap">
            <a href="/admin/webhooks?tab=subs&edit=${s.id}">Edit</a>
            <form method="post" action="/admin/webhooks/${s.id}/ping" style="display:inline;margin:0 0 0 8px"><button class="btn secondary small" type="submit">Test ping</button></form>
            <form method="post" action="/admin/webhooks/${s.id}/toggle" style="display:inline;margin:0 0 0 8px"><button class="btn secondary small" type="submit">${s.enabled ? "Disable" : "Enable"}</button></form>
          </td>
        </tr>`;
      })
      .join("");

    const deliveryRows = deliveries.results
      .map((d) => {
        const status = String(d.status);
        const cls =
          status === "delivered"
            ? ""
            : status === "failed" || status === "cancelled"
              ? "bad"
              : "warn";
        return `<tr>
          <td><code>${esc(String(d.event_type))}</code><br><span class="muted">${esc(String(d.sub_name || d.sub_url))}</span></td>
          <td><span class="badge ${cls}">${esc(status)}</span></td>
          <td>${d.response_code ? esc(String(d.response_code)) : "—"}</td>
          <td>${esc(String(d.attempts))}${Number(d.replay_count) > 0 ? ` <span class="muted">(replayed ${esc(String(d.replay_count))}×)</span>` : ""}</td>
          <td>${esc(String(d.created_at))}${d.error ? `<br><span class="muted">${esc(String(d.error))}</span>` : ""}</td>
          <td>${["delivered", "failed", "retrying", "cancelled"].includes(status) ? `<form method="post" action="/admin/webhooks/deliveries/${esc(String(d.id))}/replay" style="margin:0"><button class="btn secondary small" type="submit">Replay</button></form>` : ""}</td>
        </tr>`;
      })
      .join("");

    return c.html(
      adminPage({
        title: "Webhooks",
        active: "webhooks",
        body: `${flash(c)}
        ${adminTabs({ base: "/admin/api-keys", current: "webhooks", label: "Developer sections", tabs: [
          { key: "keys", label: "API keys", href: "/admin/api-keys" },
          { key: "webhooks", label: "Webhooks", href: "/admin/webhooks" },
          { key: "demo", label: "Demo store", href: "/admin/demo" },
        ] })}
        ${adminTabs({ base: "/admin/webhooks", current: editing ? "subs" : tabParam(c.req.query("tab"), ["subs", "deliveries"], "subs"), label: "Webhook sections", tabs: [
          { key: "subs", label: "Subscriptions", count: subs.results.length },
          { key: "deliveries", label: "Deliveries", count: deliveries.results.length },
        ] })}
        <div class="card" data-tab-panel="subs">
          <h2 style="margin-top:0">Outbound webhooks</h2>
          <p class="muted">Shelfstack POSTs signed JSON to your endpoints when store events happen.
          Every delivery carries <code>X-Shelfstack-Event</code>, <code>X-Shelfstack-Delivery</code>,
          <code>X-Shelfstack-Timestamp</code> and <code>X-Shelfstack-Signature: sha256=&lt;hex&gt;</code>
          (HMAC-SHA256 of <code>&lt;timestamp&gt;.&lt;raw body&gt;</code> with the subscription secret —
          verify it and reject timestamps older than 5 minutes).
          Failed deliveries retry with backoff, up to 5 attempts, then wait here for replay.
          URLs must be https${settings.test_mode === "1" ? " (http://localhost is allowed while test mode is on)" : ""}.
          Payloads never contain secrets, gateway payment IDs or license keys.</p>
        </div>
        <div class="card" style="margin-top:18px" data-tab-panel="subs">
          <h2 style="margin-top:0">${editing ? "Edit subscription" : "New subscription"}</h2>
          <form method="post" action="${editing ? `/admin/webhooks/${editing.id}` : "/admin/webhooks"}">
            <label for="wh-name">Name</label>
            <input id="wh-name" name="name" maxlength="80" value="${esc(editing?.name ?? "")}" placeholder="CRM sync">
            <label for="wh-url">Endpoint URL (https)</label>
            <input id="wh-url" name="url" required value="${esc(editing?.url ?? "")}" placeholder="https://example.com/hooks/shelfstack">
            <fieldset><legend>Events</legend>
              ${eventCheckboxes(editing ? parseSubscriptionEvents(editing.events_json) : ["order.paid"])}
            </fieldset>
            <div style="margin:12px 0">
              <input type="checkbox" id="wh-enabled" name="enabled" value="1" ${!editing || editing.enabled ? "checked" : ""} style="width:auto">
              <label for="wh-enabled" style="display:inline;font-weight:500;margin:0">Enabled</label>
            </div>
            <p style="margin-top:16px;display:flex;gap:10px;flex-wrap:wrap">
              <button class="btn" type="submit">${editing ? "Save subscription" : "Create subscription"}</button>
              ${editing ? '<a class="btn secondary" href="/admin/webhooks">Cancel edit</a>' : ""}
            </p>
          </form>
          ${editing ? `<form method="post" action="/admin/webhooks/${editing.id}/rotate-secret" data-confirm="Rotate the signing secret? The old secret stops working immediately; update your receiver with the new one." style="margin-top:10px">
              <button class="btn secondary small" type="submit">Rotate signing secret</button>
            </form>
            <form method="post" action="/admin/webhooks/${editing.id}/delete" data-confirm="Delete this subscription and its delivery log?" style="margin-top:10px">
              <button class="btn danger small" type="submit">Delete subscription</button>
            </form>` : ""}
        </div>
        <div class="card" style="margin-top:18px" data-tab-panel="subs">
          <h2 style="margin-top:0">Subscriptions</h2>
          ${subs.results.length ? `<table><tr><th scope="col">Endpoint</th><th scope="col">Events</th><th scope="col">Status</th><th scope="col"></th></tr>${subRows}</table>` : '<p class="muted">No webhook subscriptions yet.</p>'}
        </div>
        <div class="card" data-tab-panel="deliveries">
          <h2 style="margin-top:0">Recent deliveries</h2>
          ${deliveries.results.length ? `<table><tr><th scope="col">Event</th><th scope="col">Status</th><th scope="col">HTTP</th><th scope="col">Attempts</th><th scope="col">Created (UTC)</th><th scope="col"></th></tr>${deliveryRows}</table>` : '<p class="muted">No deliveries yet. Create a subscription and send a test ping.</p>'}
        </div>`,
      }),
    );
  });

  const readSubscriptionForm = async (
    c: Context<AppEnv>,
  ): Promise<
    | { ok: true; name: string; url: string; events: string[]; enabled: boolean }
    | { ok: false; error: string }
  > => {
    const form = await c.req.formData().catch(() => null);
    const name = String(form?.get("name") ?? "").trim().slice(0, 80);
    const settings = await getSettings(c.env, ["test_mode"]);
    const valid = validateWebhookUrl(
      String(form?.get("url") ?? ""),
      settings.test_mode === "1",
    );
    if (!valid.ok) return { ok: false, error: valid.error };
    const events = (form?.getAll("events") ?? [])
      .map(String)
      .filter((e) =>
        (WEBHOOK_EVENT_TYPES as readonly string[]).includes(e),
      );
    if (!events.length) {
      return { ok: false, error: "Choose at least one event." };
    }
    return {
      ok: true,
      name,
      url: valid.url,
      events,
      enabled: String(form?.get("enabled") ?? "") === "1",
    };
  };

  const secretShownPage = (
    title: string,
    secret: string,
    note: string,
  ): string =>
    adminPage({
      title,
      active: "webhooks",
      body: `<div class="card">
        <h2 style="margin-top:0">Copy the signing secret now</h2>
        <p class="muted">${esc(note)} This is the only time the full secret is shown.
        Your receiver uses it to verify <code>X-Shelfstack-Signature</code>
        (HMAC-SHA256 of <code>&lt;timestamp&gt;.&lt;raw body&gt;</code>).</p>
        <label for="wh-secret">Signing secret</label>
        <input id="wh-secret" readonly value="${esc(secret)}">
        <p style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap">
          <button class="btn" type="button" data-copy="wh-secret">Copy secret</button>
          <a class="btn secondary" href="/admin/webhooks">Done</a>
        </p>
      </div>${COPY_SCRIPT}`,
    });

  admin.post("/admin/webhooks", async (c) => {
    const input = await readSubscriptionForm(c);
    if (!input.ok) {
      return c.redirect(redirectWith("/admin/webhooks", "error", input.error));
    }
    const { secret, secretEnc, secretPrefix } =
      await generateWebhookSecret(c.env);
    const id = crypto.randomUUID();
    await c.env.DB.prepare(
      `INSERT INTO webhook_subscriptions
         (id, name, url, events_json, secret_enc, secret_prefix, enabled, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        input.name,
        input.url,
        JSON.stringify(input.events),
        secretEnc,
        secretPrefix,
        input.enabled ? 1 : 0,
        actor(c),
      )
      .run();
    await audit(
      c.env,
      actor(c),
      "webhook_subscription_created",
      `${input.url} ${input.events.join(",")}`,
    );
    return c.html(
      secretShownPage(
        "Webhook subscription created",
        secret,
        "Subscription created.",
      ),
    );
  });

  admin.post("/admin/webhooks/:id", async (c) => {
    const input = await readSubscriptionForm(c);
    if (!input.ok) {
      return c.redirect(
        redirectWith(
          `/admin/webhooks?edit=${c.req.param("id")}`,
          "error",
          input.error,
        ),
      );
    }
    const result = await c.env.DB.prepare(
      `UPDATE webhook_subscriptions
       SET name = ?, url = ?, events_json = ?, enabled = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(
        input.name,
        input.url,
        JSON.stringify(input.events),
        input.enabled ? 1 : 0,
        c.req.param("id"),
      )
      .run();
    if ((result.meta.changes ?? 0) === 0) {
      return c.redirect(
        redirectWith("/admin/webhooks", "error", "Subscription not found."),
      );
    }
    await audit(c.env, actor(c), "webhook_subscription_updated", input.url);
    return c.redirect(
      redirectWith("/admin/webhooks", "saved", "Subscription saved."),
    );
  });

  admin.post("/admin/webhooks/:id/toggle", async (c) => {
    await c.env.DB.prepare(
      `UPDATE webhook_subscriptions
       SET enabled = CASE WHEN enabled = 1 THEN 0 ELSE 1 END,
           updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(c.req.param("id"))
      .run();
    await audit(c.env, actor(c), "webhook_subscription_toggled", c.req.param("id"));
    return c.redirect(redirectWith("/admin/webhooks", "saved", "Subscription updated."));
  });

  admin.post("/admin/webhooks/:id/rotate-secret", async (c) => {
    const { secret, secretEnc, secretPrefix } =
      await generateWebhookSecret(c.env);
    const result = await c.env.DB.prepare(
      `UPDATE webhook_subscriptions
       SET secret_enc = ?, secret_prefix = ?, updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(secretEnc, secretPrefix, c.req.param("id"))
      .run();
    if ((result.meta.changes ?? 0) === 0) {
      return c.redirect(
        redirectWith("/admin/webhooks", "error", "Subscription not found."),
      );
    }
    await audit(c.env, actor(c), "webhook_secret_rotated", c.req.param("id"));
    return c.html(
      secretShownPage(
        "Signing secret rotated",
        secret,
        "The old secret no longer works; update your receiver now.",
      ),
    );
  });

  admin.post("/admin/webhooks/:id/delete", async (c) => {
    const id = c.req.param("id");
    await c.env.DB.batch([
      c.env.DB.prepare(
        "DELETE FROM webhook_deliveries WHERE subscription_id = ?",
      ).bind(id),
      c.env.DB.prepare("DELETE FROM webhook_subscriptions WHERE id = ?").bind(id),
    ]);
    await audit(c.env, actor(c), "webhook_subscription_deleted", id);
    return c.redirect(
      redirectWith("/admin/webhooks", "saved", "Subscription deleted."),
    );
  });

  admin.post("/admin/webhooks/:id/ping", async (c) => {
    const deliveryId = await sendWebhookPing(c.env, c.req.param("id"));
    if (!deliveryId) {
      return c.redirect(
        redirectWith("/admin/webhooks", "error", "Subscription not found."),
      );
    }
    await audit(c.env, actor(c), "webhook_test_ping", c.req.param("id"));
    return c.redirect(
      redirectWith(
        "/admin/webhooks",
        "saved",
        "Test ping queued. Refresh in a few seconds to see the delivery result below.",
      ),
    );
  });

  admin.post("/admin/webhooks/deliveries/:id/replay", async (c) => {
    const ok = await replayWebhookDelivery(c.env, c.req.param("id"));
    if (ok) {
      await audit(c.env, actor(c), "webhook_delivery_replayed", c.req.param("id"));
    }
    return c.redirect(
      redirectWith(
        "/admin/webhooks",
        ok ? "saved" : "error",
        ok
          ? "Delivery replay queued."
          : "That delivery cannot be replayed right now (it may already be queued).",
      ),
    );
  });
}
