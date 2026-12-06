ALTER TABLE import_run_items ADD COLUMN repairability TEXT;
ALTER TABLE import_run_items ADD COLUMN parser_version TEXT;

CREATE TABLE IF NOT EXISTS import_repair_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  import_run_id INTEGER REFERENCES import_runs(id),
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  parser_version TEXT NOT NULL,
  selected_item_count INTEGER NOT NULL DEFAULT 0,
  repaired_count INTEGER NOT NULL DEFAULT 0,
  parser_fix_required_count INTEGER NOT NULL DEFAULT 0,
  conflict_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  summary_json TEXT
);

CREATE TABLE IF NOT EXISTS import_repair_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  import_run_item_id INTEGER REFERENCES import_run_items(id),
  repair_batch_id INTEGER REFERENCES import_repair_batches(id),
  pdf_id INTEGER REFERENCES source_documents(id),
  pdf_fingerprint TEXT,
  parser_version TEXT NOT NULL,
  attempt_number INTEGER NOT NULL DEFAULT 1,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  before_snapshot_json TEXT,
  repair_plan_json TEXT,
  after_snapshot_json TEXT,
  added_order_count INTEGER NOT NULL DEFAULT 0,
  added_product_count INTEGER NOT NULL DEFAULT 0,
  added_identifier_count INTEGER NOT NULL DEFAULT 0,
  added_relation_count INTEGER NOT NULL DEFAULT 0,
  corrected_source_field_count INTEGER NOT NULL DEFAULT 0,
  remaining_issue_count INTEGER NOT NULL DEFAULT 0,
  stopped_reason TEXT,
  error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_import_repair_attempts_batch ON import_repair_attempts(repair_batch_id);
CREATE INDEX IF NOT EXISTS idx_import_repair_attempts_pdf ON import_repair_attempts(pdf_id);
