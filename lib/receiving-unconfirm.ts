import { getDb } from '@/lib/db';
import {
  COMPLETED_SHIPMENT_WRITE_ERROR,
  assertShipmentWritable,
} from '@/lib/shipment-workflow';

export class ReceivingUnconfirmError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ReceivingUnconfirmError';
  }
}

interface ReceivingRecordBeforeUnconfirm {
  id: number;
  shipment_id: number;
  product_id: number;
  status: string;
  confirmed_at: string | null;
  received_quantity: number;
  product_code: string | null;
}

export interface ReceivingRecordAfterUnconfirm {
  id: number;
  shipment_id: number;
  product_id: number;
  status: 'draft';
  confirmed_at: null;
  received_quantity: number;
  product_code: string | null;
  updated_at: string;
}

/**
 * Reopens one confirmed receiving record without touching any receiving or
 * product business data other than the confirmation state and timestamps.
 */
export function unconfirmReceivingRecord(receivingId: number): ReceivingRecordAfterUnconfirm {
  const db = getDb();
  const transaction = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT id, shipment_id, product_id, status, confirmed_at,
                received_quantity, product_code
         FROM receiving_records
         WHERE id = ?`,
      )
      .get(receivingId) as ReceivingRecordBeforeUnconfirm | undefined;

    if (!existing) {
      throw new ReceivingUnconfirmError('点货记录不存在', 404);
    }

    try {
      assertShipmentWritable(existing.shipment_id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === COMPLETED_SHIPMENT_WRITE_ERROR) {
        throw new ReceivingUnconfirmError('海运批次已完成，请先重新开启', 409);
      }
      throw error;
    }

    if (existing.status !== 'confirmed') {
      throw new ReceivingUnconfirmError('该商品目前不是已点货状态，无需取消', 409);
    }

    const update = db
      .prepare(
        `UPDATE receiving_records
         SET status = 'draft',
             confirmed_at = NULL,
             updated_at = datetime('now')
         WHERE id = ? AND status = 'confirmed'`,
      )
      .run(receivingId);

    if (update.changes !== 1) {
      throw new ReceivingUnconfirmError('点货状态已经发生变化，请刷新后重试', 409);
    }

    db.prepare(
      `INSERT INTO lightweight_audit_logs (action, entity_type, entity_id, detail_json)
       VALUES ('receiving_unconfirmed', 'receiving_record', ?, ?)`,
    ).run(
      receivingId,
      JSON.stringify({
        receivingId,
        shipmentId: existing.shipment_id,
        productId: existing.product_id,
        previousStatus: existing.status,
        newStatus: 'draft',
        previousConfirmedAt: existing.confirmed_at,
        receivedQuantity: existing.received_quantity,
      }),
    );

    return db
      .prepare(
        `SELECT id, shipment_id, product_id, status, confirmed_at,
                received_quantity, product_code, updated_at
         FROM receiving_records
         WHERE id = ?`,
      )
      .get(receivingId) as ReceivingRecordAfterUnconfirm;
  });

  return transaction.immediate();
}
