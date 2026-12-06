import { ensureAppReady } from '@/lib/startup';
import { getDb } from '@/lib/db';
import { countShipmentsByWorkflow, shipmentListOrderSql } from '@/lib/shipment-workflow';
import { readPersistedShipmentMatchSummaries } from '@/lib/shipment-match-summary';
import { jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  ensureAppReady();
  const db = getDb();
  const url = new URL(request.url);
  const workflowStatus = url.searchParams.get('workflowStatus') ?? 'all';
  const filter =
    workflowStatus === 'in_progress' || workflowStatus === 'completed' || workflowStatus === 'all'
      ? workflowStatus
      : 'all';

  const statusClause =
    filter === 'all' ? '' : 'WHERE s.workflow_status = ?';
  const statusParams = filter === 'all' ? [] : [filter];

  const shipmentRows = db
    .prepare(
      `SELECT s.id, s.shipment_no, s.display_name, s.imported_at, s.last_matched_at,
              s.workflow_status, s.completed_at,
              (SELECT COUNT(*) FROM shipment_tracking_items sti WHERE sti.shipment_id = s.id) as tracking_count,
              (SELECT COUNT(*) FROM shipment_product_links spl WHERE spl.shipment_id = s.id) as linked_count,
              (SELECT MAX(er.exported_at) FROM export_runs er WHERE er.shipment_id = s.id) as last_exported_at
       FROM shipments s
       ${statusClause}
       ${shipmentListOrderSql(filter)}`,
    )
    .all(...statusParams) as Array<Record<string, unknown>>;
  const persistedSummaries = readPersistedShipmentMatchSummaries(
    shipmentRows.map((row) => Number(row.id)),
    db,
  );
  const items = shipmentRows.map((row) => {
      const r = row as Record<string, unknown>;
      return {
        id: r.id,
        shipment_no: r.shipment_no,
        display_name: r.display_name,
        imported_at: r.imported_at,
        last_matched_at: r.last_matched_at,
        workflowStatus: r.workflow_status,
        completedAt: r.completed_at,
        tracking_count: r.tracking_count,
        linked_count: r.linked_count,
        unmatched_count: persistedSummaries.get(Number(r.id))?.unmatchedTrackingCount ?? 0,
        lastExportedAt: r.last_exported_at,
      };
    });

  return jsonOk({
    items,
    count: items.length,
    counts: countShipmentsByWorkflow(db),
  });
}
