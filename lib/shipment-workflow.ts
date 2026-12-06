import type Database from 'better-sqlite3';
import { getDb } from './db';
import { readPersistedShipmentMatchSummary } from './shipment-match-summary';

export type ShipmentWorkflowStatus = 'in_progress' | 'completed';

export const COMPLETED_SHIPMENT_WRITE_ERROR = '海运批次已完成，请先重新开启后再修改。';
export const COMPLETED_SHIPMENT_MATCH_ERROR = '海运批次已完成，请先重新开启后再匹配。';
export const COMPLETED_SHIPMENT_IMPORT_ERROR =
  '该海运批次已完成，请先重新开启后再重新导入或匹配。';

export interface ShipmentWorkflowRow {
  id: number;
  shipment_no: string;
  display_name: string;
  workflow_status: ShipmentWorkflowStatus;
  completed_at: string | null;
  imported_at: string;
}

export interface ShipmentCompletionSummary {
  shipmentId: number;
  shipmentNo: string;
  displayName: string;
  totalProducts: number;
  confirmedCount: number;
  pendingCount: number;
  missingCodeCount: number;
  unmatchedTrackingCount: number;
  lastExportedAt: string | null;
  hasIncompleteWork: boolean;
}

export function isValidWorkflowStatus(value: unknown): value is ShipmentWorkflowStatus {
  return value === 'in_progress' || value === 'completed';
}

export function getShipmentWorkflow(shipmentId: number): ShipmentWorkflowRow | null {
  const row = getDb()
    .prepare(
      `SELECT id, shipment_no, display_name, workflow_status, completed_at, imported_at
       FROM shipments WHERE id = ?`,
    )
    .get(shipmentId) as ShipmentWorkflowRow | undefined;
  return row ?? null;
}

export function assertShipmentWritable(shipmentId: number): void {
  const shipment = getShipmentWorkflow(shipmentId);
  if (!shipment) throw new Error('海运单不存在');
  if (shipment.workflow_status === 'completed') {
    throw new Error(COMPLETED_SHIPMENT_WRITE_ERROR);
  }
}

export function isShipmentCompleted(shipmentId: number): boolean {
  const shipment = getShipmentWorkflow(shipmentId);
  return shipment?.workflow_status === 'completed';
}

export function getShipmentIdForReceivingRecord(receivingId: number): number | null {
  const row = getDb()
    .prepare(`SELECT shipment_id FROM receiving_records WHERE id = ?`)
    .get(receivingId) as { shipment_id: number } | undefined;
  return row?.shipment_id ?? null;
}

/** True if product has an active receiving row on a completed shipment (for image writes from receiving context). */
export function productHasCompletedShipmentReceiving(productId: number): boolean {
  const row = getDb()
    .prepare(
      `SELECT 1 as ok
       FROM receiving_records rr
       JOIN shipments s ON s.id = rr.shipment_id
       WHERE rr.product_id = ?
         AND rr.is_hidden = 0
         AND s.workflow_status = 'completed'
       LIMIT 1`,
    )
    .get(productId) as { ok: number } | undefined;
  return !!row;
}

export function computeCompletionSummary(shipmentId: number): ShipmentCompletionSummary {
  const db = getDb();
  const shipment = getShipmentWorkflow(shipmentId);
  if (!shipment) throw new Error('海运单不存在');

  const totals = db
    .prepare(
      `SELECT
         COUNT(*) as total,
         SUM(CASE WHEN rr.status = 'confirmed' THEN 1 ELSE 0 END) as confirmed,
         SUM(CASE WHEN rr.status != 'confirmed'
                       AND (COALESCE(rr.candidate_source, '') != 'pdf_tracking_group_candidate'
                            OR TRIM(COALESCE(rr.product_code, '')) != '') THEN 1 ELSE 0 END) as pending,
         SUM(CASE WHEN (rr.product_code IS NULL OR TRIM(rr.product_code) = '')
                       AND COALESCE(rr.candidate_source, '') != 'pdf_tracking_group_candidate'
                  THEN 1 ELSE 0 END) as missing_code
       FROM receiving_records rr
       JOIN products p ON p.id = rr.product_id
       LEFT JOIN shipment_product_links spl
         ON spl.shipment_id = rr.shipment_id AND spl.product_id = rr.product_id
       WHERE rr.shipment_id = ?
         AND rr.is_hidden = 0
         AND COALESCE(spl.restock_status, 'none') = 'none'
         AND p.active = 1`,
    )
    .get(shipmentId) as {
    total: number;
    confirmed: number;
    pending: number;
    missing_code: number;
  };

  const lastExport = db
    .prepare(
      `SELECT MAX(exported_at) as last_exported_at FROM export_runs WHERE shipment_id = ?`,
    )
    .get(shipmentId) as { last_exported_at: string | null };

  const totalProducts = totals.total ?? 0;
  const confirmedCount = totals.confirmed ?? 0;
  const pendingCount = totals.pending ?? 0;
  const missingCodeCount = totals.missing_code ?? 0;
  const unmatchedTrackingCount = readPersistedShipmentMatchSummary(shipmentId, db).unmatchedTrackingCount;

  return {
    shipmentId,
    shipmentNo: shipment.shipment_no,
    displayName: shipment.display_name,
    totalProducts,
    confirmedCount,
    pendingCount,
    missingCodeCount,
    unmatchedTrackingCount,
    lastExportedAt: lastExport.last_exported_at,
    hasIncompleteWork:
      pendingCount > 0 || missingCodeCount > 0 || unmatchedTrackingCount > 0,
  };
}

export function setShipmentWorkflowStatus(
  shipmentId: number,
  status: ShipmentWorkflowStatus,
  options?: { force?: boolean },
): {
  shipmentId: number;
  workflowStatus: ShipmentWorkflowStatus;
  completedAt: string | null;
  summary: ShipmentCompletionSummary;
  requiresConfirmation?: boolean;
  changed: boolean;
} {
  if (!isValidWorkflowStatus(status)) throw new Error('非法海运状态');

  const db = getDb();
  const existing = getShipmentWorkflow(shipmentId);
  if (!existing) throw new Error('海运单不存在');

  const summary = computeCompletionSummary(shipmentId);

  if (existing.workflow_status === status) {
    return {
      shipmentId,
      workflowStatus: existing.workflow_status,
      completedAt: existing.completed_at,
      summary,
      changed: false,
    };
  }

  if (status === 'completed' && summary.hasIncompleteWork && !options?.force) {
    return {
      shipmentId,
      workflowStatus: existing.workflow_status,
      completedAt: existing.completed_at,
      summary,
      requiresConfirmation: true,
      changed: false,
    };
  }

  const txn = db.transaction(() => {
    if (status === 'completed') {
      db.prepare(
        `UPDATE shipments
         SET workflow_status = 'completed', completed_at = datetime('now')
         WHERE id = ?`,
      ).run(shipmentId);
    } else {
      db.prepare(
        `UPDATE shipments
         SET workflow_status = 'in_progress', completed_at = NULL
         WHERE id = ?`,
      ).run(shipmentId);
    }
  });
  txn();

  const updated = getShipmentWorkflow(shipmentId)!;
  return {
    shipmentId,
    workflowStatus: updated.workflow_status,
    completedAt: updated.completed_at,
    summary: computeCompletionSummary(shipmentId),
    changed: true,
  };
}

export function filterShipmentsByWorkflow<T extends { workflowStatus?: string; workflow_status?: string }>(
  items: T[],
  filter: 'in_progress' | 'completed' | 'all',
): T[] {
  if (filter === 'all') return items;
  return items.filter((item) => {
    const status = item.workflowStatus ?? item.workflow_status;
    return status === filter;
  });
}

export function countShipmentsByWorkflow(
  db: Database.Database = getDb(),
): { in_progress: number; completed: number; all: number } {
  const rows = db
    .prepare(
      `SELECT workflow_status as status, COUNT(*) as c FROM shipments GROUP BY workflow_status`,
    )
    .all() as Array<{ status: string; c: number }>;
  const in_progress = rows.find((r) => r.status === 'in_progress')?.c ?? 0;
  const completed = rows.find((r) => r.status === 'completed')?.c ?? 0;
  return { in_progress, completed, all: in_progress + completed };
}

export function shipmentListOrderSql(filter: 'in_progress' | 'completed' | 'all' = 'all'): string {
  if (filter === 'completed') {
    return `ORDER BY CASE WHEN s.completed_at IS NULL THEN 1 ELSE 0 END, s.completed_at DESC, s.imported_at DESC`;
  }
  if (filter === 'all') {
    return `ORDER BY CASE WHEN s.workflow_status = 'in_progress' THEN 0 ELSE 1 END,
                    CASE WHEN s.workflow_status = 'completed' THEN s.completed_at END DESC,
                    s.imported_at DESC`;
  }
  return `ORDER BY s.imported_at DESC`;
}
