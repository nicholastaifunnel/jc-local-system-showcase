ALTER TABLE shipment_product_links
  ADD COLUMN is_manually_hidden INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_shipment_product_links_manual_hidden
  ON shipment_product_links(shipment_id, is_manually_hidden);
