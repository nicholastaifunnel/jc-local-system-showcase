-- JC Local System V1 initial schema
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS import_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_folder_name TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  report_json TEXT
);

CREATE TABLE IF NOT EXISTS source_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  original_filename TEXT NOT NULL,
  stored_path TEXT NOT NULL,
  sha256 TEXT NOT NULL UNIQUE,
  imported_at TEXT NOT NULL DEFAULT (datetime('now')),
  source_subfolder TEXT,
  parse_status TEXT NOT NULL DEFAULT 'pending',
  parse_error TEXT,
  order_count INTEGER NOT NULL DEFAULT 0,
  total_rmb REAL NOT NULL DEFAULT 0,
  order_date_min TEXT,
  order_date_max TEXT,
  shipment_date_min TEXT,
  shipment_date_max TEXT,
  import_batch_id INTEGER REFERENCES import_batches(id)
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES source_documents(id) ON DELETE CASCADE,
  order_no_original TEXT NOT NULL,
  order_no_normalized TEXT NOT NULL,
  ordered_at TEXT,
  shipped_at TEXT,
  original_total_rmb REAL NOT NULL DEFAULT 0,
  domestic_freight_rmb REAL NOT NULL DEFAULT 0,
  discount_rmb REAL NOT NULL DEFAULT 0,
  exchange_rate_snapshot REAL NOT NULL DEFAULT 1.6,
  UNIQUE(document_id, order_no_normalized)
);

CREATE TABLE IF NOT EXISTS order_identifiers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  original_value TEXT NOT NULL,
  normalized_value TEXT NOT NULL,
  UNIQUE(order_id, type, normalized_value)
);

CREATE INDEX IF NOT EXISTS idx_order_identifiers_normalized ON order_identifiers(normalized_value);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  document_id INTEGER NOT NULL REFERENCES source_documents(id) ON DELETE CASCADE,
  pdf_item_index INTEGER NOT NULL,
  original_name TEXT NOT NULL,
  original_color TEXT NOT NULL DEFAULT '',
  original_spec TEXT NOT NULL DEFAULT '',
  original_quantity REAL NOT NULL DEFAULT 0,
  original_unit_price_rmb REAL NOT NULL DEFAULT 0,
  original_line_total_rmb REAL NOT NULL DEFAULT 0,
  short_name TEXT NOT NULL DEFAULT '',
  short_name_status TEXT NOT NULL DEFAULT 'pending',
  short_name_error TEXT,
  current_quantity REAL NOT NULL DEFAULT 0,
  reference_unit_cost_myr REAL,
  quantity_cost_mode TEXT,
  source_type TEXT NOT NULL DEFAULT 'import',
  parent_product_id INTEGER REFERENCES products(id),
  active INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_products_active ON products(active);
CREATE INDEX IF NOT EXISTS idx_products_short_name_status ON products(short_name_status);

CREATE TABLE IF NOT EXISTS product_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  stored_path TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  sha256 TEXT,
  imported_at TEXT NOT NULL DEFAULT (datetime('now')),
  status TEXT NOT NULL DEFAULT 'active',
  deleted_at TEXT,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS shipments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shipment_no TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL DEFAULT '',
  source_excel_path TEXT,
  source_excel_sha256 TEXT,
  imported_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_matched_at TEXT,
  next_product_code TEXT
);

CREATE TABLE IF NOT EXISTS shipment_tracking_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  tracking_original TEXT NOT NULL,
  tracking_normalized TEXT NOT NULL,
  item_name TEXT NOT NULL DEFAULT '',
  UNIQUE(shipment_id, tracking_normalized)
);

CREATE TABLE IF NOT EXISTS shipment_product_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  matched_order_id INTEGER REFERENCES orders(id),
  matched_identifier_id INTEGER REFERENCES order_identifiers(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(shipment_id, product_id)
);

CREATE TABLE IF NOT EXISTS receiving_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  default_quantity REAL NOT NULL DEFAULT 0,
  received_quantity REAL NOT NULL DEFAULT 0,
  quantity_mode TEXT,
  reference_unit_cost_myr REAL,
  product_code TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  notes TEXT,
  confirmed_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(shipment_id, product_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_receiving_product_code
  ON receiving_records(shipment_id, product_code)
  WHERE product_code IS NOT NULL AND product_code != '';

CREATE TABLE IF NOT EXISTS product_splits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_product_id INTEGER NOT NULL REFERENCES products(id),
  child_product_id INTEGER NOT NULL REFERENCES products(id),
  split_quantity REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS bundle_components (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bundle_product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  component_product_id INTEGER NOT NULL REFERENCES products(id),
  quantity_per_bundle REAL NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS export_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shipment_id INTEGER NOT NULL REFERENCES shipments(id),
  exported_at TEXT NOT NULL DEFAULT (datetime('now')),
  item_count INTEGER NOT NULL DEFAULT 0,
  excel_path TEXT,
  zip_path TEXT,
  summary_json TEXT
);

CREATE TABLE IF NOT EXISTS export_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  export_run_id INTEGER NOT NULL REFERENCES export_runs(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  product_code TEXT NOT NULL,
  short_name TEXT NOT NULL,
  quantity REAL NOT NULL,
  unit_cost_myr REAL,
  has_image INTEGER NOT NULL DEFAULT 0,
  snapshot_json TEXT
);

CREATE TABLE IF NOT EXISTS maintenance_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_type TEXT NOT NULL,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  detail_json TEXT
);

CREATE TABLE IF NOT EXISTS lightweight_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id INTEGER,
  detail_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Default settings
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('exchange_rate', '1.6000');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('deepseek_model', 'deepseek-chat');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('deepseek_api_key', '');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('deepseek_prompt', '');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('pdf_date_basis', 'ordered_at');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('image_retention_months', '3');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('default_product_code', '');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('last_db_backup_at', '');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('last_image_cleanup_at', '');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('last_image_cleanup_count', '0');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('last_daily_maintenance_date', '');
