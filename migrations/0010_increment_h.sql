-- Shelfstack Increment H: PDF watermark + update notice.
--
-- pdf_watermark_enabled is a per-product opt-in. On a paid order, one
-- watermark job is created per (order item, PDF deliverable file) whose
-- owning product (or the purchased bundle product) has the toggle on.
-- The stamped copy is cached in R2 under watermarked/... and the
-- original product file is never modified. Status lifecycle:
-- pending -> processing -> ready | unsupported | failed. Unsupported
-- (encrypted PDF, xref stream, corrupt file, over the size/page
-- guard) and failed jobs never block the buyer: downloads fall back
-- to the original file. Hashes of the original and stamped bytes are
-- recorded so admin can prove the original was untouched. Update
-- notice state lives in settings + the KV cache, so it needs no
-- table. Nothing is seeded.

ALTER TABLE products ADD COLUMN pdf_watermark_enabled INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS watermark_jobs (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  order_item_id TEXT NOT NULL REFERENCES order_items(id),
  product_id TEXT REFERENCES products(id),
  product_file_id TEXT NOT NULL REFERENCES product_files(id),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'ready', 'unsupported', 'failed')),
  -- Machine-readable reason for unsupported/failed (e.g.
  -- encrypted_pdf, xref_stream, too_large, corrupt_pdf), plus a
  -- human-readable detail shown in admin.
  reason TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  stamp_text TEXT NOT NULL DEFAULT '',
  stamped_r2_key TEXT,
  stamped_size_bytes INTEGER,
  page_count INTEGER,
  original_sha256 TEXT NOT NULL DEFAULT '',
  stamped_sha256 TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_watermark_jobs_item_file
  ON watermark_jobs(order_item_id, product_file_id);
CREATE INDEX IF NOT EXISTS idx_watermark_jobs_order
  ON watermark_jobs(order_id, created_at);
CREATE INDEX IF NOT EXISTS idx_watermark_jobs_status
  ON watermark_jobs(status, updated_at);
