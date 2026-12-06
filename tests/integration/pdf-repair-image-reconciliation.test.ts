import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb, runMigrations } from '@/lib/db';
import { ensureDataDirs, IMAGE_DIR, PDF_DIR, resolveDataPath } from '@/lib/paths';
import type { ParsedDocument } from '@/lib/pdf-parser';
import {
  createRepairBatch,
  recheckSourceDocument,
  repairDocumentWithRetry,
} from '@/lib/import-repair';
import {
  locateSourceImageAssets,
  reconcileSourceDocumentImages,
  stageSourceImageAssets,
} from '@/lib/source-image-reconciliation';
import { resetTestDatabase } from '../helpers/db-reset';
import { importSubfolderAsync } from '@/lib/import-service';

vi.mock('@/lib/pdf-parser', async () => {
  const actual = await vi.importActual<typeof import('@/lib/pdf-parser')>('@/lib/pdf-parser');
  return { ...actual, parsePdfBuffer: vi.fn() };
});

import { parsePdfBuffer } from '@/lib/pdf-parser';

const mockedParse = vi.mocked(parsePdfBuffer);
const ORDER_NO = '5129000000000000777';

function parsed(count: number): ParsedDocument & { text: string } {
  return {
    parserVersion: 'deterministic-parser-v6',
    parseStatus: 'success',
    parseError: null,
    orderCount: 1,
    totalRmb: count * 10,
    orderDateMin: '2026-06-01',
    orderDateMax: '2026-06-01',
    shipmentDateMin: null,
    shipmentDateMax: null,
    text: 'fixture',
    orders: [
      {
        orderNo: ORDER_NO,
        orderedAt: '2026-06-01',
        shippedAt: null,
        originalTotalRmb: count * 10,
        domesticFreightRmb: 0,
        discountRmb: 0,
        waybillNumbers: [],
        logisticsNumbers: [],
        identifiers: [{ type: 'order_no', original: ORDER_NO, normalized: ORDER_NO }],
        warnings: [],
        items: Array.from({ length: count }, (_, index) => ({
          pdfItemIndex: index + 1,
          originalName: `商品${index + 1}`,
          originalColor: '',
          originalSpec: `SKU-${index + 1}`,
          originalQuantity: 1,
          originalUnitPriceRmb: 10,
          originalLineTotalRmb: 10,
        })),
      },
    ],
  };
}

function seedDocument(count: number, imageNames: string[], suffix: string) {
  const db = getDb();
  const pdfHash = `${suffix.padEnd(64, 'a')}`.slice(0, 64);
  const pdfName = `${suffix}.pdf`;
  const pdfPath = path.join(PDF_DIR, pdfName);
  fs.writeFileSync(pdfPath, Buffer.from('%PDF-1.4 image repair fixture'));
  const documentId = Number(
    db.prepare(
      `INSERT INTO source_documents
       (original_filename, stored_path, sha256, source_subfolder, parse_status, order_count, parser_version)
       VALUES (?, ?, ?, ?, 'success', 1, 'deterministic-parser-v5')`,
    ).run(pdfName, `files/pdfs/${pdfName}`, pdfHash, `folder-${suffix}`).lastInsertRowid,
  );
  const orderId = Number(
    db.prepare(
      `INSERT INTO orders
       (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
       VALUES (?, ?, ?, ?, 1.6)`,
    ).run(documentId, ORDER_NO, ORDER_NO, count * 10).lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
     VALUES (?, 'order_no', ?, ?)`,
  ).run(orderId, ORDER_NO, ORDER_NO);
  for (let index = 1; index <= count; index += 1) {
    db.prepare(
      `INSERT INTO products
       (order_id, document_id, pdf_item_index, original_name, original_spec, original_quantity,
        original_unit_price_rmb, original_line_total_rmb, current_quantity, short_name_status, source_type)
       VALUES (?, ?, ?, ?, ?, 1, 10, 10, 1, 'pending', 'import')`,
    ).run(orderId, documentId, index, `商品${index}`, `SKU-${index}`);
  }
  if (imageNames.length > 0) {
    const stage = stageSourceImageAssets({
      documentId,
      pdfSha256: pdfHash,
      sourceSubfolder: `folder-${suffix}`,
      sourceAssets: imageNames.map((filename) => ({ filename, buffer: Buffer.from(`asset:${suffix}:${filename}`) })),
      productSequences: Array.from({ length: Math.max(count, imageNames.length) }, (_, index) => index + 1),
    });
    stage.commit();
  }
  return { db, documentId, orderId, pdfHash };
}

describe('PDF repair image reconciliation', () => {
  beforeEach(() => {
    resetTestDatabase();
    ensureDataDirs();
    runMigrations();
    mockedParse.mockReset();
    for (const file of fs.readdirSync(IMAGE_DIR)) fs.unlinkSync(path.join(IMAGE_DIR, file));
  });

  it('keeps normal four-product folder import on the same mapper and persists source assets', async () => {
    mockedParse.mockResolvedValue(parsed(4));
    const result = await importSubfolderAsync({
      subfolderName: 'normal-import-four',
      pdfBuffer: Buffer.from('%PDF-1.4 normal four'),
      pdfFilename: 'order.pdf',
      images: ['1.jpg', '2.jpg', '3.jpg', '4.jpg'].map((filename) => ({
        filename,
        buffer: Buffer.from(`normal:${filename}`),
      })),
    });
    expect(result.success).toBe(true);
    expect(result.productCount).toBe(4);
    expect(result.imageMapped).toBe(4);
    const db = getDb();
    expect((db.prepare(`SELECT COUNT(*) c FROM products`).get() as { c: number }).c).toBe(4);
    expect((db.prepare(`SELECT COUNT(*) c FROM product_images`).get() as { c: number }).c).toBe(4);
    const doc = db.prepare(`SELECT id, sha256 FROM source_documents LIMIT 1`).get() as { id: number; sha256: string };
    const located = locateSourceImageAssets({
      documentId: doc.id,
      folderName: 'normal-import-four',
      pdfSha256: doc.sha256,
    });
    expect(located.source).toBe('manifest');
    expect(located.assets).toHaveLength(4);
  });

  it('repairs four images when all four products already exist, then is idempotent', async () => {
    const fixture = seedDocument(4, ['1.jpg', '2.jpg', '3.jpg', '4.jpg'], 'copy-161');
    mockedParse.mockResolvedValue(parsed(4));

    const preview = await recheckSourceDocument(fixture.documentId, fixture.db);
    expect(preview.repairability).toBe('image_repairable');
    expect(preview.plan.missingProductCount).toBe(0);
    expect(preview.safeMissingImageCount).toBe(4);

    const first = await repairDocumentWithRetry(fixture.documentId, {
      allowFormalWrite: true,
      repairBatchId: createRepairBatch(null, 1, fixture.db),
      db: fixture.db,
    });
    expect(first.status).toBe('repaired_verified');
    expect(first.addedImageCount).toBe(4);
    expect((fixture.db.prepare(`SELECT COUNT(*) c FROM product_images`).get() as { c: number }).c).toBe(4);

    const secondPreview = await recheckSourceDocument(fixture.documentId, fixture.db);
    expect(secondPreview.repairability).toBe('not_needed');
    expect(secondPreview.safeMissingImageCount).toBe(0);
  });

  it('repairs one existing product from its one safe nonnumeric source image', async () => {
    const fixture = seedDocument(1, ['O1CN-one.webp'], 'copy-145');
    mockedParse.mockResolvedValue(parsed(1));
    const preview = await recheckSourceDocument(fixture.documentId, fixture.db);
    expect(preview.repairability).toBe('image_repairable');
    expect(preview.plan.imageRepairs[0].mappingReason).toBe('manifest_exact');
    const result = await repairDocumentWithRetry(fixture.documentId, {
      allowFormalWrite: true,
      repairBatchId: createRepairBatch(null, 1, fixture.db),
      db: fixture.db,
    });
    expect(result.addedImageCount).toBe(1);
  });

  it('creates missing products first and then binds their four exact images', async () => {
    const fixture = seedDocument(0, ['1.jpg', '2.jpg', '3.jpg', '4.jpg'], 'missing-four');
    mockedParse.mockResolvedValue(parsed(4));
    const preview = await recheckSourceDocument(fixture.documentId, fixture.db);
    expect(preview.repairability).toBe('pdf_and_image_repairable');
    expect(preview.plan.missingProductCount).toBe(4);
    expect(preview.plan.safeMissingImageCount).toBe(4);
    const result = await repairDocumentWithRetry(fixture.documentId, {
      allowFormalWrite: true,
      repairBatchId: createRepairBatch(null, 1, fixture.db),
      db: fixture.db,
    });
    expect(result.plan.missingProducts).toHaveLength(4);
    expect(result.addedProductCount).toBe(4);
    expect(result.addedImageCount).toBe(4);
    expect((fixture.db.prepare(`SELECT COUNT(*) c FROM products WHERE document_id = ?`).get(fixture.documentId) as { c: number }).c).toBe(4);
    expect((fixture.db.prepare(`SELECT COUNT(*) c FROM product_images`).get() as { c: number }).c).toBe(4);

    const secondPreview = await recheckSourceDocument(fixture.documentId, fixture.db);
    expect(secondPreview.repairability).toBe('not_needed');
    const second = await repairDocumentWithRetry(fixture.documentId, {
      allowFormalWrite: true,
      repairBatchId: createRepairBatch(null, 1, fixture.db),
      db: fixture.db,
    });
    expect(second.status).toBe('no_progress');
    expect(second.addedProductCount).toBe(0);
    expect(second.addedImageCount).toBe(0);
  });

  it('binds 1,3,4 without shifting and blocks ambiguous nonnumeric sets', () => {
    const gap = seedDocument(4, ['1.jpg', '3.jpg', '4.jpg'], 'gap');
    const gapAssets = locateSourceImageAssets({
      documentId: gap.documentId,
      folderName: 'folder-gap',
      pdfSha256: gap.pdfHash,
    });
    const gapResult = reconcileSourceDocumentImages({
      sourceDocumentId: gap.documentId,
      sourceAssets: gapAssets.assets,
      source: gapAssets.source,
      mode: 'repair',
      dryRun: false,
      db: gap.db,
    });
    expect(gapResult.bindings.map((binding) => binding.productSequence)).toEqual([1, 3, 4]);

    resetTestDatabase();
    ensureDataDirs();
    runMigrations();
    const ambiguous = seedDocument(4, ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'], 'ambiguous');
    const ambiguousAssets = locateSourceImageAssets({
      documentId: ambiguous.documentId,
      folderName: 'folder-ambiguous',
      pdfSha256: ambiguous.pdfHash,
    });
    const blocked = reconcileSourceDocumentImages({
      sourceDocumentId: ambiguous.documentId,
      sourceAssets: ambiguousAssets.assets,
      source: ambiguousAssets.source,
      mode: 'repair',
      dryRun: true,
      db: ambiguous.db,
    });
    expect(blocked.safeBindingCount).toBe(0);
    expect(blocked.status).toBe('image_review_required');
  });

  it('does not leave a storage object when the product_images insert fails', () => {
    const fixture = seedDocument(1, ['1.jpg'], 'rollback');
    const located = locateSourceImageAssets({
      documentId: fixture.documentId,
      folderName: 'folder-rollback',
      pdfSha256: fixture.pdfHash,
    });
    fixture.db.exec(`CREATE TRIGGER fail_image_insert BEFORE INSERT ON product_images BEGIN SELECT RAISE(ABORT, 'forced'); END;`);
    expect(() =>
      reconcileSourceDocumentImages({
        sourceDocumentId: fixture.documentId,
        sourceAssets: located.assets,
        source: located.source,
        mode: 'repair',
        dryRun: false,
        db: fixture.db,
      }),
    ).toThrow('forced');
    const target = path.join(IMAGE_DIR, `${located.assets[0].sha256}.jpg`);
    expect(fs.existsSync(target)).toBe(false);
    expect((fixture.db.prepare(`SELECT COUNT(*) c FROM product_images`).get() as { c: number }).c).toBe(0);
  });

  it('reuses a valid storage object with the same content hash across products', () => {
    const first = seedDocument(1, ['1.jpg'], 'dedupe-first');
    const firstAssets = locateSourceImageAssets({
      documentId: first.documentId,
      folderName: 'folder-dedupe-first',
      pdfSha256: first.pdfHash,
    });
    const firstResult = reconcileSourceDocumentImages({
      sourceDocumentId: first.documentId,
      sourceAssets: firstAssets.assets,
      source: firstAssets.source,
      mode: 'repair',
      dryRun: false,
      db: first.db,
    });
    expect(firstResult.createdStorageObjectCount).toBe(1);

    const second = seedDocument(1, [], 'dedupe-second');
    const secondResult = reconcileSourceDocumentImages({
      sourceDocumentId: second.documentId,
      sourceAssets: firstAssets.assets,
      source: 'manifest',
      mode: 'repair',
      dryRun: false,
      db: second.db,
    });
    expect(secondResult.reusedStorageObjectCount).toBe(1);
    const paths = second.db.prepare(`SELECT DISTINCT stored_path FROM product_images`).all() as Array<{ stored_path: string }>;
    expect(paths).toHaveLength(1);
  });

  it('reports a broken active relation and never silently rebinds it', async () => {
    const fixture = seedDocument(1, ['1.jpg'], 'broken');
    const product = fixture.db.prepare(`SELECT id FROM products WHERE document_id = ?`).get(fixture.documentId) as { id: number };
    fixture.db.prepare(
      `INSERT INTO product_images (product_id, stored_path, original_filename, sha256, status)
       VALUES (?, 'files/images/missing.jpg', 'missing.jpg', 'broken', 'active')`,
    ).run(product.id);
    mockedParse.mockResolvedValue(parsed(1));
    const preview = await recheckSourceDocument(fixture.documentId, fixture.db);
    expect(preview.repairability).toBe('broken_image_relation');
    expect(preview.plan.safeMissingImageCount).toBe(0);
    expect(preview.plan.brokenImageRelationCount).toBe(1);
    expect(fs.existsSync(resolveDataPath('files/images/missing.jpg'))).toBe(false);
  });
});
