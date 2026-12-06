import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDb, runMigrations } from '@/lib/db';
import { resetTestDatabase } from '../helpers/db-reset';
import { setGoogleSheetsAdapterForTests } from '@/lib/google-sheets/adapter';
import { FakeGoogleSheetsAdapter } from '@/lib/google-sheets/fake-adapter';
import { writeTokens, clearTokens } from '@/lib/google-sheets/token-store';
import { writeLocalSettings, clearLocalSettings } from '@/lib/google-sheets/config';
import {
  ensureGoogleSheetsManagedTabs,
  executeGoogleSheetsSync,
  previewGoogleSheetsSync,
  type SyncExecuteResult,
  type SyncPreviewResult,
} from '@/lib/google-sheets/sync-engine';
import {
  GOOGLE_VISIBLE_SHEET_TITLE,
  GOOGLE_SYNC_LOG_SHEET_TITLE,
  PRODUCT_DATA_HEADERS,
} from '@/lib/product-data/canonical';
import { SYNC_LOG_HEADERS } from '@/lib/google-sheets/sync-log';
import { buildSelectedOrderProductExcel } from '@/lib/order-product-excel';
import ExcelJS from 'exceljs';

const SPREADSHEET_ID = '1FakeSpreadsheetIdForJcLocalSystemTests001';
let appDataDir = '';
let adapter: FakeGoogleSheetsAdapter;

async function syncOrdersDetailed(
  orderDate: string,
  orderIds: number[],
  opts?: {
    updateOrderIds?: number[];
    confirmationRequestId?: string;
    preview?: SyncPreviewResult;
  },
): Promise<{ preview: SyncPreviewResult; result: SyncExecuteResult; confirmationRequestId: string }> {
  const preview = opts?.preview ?? await previewGoogleSheetsSync({ orderDate, orderIds, adapter });
  const confirmationRequestId = opts?.confirmationRequestId ?? crypto.randomUUID();
  const result = await executeGoogleSheetsSync({
    orderDate,
    orderIds,
    adapter,
    updateOrderIds: opts?.updateOrderIds,
    previewId: preview.previewId,
    planFingerprint: preview.planFingerprint,
    confirmationRequestId,
  });
  return { preview, result, confirmationRequestId };
}

async function syncOrders(
  orderDate: string,
  orderIds: number[],
  opts?: {
    updateOrderIds?: number[];
    confirmationRequestId?: string;
    preview?: SyncPreviewResult;
  },
): Promise<SyncExecuteResult> {
  return (await syncOrdersDetailed(orderDate, orderIds, opts)).result;
}

function seedOrder(orderDate: string, orderNo: string, opts?: {
  trackings?: string[];
  logisticsNumbers?: string[];
  products?: Array<{ shortName: string; quantity: number; cost: number; price: number | null }>;
}) {
  const db = getDb();
  const doc = Number(db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, imported_at, parse_status)
     VALUES (?, 'files/pdfs/x.pdf', ?, datetime('now'), 'success')`,
  ).run(`${orderNo}.pdf`, `sha-${orderNo}`).lastInsertRowid);
  const orderId = Number(db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, ordered_at, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, ?, ?, ?, 10, 1.6)`,
  ).run(doc, orderNo, orderNo, orderDate).lastInsertRowid);
  const products = opts?.products ?? [{ shortName: `短名-${orderNo}`, quantity: 1, cost: 1.5, price: null }];
  const productIds: number[] = [];
  for (let i = 0; i < products.length; i += 1) {
    const product = products[i];
    const id = Number(db.prepare(
      `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_quantity, current_quantity,
        short_name, short_name_status, reference_unit_cost_myr, selling_price_myr, source_type, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, 'import', 1)`,
    ).run(orderId, doc, i + 1, `原始-${orderNo}-${i}`, product.quantity, product.quantity, product.shortName, product.cost, product.price).lastInsertRowid);
    productIds.push(id);
  }
  const trackings = opts?.trackings ?? [`TR-${orderNo}`];
  const logistics = opts?.logisticsNumbers ?? [];
  if (productIds[0] && (trackings[0] || logistics[0])) {
    const waybill = trackings[0] ?? '';
    const logisticsNo = logistics[0] ?? '';
    db.prepare(
      `INSERT INTO product_source_logistics
         (product_id, source_document_id, order_id, product_sequence, logistics_section_index, waybill_raw, waybill_normalized, logistics_number_raw, logistics_number_normalized)
       VALUES (?, ?, ?, 1, 1, ?, ?, ?, ?)`,
    ).run(productIds[0], doc, orderId, waybill, waybill, logisticsNo, logisticsNo);
  }
  for (let i = 1; i < trackings.length; i += 1) {
    db.prepare(
      `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value) VALUES (?, 'tracking_no', ?, ?)`,
    ).run(orderId, trackings[i], trackings[i]);
  }
  for (let i = logistics[0] ? 1 : 0; i < logistics.length; i += 1) {
    db.prepare(
      `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value) VALUES (?, 'logistics_order_no', ?, ?)`,
    ).run(orderId, logistics[i], logistics[i]);
  }
  return orderId;
}

describe('google sheets product data sync (fake adapter)', () => {
  beforeEach(async () => {
    resetTestDatabase();
    runMigrations();
    appDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-gsheets-'));
    process.env.GOOGLE_SHEETS_APP_DATA_DIR = appDataDir;
    process.env.GOOGLE_SHEETS_FAKE = '1';
    process.env.GOOGLE_SHEETS_CLIENT_ID = 'fake-client';
    process.env.GOOGLE_SHEETS_CLIENT_SECRET = 'fake-secret';
    adapter = new FakeGoogleSheetsAdapter();
    adapter.seedSpreadsheet(SPREADSHEET_ID, 'JC Product Data Test', ['自定义分页']);
    setGoogleSheetsAdapterForTests(adapter);
    writeTokens({
      accessToken: 'a',
      refreshToken: 'r',
      expiryDate: Date.now() + 3600_000,
      scope: 'sheets',
      tokenType: 'Bearer',
      email: 'fake-user@example.com',
    });
    writeLocalSettings({
      spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/edit`,
      spreadsheetId: SPREADSHEET_ID,
      spreadsheetTitle: 'JC Product Data Test',
      connectedEmail: 'fake-user@example.com',
      updatedAt: new Date().toISOString(),
    });
    await ensureGoogleSheetsManagedTabs(adapter, SPREADSHEET_ID);
  });

  afterEach(() => {
    setGoogleSheetsAdapterForTests(null);
    clearTokens();
    clearLocalSettings();
    delete process.env.GOOGLE_SHEETS_APP_DATA_DIR;
    delete process.env.GOOGLE_SHEETS_FAKE;
    delete process.env.GOOGLE_SHEETS_CLIENT_ID;
    delete process.env.GOOGLE_SHEETS_CLIENT_SECRET;
    fs.rmSync(appDataDir, { recursive: true, force: true });
  });

  it('does not restore a pre-cutoff order even when _JC_SYNC_LOG marks it synced', async () => {
    const orderId = seedOrder('2026-08-14 10:00:00', '99999999999999990001');
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      PRODUCT_DATA_HEADERS.slice(),
    ]);
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_SYNC_LOG_SHEET_TITLE}'!A1`, [
      SYNC_LOG_HEADERS.slice(),
      [
        1,
        orderId,
        '99999999999999990001',
        '2026-08-14',
        1,
        'pre-cutoff-payload-hash',
        0,
        'TR-99999999999999990001',
        '短名-99999999999999990001',
        1,
        1.5,
        '',
        '2026-08-14T10:00:00.000Z',
        '2026-08-14T10:00:00.000Z',
      ],
    ]);
    adapter.writeCount = 0;

    const preview = await previewGoogleSheetsSync({
      orderDate: '2026-08-14',
      orderIds: [orderId],
      adapter,
    });
    expect(preview.items[0].status).toBe('PRE_CUTOFF_EXCLUDED');
    expect(preview.missingVisibleCount).toBe(0);
    const result = await syncOrders('2026-08-14', [orderId], { preview });
    expect(result.missingRestoredOrders).toBe(0);
    expect(result.uploadedOrders).toBe(0);
    expect(result.skippedOrders).toBe(1);
    expect(adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values)
      .toEqual([PRODUCT_DATA_HEADERS.slice()]);
    expect(adapter.writeCount).toBe(0);
  });

  it('scenario 1+2: upload 06-25 then 06-26 with one blank separator', async () => {
    const a = seedOrder('2026-08-25', '10000000000000000001');
    const b = seedOrder('2026-08-25', '10000000000000000002');
    const c = seedOrder('2026-08-26', '10000000000000000003');
    await syncOrders('2026-08-25', [a, b]);
    await syncOrders('2026-08-26', [c]);
    const visible = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!;
    const rows = visible.values;
    expect(rows[0][6]).toBe('卖价/件（RM）');
    // header + 2 orders on 25 + blank + 1 order on 26
    expect(rows.some((row) => row.every((cell) => cell === '' || cell == null))).toBe(true);
    const blankIndex = rows.findIndex((row, index) => index > 0 && row.every((cell) => cell === '' || cell == null));
    expect(blankIndex).toBeGreaterThan(1);
    expect(String(rows[1][0])).toBe('2026-08-25');
    expect(String(rows[2][0] ?? '')).toBe('');
    expect(String(rows[blankIndex + 1][0])).toBe('2026-08-26');
    expect(adapter.getSheet(SPREADSHEET_ID, '自定义分页')).toBeTruthy();
  });

  it('sorts only the current selected batch by source time without reordering existing sheet history', async () => {
    const history = seedOrder('2026-08-25 20:00:00', '10000000000000000000');
    await syncOrders('2026-08-25', [history]);
    const before = JSON.parse(JSON.stringify(
      adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values,
    )) as unknown[][];

    const later = seedOrder('2026-08-25 15:30:10', '10000000000000000081');
    const early = seedOrder('2026-08-25 08:15:00', '10000000000000000082');
    const dateOnly = seedOrder('2026-08-25', '10000000000000000083');
    const preview = await previewGoogleSheetsSync({
      orderDate: '2026-08-25',
      orderIds: [dateOnly, later, early],
      adapter,
    });
    expect(preview.items.map((item) => item.orderId)).toEqual([early, later, dateOnly]);
    expect(preview.items.map((item) => item.orderTime)).toEqual(['08:15:00', '15:30:10', null]);

    await syncOrders('2026-08-25', [dateOnly, later, early], { preview });
    const after = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values;
    expect(after.slice(0, before.length)).toEqual(before);
    const orderNos = after.slice(1).map((row) => String(row[1] || '')).filter(Boolean);
    expect(orderNos).toEqual([
      '10000000000000000000',
      '10000000000000000082',
      '10000000000000000081',
      '10000000000000000083',
    ]);
    const dateByOrderNo = new Map(
      after
        .filter((row) => String(row[1] ?? '') !== '')
        .map((row) => [String(row[1]), String(row[0] ?? '')]),
    );
    expect(dateByOrderNo.get('10000000000000000000')).toBe('2026-08-25');
    expect(dateByOrderNo.get('10000000000000000082')).toBe('');
    expect(dateByOrderNo.get('10000000000000000081')).toBe('');
    expect(dateByOrderNo.get('10000000000000000083')).toBe('');
  });

  it('scenario 3: append same-day order before date separator', async () => {
    const a = seedOrder('2026-08-25', '10000000000000000011');
    const later = seedOrder('2026-08-26', '10000000000000000012');
    const extra = seedOrder('2026-08-25', '10000000000000000013');
    await syncOrders('2026-08-25', [a]);
    await syncOrders('2026-08-26', [later]);
    await syncOrders('2026-08-25', [extra]);
    const rows = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values;
    const nos = rows.map((row) => String(row[1] || '')).filter(Boolean);
    expect(nos.indexOf('10000000000000000011')).toBeLessThan(nos.indexOf('10000000000000000013'));
    expect(nos.indexOf('10000000000000000013')).toBeLessThan(nos.indexOf('10000000000000000012'));
  });

  it('scenario 4: earlier date inserts at the top', async () => {
    const d25 = seedOrder('2026-08-25', '10000000000000000021');
    const d24 = seedOrder('2026-08-24', '10000000000000000022');
    await syncOrders('2026-08-25', [d25]);
    await syncOrders('2026-08-24', [d24]);
    const rows = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values;
    expect(String(rows[1][0])).toBe('2026-08-24');
    expect(String(rows[1][1])).toBe('10000000000000000022');
  });

  it('scenario 5: identical payload is SKIPPED_EXISTING without writes', async () => {
    const id = seedOrder('2026-08-25', '10000000000000000031');
    await syncOrders('2026-08-25', [id]);
    const writes = adapter.writeCount;
    const preview = await previewGoogleSheetsSync({ orderDate: '2026-08-25', orderIds: [id], adapter });
    expect(preview.skippedCount).toBe(1);
    // Clear request-key cache so classification runs again for the same payload.
    fs.rmSync(path.join(appDataDir, 'sync-requests.json'), { force: true });
    const again = await syncOrders('2026-08-25', [id]);
    expect(again.skippedOrders).toBe(1);
    expect(again.uploadedOrders).toBe(0);
    expect(adapter.writeCount).toBe(writes);
  });

  it('scenario 6+7: changed price requires review; explicit update keeps sequence', async () => {
    const id = seedOrder('2026-08-25', '10000000000000000041', {
      products: [{ shortName: 'A', quantity: 1, cost: 1, price: null }],
    });
    await syncOrders('2026-08-25', [id]);
    getDb().prepare('UPDATE products SET selling_price_myr = 9.9 WHERE order_id = ?').run(id);
    const preview = await previewGoogleSheetsSync({ orderDate: '2026-08-25', orderIds: [id], adapter });
    expect(preview.changedCount).toBe(1);
    expect(preview.items[0].changedFields).toContain('卖价');
    const skipped = await syncOrders('2026-08-25', [id], { updateOrderIds: [] });
    expect(skipped.changedNotUpdated).toBe(1);
    const updated = await syncOrders('2026-08-25', [id], { updateOrderIds: [id] });
    expect(updated.updatedOrders).toBe(1);
    const log = adapter.getSheet(SPREADSHEET_ID, GOOGLE_SYNC_LOG_SHEET_TITLE)!.values;
    expect(Number(log[1][4])).toBe(1);
    const visible = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values;
    expect(Number(visible[1][6])).toBe(9.9);
  });

  it('scenario 8: selling price 0 is a real number, not blank', async () => {
    const id = seedOrder('2026-08-25', '10000000000000000051', {
      products: [{ shortName: 'Zero', quantity: 2, cost: 1, price: 0 }],
    });
    await syncOrders('2026-08-25', [id]);
    const visible = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values;
    expect(visible[1][6]).toBe(0);
    const excel = await buildSelectedOrderProductExcel('2026-08-25', [id]);
    const wb = new ExcelJS.Workbook();
    await (wb.xlsx.load as (input: unknown) => Promise<unknown>)(excel.buffer);
    expect(wb.getWorksheet('产品资料')!.getCell('G2').value).toBe(0);
  });

  it('scenario 9: WRITE_UNVERIFIED when readback fails and no auto-retry', async () => {
    const id = seedOrder('2026-08-25', '10000000000000000061');
    adapter.failNextReadbackAfterWrite = true;
    const confirmationRequestId = crypto.randomUUID();
    const first = await syncOrdersDetailed('2026-08-25', [id], { confirmationRequestId });
    expect(first.result.status).toBe('WRITE_UNVERIFIED');
    expect(first.result.writeUnverified).toBe(true);
    const writes = adapter.writeCount;
    const reused = await syncOrdersDetailed('2026-08-25', [id], {
      confirmationRequestId,
      preview: first.preview,
    });
    expect(reused.result.status).toBe('REUSED');
    expect(adapter.writeCount).toBe(writes);
  });

  it('scenario 10: duplicate requestKey executes adapter write once', async () => {
    const id = seedOrder('2026-08-25', '10000000000000000071');
    const confirmationRequestId = crypto.randomUUID();
    const first = await syncOrdersDetailed('2026-08-25', [id], { confirmationRequestId });
    const writes = adapter.writeCount;
    const second = await syncOrdersDetailed('2026-08-25', [id], {
      confirmationRequestId,
      preview: first.preview,
    });
    expect(first.result.status).toBe('COMPLETED');
    expect(second.result.status).toBe('REUSED');
    expect(adapter.writeCount).toBe(writes);
  });

  it('scenario 11: conflicting visible headers block safely', async () => {
    const id = seedOrder('2026-08-25', '10000000000000000081');
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [['坏表头', 'x', 'y', 'z', '1', '2', '3']]);
    await expect(syncOrders('2026-08-25', [id])).rejects.toThrow('表头与系统规格不一致');
    expect(adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values[0][0]).toBe('坏表头');
  });

  it('scenario 12: damaged sync log blocks safely', async () => {
    const id = seedOrder('2026-08-25', '10000000000000000091');
    await syncOrders('2026-08-25', [id]);
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_SYNC_LOG_SHEET_TITLE}'!A1`, [['broken']]);
    const extra = seedOrder('2026-08-25', '10000000000000000092');
    await expect(syncOrders('2026-08-25', [extra])).rejects.toThrow('_JC_SYNC_LOG');
  });

  it('scenario 13: other sheets remain untouched', async () => {
    await adapter.updateValues(SPREADSHEET_ID, '自定义分页!A1', [['keep-me']]);
    const id = seedOrder('2026-08-25', '10000000000000000101');
    await syncOrders('2026-08-25', [id]);
    expect(adapter.getSheet(SPREADSHEET_ID, '自定义分页')!.values[0][0]).toBe('keep-me');
  });

  it('scenario 14: oauth unset does not break excel download', async () => {
    delete process.env.GOOGLE_SHEETS_CLIENT_ID;
    delete process.env.GOOGLE_SHEETS_CLIENT_SECRET;
    delete process.env.GOOGLE_SHEETS_FAKE;
    const id = seedOrder('2026-08-25', '10000000000000000111', {
      products: [{ shortName: 'ExcelOnly', quantity: 3, cost: 2, price: null }],
    });
    const excel = await buildSelectedOrderProductExcel('2026-08-25', [id]);
    expect(excel.rowCount).toBe(1);
    expect(excel.filename).toContain('产品资料_');
  });

  it('visible reconciliation: log present but visible deleted restores only selected', async () => {
    const a = seedOrder('2026-08-25', '20000000000000000001', {
      products: [
        { shortName: 'A1', quantity: 1, cost: 1, price: null },
        { shortName: 'A2', quantity: 1, cost: 1, price: null },
        { shortName: 'A3', quantity: 1, cost: 1, price: null },
      ],
    });
    const b = seedOrder('2026-08-26', '20000000000000000002', {
      products: [
        { shortName: 'B1', quantity: 1, cost: 1, price: null },
        { shortName: 'B2', quantity: 1, cost: 1, price: null },
      ],
    });
    const c = seedOrder('2026-08-26', '20000000000000000003');
    await syncOrders('2026-08-25', [a]);
    await syncOrders('2026-08-26', [b, c]);

    const visible = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!;
    const beforeC = visible.values.map((row) => [...row]);
    // Remove order B rows from visible while keeping log.
    const bRows = visible.values
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => String(row[1] || '') === '20000000000000000002' || (
        String(row[1] || '') === '' && String(row[3] || '').startsWith('B')
      ));
    // Prefer block-aware deletion via order number start + continuation.
    const start = visible.values.findIndex((row) => String(row[1] || '') === '20000000000000000002');
    let end = start + 1;
    while (end < visible.values.length) {
      const row = visible.values[end];
      if (!row || row.every((cell) => cell === '' || cell == null)) break;
      if (String(row[1] || '')) break;
      end += 1;
    }
    visible.values = [...visible.values.slice(0, start), ...visible.values.slice(end)];
    const clearsBefore = adapter.clearRanges.filter((range) => range.includes('JC产品资料') && range.endsWith('A:G')).length;

    const preview = await previewGoogleSheetsSync({ orderDate: '2026-08-26', orderIds: [b], adapter });
    expect(preview.missingVisibleCount).toBe(1);
    expect(preview.skippedCount).toBe(0);
    expect(preview.items[0].status).toBe('MISSING_VISIBLE_REUPLOAD');

    fs.rmSync(path.join(appDataDir, 'sync-requests.json'), { force: true });
    const result = await syncOrders('2026-08-26', [b]);
    expect(result.missingRestoredOrders).toBe(1);
    expect(result.uploadedOrders).toBe(0);

    const after = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values;
    const nos = after.map((row) => String(row[1] || '')).filter(Boolean);
    expect(nos).toContain('20000000000000000001');
    expect(nos).toContain('20000000000000000002');
    expect(nos).toContain('20000000000000000003');
    expect(adapter.clearRanges.some((range) => range.includes('JC产品资料') && /A:G$/.test(range))).toBe(false);
    expect(clearsBefore).toBe(0);

    // Snapshot of A first row date still present; C still present.
    expect(after.some((row) => String(row[1]) === '20000000000000000001')).toBe(true);
    expect(after.some((row) => String(row[1]) === '20000000000000000003')).toBe(true);
    void beforeC;
    void bRows;
  });

  it('visible reconciliation: selecting other order does not restore deleted B', async () => {
    const a = seedOrder('2026-08-25', '20000000000000000011');
    const b = seedOrder('2026-08-26', '20000000000000000012');
    const c = seedOrder('2026-08-26', '20000000000000000013');
    await syncOrders('2026-08-25', [a]);
    await syncOrders('2026-08-26', [b, c]);
    const visible = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!;
    const start = visible.values.findIndex((row) => String(row[1] || '') === '20000000000000000012');
    let end = start + 1;
    while (end < visible.values.length && !String(visible.values[end][1] || '')
      && !visible.values[end].every((cell) => cell === '' || cell == null)) {
      end += 1;
    }
    visible.values = [...visible.values.slice(0, start), ...visible.values.slice(end)];

    fs.rmSync(path.join(appDataDir, 'sync-requests.json'), { force: true });
    const result = await syncOrders('2026-08-26', [c]);
    expect(result.skippedOrders).toBe(1);
    expect(result.missingRestoredOrders).toBe(0);
    const nos = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values
      .map((row) => String(row[1] || '')).filter(Boolean);
    expect(nos).not.toContain('20000000000000000012');
    expect(nos).toContain('20000000000000000013');
  });

  it('visible reconciliation: new order D does not restore deleted B', async () => {
    const a = seedOrder('2026-08-25', '20000000000000000021');
    const b = seedOrder('2026-08-26', '20000000000000000022');
    const c = seedOrder('2026-08-26', '20000000000000000023');
    const d = seedOrder('2026-08-26', '20000000000000000024');
    await syncOrders('2026-08-25', [a]);
    await syncOrders('2026-08-26', [b, c]);
    const visible = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!;
    const start = visible.values.findIndex((row) => String(row[1] || '') === '20000000000000000022');
    let end = start + 1;
    while (end < visible.values.length && !String(visible.values[end][1] || '')
      && !visible.values[end].every((cell) => cell === '' || cell == null)) {
      end += 1;
    }
    visible.values = [...visible.values.slice(0, start), ...visible.values.slice(end)];

    fs.rmSync(path.join(appDataDir, 'sync-requests.json'), { force: true });
    const result = await syncOrders('2026-08-26', [d]);
    expect(result.uploadedOrders).toBe(1);
    const nos = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values
      .map((row) => String(row[1] || '')).filter(Boolean);
    expect(nos).toContain('20000000000000000024');
    expect(nos).not.toContain('20000000000000000022');
  });

  it('visible reconciliation: partial B replaced only when update selected', async () => {
    const b = seedOrder('2026-08-25', '20000000000000000032', {
      products: [
        { shortName: 'B1', quantity: 1, cost: 1, price: null },
        { shortName: 'B2', quantity: 1, cost: 1, price: null },
        { shortName: 'B3', quantity: 1, cost: 1, price: null },
      ],
    });
    const a = seedOrder('2026-08-25', '20000000000000000031');
    const c = seedOrder('2026-08-26', '20000000000000000033');
    await syncOrders('2026-08-25', [a, b]);
    await syncOrders('2026-08-26', [c]);
    const visible = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!;
    const start = visible.values.findIndex((row) => String(row[1] || '') === '20000000000000000032');
    // Remove one continuation product row of B
    visible.values = [...visible.values.slice(0, start + 2), ...visible.values.slice(start + 3)];

    const preview = await previewGoogleSheetsSync({ orderDate: '2026-08-25', orderIds: [b], adapter });
    expect(preview.partialCount).toBe(1);
    fs.rmSync(path.join(appDataDir, 'sync-requests.json'), { force: true });
    const updated = await syncOrders('2026-08-25', [b], { updateOrderIds: [b] });
    expect(updated.updatedOrders).toBe(1);
    const blocks = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values;
    const bStart = blocks.findIndex((row) => String(row[1] || '') === '20000000000000000032');
    expect(String(blocks[bStart + 1][3])).toBe('B2');
    expect(String(blocks[bStart + 2][3])).toBe('B3');
    expect(blocks.some((row) => String(row[1]) === '20000000000000000031')).toBe(true);
    expect(blocks.some((row) => String(row[1]) === '20000000000000000033')).toBe(true);
  });

  it('visible reconciliation: visible intact + log cleared only repairs log', async () => {
    const id = seedOrder('2026-08-25', '20000000000000000041');
    await syncOrders('2026-08-25', [id]);
    const visibleBefore = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values.map((row) => [...row]);
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_SYNC_LOG_SHEET_TITLE}'!A1`, []);
    const writes = adapter.writeCount;
    const preview = await previewGoogleSheetsSync({ orderDate: '2026-08-25', orderIds: [id], adapter });
    expect(preview.logRepairCount).toBe(1);
    fs.rmSync(path.join(appDataDir, 'sync-requests.json'), { force: true });
    const result = await syncOrders('2026-08-25', [id]);
    expect(result.logRepairedOrders).toBe(1);
    expect(result.uploadedOrders).toBe(0);
    expect(adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values).toEqual(visibleBefore);
    expect(adapter.updateRanges.filter((range) => range.includes('JC产品资料')).length).toBeGreaterThanOrEqual(1);
    // No additional visible update on repair — only log write after baseline.
    const visibleUpdatesAfterBaseline = adapter.updateRanges
      .slice()
      .reverse()
      .filter((range) => range.includes('JC产品资料'));
    // Last sync should not have rewritten visible; writeCount increased for log only.
    expect(adapter.writeCount).toBeGreaterThan(writes);
    void visibleUpdatesAfterBaseline;
  });

  it('visible reconciliation: visible write ok + log fail next sync repairs log only', async () => {
    const id = seedOrder('2026-08-25', '20000000000000000051');
    adapter.failNextReadbackAfterWrite = true;
    const first = await syncOrders('2026-08-25', [id]);
    expect(first.status).toBe('WRITE_UNVERIFIED');
    // Simulate successful visible presence despite unverified log (visible already written before verify).
    fs.rmSync(path.join(appDataDir, 'sync-requests.json'), { force: true });
    adapter.failNextReadbackAfterWrite = false;
    // Visible may be present; log may be empty/incomplete. Force empty log to exercise repair path.
    const visible = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)?.values ?? [];
    if (visible.length === 0) {
      // If corrupt verify path prevented usable state, re-seed via clean sync first.
      await syncOrders('2026-08-25', [id]);
      fs.rmSync(path.join(appDataDir, 'sync-requests.json'), { force: true });
    }
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_SYNC_LOG_SHEET_TITLE}'!A1`, []);
    const visibleSnapshot = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values.map((row) => [...row]);
    const writes = adapter.writeCount;
    const repaired = await syncOrders('2026-08-25', [id]);
    expect(repaired.logRepairedOrders).toBe(1);
    expect(repaired.uploadedOrders).toBe(0);
    expect(adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values).toEqual(visibleSnapshot);
    expect(adapter.writeCount).toBeGreaterThan(writes);
  });

  it('startup/read paths do not write sheets', async () => {
    const id = seedOrder('2026-08-25', '20000000000000000061');
    await syncOrders('2026-08-25', [id]);
    const writes = adapter.writeCount;
    await previewGoogleSheetsSync({ orderDate: '2026-08-25', orderIds: [id], adapter });
    expect(adapter.writeCount).toBe(writes);
  });

  it('idempotency: new preview after visible delete does not reuse old NEW/SKIP result', async () => {
    const existing = Array.from({ length: 3 }, (_, index) => seedOrder(
      '2026-09-01',
      `3000000000000000000${index + 1}`,
      { products: [{ shortName: `E${index}`, quantity: 1, cost: 1, price: null }] },
    ));
    const fresh = seedOrder('2026-09-01', '30000000000000000099', {
      products: [
        { shortName: 'N1', quantity: 1, cost: 1, price: null },
        { shortName: 'N2', quantity: 1, cost: 1, price: null },
        { shortName: 'N3', quantity: 1, cost: 1, price: null },
      ],
    });
    const allIds = [...existing, fresh];

    // Round 1: existing already on sheet via prior sync of existing only, then add fresh.
    await syncOrders('2026-09-01', existing);
    const p1 = await previewGoogleSheetsSync({ orderDate: '2026-09-01', orderIds: allIds, adapter });
    expect(p1.newCount).toBe(1);
    expect(p1.skippedCount).toBe(3);
    const c1 = crypto.randomUUID();
    const r1 = await syncOrdersDetailed('2026-09-01', allIds, {
      preview: p1,
      confirmationRequestId: c1,
    });
    expect(r1.result.uploadedOrders).toBe(1);
    expect(r1.result.skippedOrders).toBe(3);

    // Delete all visible rows for these orders (keep log).
    const sheet = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!;
    sheet.values = [sheet.values[0]];

    const p2 = await previewGoogleSheetsSync({ orderDate: '2026-09-01', orderIds: allIds, adapter });
    expect(p2.previewId).not.toBe(p1.previewId);
    expect(p2.planFingerprint).not.toBe(p1.planFingerprint);
    expect(p2.missingVisibleCount).toBe(4);
    expect(p2.skippedCount).toBe(0);
    expect(p2.estimatedDataRows).toBe(6);

    const c2 = crypto.randomUUID();
    const r2 = await syncOrdersDetailed('2026-09-01', allIds, {
      preview: p2,
      confirmationRequestId: c2,
    });
    expect(r2.result.status).toBe('COMPLETED');
    expect(r2.result.message).not.toContain('已恢复相同请求');
    expect(r2.result.missingRestoredOrders).toBe(4);
    expect(r2.result.skippedOrders).toBe(0);
    expect(r2.result.uploadedOrders).toBe(0);

    const writesAfterRestore = adapter.writeCount;
    const reused = await syncOrdersDetailed('2026-09-01', allIds, {
      preview: p2,
      confirmationRequestId: c2,
    });
    expect(reused.result.status).toBe('REUSED');
    expect(reused.result.missingRestoredOrders).toBe(4);
    expect(adapter.writeCount).toBe(writesAfterRestore);

    // Wrong confirmation for new preview must not return old result.
    await expect(syncOrdersDetailed('2026-09-01', allIds, {
      preview: p2,
      confirmationRequestId: c1,
    })).rejects.toThrow(/可见资料已变化|同步计划|请重新预览/);

    // Exact plan after restore: new preview skips all, no visible write.
    const p3 = await previewGoogleSheetsSync({ orderDate: '2026-09-01', orderIds: allIds, adapter });
    expect(p3.skippedCount).toBe(4);
    expect(p3.missingVisibleCount).toBe(0);
    const writesBeforeSkip = adapter.writeCount;
    const r3 = await syncOrdersDetailed('2026-09-01', allIds, { preview: p3 });
    expect(r3.result.skippedOrders).toBe(4);
    expect(r3.result.missingRestoredOrders).toBe(0);
    expect(adapter.writeCount).toBe(writesBeforeSkip);
  });

  it('courier-only: Google Sheets excludes LP logistics; Excel still includes both', async () => {
    const id = seedOrder('2026-09-02', '40000000000000000001', {
      trackings: ['79019099653741'],
      logisticsNumbers: ['LP00828821117808'],
      products: [{ shortName: '拼豆', quantity: 2, cost: 1, price: null }],
    });
    const preview = await previewGoogleSheetsSync({ orderDate: '2026-09-02', orderIds: [id], adapter });
    expect(preview.estimatedDataRows).toBe(1);
    await syncOrders('2026-09-02', [id], { preview });
    const visible = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values;
    const trackingCells = visible
      .slice(1)
      .map((row) => String(row[2] || ''))
      .filter(Boolean);
    expect(trackingCells).toEqual(['79019099653741']);
    expect(trackingCells.some((value) => value.toUpperCase().startsWith('LP'))).toBe(false);

    const excel = await buildSelectedOrderProductExcel('2026-09-02', [id]);
    const wb = new ExcelJS.Workbook();
    await (wb.xlsx.load as (input: unknown) => Promise<unknown>)(excel.buffer);
    const sheet = wb.getWorksheet('产品资料')!;
    const excelTrackings: string[] = [];
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const tracking = String(row.getCell(3).value ?? '').trim();
      if (tracking) excelTrackings.push(tracking);
    });
    expect(excelTrackings).toContain('79019099653741');
    expect(excelTrackings).toContain('LP00828821117808');
  });

  it('courier-only: logistics-only order uploads with blank Tracking', async () => {
    const id = seedOrder('2026-09-02', '40000000000000000002', {
      trackings: [],
      logisticsNumbers: ['LP00828857158216'],
      products: [{ shortName: '仅物流', quantity: 1, cost: 1, price: null }],
    });
    await syncOrders('2026-09-02', [id]);
    const visible = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values;
    const dataRow = visible.find((row) => String(row[1] || '') === '40000000000000000002');
    expect(dataRow).toBeTruthy();
    expect(String(dataRow![2] || '')).toBe('');
    expect(String(dataRow![3])).toBe('仅物流');
  });

  it('courier-only: selected update removes old LP rows; unselected stay', async () => {
    const a = seedOrder('2026-09-03', '40000000000000000011', {
      trackings: ['435272080276621'],
      logisticsNumbers: ['LP00828857158216'],
      products: [
        { shortName: 'A1', quantity: 1, cost: 1, price: null },
        { shortName: 'A2', quantity: 1, cost: 1, price: null },
      ],
    });
    const b = seedOrder('2026-09-03', '40000000000000000012', {
      trackings: ['YT7633107450883'],
      logisticsNumbers: ['LP00831645697525'],
    });
    // Seed visible with LP included (simulate old full projection write).
    const { applyVisibleMutations } = await import('@/lib/google-sheets/visible-reconciliation');
    const { PRODUCT_DATA_HEADERS } = await import('@/lib/product-data/canonical');
    const { buildProductDataOrders } = await import('@/lib/order-product-excel');
    const fullOrders = buildProductDataOrders('2026-09-03', [a, b], getDb(), { trackingMode: 'all' });
    await ensureGoogleSheetsManagedTabs(adapter, SPREADSHEET_ID);
    const seeded = applyVisibleMutations({
      values: [PRODUCT_DATA_HEADERS.slice()],
      writes: fullOrders.map((order) => ({ order, mode: 'insert' as const })),
    });
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, seeded);
    // Also write sync log via a courier sync of both so log exists, then restore LP-visible.
    // Simpler: sync courier-only first to create log, then overwrite visible with LP-inclusive grid.
    await syncOrders('2026-09-03', [a, b]);
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, seeded);

    const preview = await previewGoogleSheetsSync({ orderDate: '2026-09-03', orderIds: [a], adapter });
    expect(preview.changedCount).toBe(1);
    expect(preview.items[0].status).toBe('CHANGED_REVIEW_REQUIRED');
    const updated = await syncOrders('2026-09-03', [a], { preview, updateOrderIds: [a] });
    expect(updated.updatedOrders).toBe(1);

    const after = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values;
    const text = after.map((row) => row.map((cell) => String(cell ?? '')).join('|')).join('\n');
    expect(text).toContain('435272080276621');
    expect(text).not.toContain('LP00828857158216');
    // Unselected B still has old LP in visible sheet.
    expect(text).toContain('LP00831645697525');
    expect(text).toContain('YT7633107450883');
    expect(adapter.clearRanges.some((range) => range.includes('JC产品资料') && /A:G$/.test(range))).toBe(false);
  });

  it('date-group: courier-only updates keep A/C in own dates; E untouched; no append to last date', async () => {
    const { applyVisibleMutations, parseVisibleOrderBlocks, validateVisibleDateGrouping } = await import('@/lib/google-sheets/visible-reconciliation');
    const { PRODUCT_DATA_HEADERS } = await import('@/lib/product-data/canonical');
    const { buildProductDataOrders } = await import('@/lib/order-product-excel');

    const a = seedOrder('2026-09-16', '50000000000000000001', {
      trackings: ['79019099653741'],
      logisticsNumbers: ['LP00828821117808'],
      products: [{ shortName: 'A商品', quantity: 1, cost: 1, price: null }],
    });
    const b = seedOrder('2026-09-16', '50000000000000000002', {
      trackings: ['KEEP-B'],
      products: [{ shortName: 'B商品', quantity: 1, cost: 1, price: null }],
    });
    const c = seedOrder('2026-09-17', '50000000000000000003', {
      trackings: ['435272080276621'],
      logisticsNumbers: ['LP00828857158216'],
      products: [{ shortName: 'C商品', quantity: 1, cost: 1, price: null }],
    });
    const d = seedOrder('2026-09-17', '50000000000000000004', {
      trackings: ['KEEP-D'],
      products: [{ shortName: 'D商品', quantity: 1, cost: 1, price: null }],
    });
    const e = seedOrder('2026-09-18', '50000000000000000005', {
      trackings: ['KEEP-E'],
      products: [{ shortName: 'E商品', quantity: 1, cost: 1, price: null }],
    });

    await ensureGoogleSheetsManagedTabs(adapter, SPREADSHEET_ID);
    const fullOrders = [
      ...buildProductDataOrders('2026-09-16', [a, b], getDb(), { trackingMode: 'all' }),
      ...buildProductDataOrders('2026-09-17', [c, d], getDb(), { trackingMode: 'all' }),
      ...buildProductDataOrders('2026-09-18', [e], getDb(), { trackingMode: 'all' }),
    ];
    const seeded = applyVisibleMutations({
      values: [PRODUCT_DATA_HEADERS.slice()],
      writes: fullOrders.map((item) => ({ order: item, mode: 'insert' as const })),
    });
    // Establish sync log via courier syncs, then restore LP-inclusive visible grid.
    await syncOrders('2026-09-16', [a, b]);
    await syncOrders('2026-09-17', [c, d]);
    await syncOrders('2026-09-18', [e]);
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, seeded);

    const previewA = await previewGoogleSheetsSync({ orderDate: '2026-09-16', orderIds: [a], adapter });
    expect(previewA.changedCount).toBe(1);
    await syncOrders('2026-09-16', [a], { preview: previewA, updateOrderIds: [a] });

    const previewC = await previewGoogleSheetsSync({ orderDate: '2026-09-17', orderIds: [c], adapter });
    expect(previewC.changedCount).toBe(1);
    await syncOrders('2026-09-17', [c], { preview: previewC, updateOrderIds: [c] });

    const after = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values;
    const blocks = parseVisibleOrderBlocks(after);
    expect(blocks.find((block) => block.orderNo === '50000000000000000001')!.orderDate).toBe('2026-09-16');
    expect(blocks.find((block) => block.orderNo === '50000000000000000003')!.orderDate).toBe('2026-09-17');
    expect(blocks.find((block) => block.orderNo === '50000000000000000005')!.orderDate).toBe('2026-09-18');
    expect(blocks.filter((block) => block.orderNo === '50000000000000000001')).toHaveLength(1);
    expect(blocks.filter((block) => block.orderNo === '50000000000000000003')).toHaveLength(1);
    const text = after.map((row) => row.map((cell) => String(cell ?? '')).join('|')).join('\n');
    expect(text).toContain('79019099653741');
    expect(text).toContain('435272080276621');
    expect(text).not.toContain('LP00828821117808');
    expect(text).not.toContain('LP00828857158216');
    expect(text).toContain('KEEP-B');
    expect(text).toContain('KEEP-D');
    expect(text).toContain('KEEP-E');
    expect(validateVisibleDateGrouping(after).ok).toBe(true);
    expect(adapter.clearRanges.some((range) => range.includes('JC产品资料') && /A:G$/.test(range))).toBe(false);
  });

  it('date-group: middle order of five keeps relative position after LP shrink', async () => {
    const { applyVisibleMutations, parseVisibleOrderBlocks } = await import('@/lib/google-sheets/visible-reconciliation');
    const { PRODUCT_DATA_HEADERS } = await import('@/lib/product-data/canonical');
    const { buildProductDataOrders } = await import('@/lib/order-product-excel');
    const ids = [1, 2, 3, 4, 5].map((n) => seedOrder('2026-09-20', `5100000000000000000${n}`, {
      trackings: [`WB${n}`],
      logisticsNumbers: n === 3 ? ['LP00828821117808'] : [],
      products: [{ shortName: `P${n}`, quantity: 1, cost: 1, price: null }],
    }));
    await ensureGoogleSheetsManagedTabs(adapter, SPREADSHEET_ID);
    const full = buildProductDataOrders('2026-09-20', ids, getDb(), { trackingMode: 'all' });
    const seeded = applyVisibleMutations({
      values: [PRODUCT_DATA_HEADERS.slice()],
      writes: full.map((item) => ({ order: item, mode: 'insert' as const })),
    });
    await syncOrders('2026-09-20', ids);
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, seeded);
    const preview = await previewGoogleSheetsSync({ orderDate: '2026-09-20', orderIds: [ids[2]], adapter });
    await syncOrders('2026-09-20', [ids[2]], { preview, updateOrderIds: [ids[2]] });
    const nos = parseVisibleOrderBlocks(adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values)
      .map((block) => block.orderNo);
    expect(nos).toEqual([
      '51000000000000000001',
      '51000000000000000002',
      '51000000000000000003',
      '51000000000000000004',
      '51000000000000000005',
    ]);
  });

  it('date-group: orphan under wrong date relocates on selected update', async () => {
    const { parseVisibleOrderBlocks, validateVisibleDateGrouping } = await import('@/lib/google-sheets/visible-reconciliation');
    const { PRODUCT_DATA_HEADERS } = await import('@/lib/product-data/canonical');
    const a = seedOrder('2026-09-16', '52000000000000000001', {
      trackings: ['79019099653741'],
      logisticsNumbers: ['LP00828821117808'],
      products: [{ shortName: '孤儿A', quantity: 1, cost: 1, price: null }],
    });
    const e = seedOrder('2026-09-18', '52000000000000000005', {
      trackings: ['KEEP-E'],
      products: [{ shortName: 'E商品', quantity: 1, cost: 1, price: null }],
    });
    await ensureGoogleSheetsManagedTabs(adapter, SPREADSHEET_ID);
    await syncOrders('2026-09-16', [a]);
    await syncOrders('2026-09-18', [e]);
    // Corrupt: place A under 7/18 with blank A and LP still present.
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-09-18', '52000000000000000005', 'KEEP-E', 'E商品', 1, 1, ''],
      ['', '52000000000000000001', '79019099653741', '孤儿A', 1, 1, ''],
      ['', '', 'LP00828821117808', '', '', '', ''],
    ]);
    const preview = await previewGoogleSheetsSync({ orderDate: '2026-09-16', orderIds: [a], adapter });
    expect(preview.changedCount).toBe(1);
    const result = await syncOrders('2026-09-16', [a], { preview, updateOrderIds: [a] });
    expect(result.status).toBe('COMPLETED');
    const after = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values;
    const blocks = parseVisibleOrderBlocks(after);
    expect(blocks.find((block) => block.orderNo === '52000000000000000001')!.orderDate).toBe('2026-09-16');
    expect(blocks.find((block) => block.orderNo === '52000000000000000005')!.orderDate).toBe('2026-09-18');
    expect(blocks.filter((block) => block.orderNo === '52000000000000000001')).toHaveLength(1);
    expect(validateVisibleDateGrouping(after).ok).toBe(true);
    const text = after.map((row) => row.map((cell) => String(cell ?? '')).join('|')).join('\n');
    expect(text).not.toContain('LP00828821117808');
  });

  it('date-group: duplicate blocks stay ambiguous and do not append a third copy', async () => {
    const { PRODUCT_DATA_HEADERS } = await import('@/lib/product-data/canonical');
    const a = seedOrder('2026-09-21', '53000000000000000001', {
      trackings: ['WB-DUP'],
      products: [{ shortName: '重复', quantity: 1, cost: 1, price: null }],
    });
    await ensureGoogleSheetsManagedTabs(adapter, SPREADSHEET_ID);
    await syncOrders('2026-09-21', [a]);
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-09-21', '53000000000000000001', 'WB-DUP', '重复', 1, 1, ''],
      ['', '', '', '', '', '', ''],
      ['2026-09-21', '53000000000000000001', 'WB-DUP-2', '重复2', 1, 1, ''],
    ]);
    const visibleUpdatesBefore = adapter.updateRanges.filter((range) => range.includes('JC产品资料')).length;
    const preview = await previewGoogleSheetsSync({ orderDate: '2026-09-21', orderIds: [a], adapter });
    expect(preview.ambiguousCount).toBe(1);
    const result = await syncOrders('2026-09-21', [a], { preview, updateOrderIds: [a] });
    expect(result.ambiguousOrders).toBe(1);
    expect(result.updatedOrders).toBe(0);
    expect(adapter.updateRanges.filter((range) => range.includes('JC产品资料')).length).toBe(visibleUpdatesBefore);
    const text = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values
      .map((row) => row.map((cell) => String(cell ?? '')).join('|')).join('\n');
    expect(text.match(/53000000000000000001/g)?.length).toBe(2);
  });
});
