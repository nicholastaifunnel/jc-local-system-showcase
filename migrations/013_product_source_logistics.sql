-- Immutable, PDF-text sourced logistics lineage for an individual product row.
CREATE TABLE IF NOT EXISTS product_source_logistics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  source_document_id INTEGER NOT NULL REFERENCES source_documents(id) ON DELETE CASCADE,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_sequence INTEGER NOT NULL,
  logistics_section_index INTEGER NOT NULL,
  carrier TEXT NOT NULL DEFAULT '',
  waybill_raw TEXT NOT NULL DEFAULT '',
  waybill_normalized TEXT NOT NULL DEFAULT '',
  logistics_number_raw TEXT NOT NULL DEFAULT '',
  logistics_number_normalized TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(product_id, source_document_id, logistics_section_index)
);

CREATE INDEX IF NOT EXISTS idx_product_source_logistics_waybill
  ON product_source_logistics(waybill_normalized);
CREATE INDEX IF NOT EXISTS idx_product_source_logistics_logistics_number
  ON product_source_logistics(logistics_number_normalized);
