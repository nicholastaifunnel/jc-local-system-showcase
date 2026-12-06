import crypto from 'crypto';
import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import { beforeEach, describe, expect, it } from 'vitest';
import { GET as getOrders } from '@/app/api/export/order-products/orders/route';
import { POST as postExcel } from '@/app/api/export/order-products/excel/route';
import { getDb, runMigrations } from '@/lib/db';
import { getExportPreview } from '@/lib/export';
import { listOrderProductExportOrders } from '@/lib/order-product-excel';
import { resetTestDatabase } from '../helpers/db-reset';

function hashRows(sql: string) {
  return crypto.createHash('sha256').update(JSON.stringify(getDb().prepare(sql).all())).digest('hex');
}

function seed() {
  const db = getDb();
  const doc = Number(db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, imported_at, parse_status)
     VALUES ('orders.pdf', 'files/pdfs/orders.pdf', 'order-product-excel-doc', '2026-07-10 12:00:00', 'success')`,
  ).run().lastInsertRowid);
  const insertOrder = db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, ordered_at, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, ?, ?, ?, 100, 1.6)`,
  );
  const orderA = Number(insertOrder.run(doc, '00000000000000000001', 'A', '2026-07-10 15:30:10').lastInsertRowid);
  const orderB = Number(insertOrder.run(doc, '00000000000000000002', 'B', '2026-07-10 08:15:00').lastInsertRowid);
  const orderDateOnly = Number(insertOrder.run(doc, '00000000000000000004', 'D', '2026-07-10').lastInsertRowid);
  const importedOnTargetDateButOrderedEarlier = Number(insertOrder.run(doc, '00000000000000000003', 'C', '2026-07-09').lastInsertRowid);
  const insertProduct = db.prepare(
    `INSERT INTO products (id, order_id, document_id, pdf_item_index, original_name, original_quantity, current_quantity,
      short_name, short_name_status, reference_unit_cost_myr, source_type, active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?)`,
  );
  const product579 = 579;
  const product580 = 580;
  insertProduct.run(product579, orderA, doc, 1, '原始商品甲', 20, 20, '=危险短名', 1.72, 'import', 1);
  insertProduct.run(product580, orderA, doc, 2, '原始商品乙', 10, 10, '', 1.72, 'split_parent', 0);
  const splitChild = 581;
  insertProduct.run(splitChild, orderA, doc, 2, '拆分虚拟商品', 5, 5, '不导出', 1.72, 'split_child', 1);
  db.prepare(`INSERT INTO product_splits (parent_product_id, child_product_id, split_quantity, operation_scope) VALUES (?, ?, 5, 'global_product_transformation')`).run(product580, splitChild);
  insertProduct.run(582, orderA, doc, 0, 'Bundle输出', 1, 1, '不导出', 3.44, 'bundle', 1);
  insertProduct.run(583, orderB, doc, 1, '原始商品丙', 7, 7, '短名丙', 2.5, 'import', 1);
  insertProduct.run(585, orderDateOnly, doc, 1, '日期缺时间商品', 4, 4, '日期缺时间', 3.5, 'import', 1);
  insertProduct.run(584, importedOnTargetDateButOrderedEarlier, doc, 1, '旧订单商品', 9, 9, '旧短名', 9.9, 'import', 1);
  db.prepare(
    `INSERT INTO product_source_logistics
       (product_id, source_document_id, order_id, product_sequence, logistics_section_index, waybill_raw, waybill_normalized, logistics_number_raw, logistics_number_normalized)
     VALUES (?, ?, ?, 1, 1, 'TRACK-A', 'TRACKA', 'TRACK-A', 'TRACKA'),
            (?, ?, ?, 1, 2, 'TRACK-A-SECOND', 'TRACKASECOND', '', '')`,
  ).run(product579, doc, orderA, product579, doc, orderA);
  db.prepare(
    `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
     VALUES (?, 'tracking_no', 'ORDER-A-ONE', 'ORDERAONE'),
            (?, 'logistics_order_no', 'ORDER-A-TWO', 'ORDERATWO'),
            (?, 'tracking_no', '000123', '000123')`,
  ).run(orderA, orderA, orderB);
  db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('EXCEL-TEST-SHIP', 'Excel 测试海运')`).run();
  const shipmentId = Number((db.prepare(`SELECT id FROM shipments WHERE shipment_no='EXCEL-TEST-SHIP'`).get() as { id: number }).id);
  db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id) VALUES (?, ?, ?)`).run(shipmentId, product579, orderA);
  db.prepare(`INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, reference_unit_cost_myr, product_code, status) VALUES (?, ?, 20, 20, 1.72, 'EXCEL001', 'confirmed')`).run(shipmentId, product579);
  return { orderA, orderB, orderDateOnly, importedOnTargetDateButOrderedEarlier, shipmentId };
}

describe('order product Excel export', () => {
  beforeEach(() => { resetTestDatabase(); runMigrations(); });

  it('filters exact source order dates and returns only original purchase orders', async () => {
    const fixture = seed();
    const missing = await getOrders(new Request('http://test/api/export/order-products/orders'));
    expect(missing.status).toBe(400);
    const response = await getOrders(new Request('http://test/api/export/order-products/orders?orderDate=2026-07-10'));
    expect(response.status).toBe(200);
    const data = await response.json() as { items: Array<{ orderId: number; productCount: number; trackingCount: number; totalQuantity: number; missingShortNameCount: number }> };
    expect(data.items).toEqual([
      { orderId: fixture.orderB, orderDate: '2026-07-10', orderTime: '08:15:00', orderedAt: '2026-07-10 08:15:00', orderNo: '00000000000000000002', productCount: 1, trackingCount: 1, totalQuantity: 7, missingShortNameCount: 0 },
      { orderId: fixture.orderA, orderDate: '2026-07-10', orderTime: '15:30:10', orderedAt: '2026-07-10 15:30:10', orderNo: '00000000000000000001', productCount: 2, trackingCount: 4, totalQuantity: 30, missingShortNameCount: 1 },
      { orderId: fixture.orderDateOnly, orderDate: '2026-07-10', orderTime: null, orderedAt: '2026-07-10', orderNo: '00000000000000000004', productCount: 1, trackingCount: 0, totalQuantity: 4, missingShortNameCount: 0 },
    ]);
    expect(data.items.map((item) => item.orderId)).not.toContain(fixture.importedOnTargetDateButOrderedEarlier);
  });

  it('creates a selected-only typed workbook from server-side facts without business writes', async () => {
    const fixture = seed();
    const before = {
      products: hashRows('SELECT * FROM products ORDER BY id'),
      orders: hashRows('SELECT * FROM orders ORDER BY id'),
      receiving: hashRows('SELECT * FROM receiving_records ORDER BY id'),
      exportRuns: hashRows('SELECT * FROM export_runs ORDER BY id'),
      exportItems: hashRows('SELECT * FROM export_items ORDER BY id'),
      snapshots: hashRows('SELECT id, snapshot_json FROM export_items ORDER BY id'),
      preview: getExportPreview(fixture.shipmentId),
    };
    const response = await postExcel(new Request('http://test/api/export/order-products/excel', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderDate: '2026-07-10', orderIds: [fixture.orderA] }),
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(response.headers.get('content-disposition')).toContain('.xlsx');
    const buffer = Buffer.from(await response.arrayBuffer());
    const workbook = XLSX.read(buffer, { type: 'buffer', cellNF: true });
    expect(workbook.SheetNames).toEqual(['产品资料']);
    const sheet = workbook.Sheets['产品资料'];
    expect(XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' })).toEqual([
      ['下单日期', '订单单号', '包裹 Tracking', '直播短名', '数量', '本钱/件（RM）', '卖价/件（RM）'],
      ['2026-07-10', '00000000000000000001', 'TRACK-A', "'=危险短名", 20, 1.72, ''],
      ['', '', 'TRACK-A-SECOND', '', 10, 1.72, ''],
      ['', '', 'ORDER-A-ONE', '', '', '', ''],
      ['', '', 'ORDER-A-TWO', '', '', '', ''],
    ]);
    expect(sheet.B2.t).toBe('s');
    expect(sheet.C2.t).toBe('s');
    expect(sheet.E2.t).toBe('n');
    expect(sheet.F2.t).toBe('n');
    expect(sheet.G2 == null || sheet.G2.v == null || sheet.G2.v === '').toBe(true);
    const excelJsWorkbook = new ExcelJS.Workbook();
    await (excelJsWorkbook.xlsx.load as (input: unknown) => Promise<unknown>)(buffer);
    const excelJsSheet = excelJsWorkbook.getWorksheet('产品资料')!;
    expect(excelJsSheet.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    expect(excelJsSheet.autoFilter).toBeUndefined();
    expect(excelJsSheet.getCell('F2').numFmt).toBe('"RM" 0.00');
    expect(excelJsSheet.getCell('G2').numFmt).toBe('"RM" 0.00');
    expect(excelJsSheet.getCell('G2').value).toBeNull();
    expect(excelJsSheet.getCell('C2').alignment).toMatchObject({ vertical: 'middle', horizontal: 'left' });
    expect(excelJsSheet.getCell('C2').alignment.wrapText).not.toBe(true);
    expect(excelJsSheet.getCell('D2').alignment).toMatchObject({ vertical: 'middle', horizontal: 'left' });
    expect(excelJsSheet.getCell('D2').alignment.wrapText).not.toBe(true);
    for (let row = 1; row <= 5; row += 1) {
      for (let column = 1; column <= 7; column += 1) {
        const border = excelJsSheet.getCell(row, column).border;
        expect(border.top).toMatchObject({ style: 'thin', color: { argb: 'FF64748B' } });
        expect(border.left).toMatchObject({ style: 'thin', color: { argb: 'FF64748B' } });
        expect(border.right).toMatchObject({ style: 'thin', color: { argb: 'FF64748B' } });
        expect(border.bottom).toMatchObject({ style: row === 5 ? 'medium' : 'thin' });
      }
    }
    for (let row = 2; row <= 5; row += 1) {
      expect(excelJsSheet.getRow(row).height).toBe(24);
      expect(excelJsSheet.getRow(row).hidden).toBe(false);
      expect(excelJsSheet.getRow(row).outlineLevel).toBe(0);
    }
    expect(excelJsSheet.model.merges).toEqual([]);
    const trackingFallbackResponse = await postExcel(new Request('http://test/api/export/order-products/excel', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderDate: '2026-07-10', orderIds: [fixture.orderB] }),
    }));
    const trackingFallbackWorkbook = XLSX.read(Buffer.from(await trackingFallbackResponse.arrayBuffer()), { type: 'buffer' });
    expect(XLSX.utils.sheet_to_json(trackingFallbackWorkbook.Sheets['产品资料'], { header: 1, raw: true, defval: '' })[1]).toEqual(
      ['2026-07-10', '00000000000000000002', '000123', '短名丙', 7, 2.5, ''],
    );
    const multiOrderResponse = await postExcel(new Request('http://test/api/export/order-products/excel', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderDate: '2026-07-10', orderIds: [fixture.orderA, fixture.orderB] }),
    }));
    const multiOrderWorkbook = XLSX.read(Buffer.from(await multiOrderResponse.arrayBuffer()), { type: 'buffer' });
    expect(XLSX.utils.sheet_to_json(multiOrderWorkbook.Sheets['产品资料'], { header: 1, raw: true, defval: '' })).toEqual([
      ['下单日期', '订单单号', '包裹 Tracking', '直播短名', '数量', '本钱/件（RM）', '卖价/件（RM）'],
      ['2026-07-10', '00000000000000000002', '000123', '短名丙', 7, 2.5, ''],
      ['', '00000000000000000001', 'TRACK-A', "'=危险短名", 20, 1.72, ''],
      ['', '', 'TRACK-A-SECOND', '', 10, 1.72, ''],
      ['', '', 'ORDER-A-ONE', '', '', '', ''],
      ['', '', 'ORDER-A-TWO', '', '', '', ''],
    ]);
    const after = {
      products: hashRows('SELECT * FROM products ORDER BY id'), orders: hashRows('SELECT * FROM orders ORDER BY id'), receiving: hashRows('SELECT * FROM receiving_records ORDER BY id'),
      exportRuns: hashRows('SELECT * FROM export_runs ORDER BY id'), exportItems: hashRows('SELECT * FROM export_items ORDER BY id'), snapshots: hashRows('SELECT id, snapshot_json FROM export_items ORDER BY id'), preview: getExportPreview(fixture.shipmentId),
    };
    expect(after).toEqual(before);
  });

  it('rejects duplicate, empty, and cross-date selections without returning a file', async () => {
    const fixture = seed();
    for (const orderIds of [[], [fixture.orderA, fixture.orderA], [fixture.importedOnTargetDateButOrderedEarlier]]) {
      const response = await postExcel(new Request('http://test/api/export/order-products/excel', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderDate: '2026-07-10', orderIds }),
      }));
      expect(response.status).toBe(400);
    }
    expect(listOrderProductExportOrders('2026-07-10').map((order) => order.orderId)).toEqual([
      fixture.orderB,
      fixture.orderA,
      fixture.orderDateOnly,
    ]);
  });
});
