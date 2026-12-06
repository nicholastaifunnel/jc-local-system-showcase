-- Shipment workflow status: in_progress | completed

ALTER TABLE shipments ADD COLUMN workflow_status TEXT NOT NULL DEFAULT 'in_progress';
ALTER TABLE shipments ADD COLUMN completed_at TEXT;

-- SQLite may re-run ADD COLUMN safely via migration versioning; backfill for safety
UPDATE shipments SET workflow_status = 'in_progress' WHERE workflow_status IS NULL OR workflow_status = '';

CREATE INDEX IF NOT EXISTS idx_shipments_workflow_status ON shipments(workflow_status);
CREATE INDEX IF NOT EXISTS idx_shipments_completed_at ON shipments(completed_at);
