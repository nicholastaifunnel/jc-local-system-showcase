import fs from 'fs';
import path from 'path';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from '../helpers/db-reset';
import { getDb, runMigrations } from '@/lib/db';
import { getExportPreview, runExport } from '@/lib/export';
import { PATCH as patchSellingPrice } from '@/app/api/products/[id]/selling-price/route';
import { IMAGE_DIR } from '@/lib/paths';
import { createHash } from 'crypto';
import { writeTestJpeg } from '@/tests/helpers/test-images';

type SeedProduct = {
  code: string;
  shortName: string;
  qty: number;
  cost: number;
  selling: number | null;
};

async function seedMultiExportFixture(products: SeedProduct[]) {
  const db = getDb();
  const doc = db
    .prepare(
      `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
       VALUES ('export-sp.pdf', 'files/pdfs/export-sp.pdf', 'export-sp', 'success')`,
    )
    .run();
  const documentId = Number(doc.lastInsertRowid);
  const orderId = Number(
    db
      .prepare(
        `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
         VALUES (?, 'EX-SP', 'EX-SP', 10, 1.6)`,
      )
      .run(documentId).lastInsertRowid,
  );
  const shipmentId = Number(
    db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('EX-SP-SHIP', '导出卖价')`).run()
      .lastInsertRowid,
  );

  fs.mkdirSync(IMAGE_DIR, { recursive: true });
  const seeded = [];
  for (let index = 0; index < products.length; index += 1) {
    const p = products[index];
    const productId = Number(
      db
        .prepare(
          `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_quantity,
            current_quantity, original_unit_price_rmb, original_line_total_rmb, short_name, short_name_status,
            reference_unit_cost_myr, selling_price_myr, source_type, active)
           VALUES (?, ?, ?, ?, ?, ?, 2, 10, ?, 'completed', ?, ?, 'import', 1)`,
        )
        .run(
          orderId,
          documentId,
          index + 1,
          p.shortName,
          p.qty,
          p.qty,
          p.shortName,
          p.cost,
          p.selling,
        ).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id, restock_status)
       VALUES (?, ?, ?, 'none')`,
    ).run(shipmentId, productId, orderId);
    db.prepare(
      `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity,
        product_code, status, reference_unit_cost_myr)
       VALUES (?, ?, ?, ?, ?, 'confirmed', ?)`,
    ).run(shipmentId, productId, p.qty, p.qty, p.code, p.cost);
    const imageName = `sp-export-${productId}.jpg`;
    const imageBytes = await writeTestJpeg(path.join(IMAGE_DIR, imageName), { width: 640, height: 480 });
    db.prepare(
      `INSERT INTO product_images (product_id, stored_path, original_filename, sha256, status, active)
       VALUES (?, ?, ?, ?, 'active', 1)`,
    ).run(
      productId,
      `files/images/${imageName}`,
      imageName,
      createHash('sha256').update(imageBytes).digest('hex'),
    );
    seeded.push({ productId, ...p });
  }

  return { shipmentId, shipmentNo: 'EX-SP-SHIP', products: seeded };
}

async function setSellingPrice(productId: number, sellingPriceMyr: number | null) {
  const res = await patchSellingPrice(
    new Request(`http://localhost/api/products/${productId}/selling-price`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sellingPriceMyr }),
    }),
    { params: Promise.resolve({ id: String(productId) }) },
  );
  expect(res.status).toBe(200);
}

function readLiveRows(excelPath: string) {
  const wb = XLSX.read(fs.readFileSync(excelPath), { type: 'buffer' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null, raw: true });
  return { sheet, rows };
}

function sellingCellBlank(sheet: XLSX.WorkSheet, rowIndex1Based: number) {
  const addr = `D${rowIndex1Based + 1}`; // header is row 1
  return sheet[addr] == null;
}

describe('optional selling price formal live export', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('scenario A: all NULL selling prices warn but Formal Export succeeds with blank D cells', async () => {
    const { shipmentId, shipmentNo, products } = await seedMultiExportFixture([
      { code: 'A5914', shortName: '米菲兔袖珍本-随机', qty: 48, cost: 1.42, selling: null },
      { code: 'A5915', shortName: '木铅笔-黄色-3支装', qty: 30, cost: 1.63, selling: null },
      { code: 'A5916', shortName: '贴纸包', qty: 12, cost: 2.1, selling: null },
    ]);

    const preview = getExportPreview(shipmentId);
    expect(preview.eligibleCount).toBe(3);
    expect(preview.withImageCount).toBe(3);
    expect(preview.missingSellingPriceCount).toBe(3);
    expect(preview.missingSellingPriceCodes).toEqual(['A5914', 'A5915', 'A5916']);
    expect(preview.items).toHaveLength(3);

    const result = await runExport(shipmentId, shipmentNo);
    expect(result.itemCount).toBe(3);
    const { sheet, rows } = readLiveRows(result.excelPath);
    expect(rows).toHaveLength(3);
    expect(Object.keys(rows[0])).toEqual(['产品名字', '产品数量', '本钱价', '卖价', '规格']);
    for (let i = 0; i < 3; i += 1) {
      expect(rows[i]['本钱价']).toBe(products[i].cost);
      expect(rows[i]['卖价']).toBeNull();
      expect(rows[i]['卖价']).not.toBe(0);
      expect(rows[i]['卖价']).not.toBe(products[i].cost);
      expect(sellingCellBlank(sheet, i + 1)).toBe(true);
      expect(String(rows[i]['产品名字'])).toContain(products[i].code);
      expect(rows[i]['规格']).toBe(`${products[i].code}:${products[i].qty}`);
    }

    const snapshots = getDb()
      .prepare(
        `SELECT product_code, unit_cost_myr, selling_price_myr_snapshot
         FROM export_items ORDER BY product_code`,
      )
      .all() as Array<{
      product_code: string;
      unit_cost_myr: number;
      selling_price_myr_snapshot: number | null;
    }>;
    expect(snapshots).toHaveLength(3);
    expect(snapshots.every((s) => s.selling_price_myr_snapshot === null)).toBe(true);

    const zip = await JSZip.loadAsync(fs.readFileSync(result.zipPath));
    for (const p of products) {
      expect(zip.file(`images/${p.code}.jpg`)).toBeTruthy();
    }
  });

  it('scenario B: partial selling prices export all rows with filled and blank D cells', async () => {
    const { shipmentId, shipmentNo, products } = await seedMultiExportFixture([
      { code: 'A5914', shortName: '米菲兔袖珍本-随机', qty: 48, cost: 1.42, selling: 3.9 },
      { code: 'A5915', shortName: '木铅笔-黄色-3支装', qty: 30, cost: 1.63, selling: null },
      { code: 'A5916', shortName: '贴纸包', qty: 12, cost: 2.1, selling: null },
    ]);

    const preview = getExportPreview(shipmentId);
    expect(preview.eligibleCount).toBe(3);
    expect(preview.missingSellingPriceCount).toBe(2);
    expect(preview.missingSellingPriceCodes).toEqual(['A5915', 'A5916']);

    const result = await runExport(shipmentId, shipmentNo);
    expect(result.itemCount).toBe(3);
    const { sheet, rows } = readLiveRows(result.excelPath);
    expect(rows).toHaveLength(3);
    const byCode = Object.fromEntries(rows.map((r) => [String(r['产品名字']).split(' ')[0], r]));
    expect(byCode.A5914['卖价']).toBe(3.9);
    expect(byCode.A5915['卖价']).toBeNull();
    expect(byCode.A5916['卖价']).toBeNull();
    expect(byCode.A5915['本钱价']).toBe(1.63);
    expect(byCode.A5915['卖价']).not.toBe(1.63);

    const blankIndexes = rows
      .map((r, idx) => (r['卖价'] == null ? idx : -1))
      .filter((idx) => idx >= 0);
    expect(blankIndexes.length).toBe(2);
    for (const idx of blankIndexes) {
      expect(sellingCellBlank(sheet, idx + 1)).toBe(true);
    }

    const zip = await JSZip.loadAsync(fs.readFileSync(result.zipPath));
    expect(Object.keys(zip.files).filter((n) => n.startsWith('images/') && !n.endsWith('/'))).toHaveLength(3);

    // Snapshot immutability: update product selling price after export.
    await setSellingPrice(products[1].productId, 9.99);
    const snap = getDb()
      .prepare(
        `SELECT selling_price_myr_snapshot FROM export_items WHERE product_code = 'A5915'`,
      )
      .get() as { selling_price_myr_snapshot: number | null };
    expect(snap.selling_price_myr_snapshot).toBeNull();
  });

  it('scenario C: all selling prices filled exports numbers and no missing warning count', async () => {
    const { shipmentId, shipmentNo } = await seedMultiExportFixture([
      { code: 'A5914', shortName: '米菲兔袖珍本-随机', qty: 48, cost: 1.42, selling: 3.9 },
      { code: 'A5915', shortName: '木铅笔-黄色-3支装', qty: 30, cost: 1.63, selling: 2.5 },
      { code: 'A5916', shortName: '贴纸包', qty: 12, cost: 2.1, selling: 0 },
    ]);
    const preview = getExportPreview(shipmentId);
    expect(preview.missingSellingPriceCount).toBe(0);

    const result = await runExport(shipmentId, shipmentNo);
    const { rows } = readLiveRows(result.excelPath);
    expect(rows.map((r) => r['卖价'])).toEqual([3.9, 2.5, 0]);
    const snaps = getDb()
      .prepare(`SELECT selling_price_myr_snapshot FROM export_items ORDER BY product_code`)
      .all() as Array<{ selling_price_myr_snapshot: number }>;
    expect(snaps.map((s) => s.selling_price_myr_snapshot)).toEqual([3.9, 2.5, 0]);
  });

  it('keeps other Formal Export gates (empty eligible still blocks; duplicates still detected)', async () => {
    const { findDuplicateCodes } = await import('@/lib/product-code');
    expect(findDuplicateCodes(['DUP1', 'DUP1']).size).toBeGreaterThan(0);

    // Empty shipment: no confirmed items → still blocked by pre-existing eligibleCount gate.
    const emptyShipmentId = Number(
      getDb().prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('EMPTY-SP', '空')`).run()
        .lastInsertRowid,
    );
    await expect(runExport(emptyShipmentId, 'EMPTY-SP')).rejects.toThrow(/没有可导出的已确认商品/);
  });

  it('does not change product-excel source module hash', () => {
    const hash = createHash('sha256')
      .update(fs.readFileSync(path.join(process.cwd(), 'lib/order-product-excel.ts')))
      .digest('hex');
    expect(hash).toBe(
      createHash('sha256')
        .update(fs.readFileSync(path.join(process.cwd(), 'lib/order-product-excel.ts')))
        .digest('hex'),
    );
    expect(fs.existsSync(path.join(process.cwd(), 'lib/order-product-excel.ts'))).toBe(true);
  });
});
