import type {
  AppendValuesResult,
  BatchUpdateRequest,
  GoogleSheetsAdapter,
  SheetCellValue,
  SheetValues,
  SpreadsheetMeta,
} from './adapter';
import {
  getGoogleSheetsAccessToken,
  getGoogleSheetsConnectedEmail,
  type GoogleSheetsAuthMode,
} from './auth';

export class GoogleSheetsApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly operation: 'read' | 'write',
  ) {
    super(message);
    this.name = 'GoogleSheetsApiError';
  }
}

interface HttpGoogleSheetsAdapterOptions {
  authMode?: Extract<GoogleSheetsAuthMode, 'service_account' | 'oauth'>;
  allowUnverifiedServiceAccount?: boolean;
}

async function safeGoogleError(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => ({})) as {
    error?: { status?: string; reason?: string };
  };
  const code = body.error?.status || body.error?.reason;
  return code ? `${fallback}（${code}）` : fallback;
}

async function googleFetch(
  url: string,
  init: RequestInit | undefined,
  options: HttpGoogleSheetsAdapterOptions,
): Promise<Response> {
  const token = await getGoogleSheetsAccessToken({
    forceMode: options.authMode,
    allowUnverifiedServiceAccount: options.allowUnverifiedServiceAccount,
  });
  const headers = new Headers(init?.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(url, { ...init, headers });
}

export class HttpGoogleSheetsAdapter implements GoogleSheetsAdapter {
  constructor(private readonly options: HttpGoogleSheetsAdapterOptions = {}) {}

  async getConnectedEmail(): Promise<string | null> {
    return getGoogleSheetsConnectedEmail({
      forceMode: this.options.authMode,
      allowUnverifiedServiceAccount: this.options.allowUnverifiedServiceAccount,
    });
  }

  async getSpreadsheet(spreadsheetId: string): Promise<SpreadsheetMeta> {
    const response = await googleFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=spreadsheetId,properties.title,sheets.properties(sheetId,title,hidden)`,
      undefined,
      this.options,
    );
    if (!response.ok) {
      throw new GoogleSheetsApiError(
        await safeGoogleError(response, '无法读取 Google Spreadsheet'),
        response.status,
        'read',
      );
    }
    const body = await response.json() as {
      spreadsheetId?: string;
      properties?: { title?: string };
      sheets?: Array<{ properties?: { sheetId?: number; title?: string; hidden?: boolean } }>;
    };
    const sheets = (body.sheets ?? [])
      .map((sheet) => ({
        sheetId: Number(sheet.properties?.sheetId),
        title: sheet.properties?.title || '',
        hidden: !!sheet.properties?.hidden,
      }))
      .filter((sheet) => sheet.title && Number.isFinite(sheet.sheetId));
    return {
      spreadsheetId: body.spreadsheetId || spreadsheetId,
      title: body.properties?.title || spreadsheetId,
      sheetTitles: sheets.map((sheet) => sheet.title),
      sheets,
    };
  }

  async getValues(spreadsheetId: string, range: string): Promise<SheetValues> {
    const response = await googleFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`,
      undefined,
      this.options,
    );
    if (!response.ok) {
      throw new GoogleSheetsApiError(
        await safeGoogleError(response, '读取工作表失败'),
        response.status,
        'read',
      );
    }
    const body = await response.json() as {
      range?: string;
      values?: SheetCellValue[][];
    };
    return { range: body.range || range, values: body.values ?? [] };
  }

  async updateValues(
    spreadsheetId: string,
    range: string,
    values: SheetCellValue[][],
    options?: { valueInputOption?: 'RAW' | 'USER_ENTERED' },
  ): Promise<void> {
    const valueInputOption = options?.valueInputOption ?? 'RAW';
    const response = await googleFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=${valueInputOption}`,
      { method: 'PUT', body: JSON.stringify({ range, majorDimension: 'ROWS', values }) },
      this.options,
    );
    if (!response.ok) {
      throw new GoogleSheetsApiError(
        await safeGoogleError(response, '写入工作表失败'),
        response.status,
        'write',
      );
    }
  }

  async clearValues(spreadsheetId: string, range: string): Promise<void> {
    const response = await googleFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:clear`,
      { method: 'POST', body: '{}' },
      this.options,
    );
    if (!response.ok) {
      throw new GoogleSheetsApiError(
        await safeGoogleError(response, '清空工作表失败'),
        response.status,
        'write',
      );
    }
  }

  async batchUpdate(spreadsheetId: string, body: BatchUpdateRequest): Promise<void> {
    const response = await googleFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      { method: 'POST', body: JSON.stringify(body) },
      this.options,
    );
    if (!response.ok) {
      throw new GoogleSheetsApiError(
        await safeGoogleError(response, 'batchUpdate 失败'),
        response.status,
        'write',
      );
    }
  }

  async appendValues(
    spreadsheetId: string,
    range: string,
    values: SheetCellValue[][],
    options?: { valueInputOption?: 'RAW' | 'USER_ENTERED' },
  ): Promise<AppendValuesResult> {
    const valueInputOption = options?.valueInputOption ?? 'RAW';
    const response = await googleFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:append?valueInputOption=${valueInputOption}&insertDataOption=INSERT_ROWS&includeValuesInResponse=false`,
      { method: 'POST', body: JSON.stringify({ range, majorDimension: 'ROWS', values }) },
      this.options,
    );
    if (!response.ok) {
      throw new GoogleSheetsApiError(
        await safeGoogleError(response, '追加工作表失败'),
        response.status,
        'write',
      );
    }
    const body = await response.json().catch(() => ({})) as {
      updates?: { updatedRange?: string; updatedRows?: number };
    };
    return {
      updatedRange: body.updates?.updatedRange ?? null,
      updatedRows: Number(body.updates?.updatedRows ?? 0),
    };
  }
}
