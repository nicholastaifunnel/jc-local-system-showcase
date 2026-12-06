-- Manual product selling price + formal live-export selling snapshot.
-- selling_price_myr NULL = not filled (blocks formal export).
-- selling_price_myr 0 = explicit RM0.00 (allowed).
-- Do not backfill from reference_unit_cost_myr.

ALTER TABLE products ADD COLUMN selling_price_myr REAL NULL;

ALTER TABLE export_items ADD COLUMN selling_price_myr_snapshot REAL NULL;
