import { getDb } from './db';
import { activeProductShapePredicate } from './active-product-shape';
import { ensureShipmentProductReceiving } from './shipment-auto-link';
import { resolveSourceDocumentTrackingAliases } from './pdf-shipment-matching';
import { assertShipmentWritable, getShipmentWorkflow, shipmentListOrderSql } from './shipment-workflow';

export const MANUAL_PRODUCT_ASSIGNMENT_SOURCE = 'manual_product_assignment';
const AUDIT_SOURCE = 'product_detail_manual_assignment';
const AUDIT_VERSION = 1;
const OTHER_SHIPMENT = '该商品已经关联其他海运批次。如实际分批运输，请先拆分商品后分别加入。';
const MULTIPLE_SHIPMENTS = '该商品当前关联多个海运批次，请先检查现有关系。';
const COMPLETED_SHIPMENT = '海运批次已完成，不能加入或移出商品。';

export class ManualShipmentAssignmentError extends Error {
  constructor(public readonly code: string, message: string, public readonly httpStatus = 409) {
    super(message);
    this.name = 'ManualShipmentAssignmentError';
  }
}

function fail(code: string, message: string, status = 409): never {
  throw new ManualShipmentAssignmentError(code, message, status);
}

export function assertManualAssignmentId(id: number): void {
  if (!Number.isSafeInteger(id) || id <= 0) fail('INVALID_ID', '无效的商品或海运批次 ID', 400);
}

interface ProductRow {
  id: number; order_id: number; document_id: number; source_type: string;
  current_quantity: number; reference_unit_cost_myr: number | null; effective: number;
}

interface PairRow {
  linkId: number; shipmentId: number; shipmentNo: string; displayName: string; workflowStatus: string;
  matchedOrderId: number | null; matchedIdentifierId: number | null;
  manuallyHidden: number; restockStatus: string; restockTargetShipmentId: number | null;
  restockTargetReceivingId: number | null; receivingId: number | null;
  defaultQuantity: number | null; receivedQuantity: number | null; unitCost: number | null;
  quantityMode: string | null; productCode: string | null; receivingStatus: string | null;
  notes: string | null; confirmedAt: string | null; hidden: number | null; hiddenReason: string | null;
  candidateSource: string | null;
}

export type AssignmentRelationshipSource = 'manual_product_assignment' | 'automatic' |
  'source_document_automatic' | 'source_document_manual' | 'manual_order_pull' | 'restock' | 'unknown';

interface Evidence {
  kind: Exclude<AssignmentRelationshipSource, 'manual_product_assignment' | 'restock' | 'unknown'>;
  candidateSource: string | null;
  matchedOrderId?: number; matchedIdentifierId?: number;
  matchId?: number; trackingId?: number; pullId?: number;
}

interface EvidenceResult { evidence: Evidence | null; conflict: boolean }

interface CreationBaseline {
  schemaVersion: number; source: string; productId: number; shipmentId: number;
  receivingId: number; linkId: number; quantity: number; unitCost: number | null;
  createdAt: string;
}

function readProduct(productId: number): ProductRow {
  assertManualAssignmentId(productId);
  const product = getDb().prepare(`SELECT p.id, p.order_id, p.document_id, p.source_type,
    p.current_quantity, p.reference_unit_cost_myr,
    CASE WHEN ${activeProductShapePredicate('p')} THEN 1 ELSE 0 END AS effective
    FROM products p WHERE p.id = ?`).get(productId) as ProductRow | undefined;
  if (!product) fail('PRODUCT_NOT_FOUND', '商品不存在', 404);
  return product;
}

function productBlockReason(product: ProductRow): string | null {
  if (product.effective !== 1 || !['import', 'split_child'].includes(product.source_type)) {
    return '只有当前有效的导入商品或拆分子商品可以手动加入海运批次。';
  }
  if (!Number.isFinite(product.current_quantity) || product.current_quantity <= 0 ||
      (product.reference_unit_cost_myr !== null &&
       (!Number.isFinite(product.reference_unit_cost_myr) || product.reference_unit_cost_myr < 0))) {
    return '商品数量或参考单位本钱无效，请先检查商品资料。';
  }
  return null;
}

function readPairs(productId: number): PairRow[] {
  return getDb().prepare(`SELECT spl.id AS linkId, spl.shipment_id AS shipmentId,
    s.shipment_no AS shipmentNo, s.display_name AS displayName, s.workflow_status AS workflowStatus,
    spl.matched_order_id AS matchedOrderId, spl.matched_identifier_id AS matchedIdentifierId,
    spl.is_manually_hidden AS manuallyHidden, spl.restock_status AS restockStatus,
    spl.restock_target_shipment_id AS restockTargetShipmentId,
    spl.restock_target_receiving_id AS restockTargetReceivingId,
    rr.id AS receivingId, rr.default_quantity AS defaultQuantity, rr.received_quantity AS receivedQuantity,
    rr.reference_unit_cost_myr AS unitCost, rr.quantity_mode AS quantityMode,
    rr.product_code AS productCode, rr.status AS receivingStatus, rr.notes,
    rr.confirmed_at AS confirmedAt, rr.is_hidden AS hidden, rr.hidden_reason AS hiddenReason,
    rr.candidate_source AS candidateSource
    FROM shipment_product_links spl JOIN shipments s ON s.id = spl.shipment_id
    LEFT JOIN receiving_records rr ON rr.shipment_id = spl.shipment_id AND rr.product_id = spl.product_id
    WHERE spl.product_id = ? ORDER BY spl.id`).all(productId) as PairRow[];
}

function hasOrphanReceiving(productId: number): boolean {
  return !!getDb().prepare(`SELECT 1 FROM receiving_records rr WHERE rr.product_id = ?
    AND NOT EXISTS (SELECT 1 FROM shipment_product_links spl
      WHERE spl.product_id = rr.product_id AND spl.shipment_id = rr.shipment_id) LIMIT 1`).get(productId);
}

function readCreationBaseline(productId: number, pair: PairRow): CreationBaseline | null {
  const rows = getDb().prepare(`SELECT detail_json FROM lightweight_audit_logs
    WHERE action = 'manual_product_shipment_assigned' AND entity_type = 'product' AND entity_id = ?
    ORDER BY id DESC`).all(productId) as Array<{ detail_json: string | null }>;
  for (const row of rows) {
    try {
      const baseline = JSON.parse(row.detail_json ?? 'null') as CreationBaseline | null;
      if (baseline?.receivingId !== pair.receivingId || baseline?.linkId !== pair.linkId) continue;
      if (baseline.schemaVersion !== AUDIT_VERSION || baseline.source !== AUDIT_SOURCE ||
          baseline.productId !== productId || baseline.shipmentId !== pair.shipmentId ||
          !Number.isFinite(baseline.quantity) || baseline.quantity <= 0 ||
          (baseline.unitCost !== null && (typeof baseline.unitCost !== 'number' || !Number.isFinite(baseline.unitCost))) ||
          typeof baseline.createdAt !== 'string') return null;
      return baseline;
    } catch { /* Missing/corrupt audit never authorizes deletion. */ }
  }
  return null;
}

/** Read only. Never call an attachment/matching writer here: it would pull siblings. */
function independentEvidence(product: ProductRow, pair: PairRow): EvidenceResult {
  const db = getDb();
  const documents = db.prepare(`SELECT DISTINCT m.id, m.source_document_id AS documentId,
      e.source_type AS sourceType, e.shipment_tracking_id AS trackingId
    FROM source_document_shipment_match_products mp
    JOIN source_document_shipment_matches m ON m.id = mp.match_id AND m.status = 'active'
    JOIN source_document_shipment_match_evidence e ON e.match_id = m.id
    JOIN shipment_tracking_items sti ON sti.id = e.shipment_tracking_id AND sti.shipment_id = m.shipment_id
    WHERE mp.product_id = ? AND m.shipment_id = ?`).all(product.id, pair.shipmentId) as
    Array<{ id: number; documentId: number; sourceType: string; trackingId: number }>;
  const pulls = db.prepare(`SELECT p.id, p.order_id AS orderId, p.target_tracking_id AS trackingId
    FROM shipment_manual_order_pull_products mp
    JOIN shipment_manual_order_pulls p ON p.id = mp.pull_id AND p.status = 'active'
    JOIN shipment_tracking_items sti ON sti.id = p.target_tracking_id AND sti.shipment_id = p.shipment_id
    WHERE mp.product_id = ? AND mp.shipment_id = ? AND p.shipment_id = mp.shipment_id`)
    .all(product.id, pair.shipmentId) as Array<{ id: number; orderId: number; trackingId: number }>;
  // This removal resolver accepts actual logistics identifiers only. The older
  // auto-link resolver also accepts order numbers; its existing behavior stays
  // unchanged, but an order-number collision cannot create new match evidence.
  const hits = db.prepare(`SELECT DISTINCT oi.order_id AS matchedOrderId, oi.id AS matchedIdentifierId
    FROM shipment_tracking_items sti JOIN order_identifiers oi ON oi.normalized_value = sti.tracking_normalized
    WHERE sti.shipment_id = ? AND oi.type IN ('tracking_no', 'logistics_order_no') AND (
      oi.order_id = ? OR oi.id IN (SELECT identifier_id FROM product_inherited_identifiers WHERE product_id = ?)
      OR oi.order_id IN (SELECT order_id FROM product_source_orders WHERE product_id = ?)) ORDER BY oi.id`)
    .all(pair.shipmentId, product.order_id, product.id, product.id) as Array<{ matchedOrderId: number; matchedIdentifierId: number }>;
  if (documents.some(row => row.documentId !== product.document_id) ||
      new Set(documents.map(row => `${row.id}:${row.sourceType}`)).size > 1 || pulls.length > 1 ||
      (documents.length > 0 && pulls.length > 0) ||
      (pair.matchedIdentifierId !== null && !hits.some(hit => hit.matchedIdentifierId === pair.matchedIdentifierId &&
        (pair.matchedOrderId === null || hit.matchedOrderId === pair.matchedOrderId)))) {
    return { evidence: null, conflict: true };
  }
  if (documents.length) {
    const doc = documents[0];
    if (!['automatic_tracking_group', 'manual_tracking_group'].includes(doc.sourceType) ||
        (pair.matchedOrderId !== null && pair.matchedOrderId !== product.order_id) ||
        (pair.matchedIdentifierId !== null && !hits.some(hit => hit.matchedIdentifierId === pair.matchedIdentifierId && hit.matchedOrderId === product.order_id))) {
      return { evidence: null, conflict: true };
    }
    return { evidence: { kind: doc.sourceType === 'manual_tracking_group' ? 'source_document_manual' : 'source_document_automatic',
      candidateSource: 'pdf_tracking_group_candidate', matchId: doc.id, trackingId: doc.trackingId }, conflict: false };
  }
  if (pulls.length) {
    if ((pair.matchedOrderId !== null && pair.matchedOrderId !== pulls[0].orderId) ||
        (pair.matchedIdentifierId !== null && !hits.some(hit => hit.matchedIdentifierId === pair.matchedIdentifierId && hit.matchedOrderId === pulls[0].orderId))) {
      return { evidence: null, conflict: true };
    }
    return { evidence: { kind: 'manual_order_pull', candidateSource: null, pullId: pulls[0].id, trackingId: pulls[0].trackingId }, conflict: false };
  }
  if (hits.length > 1) return { evidence: null, conflict: true };
  if (hits.length === 1) {
    if (pair.matchedOrderId !== null && pair.matchedOrderId !== hits[0].matchedOrderId) return { evidence: null, conflict: true };
    return { evidence: { kind: 'automatic', candidateSource: null,
      matchedOrderId: hits[0].matchedOrderId, matchedIdentifierId: hits[0].matchedIdentifierId }, conflict: false };
  }
  const aliases = new Set(resolveSourceDocumentTrackingAliases(product.document_id, db).uniqueNormalizedAliases);
  const trackings = db.prepare(`SELECT id, tracking_normalized FROM shipment_tracking_items WHERE shipment_id = ?`)
    .all(pair.shipmentId) as Array<{ id: number; tracking_normalized: string }>;
  const matching = trackings.filter(row => aliases.has(row.tracking_normalized));
  if (matching.length > 1) return { evidence: null, conflict: true };
  if (matching.length === 1) {
    if (pair.matchedOrderId !== null && pair.matchedOrderId !== product.order_id) return { evidence: null, conflict: true };
    return { evidence: { kind: 'source_document_automatic', candidateSource: null, trackingId: matching[0].id }, conflict: false };
  }
  // Unexplained persisted matched fields or memberships must not be erased.
  const unexplainedMembership = db.prepare(`SELECT 1 FROM source_document_shipment_match_products mp
    JOIN source_document_shipment_matches m ON m.id = mp.match_id
    WHERE mp.product_id = ? AND m.shipment_id = ? AND m.status = 'active'`).get(product.id, pair.shipmentId);
  return { evidence: null, conflict: pair.matchedOrderId !== null || pair.matchedIdentifierId !== null || !!unexplainedMembership };
}

function hasRestockDependency(productId: number, pair: PairRow): boolean {
  return !!getDb().prepare(`SELECT 1 FROM shipment_product_links WHERE
    (product_id = ? AND (restock_status != 'none' OR restock_target_shipment_id IS NOT NULL OR restock_target_receiving_id IS NOT NULL))
    OR restock_target_receiving_id = ? LIMIT 1`).get(productId, pair.receivingId);
}

export interface ManualRemovalEvaluation {
  canRemove: boolean; blockReason: string | null; preservesRelation: boolean;
}

function evaluateRemoval(product: ProductRow, pair: PairRow): ManualRemovalEvaluation & { evidence: Evidence | null } {
  const blocked = (reason: string) => ({ canRemove: false, blockReason: reason, preservesRelation: false, evidence: null });
  if (pair.candidateSource !== MANUAL_PRODUCT_ASSIGNMENT_SOURCE) return blocked('此关联不是从商品详情人工加入，不能通过此功能移出。');
  if (pair.workflowStatus !== 'in_progress') return blocked(COMPLETED_SHIPMENT);
  const productReason = productBlockReason(product);
  if (productReason) return blocked(productReason);
  const baseline = readCreationBaseline(product.id, pair);
  if (!pair.receivingId || !baseline) return blocked('人工加入来源记录不完整，无法安全移出。');
  if (pair.receivingStatus !== 'draft' || pair.confirmedAt !== null || pair.productCode?.trim() ||
      pair.notes?.trim() || pair.quantityMode !== null || pair.hidden !== 0 || pair.hiddenReason !== null ||
      pair.manuallyHidden !== 0 || pair.defaultQuantity !== baseline.quantity || pair.receivedQuantity !== baseline.quantity ||
      product.current_quantity !== baseline.quantity || pair.unitCost !== baseline.unitCost || product.reference_unit_cost_myr !== baseline.unitCost) {
    return blocked('该商品已有点货确认、编号、数量、本钱、备注或隐藏处理，不能移出批次。');
  }
  if (hasRestockDependency(product.id, pair)) return blocked('该商品已有补货或转移处理，不能移出批次。');
  const db = getDb();
  if (db.prepare(`SELECT 1 FROM export_items ei JOIN export_runs er ON er.id = ei.export_run_id
    WHERE ei.product_id = ? AND er.shipment_id = ? LIMIT 1`).get(product.id, pair.shipmentId)) {
    return blocked('该商品在此海运批次已有历史导出，不能移出批次。');
  }
  if (db.prepare(`SELECT 1 FROM lightweight_audit_logs
    WHERE entity_type = 'receiving_record' AND entity_id = ? AND action = 'receiving_unconfirmed' LIMIT 1`).get(pair.receivingId)) {
    return blocked('该商品已有点货处理记录，不能移出批次。');
  }
  const independent = independentEvidence(product, pair);
  if (independent.conflict) return blocked('现有匹配来源存在冲突或无法完整验证，已保留批次关系，请先检查。');
  return { canRemove: true, blockReason: null, preservesRelation: independent.evidence !== null, evidence: independent.evidence };
}

export function evaluateManualShipmentRemoval(productId: number, shipmentId: number): ManualRemovalEvaluation {
  assertManualAssignmentId(shipmentId);
  const product = readProduct(productId);
  const pair = readPairs(productId).find(row => row.shipmentId === shipmentId);
  if (!pair) return { canRemove: false, blockReason: '该商品未关联此海运批次。', preservesRelation: false };
  const { canRemove, blockReason, preservesRelation } = evaluateRemoval(product, pair);
  return { canRemove, blockReason, preservesRelation };
}

export function listManualAssignmentState(productId: number) {
  const product = readProduct(productId);
  const pairs = readPairs(productId);
  let blockReason = productBlockReason(product);
  if (!blockReason && pairs.length > 1) blockReason = MULTIPLE_SHIPMENTS;
  if (!blockReason && pairs.some(pair => pair.workflowStatus === 'completed')) {
    blockReason = '该商品已进入已完成海运批次，不能重新加入其他批次。';
  }
  if (!blockReason && pairs.length) blockReason = '该商品已关联海运批次。如实际分批运输，请先拆分商品后分别加入。';
  if (!blockReason && hasOrphanReceiving(productId)) blockReason = '该商品的海运关联与点货记录不完整，请先检查。';
  return {
    productId, canAssign: blockReason === null, assignBlockReason: blockReason,
    shipments: pairs.map(pair => {
      let relationshipSource: AssignmentRelationshipSource = 'unknown';
      if (pair.candidateSource === MANUAL_PRODUCT_ASSIGNMENT_SOURCE) relationshipSource = 'manual_product_assignment';
      else if (hasRestockDependency(productId, pair)) relationshipSource = 'restock';
      else {
        const independent = independentEvidence(product, pair);
        if (!independent.conflict && independent.evidence) relationshipSource = independent.evidence.kind;
      }
      const removal = evaluateRemoval(product, pair);
      return { id: pair.shipmentId, shipmentNo: pair.shipmentNo, displayName: pair.displayName,
        workflowStatus: pair.workflowStatus, relationshipSource, receivingId: pair.receivingId,
        receivingStatus: pair.receivingStatus, canManualRemove: removal.canRemove,
        manualRemoveBlockReason: removal.blockReason, removalPreservesRelation: removal.preservesRelation };
    }),
  };
}

export function listAssignableShipments(productId: number) {
  const state = listManualAssignmentState(productId);
  const items = state.canAssign ? getDb().prepare(`SELECT s.id, s.shipment_no AS shipmentNo,
    s.display_name AS displayName FROM shipments s WHERE s.workflow_status = 'in_progress'
    ${shipmentListOrderSql('in_progress')}`).all() as Array<{ id: number; shipmentNo: string; displayName: string }> : [];
  return { ...state, items };
}

function writableShipment(shipmentId: number) {
  assertManualAssignmentId(shipmentId);
  const shipment = getShipmentWorkflow(shipmentId);
  if (!shipment) fail('SHIPMENT_NOT_FOUND', '海运批次不存在', 404);
  try { assertShipmentWritable(shipmentId); } catch { fail('SHIPMENT_COMPLETED', COMPLETED_SHIPMENT); }
  if (shipment.workflow_status !== 'in_progress') fail('SHIPMENT_NOT_WRITABLE', COMPLETED_SHIPMENT);
  return { id: shipment.id, shipmentNo: shipment.shipment_no, displayName: shipment.display_name };
}

export function assignProductToShipmentManually(productId: number, shipmentId: number) {
  const db = getDb();
  return db.transaction(() => {
    const product = readProduct(productId);
    const reason = productBlockReason(product);
    if (reason) fail('PRODUCT_NOT_ELIGIBLE', reason);
    const shipment = writableShipment(shipmentId);
    const pairs = readPairs(productId);
    if (pairs.length > 1) fail('BLOCKED_MULTIPLE_SHIPMENTS', MULTIPLE_SHIPMENTS);
    if (pairs.some(pair => pair.shipmentId !== shipmentId)) fail('BLOCKED_ALREADY_IN_OTHER_SHIPMENT', OTHER_SHIPMENT);
    if (hasOrphanReceiving(productId) || pairs.some(pair => !pair.receivingId)) {
      fail('INCONSISTENT_RELATION', '该商品的海运关联与点货记录不完整，请先检查。');
    }
    if (pairs.length) {
      return { status: 'ALREADY_LINKED' as const, shipment, receivingId: pairs[0].receivingId!,
        linkId: pairs[0].linkId, created: false, alreadyLinked: true };
    }
    const created = ensureShipmentProductReceiving(db, { shipmentId, productId,
      quantity: product.current_quantity, referenceUnitCostMyr: product.reference_unit_cost_myr,
      matchedOrderId: null, matchedIdentifierId: null });
    if (!created.linkCreated || !created.receivingCreated) fail('INCONSISTENT_RELATION', '海运关联在操作期间已改变，请刷新后重试。');
    db.prepare(`UPDATE receiving_records SET candidate_source = ? WHERE id = ?`).run(MANUAL_PRODUCT_ASSIGNMENT_SOURCE, created.receivingId);
    const baseline: CreationBaseline = { schemaVersion: AUDIT_VERSION, source: AUDIT_SOURCE, productId, shipmentId,
      receivingId: created.receivingId, linkId: created.linkId, quantity: product.current_quantity,
      unitCost: product.reference_unit_cost_myr, createdAt: new Date().toISOString() };
    db.prepare(`INSERT INTO lightweight_audit_logs (action, entity_type, entity_id, detail_json)
      VALUES ('manual_product_shipment_assigned', 'product', ?, ?)`).run(productId, JSON.stringify(baseline));
    return { status: 'ASSIGNED' as const, shipment, receivingId: created.receivingId,
      linkId: created.linkId, created: true, alreadyLinked: false };
  }).immediate();
}

export function removeManualProductFromShipment(productId: number, shipmentId: number) {
  const db = getDb();
  return db.transaction(() => {
    const product = readProduct(productId);
    writableShipment(shipmentId);
    const pair = readPairs(productId).find(row => row.shipmentId === shipmentId);
    if (!pair) fail('ASSIGNMENT_NOT_FOUND', '该商品未关联此海运批次。', 404);
    const evaluation = evaluateRemoval(product, pair);
    if (!evaluation.canRemove) fail('REMOVAL_BLOCKED', evaluation.blockReason!);
    const evidence = evaluation.evidence;
    if (evidence) {
      db.prepare(`UPDATE receiving_records SET candidate_source = ? WHERE id = ?`).run(evidence.candidateSource, pair.receivingId);
      if (evidence.matchedIdentifierId !== undefined) {
        db.prepare(`UPDATE shipment_product_links SET matched_order_id = ?, matched_identifier_id = ? WHERE id = ?`)
          .run(evidence.matchedOrderId, evidence.matchedIdentifierId, pair.linkId);
      }
    } else {
      db.prepare(`DELETE FROM receiving_records WHERE id = ?`).run(pair.receivingId);
      db.prepare(`DELETE FROM shipment_product_links WHERE id = ?`).run(pair.linkId);
    }
    const status = evidence ? 'MANUAL_PROVENANCE_REMOVED_RELATION_PRESERVED' as const : 'REMOVED' as const;
    db.prepare(`INSERT INTO lightweight_audit_logs (action, entity_type, entity_id, detail_json)
      VALUES ('manual_product_shipment_removed', 'product', ?, ?)`).run(productId, JSON.stringify({
      schemaVersion: AUDIT_VERSION, source: AUDIT_SOURCE, productId, shipmentId,
      receivingId: pair.receivingId, linkId: pair.linkId, status, removedAt: new Date().toISOString(), preservedEvidence: evidence,
    }));
    return { status, productId, shipmentId };
  }).immediate();
}
