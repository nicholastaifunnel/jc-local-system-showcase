-- Product transformation tracking and receiving visibility

CREATE TABLE IF NOT EXISTS product_source_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  source_product_id INTEGER REFERENCES products(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(product_id, order_id)
);

CREATE TABLE IF NOT EXISTS product_inherited_identifiers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  identifier_id INTEGER NOT NULL REFERENCES order_identifiers(id) ON DELETE CASCADE,
  source_product_id INTEGER REFERENCES products(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(product_id, identifier_id)
);

CREATE INDEX IF NOT EXISTS idx_product_inherited_identifiers_product
  ON product_inherited_identifiers(product_id);

CREATE INDEX IF NOT EXISTS idx_product_source_orders_product
  ON product_source_orders(product_id);

ALTER TABLE product_splits ADD COLUMN operation_scope TEXT NOT NULL DEFAULT 'global_product_transformation';
ALTER TABLE product_splits ADD COLUMN shipment_id INTEGER REFERENCES shipments(id);

ALTER TABLE bundle_components ADD COLUMN bundle_quantity REAL;
ALTER TABLE bundle_components ADD COLUMN total_quantity_consumed REAL;
ALTER TABLE bundle_components ADD COLUMN operation_scope TEXT NOT NULL DEFAULT 'global_product_transformation';
ALTER TABLE bundle_components ADD COLUMN shipment_id INTEGER REFERENCES shipments(id);

ALTER TABLE receiving_records ADD COLUMN is_hidden INTEGER NOT NULL DEFAULT 0;
ALTER TABLE receiving_records ADD COLUMN hidden_reason TEXT;
