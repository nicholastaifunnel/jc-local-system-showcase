import * as XLSX from 'xlsx';
import { describe, expect, it } from 'vitest';
import {
  isShipmentTrackingSectionHeader,
  isDetailTrackingColumnHeader,
  parseShipmentExcelBuffer,
  SHIPMENT_DETAIL_TRACKING_COLUMN,
} from '@/lib/shipment-parser';
import { buildSyntheticShipmentExcelBuffer } from '../helpers/shipment-fixture';

function loadShipmentBuffer(): Buffer {
  return buildSyntheticShipmentExcelBuffer();
}

describe('TC12: shipment Excel reads 集运单号', () => {
  it('extracts shipment batch number', () => {
    const result = parseShipmentExcelBuffer(loadShipmentBuffer());
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.shipmentNo).toBe('60984616');
    }
  });
});

describe('TC13: detail section uses 单号 column only', () => {
  it('recognizes detail tracking column header', () => {
    expect(isDetailTrackingColumnHeader(SHIPMENT_DETAIL_TRACKING_COLUMN)).toBe(true);
    expect(isDetailTrackingColumnHeader('包裹号')).toBe(false);
  });

  it('parses tracking rows from detail section', () => {
    const result = parseShipmentExcelBuffer(loadShipmentBuffer());
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.trackingItems.length).toBeGreaterThan(0);
      expect(result.trackingItems.some((r) => r.tracking === '500272683560_1')).toBe(true);
    }
  });
});

describe('TC14: 包裹号 must not become tracking', () => {
  it('skips section header tokens and 包裹号 column values', () => {
    expect(isShipmentTrackingSectionHeader('单号')).toBe(true);
    expect(isShipmentTrackingSectionHeader('包裹号')).toBe(true);
    expect(isShipmentTrackingSectionHeader('500272683560_1')).toBe(false);

    const result = parseShipmentExcelBuffer(loadShipmentBuffer());
    if (result.success) {
      const trackings = result.trackingItems.map((r) => r.tracking);
      expect(trackings).not.toContain('包裹号');
      expect(trackings).not.toContain('PKG001');
    }
  });
});

describe('real Excel header layout: 集运单号 in row0 col0, value in row1 col0', () => {
  it('reads 60979853 from header-table layout (not 件数)', () => {
    const rows: (string | number)[][] = [
      [' 集运单号 ', ' 件数 ', ' 重量 '],
      ['60979853', '16', 'Kg'],
      ['', '', ''],
      ['单号', '物品', '重量'],
      ['YT7626318106029', '钥匙扣', '1kg'],
    ];
    const ws = XLSX.utils.aoa_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const result = parseShipmentExcelBuffer(buf);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.shipmentNo).toBe('60979853');
      expect(result.shipmentNo).not.toBe('件数');
    }
  });
});

describe('tracking string preservation in Excel', () => {
  it('preserves leading zeros and underscores from cells', () => {
    const result = parseShipmentExcelBuffer(loadShipmentBuffer());
    if (result.success) {
      expect(result.trackingItems.some((r) => r.tracking === '0773400000001')).toBe(true);
      expect(result.trackingItems.some((r) => r.tracking === '500272683560_1')).toBe(true);
    }
  });
});
