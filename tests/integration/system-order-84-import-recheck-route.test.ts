import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetTestDatabase } from '../helpers/db-reset';
import { ensureDataDirs } from '@/lib/paths';
import { getDb, runMigrations } from '@/lib/db';

vi.mock('@/lib/pdf-parser', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/pdf-parser')>();
  return {
    ...actual,
    parsePdfBuffer: vi.fn(async () => {
      const text = fs.readFileSync(
        path.join(process.cwd(), 'tests', 'fixtures', 'system-order-84-readonly-pdf-text.txt'),
        'utf8',
      );
      return { ...actual.parsePdfDocument(text), text };
    }),
  };
});

import { parsePdfBuffer } from '@/lib/pdf-parser';
import { POST as importSubfolder } from '@/app/api/import/subfolder/route';
import { POST as recheckImport } from '@/app/api/import/recheck/route';

function logicalDatabaseSnapshot() {
  const db = getDb();
  return JSON.stringify({
    sourceDocuments: db.prepare('SELECT * FROM source_documents ORDER BY id').all(),
    orders: db.prepare('SELECT * FROM orders ORDER BY id').all(),
    products: db.prepare('SELECT * FROM products ORDER BY id').all(),
    identifiers: db.prepare('SELECT * FROM order_identifiers ORDER BY id').all(),
    productImages: db.prepare('SELECT * FROM product_images ORDER BY id').all(),
  });
}

describe('system order 84 production import/recheck route wiring', () => {
  beforeEach(() => {
    resetTestDatabase();
    ensureDataDirs();
    runMigrations();
    vi.mocked(parsePdfBuffer).mockClear();
  });

  it('uses the same current parser for first import and read-only recheck', async () => {
    const form = new FormData();
    form.append('subfolderName', '系统订单 84');
    form.append('pdf', new Blob([Buffer.from('%PDF-1.4 route-wiring-fixture')]), '5126979961859106821.pdf');

    const importResponse = await importSubfolder(
      new Request('http://localhost/api/import/subfolder', {
        method: 'POST',
        body: form,
      }),
    );
    const importBody = await importResponse.json() as {
      success: boolean;
      documentId: number;
      orderCount: number;
      productCount: number;
    };

    expect(importResponse.status).toBe(200);
    expect(importBody).toMatchObject({
      success: true,
      orderCount: 1,
      productCount: 7,
    });
    expect(vi.mocked(parsePdfBuffer)).toHaveBeenCalledTimes(1);

    const db = getDb();
    const itemFour = db.prepare(
      `SELECT pdf_item_index, original_spec, original_quantity
         FROM products
        WHERE document_id = ? AND pdf_item_index = 4`,
    ).get(importBody.documentId) as {
      pdf_item_index: number;
      original_spec: string;
      original_quantity: number;
    };
    expect(itemFour.pdf_item_index).toBe(4);
    expect(itemFour.original_spec.replace(/\s/g, '')).toContain(
      '颜色:TH-2027卡皮巴拉0.7自动铅笔套装【单卡价】',
    );
    expect(itemFour.original_quantity).toBe(48);

    const beforeRecheck = logicalDatabaseSnapshot();
    const recheckResponse = await recheckImport(
      new Request('http://localhost/api/import/recheck', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ documentIds: [importBody.documentId] }),
      }),
    );
    const recheckBody = await recheckResponse.json() as {
      readonly: boolean;
      summary: { complete: number; parserFixRequired: number };
      items: Array<{
        parserVersion: string;
        repairability: string;
        parsedOrderCount: number;
        parsedProductCount: number;
        plan: {
          expected: { products: number };
          warnings: string[];
        };
      }>;
    };
    const afterRecheck = logicalDatabaseSnapshot();

    expect(recheckResponse.status).toBe(200);
    expect(recheckBody.readonly).toBe(true);
    expect(recheckBody.summary).toMatchObject({ complete: 1, parserFixRequired: 0 });
    expect(recheckBody.items).toHaveLength(1);
    expect(recheckBody.items[0]).toMatchObject({
      parserVersion: 'deterministic-parser-v13',
      repairability: 'not_needed',
      parsedOrderCount: 1,
      parsedProductCount: 7,
      plan: {
        expected: { products: 7 },
      },
    });
    expect(recheckBody.items[0].plan.warnings).not.toContain('duplicate_sequence:7');
    expect(recheckBody.items[0].plan.warnings).not.toContain('unparsed_candidate_rows:1');
    expect(recheckBody.items[0].plan.warnings).not.toContain('coverage_incomplete:7:196:196');
    expect(vi.mocked(parsePdfBuffer)).toHaveBeenCalledTimes(2);
    expect(afterRecheck).toBe(beforeRecheck);
  });
});
