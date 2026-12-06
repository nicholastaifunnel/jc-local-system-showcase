import crypto from 'crypto';
import { GOOGLE_SYNC_LOG_SHEET_TITLE, GOOGLE_VISIBLE_SHEET_TITLE, headersMatchProductData } from '@/lib/product-data/canonical';
import type { GoogleSheetsAdapter, SheetCellValue } from './adapter';
import { GoogleSheetsApiError } from './http-adapter';

const CONNECTION_TEST_RANGE = `'${GOOGLE_SYNC_LOG_SHEET_TITLE}'!Z1`;

export type GoogleSheetsConnectionFailure =
  | 'NO_ACCESS'
  | 'VIEWER_ONLY'
  | 'WORKSHEET_MISSING'
  | 'HEADER_MISMATCH'
  | 'WRITE_VERIFY_FAILED'
  | 'RESTORE_FAILED';

export class GoogleSheetsConnectionError extends Error {
  constructor(
    message: string,
    public readonly code: GoogleSheetsConnectionFailure,
  ) {
    super(message);
    this.name = 'GoogleSheetsConnectionError';
  }
}

function firstCell(values: SheetCellValue[][]): SheetCellValue {
  return values[0]?.[0] ?? null;
}

function sameCell(left: SheetCellValue, right: SheetCellValue): boolean {
  return (left ?? null) === (right ?? null);
}

function noAccessMessage(clientEmail: string): string {
  return [
    '服务账号目前没有此 Google Sheet 的访问权限。',
    '请将以下邮箱加入表格共享，并设为“编辑者”：',
    clientEmail,
  ].join('\n');
}

export interface GoogleSheetsConnectionTestResult {
  spreadsheetId: string;
  spreadsheetTitle: string;
  sheetTitles: string[];
  connectedEmail: string;
  message: string;
  writeTestRestored: true;
}

export async function testGoogleSheetsConnection(input: {
  adapter: GoogleSheetsAdapter;
  spreadsheetId: string;
  clientEmail: string;
  authProbe?: () => Promise<void>;
}): Promise<GoogleSheetsConnectionTestResult> {
  if (input.authProbe) await input.authProbe();
  let meta;
  try {
    meta = await input.adapter.getSpreadsheet(input.spreadsheetId);
  } catch (error) {
    if (error instanceof GoogleSheetsApiError && (error.status === 403 || error.status === 404)) {
      throw new GoogleSheetsConnectionError(noAccessMessage(input.clientEmail), 'NO_ACCESS');
    }
    throw error;
  }
  const required = [GOOGLE_VISIBLE_SHEET_TITLE, GOOGLE_SYNC_LOG_SHEET_TITLE];
  const missing = required.filter((title) => !meta.sheetTitles.includes(title));
  if (missing.length > 0) {
    throw new GoogleSheetsConnectionError(
      `目标 Google Sheet 缺少分页：${missing.join('、')}。请先确认目标文件正确。`,
      'WORKSHEET_MISSING',
    );
  }
  const header = await input.adapter.getValues(
    input.spreadsheetId,
    `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1:G1`,
  );
  if (!headersMatchProductData(header.values[0] ?? [])) {
    throw new GoogleSheetsConnectionError(
      `${GOOGLE_VISIBLE_SHEET_TITLE} 的 A1:G1 标题与系统规格不一致，请先人工检查。`,
      'HEADER_MISMATCH',
    );
  }

  const original = firstCell(
    (await input.adapter.getValues(input.spreadsheetId, CONNECTION_TEST_RANGE)).values,
  );
  const marker = `JC_CONNECTION_TEST_${crypto.randomUUID()}`;
  let markerWritten = false;
  let primaryError: unknown = null;
  try {
    await input.adapter.updateValues(input.spreadsheetId, CONNECTION_TEST_RANGE, [[marker]], {
      valueInputOption: 'RAW',
    });
    markerWritten = true;
    const written = firstCell(
      (await input.adapter.getValues(input.spreadsheetId, CONNECTION_TEST_RANGE)).values,
    );
    if (written !== marker) {
      throw new GoogleSheetsConnectionError('写入权限测试无法确认写入结果。', 'WRITE_VERIFY_FAILED');
    }
  } catch (error) {
    primaryError = error;
  } finally {
    if (markerWritten) {
      try {
        if (original == null || original === '') {
          await input.adapter.clearValues(input.spreadsheetId, CONNECTION_TEST_RANGE);
        } else {
          await input.adapter.updateValues(input.spreadsheetId, CONNECTION_TEST_RANGE, [[original]], {
            valueInputOption: 'RAW',
          });
        }
        const restored = firstCell(
          (await input.adapter.getValues(input.spreadsheetId, CONNECTION_TEST_RANGE)).values,
        );
        if (!sameCell(restored, original)) throw new Error('readback-mismatch');
      } catch {
        throw new GoogleSheetsConnectionError(
          '连接测试单元格未能恢复原值，请立即人工检查 _JC_SYNC_LOG!Z1。',
          'RESTORE_FAILED',
        );
      }
    }
  }
  if (primaryError) {
    if (primaryError instanceof GoogleSheetsApiError && primaryError.operation === 'write'
      && (primaryError.status === 401 || primaryError.status === 403)) {
      throw new GoogleSheetsConnectionError(
        '服务账号只有查看权限，请改为“编辑者”。',
        'VIEWER_ONLY',
      );
    }
    throw primaryError;
  }
  return {
    spreadsheetId: input.spreadsheetId,
    spreadsheetTitle: meta.title,
    sheetTitles: meta.sheetTitles,
    connectedEmail: input.clientEmail,
    message: '连接正常：服务账号可读取目标表格，且写入权限测试已恢复原值。',
    writeTestRestored: true,
  };
}
