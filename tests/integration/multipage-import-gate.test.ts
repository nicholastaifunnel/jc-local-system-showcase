import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb, runMigrations } from '@/lib/db';
import { ensureDataDirs } from '@/lib/paths';
import { resetTestDatabase } from '../helpers/db-reset';
import { resetOrderImportLocksForTests } from '@/lib/order-import-lock';

vi.mock('@/lib/pdf-parser', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/pdf-parser')>();
  return { ...actual, parsePdfBuffer: vi.fn() };
});

import { isDocumentCompleteForFormalWrite, parsePdfBuffer, parsePdfDocument } from '@/lib/pdf-parser';
import { importSubfolderAsync } from '@/lib/import-service';
import { executeRepairPlan, recheckSourceDocument } from '@/lib/import-repair';
import { planSourceImageMapping } from '@/lib/source-image-reconciliation';
import { createImportRun } from '@/lib/import-audit';

const ORDER_NO = '5120000000000000999';
const PRODUCT_COUNT = 36;
const QUANTITY_PER_PRODUCT = 4;
const HEADER = '序号 货号 货品名称 规格 数量 单价 优惠（元） 金额（元）';

// Entirely synthetic text: each later page begins above the old row-index ceiling.
function multipageText(omittedSequence?: number): string {
  const lines = [
    `交易订单号：${ORDER_NO} 下单时间：2026-09-15 09:00:00`,
    '订单信息',
    '收货和物流信息',
    '物流公司：测试快递',
    '运单编号：773400000009999',
    HEADER,
  ];
  for (let sequence = 1; sequence <= PRODUCT_COUNT; sequence += 1) {
    if (sequence === 23 || sequence === 30) {
      lines.push(`-- ${sequence === 23 ? 1 : 2} of 3 --`, HEADER);
    }
    if (sequence !== omittedSequence) {
      lines.push(
        `${sequence} SYN-${sequence}`,
        `合成测试商品第${sequence}项`,
        `颜色：测试颜色${sequence} ${QUANTITY_PER_PRODUCT} 2.00 元/个 0.00 8.00`,
      );
    }
  }
  lines.push('货品合计：288.00 元 运费：0.00 元', '实付款：288.00 元', '货品总量：144');
  return lines.join('\n');
}

function numericImages(count = PRODUCT_COUNT) {
  return Array.from({ length: count }, (_, index) => ({
    filename: `${index + 1}.jpg`,
    buffer: Buffer.from(`synthetic-image-for-product-${index + 1}`),
  }));
}

function parseSynthetic(text: string) {
  const parsed = { ...parsePdfDocument(text), text };
  vi.mocked(parsePdfBuffer).mockResolvedValue(parsed);
  return parsed;
}

function businessSnapshot() {
  const db = getDb();
  return {
    orders: db.prepare('SELECT * FROM orders ORDER BY id').all(),
    products: db.prepare('SELECT * FROM products ORDER BY id').all(),
    images: db.prepare('SELECT * FROM product_images ORDER BY id').all(),
    identifiers: db.prepare('SELECT * FROM order_identifiers ORDER BY id').all(),
    logistics: db.prepare('SELECT * FROM product_source_logistics ORDER BY id').all(),
    documents: db.prepare('SELECT * FROM source_documents ORDER BY id').all(),
  };
}

describe('multipage parser, import completeness Gate, and deterministic image bindings', () => {
  beforeEach(() => {
    resetTestDatabase();
    ensureDataDirs();
    runMigrations();
    resetOrderImportLocksForTests();
    vi.mocked(parsePdfBuffer).mockReset();
  });

  it('imports every previewed row and matching image, then rechecks read-only and skips reimport', async () => {
    const parsed = parseSynthetic(multipageText());
    const items = parsed.orders[0].items;
    const sequences = Array.from({ length: PRODUCT_COUNT }, (_, index) => index + 1);
    expect(parsed.orders[0].coverage).toMatchObject({
      status: 'complete',
      parsedProductCount: PRODUCT_COUNT,
      parsedQuantitySum: PRODUCT_COUNT * QUANTITY_PER_PRODUCT,
      declaredQuantityTotal: PRODUCT_COUNT * QUANTITY_PER_PRODUCT,
      sequences,
      duplicateSequences: [],
      unparsedCandidateRows: [],
    });
    expect(isDocumentCompleteForFormalWrite(parsed)).toBe(true);
    const images = numericImages();
    const preview = planSourceImageMapping(images, items.map((item) => item.pdfItemIndex));
    expect(preview.mapped.size).toBe(PRODUCT_COUNT);
    expect(preview.missingCount).toBe(0);
    expect(preview.warnings).toEqual([]);
    expect(businessSnapshot().products).toEqual([]);

    const input = {
      subfolderName: '系统订单 9001',
      pdfFilename: 'synthetic-multipage.pdf',
      pdfBuffer: Buffer.from('%PDF-1.4 synthetic-multipage'),
      images,
    };
    const imported = await importSubfolderAsync(input);
    expect(imported).toMatchObject({
      success: true,
      outcomeStatus: 'imported_new',
      orderCount: 1,
      productCount: PRODUCT_COUNT,
      imageMapped: PRODUCT_COUNT,
      imageNumericMapped: PRODUCT_COUNT,
      imageMissing: 0,
    });
    const stored = getDb().prepare(
      `SELECT p.pdf_item_index, p.original_name, p.original_quantity, pi.original_filename
       FROM products p JOIN product_images pi ON pi.product_id = p.id
       ORDER BY p.pdf_item_index`,
    ).all();
    expect(stored).toEqual(items.map((item) => ({
      pdf_item_index: item.pdfItemIndex,
      original_name: item.originalName,
      original_quantity: item.originalQuantity,
      original_filename: preview.mapped.get(item.pdfItemIndex)!.safeFilename,
    })));

    const beforeRecheck = businessSnapshot();
    const recheck = await recheckSourceDocument(imported.documentId!);
    expect(recheck).toMatchObject({
      parsedOrderCount: 1,
      parsedProductCount: PRODUCT_COUNT,
      dbProductCount: PRODUCT_COUNT,
      existingProductImageCount: PRODUCT_COUNT,
      repairability: 'not_needed',
    });
    expect(businessSnapshot()).toEqual(beforeRecheck);
    expect(await importSubfolderAsync(input)).toMatchObject({
      outcomeStatus: 'already_imported_skip',
      orderCount: 0,
      productCount: 0,
      imageMapped: 0,
    });
    expect(businessSnapshot()).toEqual(beforeRecheck);
  });

  it('rejects a missing product row with the original declared quantity and writes no business rows', async () => {
    const parsed = parseSynthetic(multipageText(25));
    expect(parsed.orders[0].coverage).toMatchObject({
      status: 'incomplete',
      parsedProductCount: PRODUCT_COUNT - 1,
      parsedQuantitySum: (PRODUCT_COUNT - 1) * QUANTITY_PER_PRODUCT,
      declaredQuantityTotal: PRODUCT_COUNT * QUANTITY_PER_PRODUCT,
    });
    expect(isDocumentCompleteForFormalWrite(parsed)).toBe(false);
    const result = await importSubfolderAsync({
      subfolderName: '系统订单 9002',
      pdfFilename: 'synthetic-missing-row.pdf',
      pdfBuffer: Buffer.from('%PDF-1.4 synthetic-missing-row'),
      images: numericImages(),
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('完整性 Gate');
    const after = businessSnapshot();
    expect(after.orders).toEqual([]);
    expect(after.products).toEqual([]);
    expect(after.images).toEqual([]);
    expect(after.identifiers).toEqual([]);
    expect(after.logistics).toEqual([]);
    const document = getDb().prepare('SELECT id FROM source_documents').get() as { id: number };
    const recheck = await recheckSourceDocument(document.id);
    expect(recheck.repairability).toBe('parser_fix_required');
    expect(executeRepairPlan(recheck.plan, { allowFormalWrite: true }).addedProductCount).toBe(0);
    expect(businessSnapshot()).toEqual(after);
  });

  it('keeps a missing numeric image visible without shifting later bindings', async () => {
    const parsed = parseSynthetic(multipageText());
    const images = numericImages().filter((image) => image.filename !== '23.jpg');
    const preview = planSourceImageMapping(images, parsed.orders[0].items.map((item) => item.pdfItemIndex));
    expect(preview.missingCount).toBe(1);
    expect(preview.mapped.has(23)).toBe(false);
    expect(preview.mapped.get(24)?.safeFilename).toBe('24.jpg');
    const result = await importSubfolderAsync({
      subfolderName: '系统订单 9003',
      pdfFilename: 'synthetic-missing-image.pdf',
      pdfBuffer: Buffer.from('%PDF-1.4 synthetic-missing-image'),
      images,
    });
    expect(result).toMatchObject({
      outcomeStatus: 'imported_with_warnings',
      imageMapped: PRODUCT_COUNT - 1,
      imageMissing: 1,
    });
    const missing = getDb().prepare(
      `SELECT p.pdf_item_index FROM products p LEFT JOIN product_images pi ON pi.product_id = p.id
       WHERE pi.id IS NULL`,
    ).all();
    expect(missing).toEqual([{ pdf_item_index: 23 }]);
  });

  it('keeps a previously failed PDF on the controlled repair path with matching preview and execution', async () => {
    parseSynthetic(multipageText(25));
    const input = {
      subfolderName: '系统订单 9005',
      pdfFilename: 'synthetic-previously-failed.pdf',
      pdfBuffer: Buffer.from('%PDF-1.4 synthetic-previously-failed'),
      images: numericImages(),
    };
    expect((await importSubfolderAsync(input)).success).toBe(false);
    const document = getDb().prepare('SELECT id FROM source_documents').get() as { id: number };
    const sourceBefore = getDb().prepare(
      'SELECT stored_path, sha256, imported_at FROM source_documents WHERE id = ?',
    ).get(document.id);
    expect(businessSnapshot().products).toEqual([]);

    const parsed = parseSynthetic(multipageText());
    const before = businessSnapshot();
    const recheck = await recheckSourceDocument(document.id);
    expect(recheck).toMatchObject({
      repairability: 'pdf_and_image_repairable',
      parsedOrderCount: 1,
      parsedProductCount: PRODUCT_COUNT,
      dbProductCount: 0,
      sourceImageCount: PRODUCT_COUNT,
      safeMissingImageCount: PRODUCT_COUNT,
    });
    expect(recheck.plan.blockedReasons).toEqual([]);
    expect(recheck.plan.conflicts).toEqual([]);
    expect(recheck.plan.imageRepairs.map((binding) => [binding.productSequence, binding.sourceFilename])).toEqual(
      parsed.orders[0].items.map((item) => [item.pdfItemIndex, `${item.pdfItemIndex}.jpg`]),
    );
    expect(businessSnapshot()).toEqual(before);
    expect(executeRepairPlan(recheck.plan).status).toBe('formal_write_blocked');
    expect(businessSnapshot()).toEqual(before);
    const duplicate = await importSubfolderAsync(input);
    expect(duplicate.productCount ?? 0).toBe(0);
    expect(businessSnapshot()).toEqual(before);

    // Explicit write is confined to the Vitest TEMP database and synthetic assets.
    const repaired = executeRepairPlan(recheck.plan, { allowFormalWrite: true });
    expect(repaired).toMatchObject({
      status: 'repaired_verified',
      addedProductCount: PRODUCT_COUNT,
      addedImageCount: PRODUCT_COUNT,
    });
    const stored = getDb().prepare(
      `SELECT p.pdf_item_index, p.original_quantity, pi.original_filename
       FROM products p JOIN product_images pi ON pi.product_id = p.id ORDER BY p.pdf_item_index`,
    ).all();
    expect(stored).toEqual(parsed.orders[0].items.map((item) => ({
      pdf_item_index: item.pdfItemIndex,
      original_quantity: item.originalQuantity,
      original_filename: `${item.pdfItemIndex}.jpg`,
    })));
    const after = businessSnapshot();
    expect(getDb().prepare(
      'SELECT parse_status, parse_error, order_count FROM source_documents WHERE id = ?',
    ).get(document.id)).toEqual({ parse_status: 'success', parse_error: null, order_count: 1 });
    expect(getDb().prepare(
      'SELECT stored_path, sha256, imported_at FROM source_documents WHERE id = ?',
    ).get(document.id)).toEqual(sourceBefore);
    expect((await recheckSourceDocument(document.id)).repairability).toBe('not_needed');
    expect(await importSubfolderAsync(input)).toMatchObject({ outcomeStatus: 'already_imported_skip', productCount: 0 });
    expect(businessSnapshot()).toEqual(after);
  });

  it('rolls back repaired rows and preserves failed metadata when completion cannot be recorded', async () => {
    parseSynthetic(multipageText(25));
    expect((await importSubfolderAsync({
      subfolderName: '系统订单 9006',
      pdfFilename: 'synthetic-repair-rollback.pdf',
      pdfBuffer: Buffer.from('%PDF-1.4 synthetic-repair-rollback'),
      images: numericImages(),
    })).success).toBe(false);
    const db = getDb();
    const document = db.prepare('SELECT id FROM source_documents').get() as { id: number };
    parseSynthetic(multipageText());
    const recheck = await recheckSourceDocument(document.id);
    const before = businessSnapshot();
    db.exec(`CREATE TRIGGER fail_repair_completion BEFORE UPDATE OF parse_status ON source_documents
      BEGIN SELECT RAISE(ABORT, 'synthetic completion write failure'); END`);
    const result = executeRepairPlan(recheck.plan, { allowFormalWrite: true });
    expect(result).toMatchObject({ status: 'failed', addedOrderCount: 0, addedProductCount: 0, addedImageCount: 0 });
    expect(result.errorMessage).toContain('synthetic completion write failure');
    expect(businessSnapshot()).toEqual(before);
  });

  it('reports an extra numeric image in preview, execution, and import history without guessing a product', async () => {
    const parsed = parseSynthetic(multipageText());
    const images = numericImages(PRODUCT_COUNT + 1);
    const preview = planSourceImageMapping(images, parsed.orders[0].items.map((item) => item.pdfItemIndex));
    expect(preview.mapped.size).toBe(PRODUCT_COUNT);
    expect(preview.mapped.has(PRODUCT_COUNT + 1)).toBe(false);
    expect(preview.warnings.some((warning) => warning.includes('37.jpg'))).toBe(true);
    const runId = createImportRun(1, images.length + 1);
    const result = await importSubfolderAsync({
      subfolderName: '系统订单 9004',
      pdfFilename: 'synthetic-extra-image.pdf',
      pdfBuffer: Buffer.from('%PDF-1.4 synthetic-extra-image'),
      images,
      importRunId: runId,
    });
    expect(result).toMatchObject({
      outcomeStatus: 'imported_with_warnings',
      imageMapped: PRODUCT_COUNT,
      imageMissing: 0,
    });
    expect(result.warnings?.some((warning) => warning.includes('37.jpg'))).toBe(true);
    expect(result.warningMessages?.some((warning) => warning.includes('37.jpg'))).toBe(true);
    const audit = getDb().prepare(
      'SELECT outcome_status, warning_json FROM import_run_items WHERE run_id = ?',
    ).get(runId) as { outcome_status: string; warning_json: string };
    expect(audit.outcome_status).toBe('imported_with_warnings');
    expect(audit.warning_json).toContain('37.jpg');
    expect(getDb().prepare('SELECT original_filename FROM product_images WHERE original_filename = ?').all('37.jpg')).toEqual([]);
  });

  it('does not invent surplus-image warnings before sequences are known and preserves duplicate-extension priority', () => {
    expect(planSourceImageMapping(numericImages(), []).warnings).toEqual([]);
    const mapping = planSourceImageMapping([
      { filename: '1.png', buffer: Buffer.from('synthetic-png') },
      { filename: '1.jpg', buffer: Buffer.from('synthetic-jpg') },
    ], [1]);
    expect(mapping.mapped.get(1)?.safeFilename).toBe('1.jpg');
    expect(mapping.warnings).toEqual(['图片 1 有多个扩展名，使用 jpg']);
  });
});
