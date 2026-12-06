-- Product-level manual addition to the live display name. Existing products remain empty.
ALTER TABLE products ADD COLUMN live_name_suffix TEXT NOT NULL DEFAULT '';
