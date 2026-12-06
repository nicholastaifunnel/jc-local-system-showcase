import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDb, runMigrations } from '@/lib/db';
import { resetTestDatabase } from '../helpers/db-reset';
import { clearLocalSettings, writeLocalSettings } from '@/lib/google-sheets/config';
import { FakeGoogleSheetsAdapter } from '@/lib/google-sheets/fake-adapter';
import {
  buildRecentSevenDayEligibleOrders,
  executeRecentSevenDaySheetUpload,
  previewRecentSevenDaySheetUpload,
} from '@/lib/google-sheets/recent-seven-day-upload';
import { ensureGoogleSheetsManagedTabs } from '@/lib/google-sheets/sync-engine';
import { resetGoogleSheetsUploadLockForTests } from '@/lib/google-sheets/upload-lock';
import {
  GOOGLE_VISIBLE_SHEET_TITLE,
  PRODUCT_DATA_HEADERS,
} from '@/lib/product-data/canonical';
import {
  listOrderProductExportOrders,
  listOrderProductExportOrdersInRange,
} from '@/lib/order-product-excel';
import type { BatchUpdateRequest } from '@/lib/google-sheets/adapter';
import { GoogleSheetsApiError } from '@/lib/google-sheets/http-adapter';

const SPREADSHEET_ID = '1RecentSevenDayFakeSpreadsheet0000000001';
const FIXED_NOW = new Date('2026-09-01T12:00:00.000Z');
let appDataDir = '';
let adapter: FakeGoogleSheetsAdapter;
let sequence = 0;

function seedOrder(input: {
  orderedAt: string;
  orderNo: string;
  parseStatus?: 'success' | 'failed';
  products?: number;
}) {
  const db = getDb();
  sequence += 1;
  const docId = Number(db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, imported_at, parse_status)
     VALUES (?, ?, ?, '2026-09-01 12:00:00', ?)`,
  ).run(
    `recent-${sequence}.pdf`,
    `files/pdfs/recent-${sequence}.pdf`,
    `recent-sha-${sequence}`,
    input.parseStatus ?? 'success',
  ).lastInsertRowid);
  const orderId = Number(db.prepare(
    `INSERT INTO orders
       (document_id, order_no_original, order_no_normalized, ordered_at, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, ?, ?, ?, 20, 1.6)`,
  ).run(docId, input.orderNo, input.orderNo, input.orderedAt).lastInsertRowid);
  for (let index = 1; index <= (input.products ?? 1); index += 1) {
    db.prepare(
      `INSERT INTO products
         (order_id, document_id, pdf_item_index, original_name, original_quantity, current_quantity,
          short_name, short_name_status, reference_unit_cost_myr, selling_price_myr, source_type, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, 'import', 1)`,
    ).run(
      orderId,
      docId,
      index,
      `完整商品-${input.orderNo}-${index}`,
      index,
      index,
      `短名-${input.orderNo}-${index}`,
      index + 0.5,
      index === 1 ? null : index + 10,
    );
  }
  return orderId;
}

async function prepareSheet(target = adapter) {
  await ensureGoogleSheetsManagedTabs(target, SPREADSHEET_ID);
  await target.updateValues(
    SPREADSHEET_ID,
    `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`,
    [PRODUCT_DATA_HEADERS.slice()],
    { valueInputOption: 'RAW' },
  );
}

function insertedOrderNo(body: BatchUpdateRequest): string {
  for (const raw of body.requests) {
    const update = (raw as {
      updateCells?: { rows?: Array<{ values?: Array<{
        userEnteredValue?: { stringValue?: string };
      }> }> };
    }).updateCells;
    for (const row of update?.rows ?? []) {
      const orderNo = row.values?.[1]?.userEnteredValue?.stringValue?.trim();
      if (orderNo) return orderNo;
    }
  }
  return '';
}

class FailBeforeInsertAdapter extends FakeGoogleSheetsAdapter {
  constructor(private readonly failedOrderNo: string) {
    super();
  }

  override async batchUpdate(
    spreadsheetId: string,
    body: BatchUpdateRequest,
  ): Promise<void> {
    if (insertedOrderNo(body) === this.failedOrderNo) {
      throw new Error('network reset before response');
    }
    return super.batchUpdate(spreadsheetId, body);
  }
}

class HttpFailBeforeInsertAdapter extends FakeGoogleSheetsAdapter {
  constructor(private readonly failedOrderNo: string, private readonly status: number) {
    super();
  }

  override async batchUpdate(spreadsheetId: string, body: BatchUpdateRequest): Promise<void> {
    if (insertedOrderNo(body) === this.failedOrderNo) {
      throw new GoogleSheetsApiError('sanitized fixture', this.status, 'write');
    }
    return super.batchUpdate(spreadsheetId, body);
  }
}

class AmbiguousAfterInsertAdapter extends FakeGoogleSheetsAdapter {
  constructor(private readonly ambiguousOrderNo: string) {
    super();
  }

  override async batchUpdate(
    spreadsheetId: string,
    body: BatchUpdateRequest,
  ): Promise<void> {
    await super.batchUpdate(spreadsheetId, body);
    if (insertedOrderNo(body) === this.ambiguousOrderNo) {
      throw new Error('timeout after Google accepted insert');
    }
  }
}

class DuplicateInsertAdapter extends FakeGoogleSheetsAdapter {
  override async batchUpdate(
    spreadsheetId: string,
    body: BatchUpdateRequest,
  ): Promise<void> {
    await super.batchUpdate(spreadsheetId, body);
    if (insertedOrderNo(body)) await super.batchUpdate(spreadsheetId, body);
  }
}

class NumericMismatchAfterInsertAdapter extends FakeGoogleSheetsAdapter {
  constructor(
    private readonly orderNo: string,
    private readonly columnIndex: number,
    private readonly readbackValue: string,
  ) {
    super();
  }

  override async batchUpdate(spreadsheetId: string, body: BatchUpdateRequest): Promise<void> {
    await super.batchUpdate(spreadsheetId, body);
    if (insertedOrderNo(body) !== this.orderNo) return;
    const row = this.getSheet(spreadsheetId, GOOGLE_VISIBLE_SHEET_TITLE)?.values
      .find((candidate) => candidate[1] === this.orderNo);
    if (row) row[this.columnIndex] = this.readbackValue;
  }
}

class ReadbackFailureAfterInsertAdapter extends FakeGoogleSheetsAdapter {
  private failReadback = false;

  override async batchUpdate(spreadsheetId: string, body: BatchUpdateRequest): Promise<void> {
    await super.batchUpdate(spreadsheetId, body);
    if (insertedOrderNo(body)) this.failReadback = true;
  }

  override async getValues(spreadsheetId: string, range: string) {
    if (this.failReadback) {
      this.failReadback = false;
      throw new GoogleSheetsApiError('sanitized fixture', 503, 'read');
    }
    return super.getValues(spreadsheetId, range);
  }
}

class InvalidLayoutAfterInsertAdapter extends FakeGoogleSheetsAdapter {
  override async batchUpdate(spreadsheetId: string, body: BatchUpdateRequest): Promise<void> {
    await super.batchUpdate(spreadsheetId, body);
    if (!insertedOrderNo(body)) return;
    this.getSheet(spreadsheetId, GOOGLE_VISIBLE_SHEET_TITLE)?.values
      .push(['2026-08-31', '', '', 'orphan fixture row', 1, 1, 1]);
  }
}

class CountingAdapter extends FakeGoogleSheetsAdapter {
  getSpreadsheetCalls = 0;
  getValuesCalls = 0;
  batchUpdateAttempts = 0;
  readQuotaFailuresRemaining = 0;

  resetRequestCounts(): void {
    this.getSpreadsheetCalls = 0;
    this.getValuesCalls = 0;
    this.batchUpdateAttempts = 0;
    this.batchUpdateCount = 0;
    this.writeCount = 0;
  }

  override async getSpreadsheet(spreadsheetId: string) {
    this.getSpreadsheetCalls += 1;
    return super.getSpreadsheet(spreadsheetId);
  }

  override async getValues(spreadsheetId: string, range: string) {
    this.getValuesCalls += 1;
    if (this.readQuotaFailuresRemaining > 0) {
      this.readQuotaFailuresRemaining -= 1;
      throw new GoogleSheetsApiError('sanitized quota fixture', 429, 'read');
    }
    return super.getValues(spreadsheetId, range);
  }

  override async batchUpdate(spreadsheetId: string, body: BatchUpdateRequest): Promise<void> {
    this.batchUpdateAttempts += 1;
    return super.batchUpdate(spreadsheetId, body);
  }
}

class ReadQuotaAfterWriteAdapter extends CountingAdapter {
  private wroteOrder = false;

  override async batchUpdate(spreadsheetId: string, body: BatchUpdateRequest): Promise<void> {
    await super.batchUpdate(spreadsheetId, body);
    if (insertedOrderNo(body)) this.wroteOrder = true;
  }

  override async getValues(spreadsheetId: string, range: string) {
    this.getValuesCalls += 1;
    if (this.wroteOrder) {
      throw new GoogleSheetsApiError('sanitized quota fixture', 429, 'read');
    }
    return FakeGoogleSheetsAdapter.prototype.getValues.call(this, spreadsheetId, range);
  }
}

class WriteQuotaBeforeInsertAdapter extends CountingAdapter {
  override async batchUpdate(_spreadsheetId: string, body: BatchUpdateRequest): Promise<void> {
    this.batchUpdateAttempts += 1;
    if (insertedOrderNo(body)) {
      throw new GoogleSheetsApiError('sanitized quota fixture', 429, 'write');
    }
  }
}

class AmbiguousAfterInsertWithReadQuotaAdapter extends CountingAdapter {
  constructor(private readonly ambiguousOrderNo: string) {
    super();
  }

  override async batchUpdate(spreadsheetId: string, body: BatchUpdateRequest): Promise<void> {
    await super.batchUpdate(spreadsheetId, body);
    if (insertedOrderNo(body) === this.ambiguousOrderNo) {
      this.readQuotaFailuresRemaining = 1;
      throw new Error('timeout after Google accepted insert');
    }
  }
}

describe('recent seven-day PDF product data upload', () => {
  beforeEach(async () => {
    resetTestDatabase();
    runMigrations();
    sequence = 0;
    resetGoogleSheetsUploadLockForTests();
    appDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-recent-seven-'));
    process.env.GOOGLE_SHEETS_APP_DATA_DIR = appDataDir;
    process.env.GOOGLE_SHEETS_FAKE = '1';
    writeLocalSettings({
      spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/edit`,
      spreadsheetId: SPREADSHEET_ID,
      spreadsheetTitle: 'Recent Seven Day Test',
      connectedEmail: 'fake@example.com',
      updatedAt: new Date().toISOString(),
    });
    adapter = new FakeGoogleSheetsAdapter();
    adapter.seedSpreadsheet(SPREADSHEET_ID, 'Recent Seven Day Test');
    await prepareSheet();
    adapter.writeCount = 0;
    adapter.batchUpdateCount = 0;
    adapter.updateRanges = [];
  });

  afterEach(() => {
    resetGoogleSheetsUploadLockForTests();
    clearLocalSettings();
    delete process.env.GOOGLE_SHEETS_APP_DATA_DIR;
    delete process.env.GOOGLE_SHEETS_FAKE;
    fs.rmSync(appDataDir, { recursive: true, force: true });
  });

  it('keeps a realistic 41-order run within the fixed request budget', async () => {
    for (let index = 0; index < 41; index += 1) {
      seedOrder({
        orderedAt: `2026-08-31 10:${String(index).padStart(2, '0')}:00`,
        orderNo: `9100000000000000${String(index).padStart(3, '0')}`,
      });
    }
    const counting = new CountingAdapter();
    counting.seedSpreadsheet(SPREADSHEET_ID, '41 Order Request Budget');
    await prepareSheet(counting);
    counting.resetRequestCounts();
    counting.formatNumericBusinessValuesOnRead = true;
    counting.numericBusinessValueFormatter = (value, columnIndex) =>
      columnIndex === 6 ? value.toFixed(2) : String(value);

    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter: counting });
    expect(preview.pendingOrders).toBe(41);
    expect(counting.getSpreadsheetCalls).toBe(1);
    expect(counting.getValuesCalls).toBe(1);
    const beforeExecute = {
      getSpreadsheet: counting.getSpreadsheetCalls,
      getValues: counting.getValuesCalls,
    };
    const pacingWaits: number[] = [];

    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter: counting,
      timing: {
        postWriteReadDelayMs: 1_300,
        sleep: async (milliseconds) => { pacingWaits.push(milliseconds); },
      },
    });

    expect(result.status).toBe('COMPLETED');
    expect(result.uploadedOrders).toBe(41);
    expect(result.failedOrUnconfirmedOrders).toBe(0);
    expect(counting.getSpreadsheetCalls - beforeExecute.getSpreadsheet).toBe(1);
    expect(counting.getValuesCalls - beforeExecute.getValues).toBe(42);
    expect(counting.getSpreadsheetCalls + counting.getValuesCalls).toBe(45);
    expect(counting.batchUpdateAttempts).toBe(41);
    expect(counting.batchUpdateCount).toBe(41);
    expect(counting.appendCount).toBe(0);
    expect(pacingWaits).toEqual(Array.from({ length: 41 }, () => 1_300));
    const uploadedIds = counting.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values
      .slice(1)
      .map((row) => row[1])
      .filter((value): value is string => typeof value === 'string' && value.length > 0);
    expect(uploadedIds).toHaveLength(41);
    expect(new Set(uploadedIds).size).toBe(41);
  });

  it('backs off and retries a read-only 429 without repeating the write', async () => {
    seedOrder({ orderedAt: '2026-08-31 10:00:00', orderNo: '9200000000000000001' });
    const counting = new CountingAdapter();
    counting.seedSpreadsheet(SPREADSHEET_ID, 'Read Quota Recovery');
    await prepareSheet(counting);
    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter: counting });
    counting.resetRequestCounts();
    counting.readQuotaFailuresRemaining = 1;
    const waits: number[] = [];
    const progress: Array<{ quotaBackoff: { stage: string } | null }> = [];

    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter: counting,
      onProgress: (entry) => { progress.push(entry); },
      timing: {
        readRetryDelaysMs: [100, 200, 400],
        readRetryJitterMs: 0,
        random: () => 0,
        sleep: async (milliseconds) => { waits.push(milliseconds); },
      },
    });

    expect(result.status).toBe('COMPLETED');
    expect(waits).toEqual([100]);
    expect(progress.some((entry) => entry.quotaBackoff?.stage === 'READ_BASELINE')).toBe(true);
    expect(progress.at(-1)?.quotaBackoff).toBeNull();
    expect(counting.getSpreadsheetCalls).toBe(1);
    expect(counting.getValuesCalls).toBe(3);
    expect(counting.batchUpdateAttempts).toBe(1);
  });

  it('stops a baseline read after bounded 429 retries without issuing any write', async () => {
    seedOrder({ orderedAt: '2026-08-31 10:00:00', orderNo: '9200000000000000004' });
    const quota = new CountingAdapter();
    quota.seedSpreadsheet(SPREADSHEET_ID, 'Baseline Quota Exhaustion');
    await prepareSheet(quota);
    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter: quota });
    quota.resetRequestCounts();
    quota.readQuotaFailuresRemaining = 10;
    const waits: number[] = [];

    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter: quota,
      timing: {
        readRetryDelaysMs: [100, 200, 400],
        readRetryJitterMs: 0,
        random: () => 0,
        sleep: async (milliseconds) => { waits.push(milliseconds); },
      },
    });

    expect(result.status).toBe('STOPPED');
    expect(result.failureStage).toBe('READ_BASELINE');
    expect(result.failureCode).toBe('RESOURCE_EXHAUSTED');
    expect(result.failureHttpStatus).toBe(429);
    expect(result.message).toContain('RESOURCE_EXHAUSTED');
    expect(waits).toEqual([100, 200, 400]);
    expect(quota.getSpreadsheetCalls).toBe(1);
    expect(quota.getValuesCalls).toBe(4);
    expect(quota.batchUpdateAttempts).toBe(0);
  });

  it('stops after bounded post-write read 429 retries and never repeats the write', async () => {
    seedOrder({ orderedAt: '2026-08-31 10:00:00', orderNo: '9200000000000000002' });
    const quota = new ReadQuotaAfterWriteAdapter();
    quota.seedSpreadsheet(SPREADSHEET_ID, 'Read Quota Exhaustion');
    await prepareSheet(quota);
    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter: quota });
    quota.resetRequestCounts();
    const waits: number[] = [];

    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter: quota,
      timing: {
        readRetryDelaysMs: [100, 200, 400],
        readRetryJitterMs: 0,
        random: () => 0,
        sleep: async (milliseconds) => { waits.push(milliseconds); },
      },
    });

    expect(result.status).toBe('STOPPED');
    expect(result.failureStage).toBe('POST_WRITE_READBACK');
    expect(result.failureCode).toBe('RESOURCE_EXHAUSTED');
    expect(result.failureHttpStatus).toBe(429);
    expect(waits).toEqual([100, 200, 400]);
    expect(quota.getSpreadsheetCalls).toBe(1);
    expect(quota.getValuesCalls).toBe(5);
    expect(quota.batchUpdateAttempts).toBe(1);
    expect(quota.batchUpdateCount).toBe(1);
  });

  it('does not retry a write 429 when readback proves the write was not applied', async () => {
    seedOrder({ orderedAt: '2026-08-31 10:00:00', orderNo: '9200000000000000003' });
    const quota = new WriteQuotaBeforeInsertAdapter();
    quota.seedSpreadsheet(SPREADSHEET_ID, 'Write Quota Stop');
    await prepareSheet(quota);
    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter: quota });
    quota.resetRequestCounts();

    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter: quota,
    });

    expect(result.status).toBe('STOPPED');
    expect(result.failureStage).toBe('WRITE_REQUEST');
    expect(result.failureCode).toBe('RESOURCE_EXHAUSTED');
    expect(quota.batchUpdateAttempts).toBe(1);
    expect(quota.batchUpdateCount).toBe(0);
    expect(quota.getValuesCalls).toBe(2);
  });

  it('backs off a quota-limited readback before confirming an ambiguous applied write', async () => {
    const orderNo = '9200000000000000005';
    seedOrder({ orderedAt: '2026-08-31 10:00:00', orderNo });
    const ambiguous = new AmbiguousAfterInsertWithReadQuotaAdapter(orderNo);
    ambiguous.seedSpreadsheet(SPREADSHEET_ID, 'Ambiguous Write With Read Quota');
    await prepareSheet(ambiguous);
    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter: ambiguous });
    ambiguous.resetRequestCounts();
    const waits: number[] = [];

    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter: ambiguous,
      timing: {
        readRetryDelaysMs: [100, 200, 400],
        readRetryJitterMs: 0,
        random: () => 0,
        sleep: async (milliseconds) => { waits.push(milliseconds); },
      },
    });

    expect(result.status).toBe('COMPLETED');
    expect(result.confirmedByReadbackOrderNos).toEqual([orderNo]);
    expect(result.diagnostics).toContainEqual({
      orderNo,
      failureStage: 'WRITE_REQUEST',
      code: 'GOOGLE_WRITE_NETWORK',
      httpStatus: null,
      confirmedByReadback: true,
    });
    expect(waits).toEqual([100]);
    expect(ambiguous.batchUpdateAttempts).toBe(1);
    expect(ambiguous.batchUpdateCount).toBe(1);
    expect(ambiguous.getValuesCalls).toBe(3);
  });

  it('uses the exact single-day successful-PDF eligibility union and Malaysia half-open boundaries', async () => {
    const start = seedOrder({ orderedAt: '2026-08-26 00:00:00', orderNo: '5125000000000000001' });
    const early = seedOrder({ orderedAt: '2026-08-29 08:00:00', orderNo: '5125000000000000002' });
    const late = seedOrder({ orderedAt: '2026-08-29 18:00:00', orderNo: '5125000000000000003' });
    const dateOnly = seedOrder({ orderedAt: '2026-08-29', orderNo: '5125000000000000004' });
    const endIncluded = seedOrder({ orderedAt: '2026-09-01 23:59:59', orderNo: '5125000000000000005' });
    seedOrder({ orderedAt: '2026-09-02 00:00:00', orderNo: '5125000000000000006' });
    seedOrder({
      orderedAt: '2026-08-28 10:00:00',
      orderNo: '5125000000000000007',
      parseStatus: 'failed',
    });

    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter });
    expect(preview.range).toMatchObject({
      start: '2026-08-26',
      endInclusive: '2026-09-01',
      endExclusive: '2026-09-02',
      timeZone: 'Asia/Kuala_Lumpur',
    });
    expect(preview.items.map((item) => item.orderId)).toEqual([
      start,
      early,
      late,
      dateOnly,
      endIncluded,
    ]);
    const sevenSingleDayIds = new Set<number>();
    for (const date of ['2026-08-26', '2026-08-27', '2026-08-28', '2026-08-29', '2026-08-30', '2026-08-31', '2026-09-01']) {
      for (const item of listOrderProductExportOrders(date)) sevenSingleDayIds.add(item.orderId);
    }
    expect(listOrderProductExportOrdersInRange('2026-08-26', '2026-09-02').map((item) => item.orderId))
      .toEqual([...sevenSingleDayIds]);
    expect(buildRecentSevenDayEligibleOrders(preview.range).map((item) => item.orderId))
      .toEqual([...sevenSingleDayIds]);
    expect(adapter.writeCount).toBe(0);
  });

  it('excludes pre-cutoff candidates from a recent window without deleting source orders', async () => {
    const retired = seedOrder({
      orderedAt: '2026-08-14 23:59:59',
      orderNo: '5125000000000000814',
    });
    const boundary = seedOrder({
      orderedAt: '2026-08-15 00:00:00',
      orderNo: '5125000000000000815',
    });
    const preview = await previewRecentSevenDaySheetUpload({
      now: new Date('2026-08-16T12:00:00.000Z'),
      adapter,
    });

    expect(preview.range.start).toBe('2026-08-10');
    expect(preview.items.map((item) => item.orderId)).toEqual([boundary]);
    expect(preview.items.map((item) => item.orderId)).not.toContain(retired);
    expect(getDb().prepare('SELECT count(*) AS count FROM orders').get())
      .toMatchObject({ count: 2 });
    expect(adapter.writeCount).toBe(0);
  });

  it('uses visible order-id dedupe and inserts each missing order once in serial order', async () => {
    const existing = seedOrder({
      orderedAt: '2026-08-27 09:00:00',
      orderNo: '5125111111111111111',
      products: 3,
    });
    const missingA = seedOrder({
      orderedAt: '2026-08-28 08:00:00',
      orderNo: '5125222222222222222',
      products: 2,
    });
    seedOrder({
      orderedAt: '2026-08-28 12:00:00',
      orderNo: '5125333333333333333',
      products: 1,
    });
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-08-27', '5125111111111111111', '', '只保留一行', 1, 1, ''],
    ]);
    fs.writeFileSync(path.join(appDataDir, 'unrelated-upload-history.json'), JSON.stringify({
      [String(missingA)]: 'uploaded',
      [String(existing)]: 'not_uploaded',
    }));
    adapter.writeCount = 0;
    adapter.updateRanges = [];

    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter });
    expect(preview.eligibleOrders).toBe(3);
    expect(preview.existingOrders).toBe(1);
    expect(preview.pendingOrders).toBe(2);
    expect(preview.lastEffectiveSheetDate).toBe('2026-08-27');
    expect(preview.pendingDates).toEqual(['2026-08-28']);
    expect(preview.pendingDateLabels).toBe(1);
    expect(preview.pendingDateSeparators).toBe(1);
    expect(preview.pendingRows).toBe(3);
    expect(preview.pendingAppendRows).toBe(4);
    expect(preview.items.find((item) => item.orderId === existing)?.status)
      .toBe('SHEET_ORDER_EXISTS_SKIP_ENTIRE_ORDER');

    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter,
    });
    expect(result.status).toBe('COMPLETED');
    expect(result.skippedOrderNos).toEqual(['5125111111111111111']);
    expect(result.uploadedOrderNos).toEqual([
      '5125222222222222222',
      '5125333333333333333',
    ]);
    expect(adapter.batchUpdateCount).toBe(2);
    expect(adapter.appendCount).toBe(0);
    const visible = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values;
    expect(visible.slice(1).map((row) => String(row[1] ?? '')).filter(Boolean))
      .toEqual(['5125111111111111111', '5125222222222222222', '5125333333333333333']);
    expect(getDb().prepare('SELECT count(*) AS count FROM orders').get()).toMatchObject({ count: 3 });
    expect(getDb().prepare('SELECT max(version) AS version FROM schema_migrations').get())
      .toMatchObject({ version: 17 });
  });

  it('inserts a new 8/31 order inside existing 8/30, 8/31, 9/1 history without moving old orders', async () => {
    seedOrder({ orderedAt: '2026-08-31 12:00:00', orderNo: '5125000000000000831' });
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-08-30', 'HIST-830', '', '历史830', 1, 1, ''],
      ['', '', '', '', '', '', ''],
      ['2026-08-31', 'HIST-831', '', '历史831', 1, 1, ''],
      ['', '', '', '', '', '', ''],
      ['2026-09-01', 'HIST-901', '', '历史901', 1, 1, ''],
    ]);
    adapter.batchUpdateCount = 0;
    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter });
    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter,
    });
    expect(result.status).toBe('COMPLETED');
    expect(adapter.batchUpdateCount).toBe(1);
    const visible = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values;
    expect(visible.slice(1).map((row) => String(row[1] ?? '')).filter(Boolean)).toEqual([
      'HIST-830', 'HIST-831', '5125000000000000831', 'HIST-901',
    ]);
  });

  it('creates a new 8/29 group before existing 8/30 history with one separator', async () => {
    seedOrder({ orderedAt: '2026-08-29 08:00:00', orderNo: '5125000000000000829' });
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-08-30', 'HIST-830', '', '历史830', 1, 1, ''],
      ['', '', '', '', '', '', ''],
      ['2026-08-31', 'HIST-831', '', '历史831', 1, 1, ''],
    ]);
    adapter.batchUpdateCount = 0;
    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter });
    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter,
    });
    expect(result.status).toBe('COMPLETED');
    const visible = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values;
    expect(visible.slice(1).map((row) => row[0] ?? '')).toEqual([
      '2026-08-29', '', '2026-08-30', '', '2026-08-31',
    ]);
    expect(Array.from({ length: 7 }, (_, column) => visible[2][column] ?? ''))
      .toEqual(['', '', '', '', '', '', '']);
  });

  it('keeps one date label across three sorted orders on the same upload date', async () => {
    seedOrder({
      orderedAt: '2026-09-01 12:15:34',
      orderNo: '5126397480327116003',
      products: 2,
    });
    seedOrder({
      orderedAt: '2026-09-01 12:49:53',
      orderNo: '5126397444589006438',
      products: 3,
    });
    seedOrder({
      orderedAt: '2026-09-01 12:53:00',
      orderNo: '5125952415699006438',
      products: 2,
    });
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-08-31', '5126000000000000727', '', '上一日期最后商品', 1, 1, ''],
    ]);
    adapter.batchUpdateCount = 0;
    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter });
    expect(preview.items.map((item) => item.orderNo)).toEqual([
      '5126397480327116003',
      '5126397444589006438',
      '5125952415699006438',
    ]);
    expect(preview.pendingDateLabels).toBe(1);
    expect(preview.pendingDateSeparators).toBe(1);
    expect(preview.pendingRows).toBe(7);
    expect(preview.pendingAppendRows).toBe(8);
    expect(preview.items.map((item) => item.displayedDate)).toEqual([
      '2026-09-01',
      '',
      '',
    ]);

    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter,
    });
    expect(result.status).toBe('COMPLETED');
    expect(adapter.batchUpdateCount).toBe(3);
    expect(adapter.appendCount).toBe(0);
    const visible = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values;
    expect(visible.slice(1).map((row) => String(row[1] ?? '')).filter(Boolean)).toEqual([
      '5126000000000000727',
      '5126397480327116003',
      '5126397444589006438',
      '5125952415699006438',
    ]);
  });

  it('treats formatted trailing blank rows as an empty Sheet and does not add a leading separator', async () => {
    seedOrder({ orderedAt: '2026-09-01 08:00:00', orderNo: '5126050000000000001' });
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      PRODUCT_DATA_HEADERS.slice(),
      ...Array.from({ length: 5 }, () => ['', '', '', '', '', '', '']),
    ]);
    adapter.batchUpdateCount = 0;
    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter });
    expect(preview.hasExistingBusinessRows).toBe(false);
    expect(preview.pendingDateLabels).toBe(1);
    expect(preview.pendingDateSeparators).toBe(0);

    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter,
    });
    expect(result.status).toBe('COMPLETED');
    expect(adapter.batchUpdateCount).toBe(1);
    expect(adapter.appendCount).toBe(0);
    expect(adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values).toHaveLength(2);
  });

  it('separates 25, 26, 26, 28, 28 with exactly two blank rows after Sheet date 25', async () => {
    for (const [orderedAt, orderNo] of [
      ['2026-08-29 08:00:00', '5126100000000000001'],
      ['2026-08-30 08:00:00', '5126100000000000002'],
      ['2026-08-30 09:00:00', '5126100000000000003'],
      ['2026-09-01 08:00:00', '5126100000000000004'],
      ['2026-09-01 09:00:00', '5126100000000000005'],
    ] as const) {
      seedOrder({ orderedAt, orderNo });
    }
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-08-29', '5126000000000000999', '', '历史商品', 1, 1, ''],
    ]);
    adapter.batchUpdateCount = 0;

    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter });
    expect(preview.pendingRows).toBe(5);
    expect(preview.pendingDateLabels).toBe(2);
    expect(preview.pendingDateSeparators).toBe(2);
    expect(preview.pendingAppendRows).toBe(7);
    expect(preview.items.map((item) => ({
      date: item.displayedDate,
      separator: item.includesDateSeparator,
    }))).toEqual([
      { date: '', separator: false },
      { date: '2026-08-30', separator: true },
      { date: '', separator: false },
      { date: '2026-09-01', separator: true },
      { date: '', separator: false },
    ]);

    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter,
    });
    expect(result.status).toBe('COMPLETED');
    expect(result.uploadedRows).toBe(5);
    expect(adapter.batchUpdateCount).toBe(5);
    expect(adapter.appendCount).toBe(0);
    const visible = adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values;
    const blankIndexes = visible
      .map((row, index) => ({ row, index }))
      .filter(({ index, row }) => index > 0 && row.slice(0, 7).every((cell) => String(cell ?? '').trim() === ''))
      .map(({ index }) => index);
    expect(blankIndexes).toHaveLength(2);
    expect(blankIndexes.every((index, position) =>
      position === 0 || index - blankIndexes[position - 1] > 1)).toBe(true);
  });

  it('inherits the last effective Sheet date through 100 trailing blanks and labels only a changed date', async () => {
    seedOrder({ orderedAt: '2026-08-29 09:00:00', orderNo: '5126999999999999101' });
    seedOrder({ orderedAt: '2026-08-30 09:00:00', orderNo: '5126999999999999102' });
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-08-29', '5126000000000000001', '', '历史商品', 1, 1, ''],
      ...Array.from({ length: 100 }, (_, index) =>
        ['', `512600000000000${String(index + 2).padStart(4, '0')}`, '', '历史商品', 1, 1, '']),
    ]);
    adapter.batchUpdateCount = 0;
    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter });
    expect(preview.lastEffectiveSheetDate).toBe('2026-08-29');
    expect(preview.pendingDateLabels).toBe(1);
    expect(preview.pendingDateSeparators).toBe(1);
    expect(preview.items.map((item) => item.displayedDate)).toEqual(['', '2026-08-30']);
    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter,
    });
    expect(result.status).toBe('COMPLETED');
    expect(adapter.batchUpdateCount).toBe(2);
    expect(adapter.appendCount).toBe(0);
  });

  it('blocks an invalid effective Sheet date before insertion', async () => {
    seedOrder({ orderedAt: '2026-09-01 09:00:00', orderNo: '5126000000000000201' });
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      PRODUCT_DATA_HEADERS.slice(),
      ['not-a-date', '5126000000000000001', '', '历史商品', 1, 1, ''],
    ]);
    await expect(previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter }))
      .rejects.toThrow(/GOOGLE_SHEET_LAST_DATE_INVALID/);
    expect(adapter.appendCount).toBe(0);
  });

  it('does not insert when all eligible order ids already exist, including duplicate Sheet ids', async () => {
    seedOrder({ orderedAt: '2026-08-30 10:00:00', orderNo: '5125444444444444444', products: 2 });
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-08-30', '5125444444444444444', '', 'partial', 1, 1, ''],
      ['', '5125444444444444444', '', 'duplicate', 1, 1, ''],
    ]);
    adapter.writeCount = 0;
    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter });
    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter,
    });
    expect(result.status).toBe('NO_CHANGES');
    expect(result.skippedOrders).toBe(1);
    expect(adapter.appendCount).toBe(0);
    expect(adapter.writeCount).toBe(0);
  });

  it('stops before writing for missing, duplicate, or unsafe order-id headers/cells', async () => {
    seedOrder({ orderedAt: '2026-08-31 10:00:00', orderNo: '5125555555555555555' });
    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      ['不是下单日期', '订单单号', '包裹 Tracking', '直播短名', '数量', '本钱/件（RM）', '卖价/件（RM）'],
    ]);
    await expect(previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter }))
      .rejects.toThrow(/下单日期列不存在/);

    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      ['下单日期', '不是订单编号', '包裹 Tracking', '直播短名', '数量', '本钱/件（RM）', '卖价/件（RM）'],
    ]);
    await expect(previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter }))
      .rejects.toThrow(/订单编号列不存在/);

    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      ['下单日期', '订单单号', '订单单号', '直播短名', '数量', '本钱/件（RM）', '卖价/件（RM）'],
    ]);
    await expect(previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter }))
      .rejects.toThrow(/订单编号标题重复/);

    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-08-31', '5.12555555555555E+18', '', '', '', '', ''],
    ]);
    await expect(previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter }))
      .rejects.toThrow(/科学计数法/);

    await adapter.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-08-31', 5125555555555555000, '', '', '', '', ''],
    ]);
    await expect(previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter }))
      .rejects.toThrow(/数字格式/);
    expect(adapter.appendCount).toBe(0);
  });

  it('stops after the first unconfirmed failure and preserves earlier confirmed orders', async () => {
    seedOrder({ orderedAt: '2026-08-27 08:00:00', orderNo: '5125666666666666661' });
    seedOrder({ orderedAt: '2026-08-27 09:00:00', orderNo: '5125666666666666662' });
    seedOrder({ orderedAt: '2026-08-27 10:00:00', orderNo: '5125666666666666663' });
    const failing = new FailBeforeInsertAdapter('5125666666666666662');
    failing.seedSpreadsheet(SPREADSHEET_ID, 'Failure Test');
    await prepareSheet(failing);
    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter: failing });
    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter: failing,
    });
    expect(result.status).toBe('STOPPED');
    expect(result.failureStage).toBe('WRITE_REQUEST');
    expect(result.failureCode).toBe('GOOGLE_WRITE_NETWORK');
    expect(result.failureHttpStatus).toBeNull();
    expect(result.uploadedOrderNos).toEqual(['5125666666666666661']);
    expect(result.failedOrderNos).toEqual(['5125666666666666662']);
    expect(failing.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values.slice(1)
      .map((row) => row[1]).filter(Boolean))
      .toEqual(['5125666666666666661']);
    const retryPreview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter: failing });
    expect(retryPreview.lastEffectiveSheetDate).toBe('2026-08-27');
    expect(retryPreview.items.find((item) => item.orderNo === '5125666666666666662')?.displayedDate)
      .toBe('');
    expect(retryPreview.items.find((item) => item.orderNo === '5125666666666666662')?.includesDateSeparator)
      .toBe(false);
  });

  it('does not leave an isolated separator when the first order of a new date fails before insert', async () => {
    seedOrder({ orderedAt: '2026-08-28 08:00:00', orderNo: '5125700000000000001' });
    const failing = new FailBeforeInsertAdapter('5125700000000000001');
    failing.seedSpreadsheet(SPREADSHEET_ID, 'New Date Failure Test');
    await prepareSheet(failing);
    await failing.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-08-27', '5125700000000000999', '', '历史商品', 1, 1, ''],
    ]);
    failing.batchUpdateCount = 0;
    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter: failing });
    expect(preview.pendingDateSeparators).toBe(1);
    expect(preview.items[0].includesDateSeparator).toBe(true);
    const before = JSON.stringify(failing.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values);

    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter: failing,
    });
    expect(result.status).toBe('STOPPED');
    expect(failing.batchUpdateCount).toBe(0);
    expect(failing.appendCount).toBe(0);
    expect(JSON.stringify(failing.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values))
      .toBe(before);
    const retryPreview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter: failing });
    expect(retryPreview.items[0].includesDateSeparator).toBe(true);
  });

  it('confirms ambiguous timeout by Sheet readback without retrying the order', async () => {
    seedOrder({ orderedAt: '2026-08-28 08:00:00', orderNo: '5125777777777777771' });
    seedOrder({ orderedAt: '2026-08-28 09:00:00', orderNo: '5125777777777777772' });
    const ambiguous = new AmbiguousAfterInsertAdapter('5125777777777777771');
    ambiguous.seedSpreadsheet(SPREADSHEET_ID, 'Ambiguous Test');
    await prepareSheet(ambiguous);
    await ambiguous.updateValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-08-27', '5125777777777777999', '', '历史商品', 1, 1, ''],
    ]);
    ambiguous.batchUpdateCount = 0;
    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter: ambiguous });
    expect(preview.pendingDateSeparators).toBe(1);
    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter: ambiguous,
    });
    expect(result.status).toBe('COMPLETED');
    expect(result.confirmedByReadbackOrderNos).toEqual(['5125777777777777771']);
    expect(result.diagnostics).toContainEqual({
      orderNo: '5125777777777777771',
      failureStage: 'WRITE_REQUEST',
      code: 'GOOGLE_WRITE_NETWORK',
      httpStatus: null,
      confirmedByReadback: true,
    });
    expect(ambiguous.batchUpdateCount).toBe(2);
    expect(ambiguous.appendCount).toBe(0);
    expect(result.uploadedOrderNos).toEqual([
      '5125777777777777771',
      '5125777777777777772',
    ]);
  });

  it('stops without retry when one insert call produces a duplicate order id', async () => {
    seedOrder({ orderedAt: '2026-08-29 08:00:00', orderNo: '5125888888888888888' });
    const duplicate = new DuplicateInsertAdapter();
    duplicate.seedSpreadsheet(SPREADSHEET_ID, 'Duplicate Test');
    await prepareSheet(duplicate);
    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter: duplicate });
    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter: duplicate,
    });
    expect(result.status).toBe('STOPPED');
    expect(result.failedOrderNos).toEqual(['5125888888888888888']);
  });

  it('accepts realistic formatted numeric readback while preserving the complete strict layout', async () => {
    const orderNo = '9000000000000000001';
    const orderId = seedOrder({ orderedAt: '2026-08-31 10:00:00', orderNo });
    getDb().prepare(
      `UPDATE products
       SET original_quantity = 9, current_quantity = 9,
           reference_unit_cost_myr = 12.5, selling_price_myr = 29.9
       WHERE order_id = ?`,
    ).run(orderId);
    adapter.formatNumericBusinessValuesOnRead = true;
    adapter.numericBusinessValueFormatter = (value, columnIndex) =>
      columnIndex === 6 ? value.toFixed(2) : String(value);

    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter });
    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter,
    });

    expect(result.status).toBe('COMPLETED');
    expect(result.uploadedOrders).toBe(1);
    expect(result.failedOrUnconfirmedOrders).toBe(0);
    expect(result.failureStage).toBeNull();
    const readback = await adapter.getValues(SPREADSHEET_ID, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A:G`);
    expect(readback.values[1].slice(4, 7)).toEqual(['9', '12.5', '29.90']);
  });

  it.each([
    { label: 'quantity', columnIndex: 4, readbackValue: '9', expected: [8, 12.5, 29.9] },
    { label: 'unit cost', columnIndex: 5, readbackValue: '12.5', expected: [9, 12.6, 29.9] },
    { label: 'selling price', columnIndex: 6, readbackValue: '29.9', expected: [9, 12.5, 39.9] },
  ])('stops on a real numeric difference in $label', async ({ columnIndex, readbackValue, expected }) => {
    const orderNo = `90000000000000001${columnIndex}`;
    const orderId = seedOrder({ orderedAt: '2026-08-31 10:00:00', orderNo });
    getDb().prepare(
      `UPDATE products
       SET original_quantity = ?, current_quantity = ?,
           reference_unit_cost_myr = ?, selling_price_myr = ?
       WHERE order_id = ?`,
    ).run(expected[0], expected[0], expected[1], expected[2], orderId);
    const mismatching = new NumericMismatchAfterInsertAdapter(orderNo, columnIndex, readbackValue);
    mismatching.seedSpreadsheet(SPREADSHEET_ID, 'Numeric Mismatch Test');
    await prepareSheet(mismatching);
    mismatching.formatNumericBusinessValuesOnRead = true;

    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter: mismatching });
    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter: mismatching,
    });

    expect(result.status).toBe('STOPPED');
    expect(result.uploadedOrders).toBe(0);
    expect(result.failureStage).toBe('SNAPSHOT_MISMATCH');
    expect(result.failureCode).toBe('GOOGLE_POST_VERIFY_MISMATCH');
  });

  it('distinguishes post-write readback transport failure from strict layout failure', async () => {
    const orderNo = '9000000000000000091';
    seedOrder({ orderedAt: '2026-08-31 10:00:00', orderNo });
    const unreadable = new ReadbackFailureAfterInsertAdapter();
    unreadable.seedSpreadsheet(SPREADSHEET_ID, 'Readback Failure Test');
    await prepareSheet(unreadable);
    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter: unreadable });
    const readFailure = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter: unreadable,
    });
    expect(readFailure.failureStage).toBe('POST_WRITE_READBACK');
    expect(readFailure.failureCode).toBe('GOOGLE_READBACK_FAILED');
    expect(readFailure.failureHttpStatus).toBe(503);

    const invalidLayout = new InvalidLayoutAfterInsertAdapter();
    invalidLayout.seedSpreadsheet(SPREADSHEET_ID, 'Layout Failure Test');
    await prepareSheet(invalidLayout);
    const layoutPreview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter: invalidLayout });
    const layoutFailure = await executeRecentSevenDaySheetUpload({
      planFingerprint: layoutPreview.planFingerprint,
      now: FIXED_NOW,
      adapter: invalidLayout,
    });
    expect(layoutFailure.failureStage).toBe('STRICT_LAYOUT_VALIDATION');
    expect(layoutFailure.failureCode).toBe('GOOGLE_LAYOUT_INVALID');
    expect(layoutFailure.failureHttpStatus).toBeNull();
  });

  it.each([
    { status: 401, code: 'GOOGLE_WRITE_AUTH' },
    { status: 429, code: 'RESOURCE_EXHAUSTED' },
    { status: 503, code: 'GOOGLE_WRITE_5XX' },
  ])('keeps sanitized Google write HTTP evidence for status $status', async ({ status, code }) => {
    const orderNo = `9000000000000001${status}`;
    seedOrder({ orderedAt: '2026-08-31 10:00:00', orderNo });
    const failing = new HttpFailBeforeInsertAdapter(orderNo, status);
    failing.seedSpreadsheet(SPREADSHEET_ID, 'HTTP Failure Test');
    await prepareSheet(failing);
    const preview = await previewRecentSevenDaySheetUpload({ now: FIXED_NOW, adapter: failing });
    const result = await executeRecentSevenDaySheetUpload({
      planFingerprint: preview.planFingerprint,
      now: FIXED_NOW,
      adapter: failing,
    });
    expect(result.status).toBe('STOPPED');
    expect(result.failureStage).toBe('WRITE_REQUEST');
    expect(result.failureCode).toBe(code);
    expect(result.failureHttpStatus).toBe(status);
    expect(result.message).not.toContain('sanitized fixture');
  });
});
