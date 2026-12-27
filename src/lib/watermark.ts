// PDF watermark jobs: per-product opt-in, buyer-stamped copies cached
// in R2 per order item, generated asynchronously on the existing queue
// (message { type: "watermark", jobId }) with a cron sweep as the
// safety net. Downloads serve the stamped copy when one exists and
// the untouched original otherwise — pending, unsupported and failed
// jobs never block the buyer. The stamper itself is lib/pdf.ts; see
// its header for the supported-PDF scope and its limits.
//
// CPU honesty: stamping parses the whole file in memory. On the
// Workers free plan (10ms CPU per invocation) only small PDFs will
// finish; Workers Paid raises the budget to 30s+ and is recommended
// for watermarking anything beyond a few MB / a few dozen pages. The
// size and page guards below keep a single job bounded either way.

import { Env, getSettings } from "./core";
import { PdfUnsupportedError, stampPdf } from "./pdf";

export const WATERMARK_SETTING_KEYS = [
  "watermark_text_template",
  "watermark_position", // diagonal | footer | both
  "watermark_opacity_percent",
  "watermark_font_size",
  "watermark_max_size_mb",
  "watermark_max_pages",
];

export const DEFAULT_WATERMARK_TEMPLATE =
  "Licensed to {{email}} - Order {{order_number}}";

export interface WatermarkSettings {
  template: string;
  position: "diagonal" | "footer" | "both";
  opacity: number; // 0..1
  fontSize: number;
  maxSizeBytes: number;
  maxPages: number;
}

export async function getWatermarkSettings(env: Env): Promise<WatermarkSettings> {
  const s = await getSettings(env, WATERMARK_SETTING_KEYS);
  const position = ["diagonal", "footer", "both"].includes(s.watermark_position)
    ? (s.watermark_position as WatermarkSettings["position"])
    : "both";
  const opacityPercent = Number(s.watermark_opacity_percent);
  const fontSize = Number(s.watermark_font_size);
  const maxSizeMb = Number(s.watermark_max_size_mb);
  const maxPages = Math.floor(Number(s.watermark_max_pages));
  return {
    template: s.watermark_text_template || DEFAULT_WATERMARK_TEMPLATE,
    position,
    opacity: Number.isFinite(opacityPercent) && opacityPercent > 0
      ? Math.min(0.9, Math.max(0.03, opacityPercent / 100))
      : 0.18,
    fontSize: Number.isFinite(fontSize) && fontSize > 0
      ? Math.min(96, Math.max(10, fontSize))
      : 28,
    // 0 is honoured literally (every PDF is "too large") so the guard
    // can be used as a kill switch; blank/invalid falls back to 25MB.
    maxSizeBytes: s.watermark_max_size_mb !== "" && Number.isFinite(maxSizeMb) && maxSizeMb >= 0
      ? Math.floor(maxSizeMb * 1024 * 1024)
      : 25 * 1024 * 1024,
    maxPages: Number.isFinite(maxPages) && maxPages > 0 ? Math.min(5000, maxPages) : 500,
  };
}

export function renderStampText(
  template: string,
  vars: {
    email: string;
    orderNumber: string;
    orderId: string;
    storeName: string;
    productTitle: string;
  },
): string {
  const map: Record<string, string> = {
    email: vars.email,
    order_number: vars.orderNumber,
    order_id: vars.orderId,
    store_name: vars.storeName,
    product_title: vars.productTitle,
    date: new Date().toISOString().slice(0, 10),
  };
  const text = template.replace(/\{\{(\w+)\}\}/g, (_, k: string) => map[k] ?? "");
  // Single line, bounded: the stamp must stay readable and the content
  // stream small whatever the template expands to.
  return text.replace(/\s+/g, " ").trim().slice(0, 160) ||
    `Licensed to ${vars.email} - Order ${vars.orderNumber}`;
}

export function isPdfFile(filename: string, contentType: string): boolean {
  return contentType.toLowerCase().includes("application/pdf") ||
    filename.toLowerCase().endsWith(".pdf");
}

export interface WatermarkJob {
  id: string;
  order_id: string;
  order_item_id: string;
  product_id: string | null;
  product_file_id: string;
  status: string;
  reason: string;
  detail: string;
  stamp_text: string;
  stamped_r2_key: string | null;
  stamped_size_bytes: number | null;
  page_count: number | null;
  original_sha256: string;
  stamped_sha256: string;
  attempts: number;
  filename: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export async function listOrderWatermarks(
  env: Env,
  orderId: string,
): Promise<WatermarkJob[]> {
  const rows = await env.DB.prepare(
    `SELECT j.*, f.filename AS filename FROM watermark_jobs j
     JOIN product_files f ON f.id = j.product_file_id
     WHERE j.order_id = ? ORDER BY j.created_at`,
  )
    .bind(orderId)
    .all<WatermarkJob>()
    .catch(() => ({ results: [] as WatermarkJob[] }));
  return rows.results;
}

export async function getWatermarkJob(
  env: Env,
  orderItemId: string | null,
  productFileId: string,
): Promise<WatermarkJob | null> {
  if (!orderItemId) return null;
  return env.DB.prepare(
    `SELECT j.*, f.filename AS filename FROM watermark_jobs j
     JOIN product_files f ON f.id = j.product_file_id
     WHERE j.order_item_id = ? AND j.product_file_id = ?`,
  )
    .bind(orderItemId, productFileId)
    .first<WatermarkJob>()
    .catch(() => null);
}

async function enqueueWatermark(env: Env, jobId: string): Promise<void> {
  await env.EMAIL_QUEUE.send({ type: "watermark", jobId }).catch(() => undefined);
}

// Create (idempotently) watermark jobs for every PDF deliverable of a
// paid order whose owning product — or the purchased product, for
// bundles — has watermarking on, and queue the new/pending ones.
// Safe to call on every completion retry, thank-you view, resend and
// download: existing ready/unsupported/failed jobs are left alone.
export async function ensureWatermarkJobs(
  env: Env,
  order: { id: string; email: string; order_number: string },
  files: Array<{
    orderItemId: string;
    productId: string | null;
    productFileId: string;
    filename: string;
    contentType: string;
    watermarkEnabled: boolean;
  }>,
): Promise<WatermarkJob[]> {
  for (const file of files) {
    if (!file.watermarkEnabled || !isPdfFile(file.filename, file.contentType)) continue;
    const id = crypto.randomUUID();
    const inserted = await env.DB.prepare(
      `INSERT OR IGNORE INTO watermark_jobs
         (id, order_id, order_item_id, product_id, product_file_id, status)
       VALUES (?, ?, ?, ?, ?, 'pending')`,
    )
      .bind(id, order.id, file.orderItemId, file.productId, file.productFileId)
      .run()
      .catch(() => null);
    if (inserted && (inserted.meta.changes ?? 0) > 0) {
      await enqueueWatermark(env, id);
    } else {
      const existing = await getWatermarkJob(env, file.orderItemId, file.productFileId);
      if (existing && existing.status === "pending") {
        await enqueueWatermark(env, existing.id);
      }
    }
  }
  return listOrderWatermarks(env, order.id);
}

async function sha256OfBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// Process one job. Returns "retry" only for transient-looking
// failures (R2/DB hiccups); deterministic outcomes (ready,
// unsupported, failed) are final until an admin regenerates.
export async function processWatermarkJob(
  env: Env,
  jobId: string,
): Promise<"done" | "retry"> {
  const job = await env.DB.prepare(
    `SELECT j.*, f.r2_key AS r2_key, f.filename AS filename,
            f.size_bytes AS size_bytes, o.email AS buyer_email,
            o.order_number AS order_number, o.status AS order_status,
            p.title AS product_title
     FROM watermark_jobs j
     JOIN product_files f ON f.id = j.product_file_id
     JOIN orders o ON o.id = j.order_id
     LEFT JOIN products p ON p.id = j.product_id
     WHERE j.id = ?`,
  )
    .bind(jobId)
    .first<WatermarkJob & {
      r2_key: string;
      size_bytes: number;
      buyer_email: string;
      order_number: string;
      order_status: string;
      product_title: string | null;
    }>()
    .catch(() => null);
  if (!job) return "done";
  if (job.status === "ready") return "done";
  if (job.order_status !== "paid") return "done"; // refunded: stop work

  const claim = await env.DB.prepare(
    `UPDATE watermark_jobs SET status = 'processing', attempts = attempts + 1,
       updated_at = datetime('now')
     WHERE id = ? AND status IN ('pending', 'failed', 'unsupported')`,
  )
    .bind(jobId)
    .run()
    .catch(() => null);
  if (!claim || (claim.meta.changes ?? 0) === 0) return "done"; // another worker has it

  const finish = async (
    status: string,
    fields: {
      reason?: string;
      detail?: string;
      stampText?: string;
      stampedKey?: string | null;
      stampedSize?: number | null;
      pageCount?: number | null;
      originalSha?: string;
      stampedSha?: string;
    } = {},
  ) => {
    await env.DB.prepare(
      `UPDATE watermark_jobs SET status = ?, reason = ?, detail = ?,
         stamp_text = COALESCE(?, stamp_text),
         stamped_r2_key = COALESCE(?, stamped_r2_key),
         stamped_size_bytes = COALESCE(?, stamped_size_bytes),
         page_count = COALESCE(?, page_count),
         original_sha256 = CASE WHEN ? != '' THEN ? ELSE original_sha256 END,
         stamped_sha256 = CASE WHEN ? != '' THEN ? ELSE stamped_sha256 END,
         completed_at = datetime('now'), updated_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(
        status,
        fields.reason ?? "",
        (fields.detail ?? "").slice(0, 500),
        fields.stampText ?? null,
        fields.stampedKey ?? null,
        fields.stampedSize ?? null,
        fields.pageCount ?? null,
        fields.originalSha ?? "",
        fields.originalSha ?? "",
        fields.stampedSha ?? "",
        fields.stampedSha ?? "",
        jobId,
      )
      .run()
      .catch(() => undefined);
  };

  try {
    const settings = await getWatermarkSettings(env);
    if (job.size_bytes > settings.maxSizeBytes) {
      await finish("unsupported", {
        reason: "too_large",
        detail: `PDF is ${(job.size_bytes / 1024 / 1024).toFixed(1)}MB, over the ${(settings.maxSizeBytes / 1024 / 1024).toFixed(1)}MB watermark size guard in Settings. Raise the guard (Workers Paid recommended) or serve it unstamped.`,
      });
      return "done";
    }
    const obj = await env.FILES.get(job.r2_key);
    if (!obj) {
      await finish("failed", {
        reason: "file_missing",
        detail: "The original file was not found in R2 storage.",
      });
      return "done";
    }
    const original = new Uint8Array(await obj.arrayBuffer());
    if (original.length > settings.maxSizeBytes) {
      await finish("unsupported", {
        reason: "too_large",
        detail: `PDF is ${(original.length / 1024 / 1024).toFixed(1)}MB, over the watermark size guard in Settings.`,
        originalSha: await sha256OfBytes(original),
      });
      return "done";
    }
    const storeName =
      (await getSettings(env, ["store_name"])).store_name || "My Store";
    const stampText = renderStampText(settings.template, {
      email: job.buyer_email,
      orderNumber: job.order_number,
      orderId: job.order_id,
      storeName,
      productTitle: job.product_title ?? "",
    });
    let stamped: { bytes: Uint8Array; pageCount: number };
    try {
      stamped = await stampPdf(original, {
        text: stampText,
        opacity: settings.opacity,
        position: settings.position,
        fontSize: settings.fontSize,
        maxPages: settings.maxPages,
      });
    } catch (err) {
      if (err instanceof PdfUnsupportedError) {
        await finish("unsupported", {
          reason: err.reason,
          detail: err.message,
          stampText,
          originalSha: await sha256OfBytes(original),
        });
        return "done";
      }
      throw err;
    }
    const stampedKey =
      `watermarked/${job.order_id}/${job.order_item_id}/${job.product_file_id}.pdf`;
    await env.FILES.put(stampedKey, stamped.bytes, {
      httpMetadata: { contentType: "application/pdf" },
    });
    await finish("ready", {
      stampText,
      stampedKey,
      stampedSize: stamped.bytes.length,
      pageCount: stamped.pageCount,
      originalSha: await sha256OfBytes(original),
      stampedSha: await sha256OfBytes(stamped.bytes),
    });
    return "done";
  } catch (err) {
    // Unknown failure: leave the job retryable a few times, then mark
    // failed (admin can regenerate). Buyer downloads are unaffected.
    const attempts = job.attempts + 1;
    if (attempts >= 5) {
      await finish("failed", {
        reason: "processing_error",
        detail: String(err).replace(/^Error:\s*/, "").slice(0, 300),
      });
      return "done";
    }
    await env.DB.prepare(
      `UPDATE watermark_jobs SET status = 'pending', reason = 'processing_error',
         detail = ?, updated_at = datetime('now') WHERE id = ?`,
    )
      .bind(String(err).replace(/^Error:\s*/, "").slice(0, 300), jobId)
      .run()
      .catch(() => undefined);
    return "retry";
  }
}

// Admin regenerate: reset to pending, queue it, and also attempt it
// immediately so the admin sees the outcome without waiting for the
// queue/cron. The previous stamped copy (if any) keeps being served
// until the new one is ready.
export async function regenerateWatermarkJob(
  env: Env,
  jobId: string,
): Promise<WatermarkJob | null> {
  await env.DB.prepare(
    `UPDATE watermark_jobs SET status = 'pending', reason = '', detail = '',
       attempts = 0, updated_at = datetime('now') WHERE id = ?`,
  )
    .bind(jobId)
    .run()
    .catch(() => undefined);
  await enqueueWatermark(env, jobId);
  await processWatermarkJob(env, jobId).catch(() => undefined);
  const row = await env.DB.prepare(
    `SELECT j.*, f.filename AS filename FROM watermark_jobs j
     JOIN product_files f ON f.id = j.product_file_id WHERE j.id = ?`,
  )
    .bind(jobId)
    .first<WatermarkJob>()
    .catch(() => null);
  return row ?? null;
}

// Cron safety net: re-queue pending jobs (queue message lost, worker
// CPU-killed mid-stamp) and unstick 'processing' rows older than
// 15 minutes. Bounded per run.
export async function runWatermarkSweep(env: Env): Promise<void> {
  await env.DB.prepare(
    `UPDATE watermark_jobs SET status = 'pending', updated_at = datetime('now')
     WHERE status = 'processing' AND updated_at < datetime('now', '-15 minutes')`,
  )
    .run()
    .catch(() => undefined);
  const pending = await env.DB.prepare(
    `SELECT id FROM watermark_jobs
     WHERE status = 'pending' AND updated_at < datetime('now', '-2 minutes')
     ORDER BY created_at LIMIT 50`,
  )
    .all<{ id: string }>()
    .catch(() => ({ results: [] as Array<{ id: string }> }));
  for (const row of pending.results) await enqueueWatermark(env, row.id);
}
