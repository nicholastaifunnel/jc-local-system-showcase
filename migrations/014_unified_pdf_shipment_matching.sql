-- PDF alias groups attach an entire source document to a shipment exactly once.
DROP INDEX IF EXISTS idx_manual_order_pulls_active_order;

CREATE TABLE IF NOT EXISTS source_document_shipment_matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_document_id INTEGER NOT NULL REFERENCES source_documents(id) ON DELETE CASCADE,
  shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  canonical_shipment_tracking_id INTEGER NOT NULL REFERENCES shipment_tracking_items(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'removed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  removed_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_source_document_shipment_match_active
  ON source_document_shipment_matches(source_document_id, shipment_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS source_document_shipment_match_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id INTEGER NOT NULL REFERENCES source_document_shipment_matches(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK(source_type IN ('automatic_tracking_group', 'manual_tracking_group')),
  shipment_tracking_id INTEGER NOT NULL REFERENCES shipment_tracking_items(id),
  matched_alias_raw TEXT NOT NULL,
  matched_alias_normalized TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(match_id, source_type, shipment_tracking_id, matched_alias_normalized)
);

CREATE TABLE IF NOT EXISTS source_document_shipment_match_products (
  match_id INTEGER NOT NULL REFERENCES source_document_shipment_matches(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(match_id, product_id)
);

ALTER TABLE receiving_records ADD COLUMN candidate_source TEXT;
CREATE INDEX IF NOT EXISTS idx_source_document_shipment_match_evidence_tracking
  ON source_document_shipment_match_evidence(shipment_tracking_id);
