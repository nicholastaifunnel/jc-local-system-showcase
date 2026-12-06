import { getDb } from './db';
import {
  MANUAL_RECEIVING_DOC_SHA,
  MANUAL_RECEIVING_ORDER_NO,
  MANUAL_RECEIVING_SOURCE_TYPE,
} from './manual-receiving-deletion';

const MANUAL_DOC_SHA = MANUAL_RECEIVING_DOC_SHA;

export interface ManualReceivingInput {
  shipmentId: number;
  shortName: string;
  quantity: number;
  priceMode: 'unit' | 'total';
  amount: number;
  notes?: string;
}

function ensureManualReceivingSource(db: ReturnType<typeof getDb>) {
  let doc = db
    .prepare(`SELECT id FROM source_documents WHERE sha256 = ?`)
    .get(MANUAL_DOC_SHA) as { id: number } | undefined;
  if (!doc) {
    db.prepare(
      `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status, order_count, total_rmb)
       VALUES ('__manual_receiving__', '__manual__', ?, 'success', 0, 0)`,
    ).run(MANUAL_DOC_SHA);
    doc = db.prepare(`SELECT id FROM source_documents WHERE sha256 = ?`).get(MANUAL_DOC_SHA) as {
      id: number;
    };
  }

  let order = db
    .prepare(`SELECT id FROM orders WHERE document_id = ? AND order_no_normalized = ?`)
    .get(doc.id, MANUAL_RECEIVING_ORDER_NO) as { id: number } | undefined;
  if (!order) {
    db.prepare(
      `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
       VALUES (?, ?, ?, 0, 1.6)`,
    ).run(doc.id, MANUAL_RECEIVING_ORDER_NO, MANUAL_RECEIVING_ORDER_NO);
    order = db
      .prepare(`SELECT id FROM orders WHERE document_id = ? AND order_no_normalized = ?`)
      .get(doc.id, MANUAL_RECEIVING_ORDER_NO) as { id: number };
  }

  return { documentId: doc.id, orderId: order.id };
}

export function computeManualUnitCost(quantity: number, priceMode: 'unit' | 'total', amount: number): number {
  if (quantity <= 0) throw new Error('数量必须大于 0');
  if (priceMode === 'unit') return Math.round(amount * 100) / 100;
  return Math.round((amount / quantity) * 100) / 100;
}

export function createManualReceivingProduct(input: ManualReceivingInput): {
  productId: number;
  receivingRecordId: number;
} {
  const name = input.shortName.trim();
  if (!name) throw new Error('直播短名不能为空');
  if (input.quantity <= 0) throw new Error('数量必须大于 0');
  if (input.amount < 0 || !Number.isFinite(input.amount)) throw new Error('金额无效');

  const db = getDb();
  const shipment = db.prepare(`SELECT id FROM shipments WHERE id = ?`).get(input.shipmentId) as
    | { id: number }
    | undefined;
  if (!shipment) throw new Error('海运单不存在');

  const unitCost = computeManualUnitCost(input.quantity, input.priceMode, input.amount);
  const { documentId, orderId } = ensureManualReceivingSource(db);

  let productId = 0;
  let receivingRecordId = 0;

  const txn = db.transaction(() => {
    const result = db
      .prepare(
        `INSERT INTO products
         (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
          original_quantity, original_unit_price_rmb, original_line_total_rmb,
          short_name, short_name_status, current_quantity, reference_unit_cost_myr,
          source_type, active, notes)
         VALUES (?, ?, 0, ?, '', '', ?, 0, 0, ?, 'completed', ?, ?, ?, 1, ?)`,
      )
      .run(
        orderId,
        documentId,
        name,
        input.quantity,
        name,
        input.quantity,
        unitCost,
        MANUAL_RECEIVING_SOURCE_TYPE,
        input.notes ?? null,
      );
    productId = Number(result.lastInsertRowid);

    db.prepare(
      `INSERT OR IGNORE INTO shipment_product_links (shipment_id, product_id, matched_order_id)
       VALUES (?, ?, ?)`,
    ).run(input.shipmentId, productId, orderId);

    const rr = db
      .prepare(
        `INSERT INTO receiving_records
         (shipment_id, product_id, default_quantity, received_quantity, reference_unit_cost_myr, status)
         VALUES (?, ?, ?, ?, ?, 'draft')`,
      )
      .run(input.shipmentId, productId, input.quantity, input.quantity, unitCost);
    receivingRecordId = Number(rr.lastInsertRowid);
  });

  txn();
  return { productId, receivingRecordId };
}
