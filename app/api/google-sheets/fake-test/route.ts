import { NextRequest } from 'next/server';
import { jsonError, jsonOk } from '@/lib/api-utils';
import { isGoogleSheetsFakeMode, readLocalSettings } from '@/lib/google-sheets/config';
import { getSharedFakeGoogleSheetsAdapter } from '@/lib/google-sheets/fake-adapter';
import { ensureGoogleSheetsManagedTabs } from '@/lib/google-sheets/sync-engine';
import { GOOGLE_VISIBLE_SHEET_TITLE, PRODUCT_DATA_HEADERS } from '@/lib/product-data/canonical';

/**
 * Test-only helper for Playwright fake Google Sheets scenarios.
 * Hard-disabled unless GOOGLE_SHEETS_FAKE is enabled.
 */
export async function GET() {
  if (!isGoogleSheetsFakeMode()) return jsonError('fake test API disabled', 404);
  const adapter = getSharedFakeGoogleSheetsAdapter();
  const settings = readLocalSettings();
  const spreadsheetId = settings?.spreadsheetId ?? '';
  const visible = spreadsheetId
    ? adapter.getSheet(spreadsheetId, GOOGLE_VISIBLE_SHEET_TITLE)
    : undefined;
  return jsonOk({
    writeCount: adapter.writeCount,
    appendCount: adapter.appendCount,
    batchUpdateCount: adapter.batchUpdateCount,
    clearRanges: adapter.clearRanges,
    updateRanges: adapter.updateRanges,
    orderNos: (visible?.values ?? [])
      .map((row) => String(row[1] || ''))
      .filter(Boolean),
    dateByOrderNo: Object.fromEntries(
      (visible?.values ?? [])
        .filter((row) => String(row[1] || '') !== '')
        .map((row) => [String(row[1]), String(row[0] || '')]),
    ),
    blankRowCount: (visible?.values ?? [])
      .slice(1)
      .filter((row) => row.slice(0, 7).every((cell) => String(cell ?? '').trim() === ''))
      .length,
  });
}

export async function POST(request: NextRequest) {
  if (!isGoogleSheetsFakeMode()) return jsonError('fake test API disabled', 404);
  const body = await request.json().catch(() => ({})) as {
    action?: string;
    orderNo?: string;
  };
  const adapter = getSharedFakeGoogleSheetsAdapter();
  if (body.action === 'resetAdapter') {
    adapter.reset();
    return jsonOk({ reset: true });
  }
  const settings = readLocalSettings();
  const spreadsheetId = settings?.spreadsheetId;
  if (!spreadsheetId) return jsonError('spreadsheet not configured');

  if (body.action === 'initializeManagedTabs') {
    await ensureGoogleSheetsManagedTabs(adapter, spreadsheetId);
    const visible = adapter.getSheet(spreadsheetId, GOOGLE_VISIBLE_SHEET_TITLE);
    if (!visible?.values.length) {
      await adapter.updateValues(
        spreadsheetId,
        `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`,
        [PRODUCT_DATA_HEADERS.slice()],
        { valueInputOption: 'RAW' },
      );
    }
    return jsonOk({ initialized: true, writeCount: adapter.writeCount });
  }

  if (body.action === 'deleteVisibleOrder') {
    const orderNo = String(body.orderNo || '').trim();
    if (!orderNo) return jsonError('orderNo required');
    const sheet = adapter.getSheet(spreadsheetId, GOOGLE_VISIBLE_SHEET_TITLE);
    if (!sheet) return jsonError('visible sheet missing');
    const start = sheet.values.findIndex((row) => String(row[1] || '') === orderNo);
    if (start < 0) return jsonError('order not found in visible sheet');
    let end = start + 1;
    while (end < sheet.values.length) {
      const row = sheet.values[end];
      if (!row || row.every((cell) => cell === '' || cell == null)) break;
      if (String(row[1] || '')) break;
      end += 1;
    }
    sheet.values = [...sheet.values.slice(0, start), ...sheet.values.slice(end)];
    return jsonOk({ deleted: orderNo, writeCount: adapter.writeCount });
  }

  if (body.action === 'clearSyncLog') {
    await adapter.updateValues(spreadsheetId, `'_JC_SYNC_LOG'!A1`, []);
    return jsonOk({ cleared: true, writeCount: adapter.writeCount });
  }

  if (body.action === 'listTrackingCells') {
    const sheet = adapter.getSheet(spreadsheetId, GOOGLE_VISIBLE_SHEET_TITLE);
    const trackings = (sheet?.values ?? [])
      .slice(1)
      .map((row) => String(row[2] || '').trim())
      .filter(Boolean);
    return jsonOk({ trackings });
  }

  if (body.action === 'listOrderBlocks') {
    const { parseVisibleOrderBlocks } = await import('@/lib/google-sheets/visible-reconciliation');
    const sheet = adapter.getSheet(spreadsheetId, GOOGLE_VISIBLE_SHEET_TITLE);
    const blocks = parseVisibleOrderBlocks(sheet?.values ?? []);
    return jsonOk({
      blocks: blocks.map((block) => ({
        orderNo: block.orderNo,
        orderDate: block.orderDate,
        startRow: block.startRow,
        endRow: block.endRow,
        rowCount: block.rows.length,
      })),
    });
  }

  if (body.action === 'injectLogisticsTracking') {
    const orderNo = String(body.orderNo || '').trim();
    const logisticsNumber = String((body as { logisticsNumber?: string }).logisticsNumber || '').trim();
    if (!orderNo || !logisticsNumber) return jsonError('orderNo and logisticsNumber required');
    const sheet = adapter.getSheet(spreadsheetId, GOOGLE_VISIBLE_SHEET_TITLE);
    if (!sheet) return jsonError('visible sheet missing');
    const start = sheet.values.findIndex((row) => String(row[1] || '') === orderNo);
    if (start < 0) return jsonError('order not found in visible sheet');
    let end = start + 1;
    while (end < sheet.values.length) {
      const row = sheet.values[end];
      if (!row || row.every((cell) => cell === '' || cell == null)) break;
      if (String(row[1] || '')) break;
      end += 1;
    }
    sheet.values = [
      ...sheet.values.slice(0, end),
      ['', '', logisticsNumber, '', '', '', ''],
      ...sheet.values.slice(end),
    ];
    return jsonOk({ injected: logisticsNumber, orderNo });
  }

  return jsonError('unknown action');
}
