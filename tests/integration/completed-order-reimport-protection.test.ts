import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetTestDatabase } from '../helpers/db-reset';
import { getDb, runMigrations } from '@/lib/db';
import { ensureDataDirs, PDF_DIR } from '@/lib/paths';
import { createBundle, splitProduct } from '@/lib/product-transformation';
import { buildRepairPlan, executeRepairPlan } from '@/lib/import-repair';
import { classifyOrderImportCompletion } from '@/lib/order-import-completion';
import { resetOrderImportLocksForTests } from '@/lib/order-import-lock';

vi.mock('@/lib/pdf-parser', () => ({
  parsePdfBuffer: vi.fn(),
}));

import { parsePdfBuffer, type ParsedDocument } from '@/lib/pdf-parser';
import { importSubfolderAsync } from '@/lib/import-service';

const mockedParse = vi.mocked(parsePdfBuffer);
const TARGET_ORDER = '5126656575001006438';

function sealParsedDoc(orderNo = TARGET_ORDER): ParsedDocument & { text: string } {
  const colors = ['夜光侧躺', '夜光躺着', '夜光抬头', '夜光趴着'];
  return {
    parserVersion: 'deterministic-parser-v12',
    parseStatus: 'success',
    parseError: null,
    orderCount: 1,
    totalRmb: 40,
    orderDateMin: '2026-07-31',
    orderDateMax: '2026-07-31',
    shipmentDateMin: null,
    shipmentDateMax: null,
    text: 'fixture-seal-order',
    orders: [
      {
        orderNo,
        orderedAt: '2026-07-31 15:31:47',
        shippedAt: null,
        originalTotalRmb: 40,
        domesticFreightRmb: 0,
        discountRmb: 0,
        waybillNumbers: ['79023048396784'],
        logisticsNumbers: ['LP00835224877778'],
        identifiers: [
          { type: 'order_no', original: orderNo, normalized: orderNo },
          { type: 'tracking_no', original: '79023048396784', normalized: '79023048396784' },
        ],
        warnings: [],
        coverage: {
          status: 'complete',
          parsedProductCount: 4,
          parsedQuantitySum: 60,
          declaredQuantityTotal: 60,
          sequences: [1, 2, 3, 4],
          duplicateSequences: [],
          unparsedCandidateRows: [],
        },
        items: colors.map((color, index) => ({
          pdfItemIndex: index + 1,
          originalName: '夜光小动物摆件可爱小海豹微景观鱼缸小摆件 迷你配件DIY树脂工艺',
          originalColor: color,
          originalSpec: `颜色:${color}`,
          originalQuantity: 15,
          originalUnitPriceRmb: 1,
          originalLineTotalRmb: 15,
        })),
      },
    ],
  };
}

function otherParsedDoc(orderNo: string): ParsedDocument & { text: string } {
  return {
    parserVersion: 'deterministic-parser-v12',
    parseStatus: 'success',
    parseError: null,
    orderCount: 1,
    totalRmb: 10,
    orderDateMin: '2026-08-01',
    orderDateMax: '2026-08-01',
    shipmentDateMin: null,
    shipmentDateMax: null,
    text: 'fixture-other-order',
    orders: [
      {
        orderNo,
        orderedAt: '2026-08-01',
        shippedAt: null,
        originalTotalRmb: 10,
        domesticFreightRmb: 0,
        discountRmb: 0,
        waybillNumbers: [],
        logisticsNumbers: [],
        identifiers: [{ type: 'order_no', original: orderNo, normalized: orderNo }],
        warnings: [],
        coverage: {
          status: 'complete',
          parsedProductCount: 1,
          parsedQuantitySum: 1,
          declaredQuantityTotal: 1,
          sequences: [1],
          duplicateSequences: [],
          unparsedCandidateRows: [],
        },
        items: [
          {
            pdfItemIndex: 1,
            originalName: '新订单商品',
            originalColor: '默认',
            originalSpec: '',
            originalQuantity: 1,
            originalUnitPriceRmb: 10,
            originalLineTotalRmb: 10,
          },
        ],
      },
    ],
  };
}

describe('completed order reimport protection', () => {
  beforeEach(() => {
    resetTestDatabase();
    ensureDataDirs();
    runMigrations();
    resetOrderImportLocksForTests();
    mockedParse.mockReset();
    mockedParse.mockResolvedValue(sealParsedDoc());
  });

  it('skips a second standard import of the same completed order without writing rows', async () => {
    const pdfBuffer = Buffer.from('%PDF-1.4 seal-order-a');
    const first = await importSubfolderAsync({
      subfolderName: '系统订单 101',
      pdfBuffer,
      pdfFilename: `${TARGET_ORDER}.pdf`,
      images: [
        { filename: '1.jpg', buffer: Buffer.from('img1') },
        { filename: '2.jpg', buffer: Buffer.from('img2') },
        { filename: '3.jpg', buffer: Buffer.from('img3') },
        { filename: '4.jpg', buffer: Buffer.from('img4') },
      ],
    });
    expect(first.success).toBe(true);
    expect(first.outcomeStatus).toBe('imported_new');
    expect(first.productCount).toBe(4);

    const db = getDb();
    const before = {
      orders: (db.prepare(`SELECT COUNT(*) AS c FROM orders`).get() as { c: number }).c,
      products: (db.prepare(`SELECT COUNT(*) AS c FROM products`).get() as { c: number }).c,
      images: (db.prepare(`SELECT COUNT(*) AS c FROM product_images`).get() as { c: number }).c,
      logistics: (db.prepare(`SELECT COUNT(*) AS c FROM product_source_logistics`).get() as { c: number }).c,
      docs: (db.prepare(`SELECT COUNT(*) AS c FROM source_documents`).get() as { c: number }).c,
    };

    const second = await importSubfolderAsync({
      subfolderName: '系统订单 101',
      pdfBuffer,
      pdfFilename: `${TARGET_ORDER}.pdf`,
      images: [
        { filename: '1.jpg', buffer: Buffer.from('img1') },
        { filename: '2.jpg', buffer: Buffer.from('img2') },
        { filename: '3.jpg', buffer: Buffer.from('img3') },
        { filename: '4.jpg', buffer: Buffer.from('img4') },
      ],
    });

    expect(second.outcomeStatus).toBe('already_imported_skip');
    expect(second.reasonCode).toBe('ORDER_ALREADY_IMPORTED_SKIP');
    expect(second.orderCount).toBe(0);
    expect(second.productCount).toBe(0);
    expect(second.imageMapped ?? 0).toBe(0);
    expect(second.skippedCompletedOrders).toContain(TARGET_ORDER);
    expect(second.warnings?.some((message) => message.includes('已完成导入，已跳过'))).toBe(true);

    expect((db.prepare(`SELECT COUNT(*) AS c FROM orders`).get() as { c: number }).c).toBe(before.orders);
    expect((db.prepare(`SELECT COUNT(*) AS c FROM products`).get() as { c: number }).c).toBe(before.products);
    expect((db.prepare(`SELECT COUNT(*) AS c FROM product_images`).get() as { c: number }).c).toBe(before.images);
    expect((db.prepare(`SELECT COUNT(*) AS c FROM product_source_logistics`).get() as { c: number }).c).toBe(
      before.logistics,
    );
    expect((db.prepare(`SELECT COUNT(*) AS c FROM source_documents`).get() as { c: number }).c).toBe(before.docs);
  });

  it('skips the same order when PDF filename, folder, system order, and hash all change', async () => {
    await importSubfolderAsync({
      subfolderName: '系统订单 101',
      pdfBuffer: Buffer.from('%PDF-1.4 seal-order-original'),
      pdfFilename: `${TARGET_ORDER}.pdf`,
      images: [],
    });
    const db = getDb();
    const beforeProducts = (db.prepare(`SELECT COUNT(*) AS c FROM products`).get() as { c: number }).c;

    mockedParse.mockResolvedValue(sealParsedDoc());
    const second = await importSubfolderAsync({
      subfolderName: '系统订单 999',
      pdfBuffer: Buffer.from('%PDF-1.4 seal-order-REDOWNLOADED-DIFFERENT-BYTES'),
      pdfFilename: `copy-${TARGET_ORDER}-again.pdf`,
      images: [{ filename: '1.jpg', buffer: Buffer.from('new-img') }],
    });

    expect(second.outcomeStatus).toBe('already_imported_skip');
    expect(second.reasonCode).toBe('ORDER_ALREADY_IMPORTED_SOURCE_CHANGED');
    expect(second.orderCount).toBe(0);
    expect(second.productCount).toBe(0);
    expect((db.prepare(`SELECT COUNT(*) AS c FROM products`).get() as { c: number }).c).toBe(beforeProducts);
    expect((db.prepare(`SELECT COUNT(*) AS c FROM source_documents`).get() as { c: number }).c).toBe(1);
  });

  it('does not recreate bundled-away source products on standard import or repair', async () => {
    await importSubfolderAsync({
      subfolderName: '系统订单 101',
      pdfBuffer: Buffer.from('%PDF-1.4 seal-bundle'),
      pdfFilename: `${TARGET_ORDER}.pdf`,
      images: [],
    });
    const db = getDb();
    const productIds = (
      db.prepare(`SELECT id FROM products WHERE source_type = 'import' ORDER BY pdf_item_index`).all() as Array<{
        id: number;
      }>
    ).map((row) => row.id);
    expect(productIds).toHaveLength(4);

    for (const [index, id] of productIds.entries()) {
      db.prepare(`UPDATE products SET short_name = ?, short_name_status = 'completed' WHERE id = ?`).run(
        `海豹${index + 1}`,
        id,
      );
    }

    const bundleId = createBundle({
      components: productIds.map((productId) => ({ productId, quantityPerBundle: 1 })),
      shortName: '夜光小海豹摆件-4个',
      scope: 'global_product_transformation',
    });

    expect(classifyOrderImportCompletion(TARGET_ORDER, db).state).toBe('IMPORT_COMPLETED');
    const afterBundleProducts = (
      db.prepare(`SELECT id, active, source_type, short_name FROM products ORDER BY id`).all() as Array<{
        id: number;
        active: number;
        source_type: string;
        short_name: string;
      }>
    );
    expect(afterBundleProducts.filter((row) => row.source_type === 'bundle')).toHaveLength(1);
    expect(afterBundleProducts.find((row) => row.id === bundleId)?.short_name).toBe('夜光小海豹摆件-4个');

    const before = {
      products: (db.prepare(`SELECT COUNT(*) AS c FROM products`).get() as { c: number }).c,
      activeImport: (
        db.prepare(`SELECT COUNT(*) AS c FROM products WHERE source_type = 'import' AND active = 1`).get() as {
          c: number;
        }
      ).c,
      images: (db.prepare(`SELECT COUNT(*) AS c FROM product_images`).get() as { c: number }).c,
      qty: (
        db.prepare(`SELECT current_quantity FROM products WHERE id = ?`).get(bundleId) as { current_quantity: number }
      ).current_quantity,
    };

    const second = await importSubfolderAsync({
      subfolderName: '系统订单 101',
      pdfBuffer: Buffer.from('%PDF-1.4 seal-bundle'),
      pdfFilename: `${TARGET_ORDER}.pdf`,
      images: [],
    });
    expect(second.outcomeStatus).toBe('already_imported_skip');
    expect(second.productCount).toBe(0);

    const doc = db.prepare(`SELECT id, sha256, source_subfolder FROM source_documents LIMIT 1`).get() as {
      id: number;
      sha256: string;
      source_subfolder: string;
    };
    const plan = buildRepairPlan({
      documentId: doc.id,
      folderName: doc.source_subfolder,
      pdfFingerprint: doc.sha256,
      parsed: sealParsedDoc(),
      db,
    });
    expect(plan.missingProducts).toHaveLength(0);
    expect(plan.repairability).toBe('not_needed');
    const repaired = executeRepairPlan(plan, { allowFormalWrite: true, db });
    expect(repaired.addedProductCount).toBe(0);

    expect((db.prepare(`SELECT COUNT(*) AS c FROM products`).get() as { c: number }).c).toBe(before.products);
    expect(
      (db.prepare(`SELECT COUNT(*) AS c FROM products WHERE source_type = 'import' AND active = 1`).get() as {
        c: number;
      }).c,
    ).toBe(before.activeImport);
    expect((db.prepare(`SELECT COUNT(*) AS c FROM product_images`).get() as { c: number }).c).toBe(before.images);
    expect(
      (db.prepare(`SELECT current_quantity FROM products WHERE id = ?`).get(bundleId) as { current_quantity: number })
        .current_quantity,
    ).toBe(before.qty);
  });

  it('skips reimport and repair after an imported product is fully split', async () => {
    const pdfBuffer = Buffer.from('%PDF-1.4 seal-split');
    await importSubfolderAsync({
      subfolderName: '系统订单 101',
      pdfBuffer,
      pdfFilename: `${TARGET_ORDER}.pdf`,
      images: [
        { filename: '1.jpg', buffer: Buffer.from('img1') },
        { filename: '2.jpg', buffer: Buffer.from('img2') },
        { filename: '3.jpg', buffer: Buffer.from('img3') },
        { filename: '4.jpg', buffer: Buffer.from('img4') },
      ],
    });
    const db = getDb();
    const parent = db.prepare(
      `SELECT id, current_quantity FROM products
       WHERE order_id = (SELECT id FROM orders WHERE order_no_normalized = ?)
       ORDER BY pdf_item_index LIMIT 1`,
    ).get(TARGET_ORDER) as { id: number; current_quantity: number };
    splitProduct({
      parentProductId: parent.id,
      scope: 'global_product_transformation',
      children: [
        { shortName: '导入拆一', quantity: parent.current_quantity / 2 },
        { shortName: '导入拆二', quantity: parent.current_quantity / 2 },
      ],
    });
    expect(classifyOrderImportCompletion(TARGET_ORDER, db)).toMatchObject({
      state: 'IMPORT_COMPLETED',
      importProductCount: 4,
    });
    const before = {
      orders: (db.prepare(`SELECT COUNT(*) AS c FROM orders`).get() as { c: number }).c,
      products: (db.prepare(`SELECT COUNT(*) AS c FROM products`).get() as { c: number }).c,
      images: (db.prepare(`SELECT COUNT(*) AS c FROM product_images`).get() as { c: number }).c,
      identifiers: (db.prepare(`SELECT COUNT(*) AS c FROM order_identifiers`).get() as { c: number }).c,
      logistics: (db.prepare(`SELECT COUNT(*) AS c FROM product_source_logistics`).get() as { c: number }).c,
      documents: (db.prepare(`SELECT COUNT(*) AS c FROM source_documents`).get() as { c: number }).c,
    };

    const second = await importSubfolderAsync({
      subfolderName: '系统订单 101',
      pdfBuffer,
      pdfFilename: `${TARGET_ORDER}.pdf`,
      images: [
        { filename: '1.jpg', buffer: Buffer.from('img1') },
        { filename: '2.jpg', buffer: Buffer.from('img2') },
        { filename: '3.jpg', buffer: Buffer.from('img3') },
        { filename: '4.jpg', buffer: Buffer.from('img4') },
      ],
    });
    expect(second).toMatchObject({ outcomeStatus: 'already_imported_skip', orderCount: 0, productCount: 0 });
    expect(second.imageMapped ?? 0).toBe(0);

    const doc = db.prepare(`SELECT id, sha256, source_subfolder FROM source_documents LIMIT 1`).get() as {
      id: number;
      sha256: string;
      source_subfolder: string;
    };
    const plan = buildRepairPlan({
      documentId: doc.id,
      folderName: doc.source_subfolder,
      pdfFingerprint: doc.sha256,
      parsed: sealParsedDoc(),
      db,
    });
    expect(plan.missingProducts).toHaveLength(0);
    expect(plan.repairability).toBe('not_needed');
    expect(executeRepairPlan(plan, { allowFormalWrite: true, db }).addedProductCount).toBe(0);

    expect({
      orders: (db.prepare(`SELECT COUNT(*) AS c FROM orders`).get() as { c: number }).c,
      products: (db.prepare(`SELECT COUNT(*) AS c FROM products`).get() as { c: number }).c,
      images: (db.prepare(`SELECT COUNT(*) AS c FROM product_images`).get() as { c: number }).c,
      identifiers: (db.prepare(`SELECT COUNT(*) AS c FROM order_identifiers`).get() as { c: number }).c,
      logistics: (db.prepare(`SELECT COUNT(*) AS c FROM product_source_logistics`).get() as { c: number }).c,
      documents: (db.prepare(`SELECT COUNT(*) AS c FROM source_documents`).get() as { c: number }).c,
    }).toEqual(before);
  });

  it('imports a new order in the same batch while skipping a completed one', async () => {
    await importSubfolderAsync({
      subfolderName: '系统订单 101',
      pdfBuffer: Buffer.from('%PDF-1.4 completed-first'),
      pdfFilename: `${TARGET_ORDER}.pdf`,
      images: [],
    });

    const newOrder = '5129000000000000888';
    mockedParse.mockResolvedValue(otherParsedDoc(newOrder));
    const result = await importSubfolderAsync({
      subfolderName: '系统订单 102',
      pdfBuffer: Buffer.from('%PDF-1.4 brand-new-order'),
      pdfFilename: `${newOrder}.pdf`,
      images: [{ filename: '1.jpg', buffer: Buffer.from('new-img') }],
    });
    expect(result.success).toBe(true);
    expect(['imported_new', 'imported_with_warnings']).toContain(result.outcomeStatus);
    expect(result.productCount).toBe(1);

    mockedParse.mockResolvedValue(sealParsedDoc(TARGET_ORDER));
    const skipped = await importSubfolderAsync({
      subfolderName: '系统订单 101-again',
      pdfBuffer: Buffer.from('%PDF-1.4 completed-again-different-bytes'),
      pdfFilename: `again-${TARGET_ORDER}.pdf`,
      images: [],
    });
    expect(skipped.outcomeStatus).toBe('already_imported_skip');
    expect(skipped.productCount).toBe(0);

    const db = getDb();
    expect((db.prepare(`SELECT COUNT(*) AS c FROM orders`).get() as { c: number }).c).toBe(2);
    expect(
      (db.prepare(`SELECT COUNT(*) AS c FROM products WHERE source_type = 'import'`).get() as { c: number }).c,
    ).toBe(5);
  });

  it('allows only one concurrent writer for the same order id', async () => {
    const pdfBuffer = Buffer.from('%PDF-1.4 concurrent-a');
    const [a, b] = await Promise.all([
      importSubfolderAsync({
        subfolderName: '系统订单 concurrent-a',
        pdfBuffer,
        pdfFilename: `${TARGET_ORDER}.pdf`,
        images: [],
      }),
      importSubfolderAsync({
        subfolderName: '系统订单 concurrent-b',
        pdfBuffer: Buffer.from('%PDF-1.4 concurrent-b-different'),
        pdfFilename: `b-${TARGET_ORDER}.pdf`,
        images: [],
      }),
    ]);

    const outcomes = [a, b];
    const wroteProducts = outcomes.filter((row) => (row.productCount ?? 0) > 0);
    const zeroWrites = outcomes.filter((row) => (row.productCount ?? 0) === 0);
    expect(outcomes).toHaveLength(2);
    expect(wroteProducts).toHaveLength(1);
    expect(zeroWrites).toHaveLength(1);
    expect(
      zeroWrites[0].outcomeStatus === 'already_imported_skip' ||
        zeroWrites[0].reasonCode === 'ORDER_ALREADY_IMPORTED' ||
        zeroWrites[0].reasonCode === 'ORDER_ALREADY_IMPORTED_SKIP' ||
        zeroWrites[0].reasonCode === 'ORDER_ALREADY_IMPORTED_SOURCE_CHANGED',
    ).toBe(true);

    const db = getDb();
    expect((db.prepare(`SELECT COUNT(*) AS c FROM orders WHERE order_no_normalized = ?`).get(TARGET_ORDER) as { c: number }).c).toBe(1);
    expect((db.prepare(`SELECT COUNT(*) AS c FROM products WHERE source_type = 'import'`).get() as { c: number }).c).toBe(4);
  });

  it('keeps PDF files under the data pdf dir for the successful first import only', async () => {
    for (const file of fs.readdirSync(PDF_DIR)) {
      fs.unlinkSync(path.join(PDF_DIR, file));
    }
    await importSubfolderAsync({
      subfolderName: '系统订单 101',
      pdfBuffer: Buffer.from('%PDF-1.4 once'),
      pdfFilename: `${TARGET_ORDER}.pdf`,
      images: [],
    });
    const afterFirst = fs.readdirSync(PDF_DIR).length;
    await importSubfolderAsync({
      subfolderName: '系统订单 101',
      pdfBuffer: Buffer.from('%PDF-1.4 once'),
      pdfFilename: `${TARGET_ORDER}.pdf`,
      images: [],
    });
    expect(fs.readdirSync(PDF_DIR).length).toBe(afterFirst);
  });
});
