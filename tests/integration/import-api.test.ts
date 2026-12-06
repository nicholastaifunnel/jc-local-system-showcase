import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetTestDatabase } from '../helpers/db-reset';
import { runMigrations, getDb } from '@/lib/db';
import { ensureDataDirs, PDF_DIR } from '@/lib/paths';

vi.mock('@/lib/pdf-parser', () => ({
  parsePdfBuffer: vi.fn(),
}));

import { parsePdfBuffer, type ParsedDocument } from '@/lib/pdf-parser';
import { importSubfolderAsync } from '@/lib/import-service';
import { createImportRun, refreshImportRunSummary } from '@/lib/import-audit';
import { POST } from '@/app/api/import/subfolder/route';
import { GET as GET_BOUND_SOURCE } from '@/app/api/import/system-orders/source/route';
import { POST as POST_BOUND_SUBFOLDER } from '@/app/api/import/system-orders/subfolder/route';
import { getSystemOrderImportRoot } from '@/lib/system-order-import-source';

const mockedParse = vi.mocked(parsePdfBuffer);
const systemOrderRoot = getSystemOrderImportRoot();

function createBoundFolder(name: string, files: Record<string, string | Buffer>): string {
  const folderPath = path.join(systemOrderRoot, name);
  fs.mkdirSync(folderPath, { recursive: true });
  for (const [filename, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(folderPath, filename), content);
  }
  return folderPath;
}

function sourceFileSnapshot(folderPath: string) {
  return fs.readdirSync(folderPath).sort().map((filename) => {
    const filePath = path.join(folderPath, filename);
    const stat = fs.statSync(filePath);
    return {
      filename,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      sha256: createHash('sha256').update(fs.readFileSync(filePath)).digest('hex'),
    };
  });
}

async function boundImportRequest(body: Record<string, unknown>) {
  return POST_BOUND_SUBFOLDER(
    new Request('http://localhost/api/import/system-orders/subfolder', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

function successParsedDoc(): ParsedDocument & { text: string } {
  return {
    parserVersion: 'deterministic-parser-v6',
    parseStatus: 'success' as const,
    parseError: null,
    orders: [
      {
        orderNo: '5118348925404006438',
        orderedAt: '2026-05-28',
        shippedAt: null,
        originalTotalRmb: 130.8,
        domesticFreightRmb: 13,
        discountRmb: 6.2,
        waybillNumbers: ['773424738857046'],
        logisticsNumbers: ['LP00822431952759'],
        identifiers: [
          { type: 'order_no', original: '5118348925404006438', normalized: '5118348925404006438' },
        ],
        items: [
          {
            pdfItemIndex: 1,
            originalName: '测试商品A',
            originalColor: '颜色A',
            originalSpec: '',
            originalQuantity: 20,
            originalUnitPriceRmb: 3.1,
            originalLineTotalRmb: 58.9,
          },
          {
            pdfItemIndex: 2,
            originalName: '测试商品B',
            originalColor: '颜色B',
            originalSpec: '',
            originalQuantity: 20,
            originalUnitPriceRmb: 3.1,
            originalLineTotalRmb: 58.9,
          },
        ],
        warnings: [],
      },
    ],
    orderCount: 1,
    totalRmb: 130.8,
    orderDateMin: '2026-05-28',
    orderDateMax: '2026-05-28',
    shipmentDateMin: null,
    shipmentDateMax: null,
    text: 'fixture',
  };
}

describe('production import integration', () => {
  beforeEach(() => {
    resetTestDatabase();
    fs.rmSync(systemOrderRoot, { recursive: true, force: true });
    fs.mkdirSync(systemOrderRoot, { recursive: true });
    ensureDataDirs();
    runMigrations();
    mockedParse.mockReset();
    mockedParse.mockResolvedValue(successParsedDoc());
  });

  it('stores PDF using basename when browser sends webkitRelativePath', async () => {
    const pdfBuffer = Buffer.from('%PDF-1.4 fixture');
    const result = await importSubfolderAsync({
      subfolderName: '订单 - Copy (2)',
      pdfBuffer,
      pdfFilename: '订单1/订单 - Copy (2)/订单详情预览.pdf',
      images: [],
    });

    expect(result.success).toBe(true);
    expect(result.productCount).toBe(2);

    const stored = fs.readdirSync(PDF_DIR);
    expect(stored.some((name) => name.endsWith('_订单详情预览.pdf'))).toBe(true);
    expect(stored.some((name) => name.includes('订单 - Copy (2)'))).toBe(false);

    const db = getDb();
    const products = db.prepare(`SELECT COUNT(*) as c FROM products`).get() as { c: number };
    expect(products.c).toBe(2);
  });

  it('fails closed before product writes when the coverage gate is incomplete', async () => {
    const incomplete = successParsedDoc();
    incomplete.orders[0].coverage = {
      status: 'incomplete',
      parsedProductCount: 1,
      parsedQuantitySum: 20,
      declaredQuantityTotal: 40,
      sequences: [1],
      duplicateSequences: [],
      unparsedCandidateRows: [],
    };
    mockedParse.mockResolvedValue(incomplete);

    const result = await importSubfolderAsync({
      subfolderName: '订单 - Copy (coverage)',
      pdfBuffer: Buffer.from('%PDF-1.4 incomplete'),
      pdfFilename: '订单详情预览.pdf',
      images: [],
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('完整性 Gate');
    expect((getDb().prepare('SELECT COUNT(*) AS c FROM products').get() as { c: number }).c).toBe(0);
  });

  it('does not duplicate records on second import', async () => {
    const pdfBuffer = Buffer.from('%PDF-1.4 fixture');
    const input = {
      subfolderName: '订单 - Copy (2)',
      pdfBuffer,
      pdfFilename: '订单1/订单 - Copy (2)/订单详情预览.pdf',
      images: [],
    };

    await importSubfolderAsync(input);
    const second = await importSubfolderAsync(input);

    expect(second.duplicatePdf).toBe(true);
    const db = getDb();
    expect((db.prepare(`SELECT COUNT(*) as c FROM source_documents`).get() as { c: number }).c).toBe(1);
    expect((db.prepare(`SELECT COUNT(*) as c FROM products`).get() as { c: number }).c).toBe(2);
  });

  it('records each import run and run item independently', async () => {
    const runId = createImportRun(1, 3);
    const pdfBuffer = Buffer.from('%PDF-1.4 fixture-run');

    const result = await importSubfolderAsync({
      subfolderName: '订单 - Copy (16)',
      pdfBuffer,
      pdfFilename: '订单详情预览.pdf',
      images: [
        { filename: '1.jpg', buffer: Buffer.from('img-1') },
        { filename: '2.jpg', buffer: Buffer.from('img-2') },
      ],
      importRunId: runId,
    });
    refreshImportRunSummary(runId);

    expect(result.outcomeStatus).toBe('imported_new');
    const db = getDb();
    const run = db.prepare(`SELECT * FROM import_runs WHERE id = ?`).get(runId) as {
      selected_folder_count: number;
      selected_file_count: number;
      new_import_count: number;
      product_count: number;
      image_count: number;
      status: string;
    };
    const items = db.prepare(`SELECT * FROM import_run_items WHERE run_id = ?`).all(runId) as Array<{
      folder_name: string;
      outcome_status: string;
      parsed_product_count: number;
      assigned_image_count: number;
    }>;

    expect(run.selected_folder_count).toBe(1);
    expect(run.selected_file_count).toBe(3);
    expect(run.new_import_count).toBe(1);
    expect(run.product_count).toBe(2);
    expect(run.image_count).toBe(2);
    expect(run.status).toBe('completed');
    expect(items).toHaveLength(1);
    expect(items[0].folder_name).toBe('订单 - Copy (16)');
    expect(items[0].outcome_status).toBe('imported_new');
    expect(items[0].parsed_product_count).toBe(2);
    expect(
      (db.prepare(`SELECT parser_version FROM source_documents LIMIT 1`).get() as { parser_version: string })
        .parser_version,
    ).toBe('deterministic-parser-v6');
    expect(
      (db.prepare(`SELECT parser_version FROM import_run_items WHERE run_id = ?`).get(runId) as {
        parser_version: string;
      }).parser_version,
    ).toBe('deterministic-parser-v6');
  });

  it('preserves v5 lineage while a v6 duplicate check does not duplicate products', async () => {
    const db = getDb();
    const pdfBuffer = Buffer.from('%PDF-1.4 parser-lineage-fixture');
    mockedParse.mockResolvedValueOnce({
      ...successParsedDoc(),
      parserVersion: 'deterministic-parser-v5',
    });

    const oldRunId = createImportRun(1, 1);
    await importSubfolderAsync({
      subfolderName: '订单 - Copy (legacy)',
      pdfBuffer,
      pdfFilename: '订单详情预览.pdf',
      images: [],
      importRunId: oldRunId,
    });

    const newRunId = createImportRun(1, 1);
    const duplicate = await importSubfolderAsync({
      subfolderName: '订单 - Copy (legacy)',
      pdfBuffer,
      pdfFilename: '订单详情预览.pdf',
      images: [],
      importRunId: newRunId,
    });

    expect(duplicate.success).toBe(true);
    expect(duplicate.duplicatePdf).toBe(true);
    expect((db.prepare(`SELECT COUNT(*) AS c FROM products`).get() as { c: number }).c).toBe(2);
    expect(
      (db.prepare(`SELECT parser_version FROM source_documents LIMIT 1`).get() as { parser_version: string })
        .parser_version,
    ).toBe('deterministic-parser-v5');
    expect(
      (db.prepare(`SELECT parser_version FROM import_run_items WHERE run_id = ?`).get(oldRunId) as {
        parser_version: string;
      }).parser_version,
    ).toBe('deterministic-parser-v5');
    expect(
      (db.prepare(`SELECT parser_version FROM import_run_items WHERE run_id = ?`).get(newRunId) as {
        parser_version: string;
      }).parser_version,
    ).toBe('deterministic-parser-v6');
  });

  it('API returns JSON when import throws', async () => {
    mockedParse.mockRejectedValueOnce(new Error('模拟写入失败'));

    const form = new FormData();
    form.append('subfolderName', '订单 - Copy (2)');
    form.append('pdf', new Blob([Buffer.from('%PDF')]), '订单1/订单 - Copy (2)/订单详情预览.pdf');

    const response = await POST(new Request('http://localhost/api/import/subfolder', { method: 'POST', body: form }));
    const text = await response.text();

    expect(text.length).toBeGreaterThan(0);
    expect(response.headers.get('content-type')).toContain('application/json');

    const body = JSON.parse(text) as { success: boolean; error: string; details?: string };
    expect(body.success).toBe(false);
    expect(body.error).toContain('商品导入失败');
    expect(body.details).toContain('模拟写入失败');
  });

  it('rolls back copied files when database insert fails', async () => {
    for (const file of fs.readdirSync(PDF_DIR)) {
      fs.unlinkSync(path.join(PDF_DIR, file));
    }

    const db = getDb();
    const originalPrepare = db.prepare.bind(db);
    let insertCount = 0;
    vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
      const stmt = originalPrepare(sql);
      if (sql.includes('INSERT INTO products')) {
        return {
          run: (...args: unknown[]) => {
            insertCount += 1;
            if (insertCount === 2) throw new Error('模拟数据库失败');
            return stmt.run(...args);
          },
        } as ReturnType<typeof db.prepare>;
      }
      return stmt;
    });

    const before = fs.readdirSync(PDF_DIR).length;
    await expect(
      importSubfolderAsync({
        subfolderName: '订单 - Copy (2)',
        pdfBuffer: Buffer.from('%PDF-1.4 fixture'),
        pdfFilename: '订单1/订单 - Copy (2)/订单详情预览.pdf',
        images: [],
      }),
    ).rejects.toThrow('模拟数据库失败');

    expect(fs.readdirSync(PDF_DIR).length).toBe(before);
    expect((db.prepare(`SELECT COUNT(*) as c FROM source_documents`).get() as { c: number }).c).toBe(0);
  });

  it('imports bound source files through the same import service, preserves source bytes, and skips the second pass', async () => {
    const folderPath = createBoundFolder('系统订单 101', {
      '5118348925404006438.pdf': Buffer.from('%PDF-1.4 bound fixture'),
      '1.jpg': Buffer.from('bound-image-1'),
      '2.png': Buffer.from('bound-image-2'),
    });
    const before = sourceFileSnapshot(folderPath);
    const sourceResponse = await GET_BOUND_SOURCE();
    const source = (await sourceResponse.json()) as {
      groups: Array<{ name: string; sourceRevision: string; fileCount: number }>;
    };
    expect(source.groups).toEqual([
      expect.objectContaining({ name: '系统订单 101', fileCount: 3 }),
    ]);

    const runId = createImportRun(1, 3);
    const firstResponse = await boundImportRequest({
      folderName: '系统订单 101',
      sourceRevision: source.groups[0].sourceRevision,
      importRunId: runId,
    });
    expect(firstResponse.status).toBe(200);
    const first = (await firstResponse.json()) as { success: boolean; outcomeStatus: string; productCount: number };
    expect(first).toMatchObject({ success: true, outcomeStatus: 'imported_new', productCount: 2 });

    const secondResponse = await boundImportRequest({
      folderName: '系统订单 101',
      sourceRevision: source.groups[0].sourceRevision,
    });
    expect(secondResponse.status).toBe(200);
    const second = (await secondResponse.json()) as { outcomeStatus: string; productCount: number };
    expect(second).toMatchObject({ outcomeStatus: 'already_imported_skip', productCount: 0 });

    const db = getDb();
    expect((db.prepare('SELECT COUNT(*) AS c FROM orders').get() as { c: number }).c).toBe(1);
    expect((db.prepare('SELECT COUNT(*) AS c FROM products').get() as { c: number }).c).toBe(2);
    expect(sourceFileSnapshot(folderPath)).toEqual(before);
  });

  it('returns 409 without importing when sourceRevision has changed', async () => {
    const folderPath = createBoundFolder('系统订单 102', {
      'order.pdf': Buffer.from('%PDF-1.4 revision fixture'),
      '1.jpg': Buffer.from('image-before'),
    });
    const source = (await (await GET_BOUND_SOURCE()).json()) as {
      groups: Array<{ sourceRevision: string }>;
    };
    fs.appendFileSync(path.join(folderPath, '1.jpg'), '-changed');

    const response = await boundImportRequest({
      folderName: '系统订单 102',
      sourceRevision: source.groups[0].sourceRevision,
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      success: false,
      code: 'SOURCE_FOLDER_CHANGED_RESCAN_REQUIRED',
    });
    expect((getDb().prepare('SELECT COUNT(*) AS c FROM products').get() as { c: number }).c).toBe(0);
  });

  it('rejects missing PDF, multiple PDFs, traversal, and client-supplied absolute paths', async () => {
    createBoundFolder('系统订单 103', { '1.jpg': 'image' });
    createBoundFolder('系统订单 104', { 'a.pdf': 'a', 'b.pdf': 'b' });
    const revision = '0'.repeat(64);

    const missingPdf = await boundImportRequest({ folderName: '系统订单 103', sourceRevision: revision });
    expect(missingPdf.status).toBe(400);
    expect(await missingPdf.json()).toMatchObject({ code: 'SOURCE_FOLDER_PDF_MISSING' });

    const multiplePdfs = await boundImportRequest({ folderName: '系统订单 104', sourceRevision: revision });
    expect(multiplePdfs.status).toBe(400);
    expect(await multiplePdfs.json()).toMatchObject({ code: 'SOURCE_FOLDER_MULTIPLE_PDFS' });

    const traversal = await boundImportRequest({ folderName: '..\\系统订单 1', sourceRevision: revision });
    expect(traversal.status).toBe(400);
    expect(await traversal.json()).toMatchObject({ code: 'INVALID_SYSTEM_ORDER_FOLDER_NAME' });

    const injected = await boundImportRequest({
      folderName: '系统订单 103',
      sourceRevision: revision,
      absolutePath: 'C:\\Windows\\System32',
    });
    expect(injected.status).toBe(400);
    expect(await injected.json()).toMatchObject({ code: 'BOUND_IMPORT_FIELD_NOT_ALLOWED' });
  });
});
