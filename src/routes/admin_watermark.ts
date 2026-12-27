// Increment H admin endpoints: PDF watermark status/regenerate per
// order, and the update-notice check/dismiss API. Registered from
// admin.ts after the auth + CSRF guard, so every route here inherits
// both. Settings/product/order-page UI lives in admin.ts.

import { Context, Hono } from "hono";
import { AppEnv, getSettings, setSetting } from "../lib/core";
import { audit } from "../lib/security";
import {
  listOrderWatermarks,
  regenerateWatermarkJob,
} from "../lib/watermark";
import {
  appVersion,
  checkForUpdate,
  getCachedUpdate,
  parseSemver,
} from "../lib/updates";

function jobJson(job: Awaited<ReturnType<typeof listOrderWatermarks>>[number]) {
  return {
    id: job.id,
    filename: job.filename,
    status: job.status,
    reason: job.reason,
    detail: job.detail,
    stampText: job.stamp_text,
    pageCount: job.page_count,
    stampedSizeBytes: job.stamped_size_bytes,
    originalSha256: job.original_sha256,
    stampedSha256: job.stamped_sha256,
    attempts: job.attempts,
    updatedAt: job.updated_at,
    completedAt: job.completed_at,
  };
}

export function registerAdminWatermarkUpdates(admin: Hono<AppEnv>): void {
  admin.get("/admin/api/orders/:id/watermarks", async (c) => {
    const jobs = await listOrderWatermarks(c.env, c.req.param("id"));
    return c.json({ watermarks: jobs.map(jobJson) });
  });

  const regenerate = async (c: Context<AppEnv>) => {
    const orderId = c.req.param("id") ?? "";
    const jobId = c.req.param("jobId") ?? "";
    const jobs = await listOrderWatermarks(c.env, orderId);
    if (!jobs.some((j) => j.id === jobId)) return null;
    const job = await regenerateWatermarkJob(c.env, jobId);
    await audit(
      c.env,
      c.get("admin")?.email ?? "admin",
      "watermark_regenerated",
      `${orderId} ${job?.filename ?? jobId} ${job?.status ?? "unknown"}`,
    );
    return job;
  };

  admin.post("/admin/api/orders/:id/watermarks/:jobId/regenerate", async (c) => {
    const job = await regenerate(c);
    if (!job) return c.json({ error: "Watermark job not found for this order." }, 404);
    return c.json({ ok: true, watermark: jobJson(job) });
  });

  admin.post("/admin/orders/:id/watermarks/:jobId/regenerate", async (c) => {
    await regenerate(c);
    return c.redirect(`/admin/orders/${c.req.param("id")}`);
  });

  // ---------- update notice ----------

  admin.get("/admin/api/updates", async (c) => {
    const cached = await getCachedUpdate(c.env);
    return c.json({
      currentVersion: appVersion(c.env),
      update: cached,
    });
  });

  admin.post("/admin/api/updates/check", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      force?: boolean;
      // Test-mode-only payload injection for the smoke suite: lets it
      // exercise release/tag parsing and semver comparison without
      // network access or a real repo. Rejected outside test mode.
      testPayload?: { release?: unknown; tags?: unknown; error?: boolean };
      testCurrentVersion?: string;
    };
    const injected = body.testPayload !== undefined || body.testCurrentVersion !== undefined;
    if (injected) {
      const s = await getSettings(c.env, ["test_mode"]);
      if (s.test_mode !== "1") {
        return c.json(
          { error: "Injected update payloads are only available in test mode." },
          403,
        );
      }
    }
    const info = await checkForUpdate(c.env, {
      force: body.force === true || injected,
      injected: body.testPayload,
      testCurrentVersion:
        injected && body.testCurrentVersion && parseSemver(body.testCurrentVersion)
          ? body.testCurrentVersion
          : undefined,
    });
    await audit(
      c.env,
      c.get("admin")?.email ?? "admin",
      "update_check",
      `${info.repo} current ${info.currentVersion} latest ${info.latestVersion ?? "unknown"} ${info.status}`,
    );
    return c.json({ ok: info.status === "ok", update: info });
  });

  const dismiss = async (version: string, actor: string, env: AppEnv["Bindings"]) => {
    if (!parseSemver(version)) return false;
    await setSetting(env, "update_dismissed_version", version.replace(/^v/, ""));
    await audit(env, actor, "update_dismissed", version);
    return true;
  };

  admin.post("/admin/api/updates/dismiss", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { version?: string };
    const ok = await dismiss(
      String(body.version ?? ""),
      c.get("admin")?.email ?? "admin",
      c.env,
    );
    return ok
      ? c.json({ ok: true })
      : c.json({ error: "Enter a valid version to dismiss." }, 400);
  });

  admin.post("/admin/updates/dismiss", async (c) => {
    const form = await c.req.formData().catch(() => null);
    await dismiss(
      String(form?.get("version") ?? ""),
      c.get("admin")?.email ?? "admin",
      c.env,
    );
    // Back to wherever the banner was dismissed from (same-origin
    // path only), else the dashboard.
    const referer = c.req.header("referer") ?? "";
    let target = "/admin";
    try {
      const url = new URL(referer);
      if (url.origin === new URL(c.req.url).origin && url.pathname.startsWith("/admin")) {
        target = url.pathname;
      }
    } catch {
      // keep default
    }
    return c.redirect(target);
  });
}
