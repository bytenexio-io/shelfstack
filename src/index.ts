import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import {
  AppEnv,
  Env,
  adminCount,
  hashPassword,
  toHex,
} from "./lib/core";
import { simplePage } from "./lib/html";
import { processOutboxMessage } from "./lib/email";
import { getComplianceSettings, purgeOldEvents } from "./lib/compliance";
import { store } from "./routes/store";
import { admin } from "./routes/admin";

const app = new Hono<AppEnv>();

app.use("*", secureHeaders());

// Before setup completes, everything funnels to the setup wizard
// (except health + the wizard itself).
app.use("*", async (c, next) => {
  const path = c.req.path;
  if (path === "/api/health" || path === "/setup" || path === "/api/setup") {
    return next();
  }
  try {
    if ((await adminCount(c.env.DB)) === 0) return c.redirect("/setup");
  } catch {
    // Database not migrated yet; health endpoint reports the problem.
    if (path.startsWith("/api/") || path.startsWith("/admin")) {
      return c.json({ error: "Database not ready. Run migrations." }, 503);
    }
    return c.redirect("/setup");
  }
  return next();
});

app.get("/api/health", async (c) => {
  const checks: Record<string, string> = {};
  try {
    await c.env.DB.prepare("SELECT 1").first();
    checks.db = "ok";
  } catch {
    checks.db = "error";
  }
  try {
    await c.env.CACHE.get("__health__");
    checks.kv = "ok";
  } catch {
    checks.kv = "error";
  }
  try {
    await c.env.FILES.head("__health__");
    checks.r2 = "ok";
  } catch {
    checks.r2 = "error";
  }
  checks.queue = c.env.EMAIL_QUEUE ? "ok" : "missing";
  checks.encryptionKey = c.env.MASTER_ENCRYPTION_KEY ? "set" : "missing";
  const setupDone = checks.db === "ok" && (await adminCount(c.env.DB)) > 0;
  const ok = Object.values(checks).every((v) => v === "ok" || v === "set");
  return c.json(
    { ok, version: c.env.APP_VERSION, setupDone, checks },
    ok ? 200 : 503,
  );
});

app.get("/setup", async (c) => {
  if ((await adminCount(c.env.DB)) > 0) return c.redirect("/");
  return c.html(
    simplePage(
      "Set up your store",
      `<span class="badge">First-run setup</span>
       <h1 style="margin-top:14px">Set up your store</h1>
       <p>Create the admin account and name your store. Email and payment
       gateways are configured next, inside the admin panel.</p>
       <form id="f">
         <label for="storeName">Store name</label>
         <input id="storeName" required maxlength="80" placeholder="The Everyday Shelf">
         <label for="currency">Default currency</label>
         <select id="currency">
           <option value="USD">USD</option>
           <option value="INR">INR</option>
           <option value="EUR">EUR</option>
           <option value="GBP">GBP</option>
         </select>
         <label for="email">Admin email</label>
         <input id="email" type="email" required autocomplete="username">
         <label for="password">Admin password (10+ characters)</label>
         <input id="password" type="password" required minlength="10" autocomplete="new-password">
         <div class="err" id="err"></div>
         <button class="btn" style="width:100%;margin-top:24px" type="submit">Create store</button>
       </form>
       <script>
         document.getElementById('f').addEventListener('submit', async (e) => {
           e.preventDefault();
           const err = document.getElementById('err');
           err.style.display = 'none';
           const res = await fetch('/api/setup', {
             method: 'POST',
             headers: {'content-type': 'application/json'},
             body: JSON.stringify({
               storeName: document.getElementById('storeName').value,
               currency: document.getElementById('currency').value,
               email: document.getElementById('email').value,
               password: document.getElementById('password').value,
             }),
           });
           if (res.ok) { location.href = '/admin/login'; return; }
           const data = await res.json().catch(() => ({}));
           err.textContent = data.error || 'Setup failed. Please try again.';
           err.style.display = 'block';
         });
       </script>`,
    ),
  );
});

app.post("/api/setup", async (c) => {
  if ((await adminCount(c.env.DB)) > 0) {
    return c.json({ error: "Setup is already complete." }, 409);
  }
  let body: {
    storeName?: string;
    currency?: string;
    email?: string;
    password?: string;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid request." }, 400);
  }
  const storeName = (body.storeName ?? "").trim();
  const email = (body.email ?? "").trim().toLowerCase();
  const password = body.password ?? "";
  const currency = (body.currency ?? "USD").trim().toUpperCase();
  if (!storeName || storeName.length > 80) {
    return c.json({ error: "Enter a store name." }, 400);
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return c.json({ error: "Enter a valid admin email." }, 400);
  }
  if (password.length < 10) {
    return c.json({ error: "Password must be at least 10 characters." }, 400);
  }
  if (!/^[A-Z]{3}$/.test(currency)) {
    return c.json({ error: "Invalid currency." }, 400);
  }

  const saltHex = toHex(crypto.getRandomValues(new Uint8Array(16)));
  const passwordHash = await hashPassword(password, saltHex);
  const adminId = crypto.randomUUID();

  await c.env.DB.batch([
    c.env.DB.prepare(
      "INSERT INTO admin_users (id, email, password_hash, password_salt) VALUES (?, ?, ?, ?)",
    ).bind(adminId, email, passwordHash, saltHex),
    c.env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES ('store_name', ?), ('currency', ?), ('setup_completed_at', datetime('now'))",
    ).bind(storeName, currency),
    c.env.DB.prepare(
      "INSERT INTO audit_log (id, actor, action, detail) VALUES (?, ?, 'setup_completed', ?)",
    ).bind(crypto.randomUUID(), email, storeName),
  ]);

  return c.json({ ok: true });
});

app.route("/", store);
app.route("/", admin);

app.notFound((c) => c.json({ error: "Not found." }, 404));

export default {
  fetch: app.fetch,

  // Email outbox consumer: sends via the configured provider with
  // queue-level retries (exponential-ish backoff), max 5 attempts
  // enforced in processOutboxMessage.
  async queue(batch: MessageBatch<{ outboxId: string }>, env: Env): Promise<void> {
    for (const message of batch.messages) {
      try {
        const result = await processOutboxMessage(env, message.body.outboxId);
        if (result === "retry") {
          message.retry({ delaySeconds: Math.min(900, 60 * 2 ** message.attempts) });
        } else {
          message.ack();
        }
      } catch {
        message.retry({ delaySeconds: 120 });
      }
    }
  },

  // Cron: re-queue stuck emails, mark stale checkout sessions abandoned,
  // prune expired sessions, purge analytics events past the retention
  // setting (0 days = keep forever). Abandoned-checkout recovery emails
  // and analytics rollups land in Phase 2.
  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    try {
      const stuck = await env.DB.prepare(
        `SELECT id FROM email_outbox
         WHERE status = 'queued' AND created_at < datetime('now', '-10 minutes')
         LIMIT 50`,
      ).all<{ id: string }>();
      for (const row of stuck.results) {
        await env.EMAIL_QUEUE.send({ outboxId: row.id });
      }
      await env.DB.batch([
        env.DB.prepare(
          `UPDATE checkout_sessions SET status = 'abandoned', updated_at = datetime('now')
           WHERE status = 'open' AND created_at < datetime('now', '-24 hours')`,
        ),
        env.DB.prepare("DELETE FROM sessions WHERE expires_at <= datetime('now')"),
      ]);
      const compliance = await getComplianceSettings(env);
      if (compliance.analyticsRetentionDays > 0) {
        await purgeOldEvents(env, compliance.analyticsRetentionDays);
      }
    } catch {
      // Cron failures must not crash the Worker; next run retries.
    }
  },
};
