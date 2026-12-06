import { beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '@/lib/db';
import { resetTestDatabase } from '../helpers/db-reset';
import { assignmentImmutableSnapshot, seedManualAssignment } from '../helpers/manual-assignment-fixture';
import { GET, POST, DELETE } from '@/app/api/products/[id]/shipment-assignment/route';
import { GET as detailGET } from '@/app/api/products/[id]/route';
import { ensureShipmentProductReceiving } from '@/lib/shipment-auto-link';

const context = (id: number | string) => ({ params: Promise.resolve({ id: String(id) }) });
const request = (method: string, shipmentId: unknown) => new Request('http://localhost/api/products/1/shipment-assignment', {
  method, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ shipmentId }),
});
const readRequest = () => new Request('http://localhost/api/products/1');
const totalChanges = (db: ReturnType<typeof seedManualAssignment>['db']) => db.prepare('SELECT total_changes() n').get();

describe('product detail manual shipment assignment HTTP contract', () => {
  beforeEach(() => { resetTestDatabase(); runMigrations(); });

  it('returns only in-progress options in existing order and exposes truthful detail without writes', async () => {
    const f = seedManualAssignment(); const before = assignmentImmutableSnapshot();
    const changes = totalChanges(f.db);
    const options = await GET(readRequest(), context(f.productId));
    expect(options.status).toBe(200);
    expect(await options.json()).toMatchObject({ canAssign: true, shipments: [],
      items: [{ id: f.shipmentIds[1] }, { id: f.shipmentId }] });
    const detail = await detailGET(readRequest(), context(f.productId));
    expect(await detail.json()).toMatchObject({ sourceLogistics: [], shipments: [],
      manualShipmentAssignment: { canAssign: true, assignBlockReason: null } });
    expect(assignmentImmutableSnapshot()).toEqual(before);
    expect(totalChanges(f.db)).toEqual(changes);
  });

  it.each(['0', '-1', '1x', '1.2', ' 1', '01', '9007199254740992'])('rejects invalid product ID %s on every verb', async id => {
    seedManualAssignment();
    for (const route of [GET, POST, DELETE]) {
      const response = await route(request('POST', 1), context(id));
      expect(response.status).toBe(400); expect(await response.json()).toMatchObject({ status: 'INVALID_ID' });
    }
  });

  it.each([null, '1', 0, -1, 1.5, 9007199254740992])('rejects invalid shipment ID %s without writes', async id => {
    const f = seedManualAssignment(); const changes = totalChanges(f.db);
    for (const route of [POST, DELETE]) expect((await route(request('POST', id), context(f.productId))).status).toBe(400);
    expect(totalChanges(f.db)).toEqual(changes);
  });

  it.each(['{', 'null', '[]', '{}', '{"shipmentId":1,"canAssign":true}', '{"shipmentId":1,"quantity":2}'])
    ('rejects malformed or client-supplied business state %s', async body => {
      const f = seedManualAssignment(); const changes = totalChanges(f.db);
      for (const route of [POST, DELETE]) {
        const response = await route(new Request('http://localhost', { method: 'POST', body }), context(f.productId));
        expect(response.status).toBe(400); expect(await response.json()).toMatchObject({ status: 'INVALID_BODY' });
      }
      expect(totalChanges(f.db)).toEqual(changes);
    });

  it('returns 404 for nonexistent products and shipments', async () => {
    const f = seedManualAssignment();
    expect((await GET(readRequest(), context(999999))).status).toBe(404);
    expect((await POST(request('POST', f.shipmentId), context(999999))).status).toBe(404);
    expect((await POST(request('POST', 999999), context(f.productId))).status).toBe(404);
    expect((await DELETE(request('DELETE', f.shipmentId), context(f.productId))).status).toBe(404);
  });

  it('assigns just the selected product, returns link/receiving IDs and idempotently keeps processed state', async () => {
    const f = seedManualAssignment(); const before = assignmentImmutableSnapshot();
    const first = await POST(request('POST', f.shipmentId), context(f.productId));
    expect(first.status).toBe(200);
    const created = await first.json();
    expect(created).toMatchObject({ success: true, status: 'ASSIGNED', created: true, alreadyLinked: false,
      shipment: { id: f.shipmentId }, linkId: expect.any(Number), receivingId: expect.any(Number) });
    expect(f.db.prepare('SELECT product_id, matched_order_id, matched_identifier_id FROM shipment_product_links').all())
      .toEqual([{ product_id: f.productId, matched_order_id: null, matched_identifier_id: null }]);
    expect(f.db.prepare('SELECT default_quantity, received_quantity, reference_unit_cost_myr, status, candidate_source FROM receiving_records').get())
      .toEqual({ default_quantity: 10, received_quantity: 10, reference_unit_cost_myr: 1.72, status: 'draft', candidate_source: 'manual_product_assignment' });
    f.db.prepare("UPDATE receiving_records SET product_code='KEPT', notes='kept', received_quantity=7, status='confirmed' WHERE id=?").run(created.receivingId);
    const rows = f.db.prepare('SELECT * FROM receiving_records').all();
    const repeated = await POST(request('POST', f.shipmentId), context(f.productId));
    expect(await repeated.json()).toMatchObject({ status: 'ALREADY_LINKED', created: false, alreadyLinked: true,
      receivingId: created.receivingId, linkId: created.linkId });
    expect(f.db.prepare('SELECT * FROM receiving_records').all()).toEqual(rows);
    expect(f.db.prepare('SELECT action FROM lightweight_audit_logs').all()).toEqual([{ action: 'manual_product_shipment_assigned' }]);
    expect(assignmentImmutableSnapshot()).toEqual(before);
  });

  it.each(['same', 'different'])('handles concurrent %s target requests through server state', async target => {
    const f = seedManualAssignment();
    const responses = await Promise.all([POST(request('POST', f.shipmentId), context(f.productId)),
      POST(request('POST', target === 'same' ? f.shipmentId : f.shipmentIds[1]), context(f.productId))]);
    expect(responses.map(r => r.status).sort()).toEqual(target === 'same' ? [200, 200] : [200, 409]);
    const statuses = await Promise.all(responses.map(async r => (await r.json()).status));
    expect(statuses.sort()).toEqual(['ASSIGNED', target === 'same' ? 'ALREADY_LINKED' : 'BLOCKED_ALREADY_IN_OTHER_SHIPMENT'].sort());
    expect(f.db.prepare('SELECT COUNT(*) n FROM receiving_records').get()).toEqual({ n: 1 });
    expect(f.db.prepare('SELECT COUNT(*) n FROM lightweight_audit_logs').get()).toEqual({ n: 1 });
  });

  it('rechecks shipment completion after options and rejects assignment/removal', async () => {
    const f = seedManualAssignment();
    expect((await (await GET(readRequest(), context(f.productId))).json()).canAssign).toBe(true);
    f.db.prepare("UPDATE shipments SET workflow_status='completed' WHERE id=?").run(f.shipmentId);
    const blocked = await POST(request('POST', f.shipmentId), context(f.productId));
    expect(blocked.status).toBe(409); expect(await blocked.json()).toMatchObject({ status: 'SHIPMENT_COMPLETED' });
    await POST(request('POST', f.shipmentIds[1]), context(f.productId));
    f.db.prepare("UPDATE shipments SET workflow_status='completed' WHERE id=?").run(f.shipmentIds[1]);
    expect((await DELETE(request('DELETE', f.shipmentIds[1]), context(f.productId))).status).toBe(409);
  });

  it('returns all legacy shipment relations and blocks a second assignment', async () => {
    const f = seedManualAssignment();
    for (const shipmentId of f.shipmentIds.slice(0, 2)) ensureShipmentProductReceiving(f.db, {
      shipmentId, productId: f.productId, quantity: 10, referenceUnitCostMyr: 1.72 });
    const detail = await (await detailGET(readRequest(), context(f.productId))).json();
    expect(detail.shipments).toHaveLength(2);
    expect(detail.shipments.every((s: { relationshipSource: string; canManualRemove: boolean }) => s.relationshipSource === 'unknown' && !s.canManualRemove)).toBe(true);
    expect(detail.manualShipmentAssignment).toMatchObject({ canAssign: false, assignBlockReason: expect.stringContaining('多个') });
    expect((await POST(request('POST', f.shipmentId), context(f.productId))).status).toBe(409);
    expect((await DELETE(request('DELETE', f.shipmentId), context(f.productId))).status).toBe(409);
  });

  it.each(['bundle', 'manual_receiving', 'split_parent', 'unknown'])('blocks ineligible %s at the server', async type => {
    const f = seedManualAssignment(); f.db.prepare('UPDATE products SET source_type=? WHERE id=?').run(type, f.productId);
    expect((await POST(request('POST', f.shipmentId), context(f.productId))).status).toBe(409);
    expect((await (await GET(readRequest(), context(f.productId))).json()).items).toEqual([]);
  });

  it('exposes manual provenance/removal state and safely removes with durable audits', async () => {
    const f = seedManualAssignment(); const before = assignmentImmutableSnapshot();
    await POST(request('POST', f.shipmentId), context(f.productId));
    const detail = await (await detailGET(readRequest(), context(f.productId))).json();
    expect(detail.shipments).toEqual([expect.objectContaining({ id: f.shipmentId, workflowStatus: 'in_progress',
      relationshipSource: 'manual_product_assignment', canManualRemove: true, manualRemoveBlockReason: null })]);
    const removed = await DELETE(request('DELETE', f.shipmentId), context(f.productId));
    expect(await removed.json()).toMatchObject({ success: true, status: 'REMOVED', productId: f.productId, shipmentId: f.shipmentId });
    expect((await DELETE(request('DELETE', f.shipmentId), context(f.productId))).status).toBe(404);
    expect(f.db.prepare('SELECT action FROM lightweight_audit_logs ORDER BY id').all()).toEqual([
      { action: 'manual_product_shipment_assigned' }, { action: 'manual_product_shipment_removed' }]);
    expect(f.db.prepare('SELECT COUNT(*) n FROM receiving_records').get()).toEqual({ n: 0 });
    expect(assignmentImmutableSnapshot()).toEqual(before);
  });

  it.each(['confirmed', 'restock', 'exported'])('blocks removal after %s business processing', async kind => {
    const f = seedManualAssignment(); await POST(request('POST', f.shipmentId), context(f.productId));
    if (kind === 'confirmed') f.db.prepare("UPDATE receiving_records SET status='confirmed'").run();
    if (kind === 'restock') f.db.prepare("UPDATE shipment_product_links SET restock_status='pending'").run();
    if (kind === 'exported') {
      const run = Number(f.db.prepare('INSERT INTO export_runs (shipment_id) VALUES (?)').run(f.shipmentId).lastInsertRowid);
      f.db.prepare("INSERT INTO export_items (export_run_id, product_id, product_code, short_name, quantity) VALUES (?, ?, 'TEST', 'fixture', 10)").run(run, f.productId);
    }
    const before = f.db.prepare('SELECT * FROM receiving_records').all();
    const response = await DELETE(request('DELETE', f.shipmentId), context(f.productId));
    expect(response.status).toBe(409); expect(await response.json()).toMatchObject({ status: 'REMOVAL_BLOCKED' });
    expect(f.db.prepare('SELECT * FROM receiving_records').all()).toEqual(before);
    const detail = await (await detailGET(readRequest(), context(f.productId))).json();
    expect(detail.shipments[0].canManualRemove).toBe(false);
    expect(detail.shipments[0].manualRemoveBlockReason).toBeTruthy();
  });

  it('retains independently matched relation and exposes the preservation result', async () => {
    const f = seedManualAssignment(); await POST(request('POST', f.shipmentId), context(f.productId));
    f.db.prepare("INSERT INTO order_identifiers (order_id,type,original_value,normalized_value) VALUES (?,'tracking_no','ACTUAL','ACTUAL')").run(f.orderId);
    f.db.prepare("INSERT INTO shipment_tracking_items (shipment_id,tracking_original,tracking_normalized) VALUES (?,'ACTUAL','ACTUAL')").run(f.shipmentId);
    const before = assignmentImmutableSnapshot();
    const result = await DELETE(request('DELETE', f.shipmentId), context(f.productId));
    expect(await result.json()).toMatchObject({ status: 'MANUAL_PROVENANCE_REMOVED_RELATION_PRESERVED' });
    expect(f.db.prepare('SELECT COUNT(*) n FROM receiving_records').get()).toEqual({ n: 1 });
    expect((await (await detailGET(readRequest(), context(f.productId))).json()).shipments[0])
      .toMatchObject({ relationshipSource: 'automatic', canManualRemove: false });
    expect(assignmentImmutableSnapshot()).toEqual(before);
  });

  it('rolls back audit failures and returns a generic 500 without leaking SQL or supplied data', async () => {
    const f = seedManualAssignment();
    f.db.exec("CREATE TRIGGER fail_assignment_audit BEFORE INSERT ON lightweight_audit_logs BEGIN SELECT RAISE(ABORT, 'private database detail'); END");
    const response = await POST(request('POST', f.shipmentId), context(f.productId));
    expect(response.status).toBe(500); expect(JSON.stringify(await response.json())).not.toContain('private');
    expect(f.db.prepare('SELECT COUNT(*) n FROM shipment_product_links').get()).toEqual({ n: 0 });
    expect(f.db.prepare('SELECT COUNT(*) n FROM receiving_records').get()).toEqual({ n: 0 });
  });
});
