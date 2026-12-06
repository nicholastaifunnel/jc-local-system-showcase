-- Short-name batch generation: durable batches, per-item attempts, optimistic edit protection.
ALTER TABLE products ADD COLUMN short_name_revision INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS short_name_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  status TEXT NOT NULL DEFAULT 'queued',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  started_at TEXT,
  finished_at TEXT,
  total_count INTEGER NOT NULL DEFAULT 0,
  concurrency INTEGER NOT NULL DEFAULT 4,
  model TEXT NOT NULL DEFAULT '',
  prompt_hash TEXT NOT NULL DEFAULT '',
  success_count INTEGER NOT NULL DEFAULT 0,
  final_failed_count INTEGER NOT NULL DEFAULT 0,
  skipped_changed_count INTEGER NOT NULL DEFAULT 0,
  cancelled_count INTEGER NOT NULL DEFAULT 0,
  retry_count INTEGER NOT NULL DEFAULT 0,
  waiting_count INTEGER NOT NULL DEFAULT 0,
  running_count INTEGER NOT NULL DEFAULT 0,
  total_duration_ms INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  prompt_cache_hit_tokens INTEGER NOT NULL DEFAULT 0,
  prompt_cache_miss_tokens INTEGER NOT NULL DEFAULT 0,
  error_summary_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS short_name_batch_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id INTEGER NOT NULL REFERENCES short_name_batches(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'waiting',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  http_status INTEGER,
  finish_reason TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  started_at TEXT,
  finished_at TEXT,
  expected_updated_at TEXT,
  expected_revision INTEGER NOT NULL DEFAULT 0,
  expected_short_name TEXT NOT NULL DEFAULT '',
  reasoning_content_present INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  prompt_cache_hit_tokens INTEGER NOT NULL DEFAULT 0,
  prompt_cache_miss_tokens INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(batch_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_short_name_batches_status ON short_name_batches(status);
CREATE INDEX IF NOT EXISTS idx_short_name_batch_items_batch_status ON short_name_batch_items(batch_id, status);
CREATE INDEX IF NOT EXISTS idx_short_name_batch_items_product ON short_name_batch_items(product_id);
