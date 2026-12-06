-- One-time manual whole-order pulls attach an order's active products to one shipment Tracking.
CREATE TABLE shipment_manual_order_pulls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  target_tracking_id INTEGER NOT NULL REFERENCES shipment_tracking_items(id) ON DELETE CASCADE,
  target_tracking_raw TEXT NOT NULL,
  source_pdf_tracking_raw TEXT NOT NULL,
  source_pdf_tracking_normalized TEXT NOT NULL,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'removed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  removed_at TEXT
);

CREATE UNIQUE INDEX idx_manual_order_pulls_active_order
  ON shipment_manual_order_pulls(order_id) WHERE status = 'active';
CREATE INDEX idx_manual_order_pulls_tracking ON shipment_manual_order_pulls(shipment_id, target_tracking_id, status);

CREATE TABLE shipment_manual_order_pull_products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pull_id INTEGER NOT NULL REFERENCES shipment_manual_order_pulls(id) ON DELETE CASCADE,
  shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  target_tracking_id INTEGER NOT NULL REFERENCES shipment_tracking_items(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(shipment_id, product_id),
  UNIQUE(pull_id, product_id)
);

CREATE INDEX idx_manual_order_pull_products_pull ON shipment_manual_order_pull_products(pull_id);
