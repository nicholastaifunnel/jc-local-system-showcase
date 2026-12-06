import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetTestDatabase } from '../helpers/db-reset';
import { getDb, runMigrations } from '@/lib/db';
import { ensureDataDirs, PDF_DIR } from '@/lib/paths';
import {
  buildRepairPlan,
  createRepairBatch,
  executeRepairPlan,
  recheckSourceDocument,
  repairDocumentWithRetry,
} from '@/lib/import-repair';
import type { ParsedDocument } from '@/lib/pdf-parser';

vi.mock('@/lib/pdf-parser', async () => {
  const actual = await vi.importActual<typeof import('@/lib/pdf-parser')>('@/lib/pdf-parser');
  return {
    ...actual,
    parsePdfBuffer: vi.fn(),
  };
});

import { parsePdfBuffer } from '@/lib/pdf-parser';

const mockedParse = vi.mocked(parsePdfBuffer);

function writeStubPdf(name: string) {
  ensureDataDirs();
  const full = path.join(PDF_DIR, name);
  fs.writeFileSync(full, Buffer.from('%PDF-1.4 stub'));
  return `files/pdfs/${name}`;
}

function parsedWithProducts(
  count: number,
  parserVersion = 'deterministic-parser-v6',
): ParsedDocument {
  return {
    parserVersion,
    parseStatus: 'success',
    parseError: null,
    orderCount: 1,
    totalRmb: 10 * count,
    orderDateMin: '2026-06-01',
    orderDateMax: '2026-06-01',
    shipmentDateMin: null,
    shipmentDateMax: null,
    orders: [
      {
        orderNo: '5129000000000000999',
        orderedAt: '2026-06-01',
        shippedAt: null,
        originalTotalRmb: 10 * count,
        domesticFreightRmb: 0,
        discountRmb: 0,
        waybillNumbers: ['JT3000000000999'],
        logisticsNumbers: ['LP00819000000999'],
        identifiers: [
          { type: 'order_no', original: '5129000000000000999', normalized: '5129000000000000999' },
          { type: 'tracking_no', original: 'JT3000000000999', normalized: 'JT3000000000999' },
          { type: 'logistics_order_no', original: 'LP00819000000999', normalized: 'LP00819000000999' },
        ],
        warnings: [],
        items: Array.from({ length: count }, (_, idx) => ({
          pdfItemIndex: idx + 1,
          originalName: `测试商品${idx + 1}`,
          originalColor: `颜色${idx + 1}`,
          originalSpec: `规格${idx + 1}`,
          originalQuantity: 10,
          originalUnitPriceRmb: 1,
          originalLineTotalRmb: 10,
        })),
      },
    ],
  };
}

describe('import repair engine', () => {
  beforeEach(() => {
    resetTestDatabase();
    ensureDataDirs();
    runMigrations();
    mockedParse.mockReset();
  });

  it('builds a repair plan for missing products and identifiers', () => {
    const db = getDb();
    const stored = writeStubPdf('repair-1.pdf');
    db.prepare(
      `INSERT INTO source_documents (original_filename, stored_path, sha256, source_subfolder, parse_status, order_count)
       VALUES ('t.pdf', ?, 'hash-repair-1', '订单 - Copy (23)', 'success', 1)`,
    ).run(stored);
    const doc = db.prepare(`SELECT id FROM source_documents WHERE sha256 = 'hash-repair-1'`).get() as { id: number };
    db.prepare(
      `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
       VALUES (?, '5129000000000000999', '5129000000000000999', 20, 1.6)`,
    ).run(doc.id);

    const plan = buildRepairPlan({
      documentId: doc.id,
      folderName: '订单 - Copy (23)',
      pdfFingerprint: 'hash-repair-1',
      parsed: parsedWithProducts(2),
      db,
    });

    expect(plan.repairability).toBe('pdf_reparse_repairable');
    expect(plan.parserVersion).toBe('deterministic-parser-v6');
    expect(plan.missingProducts).toHaveLength(2);
    expect(plan.missingIdentifiers.length).toBeGreaterThan(0);
    expect(plan.blockedReasons).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it('repairs missing products transactionally and is idempotent', () => {
    const db = getDb();
    const stored = writeStubPdf('repair-2.pdf');
    db.prepare(
      `INSERT INTO source_documents (original_filename, stored_path, sha256, source_subfolder, parse_status, order_count)
       VALUES ('t.pdf', ?, 'hash-repair-2', '订单 - Copy (33)', 'success', 1)`,
    ).run(stored);
    const doc = db.prepare(`SELECT id FROM source_documents WHERE sha256 = 'hash-repair-2'`).get() as { id: number };
    db.prepare(
      `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
       VALUES (?, '5129000000000000999', '5129000000000000999', 20, 1.6)`,
    ).run(doc.id);

    const parsed = parsedWithProducts(2);
    const plan = buildRepairPlan({
      documentId: doc.id,
      folderName: '订单 - Copy (33)',
      pdfFingerprint: 'hash-repair-2',
      parsed,
      db,
    });
    const first = executeRepairPlan(plan, { allowFormalWrite: true, db });
    expect(first.status).toBe('repaired_verified');
    expect(first.addedProductCount).toBe(2);
    expect((db.prepare(`SELECT COUNT(*) as c FROM products WHERE document_id = ?`).get(doc.id) as { c: number }).c).toBe(2);

    const plan2 = buildRepairPlan({
      documentId: doc.id,
      folderName: '订单 - Copy (33)',
      pdfFingerprint: 'hash-repair-2',
      parsed,
      db,
    });
    expect(plan2.repairability).toBe('not_needed');
    const second = executeRepairPlan(plan2, { allowFormalWrite: true, db });
    expect(second.status).toBe('no_progress');
    expect((db.prepare(`SELECT COUNT(*) as c FROM products WHERE document_id = ?`).get(doc.id) as { c: number }).c).toBe(2);
  });

  it('blocks formal writes by default and records parser_fix_required without looping', async () => {
    const db = getDb();
    const stored = writeStubPdf('repair-3.pdf');
    db.prepare(
      `INSERT INTO source_documents (original_filename, stored_path, sha256, source_subfolder, parse_status, order_count)
       VALUES ('t.pdf', ?, 'hash-repair-3', '订单 - Copy (X)', 'success', 1)`,
    ).run(stored);
    const doc = db.prepare(`SELECT id FROM source_documents WHERE sha256 = 'hash-repair-3'`).get() as { id: number };

    const emptyParsed: ParsedDocument = {
      ...parsedWithProducts(0),
      orders: [
        {
          ...parsedWithProducts(0).orders[0],
          items: [],
          warnings: ['missing_product_rows_from_pdf'],
        },
      ],
    };
    mockedParse.mockResolvedValue({ ...emptyParsed, text: 'fixture' });

    const batchId = createRepairBatch(null, 1, db);
    const result = await repairDocumentWithRetry(doc.id, {
      allowFormalWrite: true,
      repairBatchId: batchId,
      maxTransientRetries: 3,
      db,
    });
    expect(result.status).toBe('parser_fix_required');
    expect(result.attemptNumber).toBe(1);
    const attempt = db
      .prepare(`SELECT parser_version FROM import_repair_attempts ORDER BY id DESC LIMIT 1`)
      .get() as { parser_version: string };
    expect(attempt.parser_version).toBe('deterministic-parser-v6');

    const blocked = executeRepairPlan(
      buildRepairPlan({
        documentId: doc.id,
        folderName: '订单 - Copy (X)',
        pdfFingerprint: 'hash-repair-3',
        parsed: parsedWithProducts(1),
        db,
      }),
      { allowFormalWrite: false, db },
    );
    expect(blocked.status).toBe('formal_write_blocked');
  });

  it('recheck is read-only and classifies complete duplicates', async () => {
    const db = getDb();
    const stored = writeStubPdf('repair-4.pdf');
    db.prepare(
      `INSERT INTO source_documents (original_filename, stored_path, sha256, source_subfolder, parse_status, order_count, parser_version)
       VALUES ('t.pdf', ?, 'hash-repair-4', '订单 - Copy (16)', 'success', 1, 'deterministic-parser-v5')`,
    ).run(stored);
    const doc = db.prepare(`SELECT id FROM source_documents WHERE sha256 = 'hash-repair-4'`).get() as { id: number };
    db.prepare(
      `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
       VALUES (?, '5129000000000000999', '5129000000000000999', 10, 1.6)`,
    ).run(doc.id);
    const order = db.prepare(`SELECT id FROM orders WHERE document_id = ?`).get(doc.id) as { id: number };
    db.prepare(
      `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
        original_quantity, original_unit_price_rmb, original_line_total_rmb, current_quantity, short_name_status, source_type)
       VALUES (?, ?, 1, '测试商品1', '颜色1', '规格1', 10, 1, 10, 10, 'pending', 'import')`,
    ).run(order.id, doc.id);
    db.prepare(
      `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
       VALUES (?, 'tracking_no', 'JT3000000000999', 'JT3000000000999')`,
    ).run(order.id);
    db.prepare(
      `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
       VALUES (?, 'logistics_order_no', 'LP00819000000999', 'LP00819000000999')`,
    ).run(order.id);
    db.prepare(
      `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
       VALUES (?, 'order_no', '5129000000000000999', '5129000000000000999')`,
    ).run(order.id);

    mockedParse.mockResolvedValue({ ...parsedWithProducts(1), text: 'fixture' });
    const beforeProducts = (db.prepare(`SELECT COUNT(*) as c FROM products`).get() as { c: number }).c;
    const recheck = await recheckSourceDocument(doc.id, db);
    const afterProducts = (db.prepare(`SELECT COUNT(*) as c FROM products`).get() as { c: number }).c;
    expect(afterProducts).toBe(beforeProducts);
    expect(recheck.repairability).toBe('not_needed');
    expect(recheck.parserVersion).toBe('deterministic-parser-v6');
    expect(recheck.plan.missingProducts).toHaveLength(0);
    const lineage = db.prepare(`SELECT parser_version FROM source_documents WHERE id = ?`).get(doc.id) as {
      parser_version: string;
    };
    expect(lineage.parser_version).toBe('deterministic-parser-v5');
  });

  it('keeps an old parser_fix_required document eligible for a v6 repair preview', async () => {
    const db = getDb();
    const stored = writeStubPdf('repair-v5-to-v6.pdf');
    db.prepare(
      `INSERT INTO source_documents
       (original_filename, stored_path, sha256, source_subfolder, parse_status, order_count, parser_version)
       VALUES ('t.pdf', ?, 'hash-repair-v5-v6', '订单 - Copy (legacy)', 'success', 1, 'deterministic-parser-v5')`,
    ).run(stored);
    const doc = db.prepare(`SELECT id FROM source_documents WHERE sha256 = 'hash-repair-v5-v6'`).get() as {
      id: number;
    };
    db.prepare(
      `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
       VALUES (?, '5129000000000000999', '5129000000000000999', 20, 1.6)`,
    ).run(doc.id);

    mockedParse.mockResolvedValue({ ...parsedWithProducts(2), text: 'fixture' });
    const preview = await recheckSourceDocument(doc.id, db);

    expect(preview.parserVersion).toBe('deterministic-parser-v6');
    expect(preview.plan.parserVersion).toBe('deterministic-parser-v6');
    expect(preview.repairability).toBe('pdf_reparse_repairable');
    expect(preview.plan.missingProducts).toHaveLength(2);
    expect(preview.plan.blockedReasons).toEqual([]);
    expect(preview.plan.conflicts).toEqual([]);
    expect((db.prepare(`SELECT COUNT(*) AS c FROM products WHERE document_id = ?`).get(doc.id) as { c: number }).c).toBe(0);
    expect(
      (db.prepare(`SELECT parser_version FROM source_documents WHERE id = ?`).get(doc.id) as { parser_version: string })
        .parser_version,
    ).toBe('deterministic-parser-v5');
  });
});
