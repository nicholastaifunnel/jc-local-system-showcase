import { getDb } from './db';
import { normalizeTracking } from './tracking';
import { attachSourceDocumentToShipment, findSourceDocumentsByAlias } from './pdf-shipment-matching';
import { activeProductShapePredicate } from './active-product-shape';

type Db = ReturnType<typeof getDb>;
export interface ManualPullOrderOption { id: number; orderNo: string; productCount: number; totalActiveProductCount: number; existingInShipmentCount: number; missingCount: number; quantityTotal: number; sourceFilename: string; status: 'available' | 'partial' | 'all_present' | 'empty_invalid'; selectable: boolean; detail?: string }

export function getManualPullUnmatchedTrackings(shipmentId: number, search = '') {
  const q = normalizeTracking(search);
  const rows = getDb().prepare(`SELECT id, tracking_original, tracking_normalized, item_name FROM shipment_tracking_items
    WHERE shipment_id = ? AND (? = '' OR tracking_normalized LIKE '%' || ? || '%') ORDER BY id`)
    .all(shipmentId, q, q) as Array<{ id: number; tracking_original: string; tracking_normalized: string; item_name: string }>;
  return rows.map((row) => ({ id: row.id, tracking: row.tracking_original, normalizedTracking: row.tracking_normalized, itemName: row.item_name }));
}

function documentProducts(db: Db, documentId: number) {
  return db.prepare(`SELECT id, current_quantity FROM products WHERE document_id = ? AND ${activeProductShapePredicate('products')} ORDER BY id`)
    .all(documentId) as Array<{ id: number; current_quantity: number }>;
}

export function findOrdersByPdfTracking(shipmentId: number, sourcePdfTracking: string): { normalizedTracking: string; orders: ManualPullOrderOption[] } {
  const normalizedTracking = normalizeTracking(sourcePdfTracking);
  if (!normalizedTracking) throw new Error('请输入 PDF 原 Tracking');
  const db = getDb();
  const documents = findSourceDocumentsByAlias(normalizedTracking, db);
  return { normalizedTracking, orders: documents.map((documentId) => {
    const document = db.prepare(`SELECT original_filename FROM source_documents WHERE id = ?`).get(documentId) as { original_filename: string };
    const products = documentProducts(db, documentId); const ids = products.map((p) => p.id);
    const existing = ids.length ? (db.prepare(`SELECT COUNT(DISTINCT product_id) c FROM shipment_product_links WHERE shipment_id = ? AND product_id IN (${ids.map(() => '?').join(',')})`).get(shipmentId, ...ids) as { c: number }).c : 0;
    const orderNos = db.prepare(`SELECT GROUP_CONCAT(order_no_original, '、') order_no FROM orders WHERE document_id = ?`).get(documentId) as { order_no: string | null };
    const hasMatch = db.prepare(`SELECT 1 FROM source_document_shipment_matches WHERE source_document_id = ? AND shipment_id = ? AND status='active'`).get(documentId, shipmentId);
    const status: ManualPullOrderOption['status'] = products.length === 0 ? 'empty_invalid' : existing === products.length ? 'all_present' : existing ? 'partial' : 'available';
    return { id: documentId, orderNo: orderNos.order_no ?? `PDF #${documentId}`, productCount: products.length, totalActiveProductCount: products.length, existingInShipmentCount: existing, missingCount: products.length - existing, quantityTotal: products.reduce((sum, p) => sum + p.current_quantity, 0), sourceFilename: document.original_filename, status, selectable: products.length > 0, detail: hasMatch ? '已进入当前批次（可幂等重试）' : undefined };
  }) };
}

export function pullWholeOrders(input: { shipmentId: number; targetTrackingId: number; sourcePdfTracking: string; orderIds: number[] }) {
  const db = getDb(); const alias = normalizeTracking(input.sourcePdfTracking);
  if (!alias || input.orderIds.length === 0) throw new Error('请选择至少一份 PDF');
  const ids = [...new Set(input.orderIds)].filter((id) => Number.isInteger(id) && id > 0);
  if (ids.length !== input.orderIds.length) throw new Error('PDF 参数无效');
  const allowed = new Set(findSourceDocumentsByAlias(alias, db));
  if (!ids.every((id) => allowed.has(id))) throw new Error('所选 PDF 不属于该物流标识');
  const target = db.prepare(`SELECT tracking_original FROM shipment_tracking_items WHERE id = ? AND shipment_id = ?`).get(input.targetTrackingId, input.shipmentId) as { tracking_original: string } | undefined;
  if (!target) throw new Error('实际 Tracking 不属于当前海运批次');
  const results = ids.map((sourceDocumentId) => attachSourceDocumentToShipment({ sourceDocumentId, shipmentId: input.shipmentId, evidence: { type: 'manual_tracking_group', shipmentTrackingId: input.targetTrackingId, matchedAlias: input.sourcePdfTracking } }, db));
  return { shipmentId: input.shipmentId, targetTrackingId: input.targetTrackingId, targetTracking: target.tracking_original, orderCount: results.length, productCount: results.reduce((sum, result) => sum + result.addedProductCount, 0), existingProductCount: results.reduce((sum, result) => sum + result.existingProductCount, 0), idempotent: results.every((result) => result.idempotent) };
}

export function undoWholeOrderPull(_shipmentId: number, pullId: number): { pullId: number; removedProductCount: number } { throw new Error(`旧整单拉入记录 ${pullId} 只保留审计；请使用新的 PDF 匹配记录管理撤销。`); }
