ALTER TABLE shipment_product_links
  ADD COLUMN restock_status TEXT NOT NULL DEFAULT 'none'
  CHECK (restock_status IN ('none', 'pending', 'refunded', 'transferred'));

ALTER TABLE shipment_product_links
  ADD COLUMN restock_target_shipment_id INTEGER NULL REFERENCES shipments(id);

ALTER TABLE shipment_product_links
  ADD COLUMN restock_target_receiving_id INTEGER NULL REFERENCES receiving_records(id);

CREATE INDEX IF NOT EXISTS idx_shipment_product_links_restock_status_shipment
  ON shipment_product_links(restock_status, shipment_id);
