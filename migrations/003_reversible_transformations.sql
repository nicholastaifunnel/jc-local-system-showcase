-- Reversible product transformation ledger

CREATE TABLE IF NOT EXISTS product_transformations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transformation_type TEXT NOT NULL CHECK (transformation_type IN ('bundle', 'split')),
  scope TEXT NOT NULL,
  shipment_id INTEGER REFERENCES shipments(id),
  source_product_id INTEGER REFERENCES products(id),
  result_product_id INTEGER REFERENCES products(id),
  transformation_group_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  cancelled_at TEXT,
  cancellation_reason TEXT,
  before_snapshot_json TEXT NOT NULL,
  after_snapshot_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_product_transformations_group
  ON product_transformations(transformation_group_id);

CREATE INDEX IF NOT EXISTS idx_product_transformations_result
  ON product_transformations(result_product_id);

CREATE INDEX IF NOT EXISTS idx_product_transformations_source
  ON product_transformations(source_product_id);

CREATE INDEX IF NOT EXISTS idx_product_transformations_status
  ON product_transformations(status);
