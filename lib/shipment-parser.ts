import * as XLSX from 'xlsx';

export const SHIPMENT_DETAIL_TRACKING_COLUMN = '单号';

export const SHIPMENT_TRACKING_SECTION_HEADER_TOKENS = [
  '包裹号',
  '单号',
  '集运单号',
  '快递单号',
  '物流单号',
  'tracking',
  'tracking no',
  'tracking number',
] as const;

export type ParsedTrackingRow = {
  tracking: string;
  itemName: string;
};

export type ShipmentExcelParseResult =
  | {
      success: true;
      shipmentNo: string;
      trackingItems: ParsedTrackingRow[];
      warnings: string[];
    }
  | { success: false; error: string };

const EXCLUDED_TRACKING_HEADERS = ['集运单号', '包裹号', '件数', 'item_name', 'product_name', '快递单号', '物流单号'];
const ITEM_NAME_ALIASES = ['item_name', 'product_name', '商品名', '品名', '货品名称', '产品名称', '物品'];

function normalizeHeader(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[_-]+/g, ' ');
}

export function normalizeShipmentTrackingCell(value: string): string {
  return value
    .trim()
    .replace(/[\u3000\u00a0]/g, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function isShipmentTrackingSectionHeader(tracking: string): boolean {
  const normalized = normalizeShipmentTrackingCell(tracking);
  if (!normalized) return false;
  return SHIPMENT_TRACKING_SECTION_HEADER_TOKENS.some(
    (token) => normalizeShipmentTrackingCell(token) === normalized,
  );
}

export function isDetailTrackingColumnHeader(cell: string): boolean {
  return normalizeShipmentTrackingCell(cell) === normalizeShipmentTrackingCell(SHIPMENT_DETAIL_TRACKING_COLUMN);
}

function headerMatches(header: string, aliases: string[]): boolean {
  const normalized = normalizeHeader(header);
  if (EXCLUDED_TRACKING_HEADERS.some((excluded) => normalizeHeader(excluded) === normalized)) return false;
  return aliases.some((alias) => {
    const a = alias.toLowerCase();
    return normalized === a || normalized.includes(a) || a.includes(normalized);
  });
}

function findColumnIndex(headers: string[], aliases: string[]): number {
  for (let i = 0; i < headers.length; i += 1) {
    if (headerMatches(headers[i], aliases)) return i;
  }
  return -1;
}

function findDetailTrackingColumnIndex(headers: string[]): number {
  for (let i = 0; i < headers.length; i += 1) {
    if (isDetailTrackingColumnHeader(headers[i])) return i;
  }
  return -1;
}

function sheetToMatrix(buffer: Buffer): string[][] {
  const workbook = XLSX.read(buffer, { type: 'buffer', raw: false });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) return [];
  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json<(string | number | null)[]>(sheet, {
    header: 1,
    defval: '',
    blankrows: false,
  }) as (string | number | null)[][];
  return rows.map((row) => row.map((cell) => String(cell ?? '').trim()));
}

export function extractShipmentNo(matrix: string[][]): string | null {
  for (let i = 0; i < Math.min(matrix.length, 30); i += 1) {
    const row = matrix[i];
    for (let j = 0; j < row.length; j += 1) {
      const cell = String(row[j] ?? '').trim();
      if (!cell.includes('集运单号') && normalizeHeader(cell) !== '集运单号') continue;

      // Pattern A: header table — label row, value in next row same column
      if (i + 1 < matrix.length) {
        const below = String(matrix[i + 1][j] ?? '').trim().replace(/\s/g, '');
        if (below && /^\d{6,}$/.test(below)) return below;
      }

      // Pattern B: label and value in same row (next column)
      if (j + 1 < row.length) {
        const adjacent = String(row[j + 1] ?? '').trim().replace(/\s/g, '');
        if (adjacent && /^\d{6,}$/.test(adjacent)) return adjacent;
      }

      const match = cell.match(/集运单号[：:\s]*(\d{6,})/);
      if (match?.[1]) return match[1];
    }
  }
  return null;
}

function resolveParseSection(matrix: string[][]): { headerRowIndex: number; trackingIdx: number; itemNameIdx: number } | ShipmentExcelParseResult {
  const detailHeaderRowIndex = matrix.findIndex((row) => row.some((cell) => isDetailTrackingColumnHeader(cell)));
  if (detailHeaderRowIndex < 0) {
    return { success: false, error: '未找到明细区「单号」列' };
  }
  const headers = matrix[detailHeaderRowIndex];
  const trackingIdx = findDetailTrackingColumnIndex(headers);
  if (trackingIdx < 0) {
    return { success: false, error: '未找到明细区「单号」列' };
  }
  return {
    headerRowIndex: detailHeaderRowIndex,
    trackingIdx,
    itemNameIdx: findColumnIndex(headers, ITEM_NAME_ALIASES),
  };
}

export function parseShipmentExcelBuffer(buffer: Buffer): ShipmentExcelParseResult {
  const matrix = sheetToMatrix(buffer);
  if (matrix.length === 0) return { success: false, error: '文件为空' };

  const shipmentNo = extractShipmentNo(matrix);
  if (!shipmentNo) return { success: false, error: '未找到集运单号' };

  const section = resolveParseSection(matrix);
  if ('success' in section) return section;

  const { headerRowIndex, trackingIdx, itemNameIdx } = section;
  const trackingItems: ParsedTrackingRow[] = [];
  const warnings: string[] = [];

  for (let i = headerRowIndex + 1; i < matrix.length; i += 1) {
    const row = matrix[i];
    if (row.every((c) => !String(c).trim())) continue;

    const tracking = String(row[trackingIdx] ?? '').trim();
    if (!tracking) continue;
    if (isShipmentTrackingSectionHeader(tracking)) continue;

    const itemName = itemNameIdx >= 0 ? String(row[itemNameIdx] ?? '').trim() : '';
    trackingItems.push({ tracking, itemName });
  }

  if (trackingItems.length === 0) {
    return { success: false, error: '明细区没有可导入的 Tracking' };
  }

  return { success: true, shipmentNo, trackingItems, warnings };
}
