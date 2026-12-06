import { beforeEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { getDb, runMigrations } from '@/lib/db';
import { assignProductToShipmentManually as assign, removeManualProductFromShipment as remove,
  evaluateManualShipmentRemoval as evaluate, listManualAssignmentState, listAssignableShipments } from '@/lib/manual-product-shipment-assignment';
import { ensureShipmentProductReceiving } from '@/lib/shipment-auto-link';
import { attachSourceDocumentToShipment } from '@/lib/pdf-shipment-matching';
import { splitProduct } from '@/lib/product-transformation';
import { cancelTransformation } from '@/lib/transformation-cancel';
import { moveReceivingToRestock, transferRestockItems } from '@/lib/restock';
import { getExportPreview } from '@/lib/export';
import { computeCompletionSummary } from '@/lib/shipment-workflow';
import { applyQuantityUpdate } from '@/lib/product-quantity';
import { unconfirmReceivingRecord } from '@/lib/receiving-unconfirm';
import { resetTestDatabase } from '../helpers/db-reset';
import { assignmentImmutableSnapshot, seedManualAssignment } from '../helpers/manual-assignment-fixture';

function snapshot() {
  const db = getDb();
  return { ...assignmentImmutableSnapshot(), links: db.prepare('SELECT * FROM shipment_product_links ORDER BY id').all(),
    receiving: db.prepare('SELECT * FROM receiving_records ORDER BY id').all(), audit: db.prepare('SELECT * FROM lightweight_audit_logs ORDER BY id').all() };
}

function tracking(f: ReturnType<typeof seedManualAssignment>, value = 'FIXTURE-TRACK') {
  return Number(f.db.prepare(`INSERT INTO shipment_tracking_items (shipment_id, tracking_original, tracking_normalized)
    VALUES (?, ?, ?)`).run(f.shipmentId, value, value).lastInsertRowid);
}

function identifier(f: ReturnType<typeof seedManualAssignment>, value = 'FIXTURE-TRACK') {
  return Number(f.db.prepare(`INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
    VALUES (?, 'tracking_no', ?, ?)`).run(f.orderId, value, value).lastInsertRowid);
}

function exportHistory(f: ReturnType<typeof seedManualAssignment>, shipmentId = f.shipmentId) {
  const runId = Number(f.db.prepare(`INSERT INTO export_runs (shipment_id) VALUES (?)`).run(shipmentId).lastInsertRowid);
  f.db.prepare(`INSERT INTO export_items (export_run_id, product_id, product_code, short_name, quantity)
    VALUES (?, ?, 'FIXTURE-CODE', 'fixture', 10)`).run(runId, f.productId);
}

describe('direct product shipment assignment domain', () => {
  beforeEach(() => { resetTestDatabase(); runMigrations(); });

  it('assigns only A of one order A/B/C with exact defaults, NULL match IDs, immutable evidence and one audit', () => {
    const f = seedManualAssignment();
    tracking(f, 'UNMATCHED-FIXTURE');
    identifier(f, 'OTHER-FIXTURE');
    f.db.prepare(`INSERT INTO product_source_logistics (product_id, source_document_id, order_id,
      product_sequence, logistics_section_index, waybill_raw, waybill_normalized)
      VALUES (?, ?, ?, 1, 1, 'OTHER-FIXTURE', 'OTHER-FIXTURE')`).run(f.productId, f.documentId, f.orderId);
    f.db.prepare(`INSERT INTO product_inherited_identifiers (product_id, identifier_id) SELECT ?, id FROM order_identifiers`).run(f.productId);
    const before = assignmentImmutableSnapshot();
    const summary = computeCompletionSummary(f.shipmentId);
    const result = assign(f.productId, f.shipmentId);
    expect(result).toMatchObject({ status: 'ASSIGNED', created: true, alreadyLinked: false });
    expect(f.db.prepare('SELECT product_id, matched_order_id, matched_identifier_id FROM shipment_product_links').all())
      .toEqual([{ product_id: f.productId, matched_order_id: null, matched_identifier_id: null }]);
    expect(f.db.prepare('SELECT * FROM receiving_records').get()).toMatchObject({
      product_id: f.productId, status: 'draft', default_quantity: 10, received_quantity: 10,
      reference_unit_cost_myr: 1.72, product_code: null, candidate_source: 'manual_product_assignment',
    });
    expect(assignmentImmutableSnapshot()).toEqual(before);
    expect(f.db.prepare('SELECT action FROM lightweight_audit_logs').all()).toEqual([{ action: 'manual_product_shipment_assigned' }]);
    expect(computeCompletionSummary(f.shipmentId)).toMatchObject({ pendingCount: 1, missingCodeCount: 1, unmatchedTrackingCount: summary.unmatchedTrackingCount });
  });

  it('is idempotent without any receiving/provenance/audit overwrite', () => {
    const f = seedManualAssignment(); assign(f.productId, f.shipmentId);
    f.db.prepare(`UPDATE receiving_records SET status='confirmed', product_code='SAVED', received_quantity=7, reference_unit_cost_myr=5`).run();
    const before = snapshot();
    expect(assign(f.productId, f.shipmentId)).toMatchObject({ status: 'ALREADY_LINKED', created: false, alreadyLinked: true });
    expect(snapshot()).toEqual(before);
  });

  it.each(['import', 'split_child'])('allows only selected active %s', sourceType => {
    const f = seedManualAssignment(); f.db.prepare('UPDATE products SET source_type=? WHERE id=?').run(sourceType, f.productId);
    expect(assign(f.productId, f.shipmentId).created).toBe(true);
  });

  it.each(['split_parent', 'bundle', 'manual_receiving', 'unknown'])('blocks %s without writes', sourceType => {
    const f = seedManualAssignment(); f.db.prepare('UPDATE products SET source_type=? WHERE id=?').run(sourceType, f.productId);
    const before = snapshot(); expect(() => assign(f.productId, f.shipmentId)).toThrow('有效'); expect(snapshot()).toEqual(before);
  });

  it('blocks inactive and invalid quantity products', () => {
    const f = seedManualAssignment(); f.db.prepare('UPDATE products SET active=0 WHERE id=?').run(f.productId);
    expect(() => assign(f.productId, f.shipmentId)).toThrow('有效');
    f.db.prepare('UPDATE products SET active=1, current_quantity=0 WHERE id=?').run(f.productId);
    expect(() => assign(f.productId, f.shipmentId)).toThrow('数量');
  });

  it.each(['in_progress', 'completed'])('blocks a second shipment when current shipment is %s', status => {
    const f = seedManualAssignment(); assign(f.productId, f.shipmentId);
    f.db.prepare('UPDATE shipments SET workflow_status=? WHERE id=?').run(status, f.shipmentId);
    const before = snapshot();
    expect(() => assign(f.productId, f.shipmentIds[1])).toThrow('先拆分商品'); expect(snapshot()).toEqual(before);
  });

  it('blocks completed target and removal without reopening it', () => {
    const f = seedManualAssignment(); expect(() => assign(f.productId, f.shipmentIds[2])).toThrow('已完成');
    assign(f.productId, f.shipmentId); f.db.prepare(`UPDATE shipments SET workflow_status='completed' WHERE id=?`).run(f.shipmentId);
    const before = snapshot(); expect(() => remove(f.productId, f.shipmentId)).toThrow('已完成'); expect(snapshot()).toEqual(before);
    expect(listManualAssignmentState(f.productId).assignBlockReason).toContain('已完成海运批次');
  });

  it('preserves an existing automatic pair exactly on same-target assignment', () => {
    const f = seedManualAssignment(); tracking(f); const identifierId = identifier(f);
    ensureShipmentProductReceiving(f.db, { shipmentId: f.shipmentId, productId: f.productId, quantity: 7,
      referenceUnitCostMyr: 6, matchedOrderId: f.orderId, matchedIdentifierId: identifierId });
    const before = snapshot(); expect(assign(f.productId, f.shipmentId).status).toBe('ALREADY_LINKED');
    expect(snapshot()).toEqual(before); expect(listManualAssignmentState(f.productId).shipments[0].relationshipSource).toBe('automatic');
    expect(() => remove(f.productId, f.shipmentId)).toThrow('不是');
  });

  it('shows all legacy multiple links but refuses a new assignment even to an existing target', () => {
    const f = seedManualAssignment();
    for (const shipmentId of f.shipmentIds.slice(0, 2)) ensureShipmentProductReceiving(f.db, { shipmentId, productId: f.productId, quantity: 10, referenceUnitCostMyr: 1.72 });
    expect(listManualAssignmentState(f.productId)).toMatchObject({ canAssign: false, assignBlockReason: expect.stringContaining('多个') });
    expect(listManualAssignmentState(f.productId).shipments).toHaveLength(2);
    expect(() => assign(f.productId, f.shipmentId)).toThrow('多个');
  });

  it.each(['link', 'receiving'])('fails closed on an orphan %s', kind => {
    const f = seedManualAssignment();
    f.db.prepare(`INSERT INTO ${kind === 'link' ? 'shipment_product_links' : 'receiving_records'} (shipment_id, product_id) VALUES (?, ?)`).run(f.shipmentId, f.productId);
    const before = snapshot(); expect(() => assign(f.productId, f.shipmentId)).toThrow('不完整'); expect(snapshot()).toEqual(before);
  });

  it('lists only in-progress options in existing descending date order, without writes', () => {
    const f = seedManualAssignment(); const before = snapshot();
    expect(listAssignableShipments(f.productId).items.map(row => row.id)).toEqual([f.shipmentIds[1], f.shipmentId]);
    expect(snapshot()).toEqual(before);
  });

  it('removes only an untouched manual pair; keeps product/evidence and audit history; repeated remove is harmless', () => {
    const f = seedManualAssignment(); assign(f.productId, f.shipmentId); const immutable = assignmentImmutableSnapshot();
    expect(evaluate(f.productId, f.shipmentId)).toMatchObject({ canRemove: true, preservesRelation: false });
    expect(remove(f.productId, f.shipmentId).status).toBe('REMOVED');
    expect(f.db.prepare('SELECT * FROM shipment_product_links').all()).toEqual([]);
    expect(f.db.prepare('SELECT * FROM receiving_records').all()).toEqual([]);
    expect(assignmentImmutableSnapshot()).toEqual(immutable);
    const before = snapshot(); expect(() => remove(f.productId, f.shipmentId)).toThrow('未关联'); expect(snapshot()).toEqual(before);
    expect(assign(f.productId, f.shipmentIds[1]).created).toBe(true);
  });

  it.each([
    "status='confirmed'", "product_code='USED'", 'received_quantity=8', "quantity_mode='keep_unit_cost'",
    "notes='processed'", "confirmed_at='2026-09-01'", 'reference_unit_cost_myr=3', 'is_hidden=1',
  ])('blocks processed Receiving: %s', update => {
    const f = seedManualAssignment(); assign(f.productId, f.shipmentId);
    f.db.prepare(`UPDATE receiving_records SET ${update}`).run(); const before = snapshot();
    expect(() => remove(f.productId, f.shipmentId)).toThrow('不能移出'); expect(snapshot()).toEqual(before);
  });

  it('uses creation quantity/cost, including product quantity edits that automatically synchronize draft defaults', () => {
    const f = seedManualAssignment(); assign(f.productId, f.shipmentId);
    applyQuantityUpdate({ productId: f.productId, newQuantity: 5, costMode: 'keep_unit_cost' });
    expect(f.db.prepare('SELECT default_quantity, received_quantity FROM receiving_records').get()).toEqual({ default_quantity: 5, received_quantity: 5 });
    expect(() => remove(f.productId, f.shipmentId)).toThrow('不能移出');
  });

  it('does not treat cancelled confirmation as an untouched draft', () => {
    const f = seedManualAssignment(); const assigned = assign(f.productId, f.shipmentId);
    f.db.prepare(`UPDATE receiving_records SET status='confirmed', confirmed_at=datetime('now')`).run();
    unconfirmReceivingRecord(assigned.receivingId);
    expect(() => remove(f.productId, f.shipmentId)).toThrow('点货处理记录');
  });

  it.each(['pending', 'refunded', 'transferred'])('blocks restock %s', status => {
    const f = seedManualAssignment(); assign(f.productId, f.shipmentId);
    f.db.prepare('UPDATE shipment_product_links SET restock_status=?').run(status);
    expect(() => remove(f.productId, f.shipmentId)).toThrow('补货');
  });

  it('keeps nullable unit cost and blocks unexplained existing match metadata', () => {
    const f = seedManualAssignment(); f.db.prepare('UPDATE products SET reference_unit_cost_myr=NULL').run();
    assign(f.productId, f.shipmentId); expect(evaluate(f.productId, f.shipmentId).canRemove).toBe(true);
    f.db.prepare('UPDATE shipment_product_links SET matched_order_id=?').run(f.orderId);
    expect(() => remove(f.productId, f.shipmentId)).toThrow('冲突');
  });

  it.each([false, true])('serializes independent database connections (same target: %s)', async sameTarget => {
    const f = seedManualAssignment();
    const run = promisify(execFile);
    const results = await Promise.all([f.shipmentId, sameTarget ? f.shipmentId : f.shipmentIds[1]].map(shipmentId =>
      run(process.execPath, ['--import', 'tsx', path.resolve('tests/helpers/manual-assignment-process.ts'), String(f.productId), String(shipmentId)],
        { env: { ...process.env }, timeout: 20000 })));
    const statuses = results.map(result => JSON.parse(result.stdout.trim()).status);
    expect(statuses.sort()).toEqual(sameTarget ? ['ALREADY_LINKED', 'ASSIGNED'] : ['ASSIGNED', 'BLOCKED_ALREADY_IN_OTHER_SHIPMENT']);
    expect(f.db.prepare('SELECT COUNT(*) c FROM shipment_product_links').get()).toEqual({ c: 1 });
    expect(f.db.prepare('SELECT COUNT(*) c FROM receiving_records').get()).toEqual({ c: 1 });
    expect(f.db.prepare('SELECT COUNT(*) c FROM lightweight_audit_logs').get()).toEqual({ c: 1 });
  });

  it.each(['missing', 'corrupt', 'wrong-pair'])('requires matching creation audit: %s', mode => {
    const f = seedManualAssignment(); assign(f.productId, f.shipmentId);
    if (mode === 'missing') f.db.prepare('DELETE FROM lightweight_audit_logs').run();
    else f.db.prepare('UPDATE lightweight_audit_logs SET detail_json=?').run(mode === 'corrupt' ? 'invalid-json' : '{}');
    const before = snapshot(); expect(() => remove(f.productId, f.shipmentId)).toThrow('来源记录不完整'); expect(snapshot()).toEqual(before);
  });

  it('blocks same-shipment historic export but not unrelated-shipment export history', () => {
    const f = seedManualAssignment(); assign(f.productId, f.shipmentId); exportHistory(f, f.shipmentIds[1]);
    expect(evaluate(f.productId, f.shipmentId).canRemove).toBe(true);
    exportHistory(f); const before = snapshot(); expect(() => remove(f.productId, f.shipmentId)).toThrow('历史导出'); expect(snapshot()).toEqual(before);
  });

  it('allows normal export after normal receiving confirmation without changing export rules', () => {
    const f = seedManualAssignment(); const assigned = assign(f.productId, f.shipmentId);
    expect(getExportPreview(f.shipmentId).eligibleCount).toBe(0);
    f.db.prepare(`UPDATE receiving_records SET status='confirmed', product_code='NORMAL' WHERE id=?`).run(assigned.receivingId);
    expect(getExportPreview(f.shipmentId).items).toMatchObject([{ productId: f.productId, quantity: 10, unitCostMyr: 1.72 }]);
  });

  it('supports the existing restock transfer and blocks removal afterwards', () => {
    const f = seedManualAssignment(); const assigned = assign(f.productId, f.shipmentId);
    expect(moveReceivingToRestock({ shipmentId: f.shipmentId, receivingIds: [assigned.receivingId] }).succeeded).toHaveLength(1);
    expect(() => remove(f.productId, f.shipmentId)).toThrow('补货');
    expect(transferRestockItems({ linkIds: [assigned.linkId], targetShipmentId: f.shipmentIds[1] }).succeeded).toHaveLength(1);
    expect(() => remove(f.productId, f.shipmentId)).toThrow('补货');
  });

  it('blocks inbound restock references even from another product', () => {
    const f = seedManualAssignment(); const assigned = assign(f.productId, f.shipmentId);
    f.db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id, restock_status,
      restock_target_shipment_id, restock_target_receiving_id) VALUES (?, ?, 'transferred', ?, ?)`)
      .run(f.shipmentIds[1], f.productIds[1], f.shipmentId, assigned.receivingId);
    const before = snapshot(); expect(() => remove(f.productId, f.shipmentId)).toThrow('补货'); expect(snapshot()).toEqual(before);
  });

  it('preserves relation when later real identifier evidence appears without attaching siblings', () => {
    const f = seedManualAssignment(); const result = assign(f.productId, f.shipmentId); tracking(f); const identifierId = identifier(f);
    const immutable = assignmentImmutableSnapshot();
    expect(remove(f.productId, f.shipmentId).status).toBe('MANUAL_PROVENANCE_REMOVED_RELATION_PRESERVED');
    expect(f.db.prepare('SELECT product_id, matched_identifier_id FROM shipment_product_links').all()).toEqual([{ product_id: f.productId, matched_identifier_id: identifierId }]);
    expect(f.db.prepare('SELECT id, candidate_source FROM receiving_records').all()).toEqual([{ id: result.receivingId, candidate_source: null }]);
    expect(assignmentImmutableSnapshot()).toEqual(immutable);
  });

  it('preserves a raw PDF alias match without inventing membership or pulling siblings', () => {
    const f = seedManualAssignment(); assign(f.productId, f.shipmentId); tracking(f);
    f.db.prepare(`INSERT INTO product_source_logistics (product_id, source_document_id, order_id,
      product_sequence, logistics_section_index, waybill_raw, waybill_normalized)
      VALUES (?, ?, ?, 1, 1, 'FIXTURE-TRACK', 'FIXTURE-TRACK')`).run(f.productId, f.documentId, f.orderId);
    const immutable = assignmentImmutableSnapshot();
    expect(remove(f.productId, f.shipmentId).status).toBe('MANUAL_PROVENANCE_REMOVED_RELATION_PRESERVED');
    expect(f.db.prepare('SELECT product_id FROM shipment_product_links').all()).toEqual([{ product_id: f.productId }]);
    expect(f.db.prepare('SELECT * FROM source_document_shipment_matches').all()).toEqual([]);
    expect(assignmentImmutableSnapshot()).toEqual(immutable);
    expect(listManualAssignmentState(f.productId).shipments[0].relationshipSource).toBe('source_document_automatic');
  });

  it.each(['automatic_tracking_group', 'manual_tracking_group'] as const)('preserves later persisted %s evidence and existing Receiving fields', evidenceType => {
    const f = seedManualAssignment(); const assigned = assign(f.productId, f.shipmentId); const trackingId = tracking(f); identifier(f);
    attachSourceDocumentToShipment({ sourceDocumentId: f.documentId, shipmentId: f.shipmentId,
      evidence: { type: evidenceType, shipmentTrackingId: trackingId, matchedAlias: 'FIXTURE-TRACK' } });
    const before = snapshot();
    expect(remove(f.productId, f.shipmentId).status).toBe('MANUAL_PROVENANCE_REMOVED_RELATION_PRESERVED');
    expect(f.db.prepare('SELECT * FROM shipment_product_links ORDER BY id').all()).toEqual(before.links);
    expect(f.db.prepare('SELECT * FROM receiving_records WHERE id=?').get(assigned.receivingId)).toEqual({
      ...(before.receiving.find(row => (row as { id: number }).id === assigned.receivingId) as object), candidate_source: 'pdf_tracking_group_candidate',
    });
    const after = snapshot();
    for (const table of Object.keys(assignmentImmutableSnapshot())) {
      expect(after[table as keyof typeof after]).toEqual(before[table as keyof typeof before]);
    }
  });

  it('preserves active historical whole-order membership', () => {
    const f = seedManualAssignment(); assign(f.productId, f.shipmentId); const trackingId = tracking(f);
    const pullId = Number(f.db.prepare(`INSERT INTO shipment_manual_order_pulls (shipment_id, target_tracking_id,
      target_tracking_raw, source_pdf_tracking_raw, source_pdf_tracking_normalized, order_id)
      VALUES (?, ?, 'fixture', 'fixture', 'fixture', ?)`).run(f.shipmentId, trackingId, f.orderId).lastInsertRowid);
    f.db.prepare(`INSERT INTO shipment_manual_order_pull_products (pull_id, shipment_id, target_tracking_id, product_id)
      VALUES (?, ?, ?, ?)`).run(pullId, f.shipmentId, trackingId, f.productId);
    expect(remove(f.productId, f.shipmentId).status).toBe('MANUAL_PROVENANCE_REMOVED_RELATION_PRESERVED');
    expect(listManualAssignmentState(f.productId).shipments[0].relationshipSource).toBe('manual_order_pull');
  });

  it('blocks ambiguous real identifier evidence, preserving every row', () => {
    const f = seedManualAssignment(); assign(f.productId, f.shipmentId); tracking(f); identifier(f);
    tracking(f, 'SECOND'); identifier(f, 'SECOND'); const before = snapshot();
    expect(() => remove(f.productId, f.shipmentId)).toThrow('冲突'); expect(snapshot()).toEqual(before);
  });

  it.each([false, true])('does not interpret an order_no collision as logistics evidence (real tracking also exists: %s)', hasRealTracking => {
    const f = seedManualAssignment(); assign(f.productId, f.shipmentId); tracking(f);
    f.db.prepare(`INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
      VALUES (?, 'order_no', 'FIXTURE-TRACK', 'FIXTURE-TRACK')`).run(f.orderId);
    const realId = hasRealTracking ? identifier(f) : null;
    const result = remove(f.productId, f.shipmentId);
    expect(result.status).toBe(hasRealTracking ? 'MANUAL_PROVENANCE_REMOVED_RELATION_PRESERVED' : 'REMOVED');
    expect(f.db.prepare('SELECT matched_identifier_id FROM shipment_product_links').all())
      .toEqual(hasRealTracking ? [{ matched_identifier_id: realId }] : []);
  });

  it.each(['identifier', 'document', 'raw-alias', 'legacy'])('blocks conflicting matched order metadata despite genuine %s evidence', kind => {
    const f = seedManualAssignment(); assign(f.productId, f.shipmentId); const trackingId = tracking(f);
    const other = seedManualAssignment();
    f.db.prepare('UPDATE shipment_product_links SET matched_order_id=? WHERE product_id=?').run(other.orderId, f.productId);
    if (kind === 'identifier' || kind === 'document') identifier(f);
    if (kind === 'document') attachSourceDocumentToShipment({ sourceDocumentId: f.documentId, shipmentId: f.shipmentId,
      evidence: { type: 'automatic_tracking_group', shipmentTrackingId: trackingId, matchedAlias: 'FIXTURE-TRACK' } });
    if (kind === 'raw-alias') f.db.prepare(`INSERT INTO product_source_logistics (product_id, source_document_id, order_id,
      product_sequence, logistics_section_index, waybill_raw, waybill_normalized)
      VALUES (?, ?, ?, 1, 1, 'FIXTURE-TRACK', 'FIXTURE-TRACK')`).run(f.productId, f.documentId, f.orderId);
    if (kind === 'legacy') {
      const pull = Number(f.db.prepare(`INSERT INTO shipment_manual_order_pulls (shipment_id, target_tracking_id,
        target_tracking_raw, source_pdf_tracking_raw, source_pdf_tracking_normalized, order_id)
        VALUES (?, ?, 'fixture', 'fixture', 'fixture', ?)`).run(f.shipmentId, trackingId, f.orderId).lastInsertRowid);
      f.db.prepare(`INSERT INTO shipment_manual_order_pull_products (pull_id, shipment_id, target_tracking_id, product_id)
        VALUES (?, ?, ?, ?)`).run(pull, f.shipmentId, trackingId, f.productId);
    }
    const before = snapshot(); expect(() => remove(f.productId, f.shipmentId)).toThrow('冲突'); expect(snapshot()).toEqual(before);
  });

  it('assigns a real split child only, blocks cancellation until safe removal, then permits cancellation', () => {
    const f = seedManualAssignment();
    const children = splitProduct({ parentProductId: f.productId, scope: 'global_product_transformation',
      children: [{ shortName: 'child A', quantity: 5 }, { shortName: 'child B', quantity: 5 }] });
    assign(children[0], f.shipmentId);
    expect(f.db.prepare('SELECT product_id FROM shipment_product_links').all()).toEqual([{ product_id: children[0] }]);
    const before = snapshot(); expect(() => cancelTransformation({ productId: children[0] })).toThrow('新增海运关联'); expect(snapshot()).toEqual(before);
    remove(children[0], f.shipmentId); expect(cancelTransformation({ productId: children[0] }).transformationType).toBe('split');
  });

  it('protects post-transformation relationships from every origin, not just manual markers', () => {
    const f = seedManualAssignment(); const children = splitProduct({ parentProductId: f.productId, scope: 'global_product_transformation',
      children: [{ shortName: 'a', quantity: 5 }, { shortName: 'b', quantity: 5 }] });
    ensureShipmentProductReceiving(f.db, { shipmentId: f.shipmentId, productId: children[1], quantity: 5, referenceUnitCostMyr: 1.72 });
    expect(() => cancelTransformation({ productId: children[1] })).toThrow('新增海运关联');
  });

  it.each(['assign', 'remove'])('rolls back all writes when %s audit fails', operation => {
    const f = seedManualAssignment(); if (operation === 'remove') assign(f.productId, f.shipmentId);
    f.db.exec(`CREATE TRIGGER fail_assignment_audit BEFORE INSERT ON lightweight_audit_logs BEGIN SELECT RAISE(ABORT, 'fixture audit failure'); END;`);
    const before = snapshot(); expect(() => operation === 'assign' ? assign(f.productId, f.shipmentId) : remove(f.productId, f.shipmentId)).toThrow('fixture audit failure');
    expect(snapshot()).toEqual(before);
  });
});
