import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, runMigrations } from '@/lib/db';
import { resetTestDatabase } from '../helpers/db-reset';
import {
  COMPLETED_SHIPMENT_IMPORT_ERROR,
  COMPLETED_SHIPMENT_MATCH_ERROR,
  COMPLETED_SHIPMENT_WRITE_ERROR,
  computeCompletionSummary,
  setShipmentWorkflowStatus,
} from '@/lib/shipment-workflow';
import { GET as getShipments } from '@/app/api/shipments/route';
import { PATCH as patchWorkflow, GET as getWorkflowSummary } from '@/app/api/shipments/[id]/workflow-status/route';
import { POST as matchShipment } from '@/app/api/shipments/[id]/match/route';
import { PATCH as patchShipment } from '@/app/api/shipments/[id]/route';
import { PATCH as patchReceiving } from '@/app/api/receiving/[id]/route';
import { POST as addReceiving } from '@/app/api/receiving/add/route';
import { GET as getReceiving } from '@/app/api/receiving/route';
import { buildSyntheticShipmentExcelBuffer } from '../helpers/shipment-fixture';
import { POST as importShipment } from '@/app/api/shipments/import/route';
import { GET as getDashboard } from '@/app/api/dashboard/route';

function seedBase() {
  const db = getDb();
  db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
     VALUES ('a.pdf', 'files/pdfs/a.pdf', 'wfhash', 'success')`,
  ).run();
  const doc = db.prepare(`SELECT id FROM source_documents`).get() as { id: number };
  db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, '5111111111111111111', '5111111111111111111', 10, 1.6)`,
  ).run(doc.id);
  const order = db.prepare(`SELECT id FROM orders`).get() as { id: number };

  db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
      original_quantity, current_quantity, original_unit_price_rmb, original_line_total_rmb,
      reference_unit_cost_myr, short_name, short_name_status, source_type, active)
     VALUES (?, ?, 1, '收纳包', '蓝色', '1个', 20, 20, 5, 100, 2.5, '收纳包', 'manual', 'imported', 1)`,
  ).run(order.id, doc.id);
  const productA = db.prepare(`SELECT id FROM products ORDER BY id ASC LIMIT 1`).get() as { id: number };

  db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
      original_quantity, current_quantity, original_unit_price_rmb, original_line_total_rmb,
      reference_unit_cost_myr, short_name, short_name_status, source_type, active)
     VALUES (?, ?, 2, '水杯', '红', '500ml', 10, 10, 3, 30, 1.5, '水杯', 'manual', 'imported', 1)`,
  ).run(order.id, doc.id);
  const productB = db.prepare(`SELECT id FROM products ORDER BY id DESC LIMIT 1`).get() as { id: number };

  db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('TEST-A', '测试A')`).run();
  db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('TEST-B', '测试B')`).run();
  const shipA = db.prepare(`SELECT id FROM shipments WHERE shipment_no = 'TEST-A'`).get() as { id: number };
  const shipB = db.prepare(`SELECT id FROM shipments WHERE shipment_no = 'TEST-B'`).get() as { id: number };

  db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, product_code, status)
     VALUES (?, ?, 20, 20, '8801', 'draft')`,
  ).run(shipA.id, productA.id);
  const recvA = db.prepare(`SELECT id FROM receiving_records WHERE shipment_id = ?`).get(shipA.id) as { id: number };

  db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, product_code, status)
     VALUES (?, ?, 10, 10, '8802', 'confirmed')`,
  ).run(shipB.id, productA.id);
  const recvB = db.prepare(`SELECT id FROM receiving_records WHERE shipment_id = ?`).get(shipB.id) as {
    id: number;
  };

  db.prepare(
    `INSERT INTO shipment_tracking_items (shipment_id, tracking_original, tracking_normalized, item_name)
     VALUES (?, 'TRK-UNMATCHED-1', 'TRKUNMATCHED1', '未匹配')`,
  ).run(shipA.id);

  return {
    shipA: shipA.id,
    shipB: shipB.id,
    productA: productA.id,
    productB: productB.id,
    recvA: recvA.id,
    recvB: recvB.id,
  };
}

describe('shipment completion workflow', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('migration defaults existing and new shipments to in_progress with null completed_at', () => {
    const { shipA } = seedBase();
    const row = getDb()
      .prepare(`SELECT workflow_status, completed_at FROM shipments WHERE id = ?`)
      .get(shipA) as { workflow_status: string; completed_at: string | null };
    expect(row.workflow_status).toBe('in_progress');
    expect(row.completed_at).toBeNull();

    getDb().prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('TEST-NEW', '新')`).run();
    const neu = getDb()
      .prepare(`SELECT workflow_status, completed_at FROM shipments WHERE shipment_no = 'TEST-NEW'`)
      .get() as { workflow_status: string; completed_at: string | null };
    expect(neu.workflow_status).toBe('in_progress');
    expect(neu.completed_at).toBeNull();
  });

  it('rejects invalid workflow status', async () => {
    const { shipA } = seedBase();
    const res = await patchWorkflow(
      new Request(`http://localhost/api/shipments/${shipA}/workflow-status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'hidden' }),
      }),
      { params: Promise.resolve({ id: String(shipA) }) },
    );
    expect(res.status).toBe(400);
  });

  it('completes with force when incomplete, reopens, and is idempotent', async () => {
    const { shipA, recvA } = seedBase();
    const summaryBefore = computeCompletionSummary(shipA);
    expect(summaryBefore.hasIncompleteWork).toBe(true);

    const first = await patchWorkflow(
      new Request(`http://localhost/api/shipments/${shipA}/workflow-status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'completed', force: false }),
      }),
      { params: Promise.resolve({ id: String(shipA) }) },
    );
    const firstBody = await first.json();
    expect(firstBody.requiresConfirmation).toBe(true);
    expect(getDb().prepare(`SELECT workflow_status FROM shipments WHERE id = ?`).get(shipA)).toEqual({
      workflow_status: 'in_progress',
    });

    const second = await patchWorkflow(
      new Request(`http://localhost/api/shipments/${shipA}/workflow-status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'completed', force: true }),
      }),
      { params: Promise.resolve({ id: String(shipA) }) },
    );
    const secondBody = await second.json();
    expect(secondBody.workflowStatus).toBe('completed');
    expect(secondBody.completedAt).toBeTruthy();

    const recv = getDb()
      .prepare(`SELECT status, product_code, received_quantity FROM receiving_records WHERE id = ?`)
      .get(recvA) as { status: string; product_code: string; received_quantity: number };
    expect(recv).toEqual({ status: 'draft', product_code: '8801', received_quantity: 20 });

    const tracking = getDb()
      .prepare(`SELECT COUNT(*) as c FROM shipment_tracking_items WHERE shipment_id = ?`)
      .get(shipA) as { c: number };
    expect(tracking.c).toBe(1);

    const again = await patchWorkflow(
      new Request(`http://localhost/api/shipments/${shipA}/workflow-status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'completed', force: true }),
      }),
      { params: Promise.resolve({ id: String(shipA) }) },
    );
    const againBody = await again.json();
    expect(againBody.changed).toBe(false);

    const reopen = await patchWorkflow(
      new Request(`http://localhost/api/shipments/${shipA}/workflow-status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'in_progress' }),
      }),
      { params: Promise.resolve({ id: String(shipA) }) },
    );
    const reopenBody = await reopen.json();
    expect(reopenBody.workflowStatus).toBe('in_progress');
    expect(reopenBody.completedAt).toBeNull();
  });

  it('filters shipment list by workflow status and sorts completed by completed_at', async () => {
    const { shipA, shipB } = seedBase();
    setShipmentWorkflowStatus(shipA, 'completed', { force: true });

    const inProgress = await getShipments(
      new Request('http://localhost/api/shipments?workflowStatus=in_progress'),
    ).then((r) => r.json());
    expect(inProgress.items.map((i: { id: number }) => i.id)).toEqual([shipB]);
    expect(inProgress.counts.in_progress).toBe(1);
    expect(inProgress.counts.completed).toBe(1);

    const completed = await getShipments(
      new Request('http://localhost/api/shipments?workflowStatus=completed'),
    ).then((r) => r.json());
    expect(completed.items.map((i: { id: number }) => i.id)).toEqual([shipA]);
    expect(completed.items[0].workflowStatus).toBe('completed');

    const all = await getShipments(new Request('http://localhost/api/shipments?workflowStatus=all')).then((r) =>
      r.json(),
    );
    expect(all.items[0].id).toBe(shipB);
    expect(all.items[1].id).toBe(shipA);
  });

  it('keeps ordinary shipment and dashboard GETs read-only until an explicit rematch', async () => {
    const { shipA } = seedBase();
    const db = getDb();
    const order = db.prepare(`SELECT id FROM orders LIMIT 1`).get() as { id: number };
    db.prepare(`UPDATE shipment_tracking_items SET tracking_original = 'TRKUNMATCHED1' WHERE shipment_id = ?`).run(shipA);
    db.prepare(
      `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
       VALUES (?, 'tracking_no', 'TRKUNMATCHED1', 'TRKUNMATCHED1')`,
    ).run(order.id);

    const before = {
      matches: (db.prepare(`SELECT COUNT(*) AS c FROM source_document_shipment_matches`).get() as { c: number }).c,
      evidence: (db.prepare(`SELECT COUNT(*) AS c FROM source_document_shipment_match_evidence`).get() as { c: number }).c,
      links: (db.prepare(`SELECT COUNT(*) AS c FROM shipment_product_links WHERE shipment_id = ?`).get(shipA) as { c: number }).c,
      receiving: (db.prepare(`SELECT COUNT(*) AS c FROM receiving_records WHERE shipment_id = ?`).get(shipA) as { c: number }).c,
    };

    await getShipments(new Request('http://localhost/api/shipments?workflowStatus=all'));
    await getDashboard();
    await getShipments(new Request('http://localhost/api/shipments?workflowStatus=all'));

    expect(db.prepare(`SELECT COUNT(*) AS c FROM source_document_shipment_matches`).get()).toEqual({ c: before.matches });
    expect(db.prepare(`SELECT COUNT(*) AS c FROM source_document_shipment_match_evidence`).get()).toEqual({ c: before.evidence });
    expect(db.prepare(`SELECT COUNT(*) AS c FROM shipment_product_links WHERE shipment_id = ?`).get(shipA)).toEqual({ c: before.links });
    expect(db.prepare(`SELECT COUNT(*) AS c FROM receiving_records WHERE shipment_id = ?`).get(shipA)).toEqual({ c: before.receiving });

    const response = await matchShipment(new Request(`http://localhost/api/shipments/${shipA}/match`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shipmentId: shipA, confirm: true }),
    }), { params: Promise.resolve({ id: String(shipA) }) });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.linkedProducts).toBe(2);
    expect(result.newlyAttachedPdfCount).toBe(1);
    expect(result.persistedSummary.unmatchedTrackingCount).toBe(0);
  });

  it('rename does not change workflow status', async () => {
    const { shipA } = seedBase();
    setShipmentWorkflowStatus(shipA, 'completed', { force: true });
    const res = await patchShipment(
      new Request(`http://localhost/api/shipments/${shipA}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: '新名称' }),
      }),
      { params: Promise.resolve({ id: String(shipA) }) },
    );
    expect(res.status).toBe(200);
    const row = getDb()
      .prepare(`SELECT display_name, workflow_status, completed_at FROM shipments WHERE id = ?`)
      .get(shipA) as { display_name: string; workflow_status: string; completed_at: string | null };
    expect(row.display_name).toBe('新名称');
    expect(row.workflow_status).toBe('completed');
    expect(row.completed_at).toBeTruthy();
  });

  it('blocks match and receiving writes on completed shipment with 409', async () => {
    const { shipA, recvA, recvB } = seedBase();
    setShipmentWorkflowStatus(shipA, 'completed', { force: true });

    const matchRes = await matchShipment(new Request(`http://localhost/api/shipments/${shipA}/match`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shipmentId: shipA, confirm: true }),
    }), {
      params: Promise.resolve({ id: String(shipA) }),
    });
    expect(matchRes.status).toBe(409);
    const matchBody = await matchRes.json();
    expect(matchBody.error).toBe(COMPLETED_SHIPMENT_MATCH_ERROR);

    const writeRes = await patchReceiving(
      new Request(`http://localhost/api/receiving/${recvA}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productCode: '9999', receivedQuantity: 20, status: 'confirmed' }),
      }),
      { params: Promise.resolve({ id: String(recvA) }) },
    );
    expect(writeRes.status).toBe(409);
    const writeBody = await writeRes.json();
    expect(writeBody.error).toBe(COMPLETED_SHIPMENT_WRITE_ERROR);

    const addRes = await addReceiving(
      new Request('http://localhost/api/receiving/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shipmentId: shipA,
          shortName: '手工商品',
          quantity: 1,
          priceMode: 'unit',
          amount: 1,
        }),
      }),
    );
    expect(addRes.status).toBe(409);

    const other = await patchReceiving(
      new Request(`http://localhost/api/receiving/${recvB}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notes: 'ok' }),
      }),
      { params: Promise.resolve({ id: String(recvB) }) },
    );
    expect(other.status).toBe(200);

    const recv = await getReceiving(new Request(`http://localhost/api/receiving?shipmentId=${shipA}`)).then((r) =>
      r.json(),
    );
    expect(recv.readOnly).toBe(true);
    expect(recv.workflowStatus).toBe('completed');
  });

  it('completing shipment A does not hide or alter shipment B receiving for same product', async () => {
    const { shipA, shipB, productA, recvB } = seedBase();
    setShipmentWorkflowStatus(shipA, 'completed', { force: true });

    const product = getDb().prepare(`SELECT active FROM products WHERE id = ?`).get(productA) as { active: number };
    expect(product.active).toBe(1);

    const b = getDb()
      .prepare(`SELECT status, product_code, is_hidden FROM receiving_records WHERE id = ?`)
      .get(recvB) as { status: string; product_code: string; is_hidden: number };
    expect(b).toEqual({ status: 'confirmed', product_code: '8802', is_hidden: 0 });

    const listB = await getReceiving(new Request(`http://localhost/api/receiving?shipmentId=${shipB}`)).then((r) =>
      r.json(),
    );
    expect(listB.readOnly).toBe(false);
    expect(listB.items).toHaveLength(1);
    expect(listB.items[0].productId).toBe(productA);
  });

  it('blocks re-import of completed shipment without reopening', async () => {
    const { shipA } = seedBase();
    getDb().prepare(`UPDATE shipments SET shipment_no = '60984616' WHERE id = ?`).run(shipA);
    setShipmentWorkflowStatus(shipA, 'completed', { force: true });

    const buffer = buildSyntheticShipmentExcelBuffer();
    const form = new FormData();
    form.append('file', new File([Uint8Array.from(buffer)], 'ship.xlsx'));
    form.append('displayName', '重复');
    const res = await importShipment(new Request('http://localhost/api/shipments/import', { method: 'POST', body: form }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe(COMPLETED_SHIPMENT_IMPORT_ERROR);
    expect(getDb().prepare(`SELECT workflow_status FROM shipments WHERE id = ?`).get(shipA)).toEqual({
      workflow_status: 'completed',
    });
  });

  it('returns completion summary fields', async () => {
    const { shipA } = seedBase();
    const res = await getWorkflowSummary(new Request(`http://localhost/api/shipments/${shipA}/workflow-status`), {
      params: Promise.resolve({ id: String(shipA) }),
    });
    const body = await res.json();
    expect(body.summary.totalProducts).toBe(1);
    expect(body.summary.pendingCount).toBe(1);
    expect(body.summary.unmatchedTrackingCount).toBe(1);
    expect(body.summary.lastExportedAt).toBeNull();
  });

  it('allows match after reopen', async () => {
    const { shipA } = seedBase();
    setShipmentWorkflowStatus(shipA, 'completed', { force: true });
    setShipmentWorkflowStatus(shipA, 'in_progress');
    const matchRes = await matchShipment(new Request(`http://localhost/api/shipments/${shipA}/match`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shipmentId: shipA, confirm: true }),
    }), {
      params: Promise.resolve({ id: String(shipA) }),
    });
    expect(matchRes.status).toBe(200);
  });
});
