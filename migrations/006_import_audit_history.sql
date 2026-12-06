CREATE TABLE IF NOT EXISTS import_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  selected_folder_count INTEGER NOT NULL DEFAULT 0,
  selected_file_count INTEGER NOT NULL DEFAULT 0,
  new_import_count INTEGER NOT NULL DEFAULT 0,
  duplicate_verified_count INTEGER NOT NULL DEFAULT 0,
  warning_count INTEGER NOT NULL DEFAULT 0,
  partial_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  product_count INTEGER NOT NULL DEFAULT 0,
  image_count INTEGER NOT NULL DEFAULT 0,
  summary_json TEXT
);

CREATE TABLE IF NOT EXISTS import_run_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES import_runs(id) ON DELETE CASCADE,
  folder_name TEXT NOT NULL,
  pdf_name TEXT,
  pdf_fingerprint TEXT,
  outcome_status TEXT NOT NULL,
  reason_code TEXT,
  source_pdf_count INTEGER NOT NULL DEFAULT 0,
  source_image_count INTEGER NOT NULL DEFAULT 0,
  parsed_order_count INTEGER NOT NULL DEFAULT 0,
  parsed_product_count INTEGER NOT NULL DEFAULT 0,
  imported_product_count INTEGER NOT NULL DEFAULT 0,
  assigned_image_count INTEGER NOT NULL DEFAULT 0,
  unassigned_image_count INTEGER NOT NULL DEFAULT 0,
  warning_json TEXT,
  error_message TEXT,
  existing_pdf_id INTEGER REFERENCES source_documents(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_import_run_items_run_id ON import_run_items(run_id);
CREATE INDEX IF NOT EXISTS idx_import_run_items_status ON import_run_items(outcome_status);
