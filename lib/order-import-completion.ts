import type Database from 'better-sqlite3';
import { normalizeOrderNo } from './tracking';

/**
 * Order-level import completion is the sole idempotency key for standard import.
 * Product existence / active flags must NOT decide whether an order was imported.
 */
export type OrderImportCompletionState =
  | 'IMPORT_COMPLETED'
  | 'IMPORT_PARTIAL'
  | 'IMPORT_FAILED'
  | 'UNKNOWN'
  | 'NOT_FOUND';

export interface OrderImportCompletionFact {
  orderNo: string;
  normalizedOrderNo: string;
  state: OrderImportCompletionState;
  orderId: number | null;
  documentId: number | null;
  importedAt: string | null;
  sourceSubfolder: string | null;
  parseStatus: string | null;
  /** Source import products for this order, including inactive / bundled-away rows. */
  importProductCount: number;
  activeImportProductCount: number;
  orderRowCount: number;
  reasonCode: string;
}

type OrderRow = {
  id: number;
  document_id: number;
  order_no_original: string;
  order_no_normalized: string;
  parse_status: string;
  imported_at: string;
  source_subfolder: string | null;
};

export interface OriginalImportProductEvidence {
  productId: number;
  pdfItemIndex: number;
  active: number;
  evidenceKind: 'import_row' | 'split_parent_snapshot';
}

/**
 * Return one row per original imported product fact. Split children inherit PDF
 * fields for display and logistics, but they are transformed representations and
 * never become additional import facts. A retained split parent is accepted only
 * when its active transformation snapshot proves that this same product was an
 * import row immediately before the split.
 */
export function findOriginalImportProductEvidence(
  db: Database.Database,
  orderId: number,
): OriginalImportProductEvidence[] {
  const direct = db
    .prepare(
      `SELECT id, pdf_item_index, active
       FROM products
       WHERE order_id = ? AND pdf_item_index > 0 AND source_type = 'import'`,
    )
    .all(orderId) as Array<{ id: number; pdf_item_index: number; active: number }>;
  const evidence = new Map<number, OriginalImportProductEvidence>(
    direct.map((row) => [
      row.id,
      {
        productId: row.id,
        pdfItemIndex: row.pdf_item_index,
        active: row.active,
        evidenceKind: 'import_row' as const,
      },
    ]),
  );

  const splitParents = db
    .prepare(
      `SELECT p.id, p.pdf_item_index, p.active, pt.before_snapshot_json
       FROM products p
       JOIN product_transformations pt
         ON pt.source_product_id = p.id
        AND pt.transformation_type = 'split'
        AND pt.status = 'active'
       WHERE p.order_id = ?
         AND p.pdf_item_index > 0
         AND p.source_type = 'split_parent'`,
    )
    .all(orderId) as Array<{
    id: number;
    pdf_item_index: number;
    active: number;
    before_snapshot_json: string;
  }>;

  for (const row of splitParents) {
    try {
      const before = JSON.parse(row.before_snapshot_json) as {
        products?: Array<{ productId?: unknown; sourceType?: unknown }>;
      };
      const provesOriginalImport = before.products?.some(
        (product) => product.productId === row.id && product.sourceType === 'import',
      );
      if (!provesOriginalImport) continue;
      evidence.set(row.id, {
        productId: row.id,
        pdfItemIndex: row.pdf_item_index,
        active: row.active,
        evidenceKind: 'split_parent_snapshot',
      });
    } catch {
      // Malformed or unverifiable history is not promoted to completed evidence.
    }
  }

  return [...evidence.values()];
}

function countImportProducts(db: Database.Database, orderId: number): {
  importProductCount: number;
  activeImportProductCount: number;
} {
  const evidence = findOriginalImportProductEvidence(db, orderId);

  return {
    importProductCount: evidence.length,
    activeImportProductCount: evidence.filter((row) => row.active === 1).length,
  };
}

/**
 * Classify a 1688 order number using durable order-level facts.
 * Inactive / bundled products still count toward IMPORT_COMPLETED.
 */
export function classifyOrderImportCompletion(
  orderNo: string,
  db: Database.Database,
): OrderImportCompletionFact {
  const normalizedOrderNo = normalizeOrderNo(String(orderNo ?? ''));
  if (!normalizedOrderNo) {
    return {
      orderNo: String(orderNo ?? ''),
      normalizedOrderNo: '',
      state: 'UNKNOWN',
      orderId: null,
      documentId: null,
      importedAt: null,
      sourceSubfolder: null,
      parseStatus: null,
      importProductCount: 0,
      activeImportProductCount: 0,
      orderRowCount: 0,
      reasonCode: 'ORDER_IMPORT_STATE_REQUIRES_REVIEW',
    };
  }

  const rows = db
    .prepare(
      `SELECT o.id, o.document_id, o.order_no_original, o.order_no_normalized,
              sd.parse_status, sd.imported_at, sd.source_subfolder
       FROM orders o
       JOIN source_documents sd ON sd.id = o.document_id
       WHERE o.order_no_normalized = ?
       ORDER BY o.id ASC`,
    )
    .all(normalizedOrderNo) as OrderRow[];

  if (rows.length === 0) {
    return {
      orderNo: String(orderNo),
      normalizedOrderNo,
      state: 'NOT_FOUND',
      orderId: null,
      documentId: null,
      importedAt: null,
      sourceSubfolder: null,
      parseStatus: null,
      importProductCount: 0,
      activeImportProductCount: 0,
      orderRowCount: 0,
      reasonCode: 'ORDER_NOT_FOUND',
    };
  }

  if (rows.length > 1) {
    const first = rows[0];
    const counts = countImportProducts(db, first.id);
    return {
      orderNo: String(orderNo),
      normalizedOrderNo,
      state: 'UNKNOWN',
      orderId: first.id,
      documentId: first.document_id,
      importedAt: first.imported_at,
      sourceSubfolder: first.source_subfolder,
      parseStatus: first.parse_status,
      importProductCount: counts.importProductCount,
      activeImportProductCount: counts.activeImportProductCount,
      orderRowCount: rows.length,
      reasonCode: 'ORDER_IMPORT_STATE_REQUIRES_REVIEW',
    };
  }

  const row = rows[0];
  const counts = countImportProducts(db, row.id);

  if (row.parse_status === 'success' && counts.importProductCount > 0) {
    return {
      orderNo: String(orderNo),
      normalizedOrderNo,
      state: 'IMPORT_COMPLETED',
      orderId: row.id,
      documentId: row.document_id,
      importedAt: row.imported_at,
      sourceSubfolder: row.source_subfolder,
      parseStatus: row.parse_status,
      importProductCount: counts.importProductCount,
      activeImportProductCount: counts.activeImportProductCount,
      orderRowCount: 1,
      reasonCode: 'ORDER_ALREADY_IMPORTED_SKIP',
    };
  }

  if (row.parse_status === 'success' && counts.importProductCount === 0) {
    return {
      orderNo: String(orderNo),
      normalizedOrderNo,
      state: 'IMPORT_PARTIAL',
      orderId: row.id,
      documentId: row.document_id,
      importedAt: row.imported_at,
      sourceSubfolder: row.source_subfolder,
      parseStatus: row.parse_status,
      importProductCount: 0,
      activeImportProductCount: 0,
      orderRowCount: 1,
      reasonCode: 'ORDER_IMPORT_PARTIAL_USE_REPAIR',
    };
  }

  if (row.parse_status === 'parse_failed' || row.parse_status === 'failed') {
    return {
      orderNo: String(orderNo),
      normalizedOrderNo,
      state: counts.importProductCount > 0 ? 'UNKNOWN' : 'IMPORT_FAILED',
      orderId: row.id,
      documentId: row.document_id,
      importedAt: row.imported_at,
      sourceSubfolder: row.source_subfolder,
      parseStatus: row.parse_status,
      importProductCount: counts.importProductCount,
      activeImportProductCount: counts.activeImportProductCount,
      orderRowCount: 1,
      reasonCode:
        counts.importProductCount > 0
          ? 'ORDER_IMPORT_STATE_REQUIRES_REVIEW'
          : 'ORDER_IMPORT_FAILED_RETRY_ALLOWED',
    };
  }

  return {
    orderNo: String(orderNo),
    normalizedOrderNo,
    state: 'UNKNOWN',
    orderId: row.id,
    documentId: row.document_id,
    importedAt: row.imported_at,
    sourceSubfolder: row.source_subfolder,
    parseStatus: row.parse_status,
    importProductCount: counts.importProductCount,
    activeImportProductCount: counts.activeImportProductCount,
    orderRowCount: 1,
    reasonCode: 'ORDER_IMPORT_STATE_REQUIRES_REVIEW',
  };
}

export function classifyParsedOrdersImportCompletion(
  orderNos: string[],
  db: Database.Database,
): OrderImportCompletionFact[] {
  const seen = new Set<string>();
  const facts: OrderImportCompletionFact[] = [];
  for (const orderNo of orderNos) {
    const normalized = normalizeOrderNo(String(orderNo ?? ''));
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    facts.push(classifyOrderImportCompletion(orderNo, db));
  }
  return facts;
}

/** True when standard import must not write any business rows for this order. */
export function isStandardImportBlocked(state: OrderImportCompletionState): boolean {
  return (
    state === 'IMPORT_COMPLETED' ||
    state === 'IMPORT_PARTIAL' ||
    state === 'UNKNOWN'
  );
}

export function formatCompletedOrderSkipMessage(fact: OrderImportCompletionFact): string {
  const parts = [`订单 ${fact.normalizedOrderNo || fact.orderNo} 已完成导入，已跳过。`];
  if (fact.importedAt) parts.push(`首次导入时间 ${fact.importedAt}`);
  if (fact.sourceSubfolder) parts.push(`来源 ${fact.sourceSubfolder}`);
  return parts.join(' ');
}
