-- Prevent a retried bundle request from consuming the same components twice.
CREATE TABLE IF NOT EXISTS bundle_request_dedup (
  request_id TEXT PRIMARY KEY,
  bundle_product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_bundle_request_dedup_bundle
  ON bundle_request_dedup(bundle_product_id);
