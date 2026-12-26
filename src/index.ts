import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  CACHE: KVNamespace;
  EMAIL_QUEUE: Queue;
  MASTER_ENCRYPTION_KEY: string;
  APP_VERSION: string;
}

const app = new Hono<{ Bindings: Env }>();

app.use("*", secureHeaders());

function esc(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#faf9f7;color:#1c1917}
  main{max-width:560px;margin:8vh auto;padding:0 20px}
  .card{background:#fff;border:1px solid #e7e5e4;border-radius:16px;padding:32px;box-shadow:0 8px 30px rgba(0,0,0,.05)}
  h1{font-size:28px;margin:0 0 8px}
  p{color:#57534e;line-height:1.55}
  label{display:block;font-size:14px;font-weight:600;margin:18px 0 6px}
  input,select{width:100%;box-sizing:border-box;padding:11px 12px;border:1px solid #d6d3d1;border-radius:10px;font-size:15px}
  button{margin-top:24px;width:100%;padding:13px;border:0;border-radius:10px;background:#1c1917;color:#fff;font-size:16px;font-weight:600;cursor:pointer}
  .err{display:none;margin-top:16px;padding:12px;border-radius:10px;background:#fef2f2;color:#b91c1c;font-size:14px}
  .badge{display:inline-block;padding:3px 10px;border-radius:999px;background:#ecfdf5;color:#047857;font-size:13px;font-weight:600}
</style>
</head>
<body><main><div class="card">${body}</div></main></body>
</html>`;
}

async function adminCount(db: D1Database): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM admin_users")
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function getSetting(db: D1Database, key: string): Promise<string | null> {
  const row = await db
    .prepare("SELECT value FROM settings WHERE key = ?")
    .bind(key)
    .first<{ value: string }>();
  return row?.value ?? null;
}

// PBKDF2-SHA256 via WebCrypto. Iteration count is tuned for the Workers
// free-plan CPU budget; raise it if the instance runs on Workers Paid.
const PBKDF2_ITERATIONS = 100_000;

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function hashPassword(
  password: string,
  saltHex: string,
): Promise<string> {
  const salt = Uint8Array.from(
    saltHex.match(/.{2}/g)!.map((h) => parseInt(h, 16)),
  );
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS },
    key,
    256,
  );
  return toHex(bits);
}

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
    page(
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
         <button type="submit">Create store</button>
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
           if (res.ok) { location.href = '/'; return; }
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

  const saltHex = toHex(crypto.getRandomValues(new Uint8Array(16)).buffer);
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

app.get("/", async (c) => {
  if ((await adminCount(c.env.DB)) === 0) return c.redirect("/setup");
  const storeName = (await getSetting(c.env.DB, "store_name")) ?? "My Store";
  const row = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM products WHERE status = 'active'",
  ).first<{ n: number }>();
  const count = row?.n ?? 0;
  return c.html(
    page(
      storeName,
      `<span class="badge">Store is live</span>
       <h1 style="margin-top:14px">${esc(storeName)}</h1>
       <p>${count === 0 ? "No products yet. Add your first digital product from the admin panel." : `${count} product${count === 1 ? "" : "s"} available.`}</p>
       <p style="font-size:13px">Powered by Shelfstack ${esc(c.env.APP_VERSION)} (working name) — your store, your Cloudflare, 0% platform fee.</p>`,
    ),
  );
});

app.notFound((c) => c.json({ error: "Not found." }, 404));

export default {
  fetch: app.fetch,

  // Email outbox consumer. Real sending (ZeptoMail API, SMTP, Google
  // Workspace adapters) lands in Phase 1; Phase 0 only proves the queue
  // binding and consumer wiring.
  async queue(batch: MessageBatch): Promise<void> {
    for (const message of batch.messages) {
      message.ack();
    }
  },

  // Cron: abandoned-checkout recovery, analytics rollups and update
  // checks land in later phases.
  async scheduled(): Promise<void> {
    // Intentionally empty in Phase 0.
  },
};
