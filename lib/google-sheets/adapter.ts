export type SheetCellValue = string | number | boolean | null;

export interface SheetValues {
  range: string;
  values: SheetCellValue[][];
}

export interface SpreadsheetSheetMeta {
  sheetId: number;
  title: string;
  hidden?: boolean;
}

export interface SpreadsheetMeta {
  spreadsheetId: string;
  title: string;
  sheetTitles: string[];
  sheets: SpreadsheetSheetMeta[];
}

export interface BatchUpdateRequest {
  requests: unknown[];
}

export interface AppendValuesResult {
  updatedRange: string | null;
  updatedRows: number;
}

export interface GoogleSheetsAdapter {
  getSpreadsheet(spreadsheetId: string): Promise<SpreadsheetMeta>;
  getValues(spreadsheetId: string, range: string): Promise<SheetValues>;
  batchUpdate(spreadsheetId: string, body: BatchUpdateRequest): Promise<void>;
  updateValues(
    spreadsheetId: string,
    range: string,
    values: SheetCellValue[][],
    options?: { valueInputOption?: 'RAW' | 'USER_ENTERED' },
  ): Promise<void>;
  appendValues(
    spreadsheetId: string,
    range: string,
    values: SheetCellValue[][],
    options?: { valueInputOption?: 'RAW' | 'USER_ENTERED' },
  ): Promise<AppendValuesResult>;
  clearValues(spreadsheetId: string, range: string): Promise<void>;
  getConnectedEmail(): Promise<string | null>;
}

let injectedAdapter: GoogleSheetsAdapter | null = null;

export function setGoogleSheetsAdapterForTests(adapter: GoogleSheetsAdapter | null): void {
  injectedAdapter = adapter;
}

export function getInjectedGoogleSheetsAdapter(): GoogleSheetsAdapter | null {
  return injectedAdapter;
}
