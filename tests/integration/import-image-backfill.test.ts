import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetTestDatabase } from '../helpers/db-reset';
import { runMigrations, getDb } from '@/lib/db';
import { ensureDataDirs, IMAGE_DIR } from '@/lib/paths';

vi.mock('@/lib/pdf-parser', () => ({
  parsePdfBuffer: vi.fn(),
}));

import { parsePdfBuffer } from '@/lib/pdf-parser';
import { importSubfolderAsync } from '@/lib/import-service';

const mockedParse = vi.mocked(parsePdfBuffer);

function singleItemParsed() {
  return {
    parserVersion: 'deterministic-parser-v6',
    parseStatus: 'success' as const,
    parseError: null,
    orders: [
      {
        orderNo: '5118348925404006438',
        orderedAt: '2026-05-28',
        shippedAt: null,
        originalTotalRmb: 10,
        domesticFreightRmb: 0,
        discountRmb: 0,
        waybillNumbers: [],
        logisticsNumbers: [],
        identifiers: [{ type: 'order_no', original: '5118348925404006438', normalized: '5118348925404006438' }],
        items: [
          {
            pdfItemIndex: 1,
            originalName: '单商品',
            originalColor: '',
            originalSpec: '',
            originalQuantity: 1,
            originalUnitPriceRmb: 10,
            originalLineTotalRmb: 10,
          },
        ],
        warnings: [],
      },
    ],
    orderCount: 1,
    totalRmb: 10,
    orderDateMin: '2026-05-28',
    orderDateMax: '2026-05-28',
    shipmentDateMin: null,
    shipmentDateMax: null,
    text: 'fixture',
  };
}

describe('duplicate PDF image backfill', () => {
  beforeEach(() => {
    resetTestDatabase();
    ensureDataDirs();
    runMigrations();
    mockedParse.mockReset();
    mockedParse.mockResolvedValue(singleItemParsed());
    for (const file of fs.readdirSync(IMAGE_DIR)) {
      fs.unlinkSync(path.join(IMAGE_DIR, file));
    }
  });

  it('skips image backfill on duplicate PDF when order is already IMPORT_COMPLETED', async () => {
    // Frozen rule F2: second standard import writes zero image relationships.
    // Missing images for completed orders must use the controlled repair path, not reimport.
    const pdfBuffer = Buffer.from('%PDF-1.4 fixture-a');
    const input = {
      subfolderName: '订单 - Copy (4)',
      pdfBuffer,
      pdfFilename: '订单详情预览.pdf',
      images: [] as Array<{ filename: string; buffer: Buffer }>,
    };

    await importSubfolderAsync(input);
    const second = await importSubfolderAsync({
      ...input,
      images: [{ filename: 'O1CNabc.jpg', buffer: Buffer.from('img') }],
    });

    expect(second.duplicatePdf).toBe(true);
    expect(second.outcomeStatus).toBe('already_imported_skip');
    expect(second.reasonCode).toBe('ORDER_ALREADY_IMPORTED_SKIP');
    expect(second.imageMapped ?? 0).toBe(0);
    expect(second.imageSingleNonNumericMapped ?? 0).toBe(0);

    const db = getDb();
    const img = db.prepare(`SELECT COUNT(*) as c FROM product_images`).get() as { c: number };
    expect(img.c).toBe(0);
  });

  it('does not overwrite existing image on duplicate PDF', async () => {
    const pdfBuffer = Buffer.from('%PDF-1.4 fixture-b');
    const input = {
      subfolderName: '订单 - Copy (5)',
      pdfBuffer,
      pdfFilename: '订单详情预览.pdf',
      images: [{ filename: '1.jpg', buffer: Buffer.from('first') }],
    };

    await importSubfolderAsync(input);
    const product = getDb()
      .prepare(`SELECT id FROM products LIMIT 1`)
      .get() as { id: number };
    const before = getDb()
      .prepare(`SELECT original_filename FROM product_images WHERE product_id = ?`)
      .get(product.id) as { original_filename: string };

    const second = await importSubfolderAsync({
      ...input,
      images: [{ filename: 'O1CNother.jpg', buffer: Buffer.from('other') }],
    });

    expect(second.duplicatePdf).toBe(true);
    expect(second.imageMapped).toBe(0);

    const after = getDb()
      .prepare(`SELECT original_filename FROM product_images WHERE product_id = ?`)
      .get(product.id) as { original_filename: string };
    expect(after.original_filename).toBe(before.original_filename);
    expect((getDb().prepare(`SELECT COUNT(*) as c FROM product_images`).get() as { c: number }).c).toBe(1);
  });
});
