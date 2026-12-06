-- Bundle image candidates and manual receiving support markers

CREATE TABLE IF NOT EXISTS bundle_image_candidates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bundle_product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  source_product_id INTEGER NOT NULL REFERENCES products(id),
  source_image_id INTEGER NOT NULL REFERENCES product_images(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(bundle_product_id, source_image_id)
);

CREATE INDEX IF NOT EXISTS idx_bundle_image_candidates_bundle
  ON bundle_image_candidates(bundle_product_id);
