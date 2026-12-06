import type {
  AppendValuesResult,
  BatchUpdateRequest,
  GoogleSheetsAdapter,
  SheetCellValue,
  SheetValues,
  SpreadsheetMeta,
} from './adapter';

interface FakeSheet {
  title: string;
  sheetId: number;
  values: SheetCellValue[][];
  hidden: boolean;
  frozenRowCount: number;
}

interface FakeSpreadsheet {
  spreadsheetId: string;
  title: string;
  sheets: Map<string, FakeSheet>;
  nextSheetId: number;
}

export class FakeGoogleSheetsAdapter implements GoogleSheetsAdapter {
  private spreadsheets = new Map<string, FakeSpreadsheet>();
  private email: string | null = 'fake-user@example.com';
  writeCount = 0;
  batchUpdateCount = 0;
  clearCount = 0;
  clearRanges: string[] = [];
  updateRanges: string[] = [];
  appendRanges: string[] = [];
  appendCount = 0;
  appendedValues: SheetCellValue[][][] = [];
  /** When true, the next getValues after a write returns corrupted data once. */
  failNextReadbackAfterWrite = false;
  /** Opt-in simulation of formatted Google Values API strings for numeric E:G cells. */
  formatNumericBusinessValuesOnRead = false;
  numericBusinessValueFormatter: ((value: number, columnIndex: number) => string) | null = null;
  private pendingCorruptReadback = false;

  reset(): void {
    this.spreadsheets.clear();
    this.writeCount = 0;
    this.batchUpdateCount = 0;
    this.clearCount = 0;
    this.clearRanges = [];
    this.updateRanges = [];
    this.appendRanges = [];
    this.appendCount = 0;
    this.appendedValues = [];
    this.failNextReadbackAfterWrite = false;
    this.formatNumericBusinessValuesOnRead = false;
    this.numericBusinessValueFormatter = null;
    this.pendingCorruptReadback = false;
    this.email = 'fake-user@example.com';
  }

  setEmail(email: string | null): void {
    this.email = email;
  }

  seedSpreadsheet(spreadsheetId: string, title: string, extraSheets: string[] = []): void {
    const sheets = new Map<string, FakeSheet>();
    let nextSheetId = 1;
    for (const sheetTitle of ['Sheet1', ...extraSheets]) {
      sheets.set(sheetTitle, {
        title: sheetTitle,
        sheetId: nextSheetId,
        values: [],
        hidden: false,
        frozenRowCount: 0,
      });
      nextSheetId += 1;
    }
    this.spreadsheets.set(spreadsheetId, { spreadsheetId, title, sheets, nextSheetId });
  }

  async getConnectedEmail(): Promise<string | null> {
    return this.email;
  }

  async getSpreadsheet(spreadsheetId: string): Promise<SpreadsheetMeta> {
    const ss = this.require(spreadsheetId);
    return {
      spreadsheetId: ss.spreadsheetId,
      title: ss.title,
      sheetTitles: [...ss.sheets.keys()],
      sheets: [...ss.sheets.values()].map((sheet) => ({
        sheetId: sheet.sheetId,
        title: sheet.title,
        hidden: sheet.hidden,
      })),
    };
  }

  async getValues(spreadsheetId: string, range: string): Promise<SheetValues> {
    const { sheetTitle, a1 } = parseRange(range);
    const ss = this.require(spreadsheetId);
    const sheet = ss.sheets.get(sheetTitle);
    if (!sheet) return { range, values: [] };
    if (this.pendingCorruptReadback) {
      this.pendingCorruptReadback = false;
      return { range, values: [['CORRUPTED']] };
    }
    const cellRange = parseCellRange(a1);
    if (cellRange) {
      const values: SheetCellValue[][] = [];
      for (let row = cellRange.startRow; row <= cellRange.endRow; row += 1) {
        const source = sheet.values[row - 1] ?? [];
        values.push(source
          .slice(cellRange.startColumn - 1, cellRange.endColumn)
          .map((value, offset) => this.renderReadbackValue(
            value,
            cellRange.startColumn - 1 + offset,
          )));
      }
      while (values.length > 0 && values[values.length - 1].every((cell) => cell == null || cell === '')) {
        values.pop();
      }
      return { range, values };
    }
    return {
      range,
      values: sheet.values.map((row) => row.map((value, columnIndex) =>
        this.renderReadbackValue(value, columnIndex))),
    };
  }

  async clearValues(spreadsheetId: string, range: string): Promise<void> {
    const { sheetTitle, a1 } = parseRange(range);
    const ss = this.require(spreadsheetId);
    const sheet = ss.sheets.get(sheetTitle);
    if (!sheet) return;
    this.clearCount += 1;
    this.clearRanges.push(range);
    this.writeCount += 1;
    // Full-sheet clear (A:G / bare title) wipes all values; trailing-row clears only trim.
    if (!a1 || /^[A-Z]+:[A-Z]+$/i.test(a1)) {
      sheet.values = [];
    } else {
      const match = a1.match(/^A(\d+):G(\d+)$/i);
      if (match) {
        const from = Number(match[1]);
        const to = Number(match[2]);
        for (let row = from; row <= to; row += 1) {
          if (row - 1 < sheet.values.length) {
            sheet.values[row - 1] = [];
          }
        }
        while (sheet.values.length > 0 && (sheet.values[sheet.values.length - 1]?.length ?? 0) === 0) {
          sheet.values.pop();
        }
      } else {
        const cellRange = parseCellRange(a1);
        if (cellRange) {
          for (let row = cellRange.startRow; row <= cellRange.endRow; row += 1) {
            const target = sheet.values[row - 1];
            if (!target) continue;
            for (let column = cellRange.startColumn; column <= cellRange.endColumn; column += 1) {
              target[column - 1] = null;
            }
          }
          trimEmptyTail(sheet.values);
        } else {
          sheet.values = [];
        }
      }
    }
    if (this.failNextReadbackAfterWrite) this.pendingCorruptReadback = true;
  }

  async updateValues(
    spreadsheetId: string,
    range: string,
    values: SheetCellValue[][],
    _options?: { valueInputOption?: 'RAW' | 'USER_ENTERED' },
  ): Promise<void> {
    const { sheetTitle, a1 } = parseRange(range);
    const ss = this.require(spreadsheetId);
    let sheet = ss.sheets.get(sheetTitle);
    if (!sheet) {
      sheet = {
        title: sheetTitle,
        sheetId: ss.nextSheetId,
        values: [],
        hidden: false,
        frozenRowCount: 0,
      };
      ss.nextSheetId += 1;
      ss.sheets.set(sheetTitle, sheet);
    }
    this.updateRanges.push(range);
    // Full snapshot writes start at A1. Connection probes use a precise cell and must not replace sheet data.
    if (!a1 || a1.toUpperCase() === 'A1') {
      sheet.values = values.map((row) => row.map((cell) => (cell === undefined ? null : cell)));
    } else {
      const cellRange = parseCellRange(a1);
      if (!cellRange) {
        sheet.values = values.map((row) => row.map((cell) => (cell === undefined ? null : cell)));
      } else {
        for (let rowOffset = 0; rowOffset < values.length; rowOffset += 1) {
          const rowIndex = cellRange.startRow - 1 + rowOffset;
          while (sheet.values.length <= rowIndex) sheet.values.push([]);
          const target = sheet.values[rowIndex];
          for (let columnOffset = 0; columnOffset < values[rowOffset].length; columnOffset += 1) {
            target[cellRange.startColumn - 1 + columnOffset] = values[rowOffset][columnOffset] ?? null;
          }
        }
      }
    }
    this.writeCount += 1;
    if (this.failNextReadbackAfterWrite) this.pendingCorruptReadback = true;
  }

  async appendValues(
    spreadsheetId: string,
    range: string,
    values: SheetCellValue[][],
    _options?: { valueInputOption?: 'RAW' | 'USER_ENTERED' },
  ): Promise<AppendValuesResult> {
    const { sheetTitle } = parseRange(range);
    const ss = this.require(spreadsheetId);
    const sheet = ss.sheets.get(sheetTitle);
    if (!sheet) throw new Error(`Fake sheet not found: ${sheetTitle}`);
    while (
      sheet.values.length > 1
      && (sheet.values.at(-1) ?? []).every((cell) => String(cell ?? '').trim() === '')
    ) {
      sheet.values.pop();
    }
    const startRow = sheet.values.length + 1;
    sheet.values.push(...values.map((row) => row.map((cell) => (cell === undefined ? null : cell))));
    this.appendRanges.push(range);
    this.appendCount += 1;
    this.appendedValues.push(values.map((row) => [...row]));
    this.writeCount += 1;
    if (this.failNextReadbackAfterWrite) this.pendingCorruptReadback = true;
    return {
      updatedRange: `'${sheetTitle}'!A${startRow}:G${sheet.values.length}`,
      updatedRows: values.length,
    };
  }

  async batchUpdate(spreadsheetId: string, body: BatchUpdateRequest): Promise<void> {
    const ss = this.require(spreadsheetId);
    this.batchUpdateCount += 1;
    this.writeCount += 1;
    for (const raw of body.requests) {
      const request = raw as Record<string, unknown>;
      if (request.addSheet) {
        const props = (request.addSheet as { properties: { title: string; hidden?: boolean } }).properties;
        if (!ss.sheets.has(props.title)) {
          ss.sheets.set(props.title, {
            title: props.title,
            sheetId: ss.nextSheetId,
            values: [],
            hidden: !!props.hidden,
            frozenRowCount: 0,
          });
          ss.nextSheetId += 1;
        }
      }
      if (request.updateSheetProperties) {
        const update = request.updateSheetProperties as {
          properties: { sheetId?: number; title?: string; hidden?: boolean; gridProperties?: { frozenRowCount?: number } };
        };
        const sheet = [...ss.sheets.values()].find((item) => item.sheetId === update.properties.sheetId)
          || (update.properties.title ? ss.sheets.get(update.properties.title) : undefined);
        if (sheet) {
          if (typeof update.properties.hidden === 'boolean') sheet.hidden = update.properties.hidden;
          if (update.properties.gridProperties?.frozenRowCount != null) {
            sheet.frozenRowCount = update.properties.gridProperties.frozenRowCount;
          }
        }
      }
      if (request.insertDimension) {
        const insert = request.insertDimension as {
          range: {
            sheetId: number;
            dimension: 'ROWS' | 'COLUMNS';
            startIndex: number;
            endIndex: number;
          };
        };
        if (insert.range.dimension !== 'ROWS') continue;
        const sheet = [...ss.sheets.values()].find((item) => item.sheetId === insert.range.sheetId);
        if (!sheet) throw new Error(`Fake sheet id not found: ${insert.range.sheetId}`);
        const count = insert.range.endIndex - insert.range.startIndex;
        sheet.values.splice(insert.range.startIndex, 0, ...Array.from({ length: count }, () => []));
      }
      if (request.updateCells) {
        const update = request.updateCells as {
          range: {
            sheetId: number;
            startRowIndex: number;
            endRowIndex: number;
            startColumnIndex: number;
            endColumnIndex: number;
          };
          rows: Array<{ values: Array<{ userEnteredValue?: {
            stringValue?: string;
            numberValue?: number;
            boolValue?: boolean;
            formulaValue?: string;
          } }> }>;
        };
        const sheet = [...ss.sheets.values()].find((item) => item.sheetId === update.range.sheetId);
        if (!sheet) throw new Error(`Fake sheet id not found: ${update.range.sheetId}`);
        for (let rowOffset = 0; rowOffset < update.rows.length; rowOffset += 1) {
          const rowIndex = update.range.startRowIndex + rowOffset;
          while (sheet.values.length <= rowIndex) sheet.values.push([]);
          const target = sheet.values[rowIndex];
          const source = update.rows[rowOffset].values;
          for (let columnOffset = 0; columnOffset < source.length; columnOffset += 1) {
            const entered = source[columnOffset].userEnteredValue;
            let value: SheetCellValue = null;
            if (entered && Object.hasOwn(entered, 'stringValue')) value = entered.stringValue ?? '';
            else if (entered && Object.hasOwn(entered, 'numberValue')) value = entered.numberValue ?? null;
            else if (entered && Object.hasOwn(entered, 'boolValue')) value = entered.boolValue ?? null;
            else if (entered && Object.hasOwn(entered, 'formulaValue')) value = entered.formulaValue ?? '';
            target[update.range.startColumnIndex + columnOffset] = value;
          }
        }
        trimEmptyTail(sheet.values);
      }
    }
    if (this.failNextReadbackAfterWrite) this.pendingCorruptReadback = true;
  }

  getSheet(spreadsheetId: string, title: string): FakeSheet | undefined {
    return this.spreadsheets.get(spreadsheetId)?.sheets.get(title);
  }

  private require(spreadsheetId: string): FakeSpreadsheet {
    let ss = this.spreadsheets.get(spreadsheetId);
    if (!ss) {
      // Auto-seed unknown IDs so e2e / API flows can work across process boundaries.
      this.seedSpreadsheet(spreadsheetId, `Fake Spreadsheet ${spreadsheetId.slice(0, 8)}`, ['OtherTab']);
      ss = this.spreadsheets.get(spreadsheetId);
    }
    if (!ss) throw new Error(`Fake spreadsheet not found: ${spreadsheetId}`);
    return ss;
  }

  private renderReadbackValue(value: SheetCellValue, columnIndex: number): SheetCellValue {
    if (
      this.formatNumericBusinessValuesOnRead
      && columnIndex >= 4
      && columnIndex <= 6
      && typeof value === 'number'
      && Number.isFinite(value)
    ) {
      return this.numericBusinessValueFormatter?.(value, columnIndex) ?? String(value);
    }
    return value;
  }
}

function parseRange(range: string): { sheetTitle: string; a1: string } {
  if (range.includes('!')) {
    const [rawTitle, a1 = ''] = range.split('!');
    const title = rawTitle.replace(/^'|'$/g, '');
    return { sheetTitle: title, a1 };
  }
  return { sheetTitle: range, a1: '' };
}

function columnNumber(letters: string): number {
  let result = 0;
  for (const character of letters.toUpperCase()) {
    result = result * 26 + character.charCodeAt(0) - 64;
  }
  return result;
}

function parseCellRange(a1: string): {
  startColumn: number;
  startRow: number;
  endColumn: number;
  endRow: number;
} | null {
  const match = a1.match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/i);
  if (!match) return null;
  return {
    startColumn: columnNumber(match[1]),
    startRow: Number(match[2]),
    endColumn: columnNumber(match[3] ?? match[1]),
    endRow: Number(match[4] ?? match[2]),
  };
}

function trimEmptyTail(values: SheetCellValue[][]): void {
  for (const row of values) {
    while (row.length > 0 && (row[row.length - 1] == null || row[row.length - 1] === '')) row.pop();
  }
  while (values.length > 0 && values[values.length - 1].length === 0) values.pop();
}

let sharedFake: FakeGoogleSheetsAdapter | null = null;

export function getSharedFakeGoogleSheetsAdapter(): FakeGoogleSheetsAdapter {
  if (!sharedFake) sharedFake = new FakeGoogleSheetsAdapter();
  return sharedFake;
}

export function resetSharedFakeGoogleSheetsAdapter(): FakeGoogleSheetsAdapter {
  const adapter = getSharedFakeGoogleSheetsAdapter();
  adapter.reset();
  return adapter;
}
