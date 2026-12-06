/**
 * Real data acceptance test — read-only source dirs, isolated JC_LOCAL_DATA_ROOT.
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type Database from 'better-sqlite3';

const ORDER_ROOT = 'C:\\Users\\HP\\Desktop\\JC SYSTEM 订单\\订单\\订单1';
const SHIPMENT_ROOT = 'C:\\Users\\HP\\Desktop\\JC SYSTEM 海运\\海运第1';
const PROJECT_ROOT = path.resolve(__dirname, '..');
const TEST_DATA_ROOT = path.join(PROJECT_ROOT, 'data-real-test');

process.env.JC_LOCAL_DATA_ROOT = TEST_DATA_ROOT;

interface DbCounts {
  documents: number;
  orders: number;
  products: number;
  images: number;
  shipments: number;
  tracking: number;
  links: number;
  receiving: number;
}

function getDbCounts(db: Database.Database): DbCounts {
  const q = (sql: string) => (db.prepare(sql).get() as { c: number }).c;
  return {
    documents: q('SELECT COUNT(*) as c FROM source_documents'),
    orders: q('SELECT COUNT(*) as c FROM orders'),
    products: q('SELECT COUNT(*) as c FROM products'),
    images: q('SELECT COUNT(*) as c FROM product_images'),
    shipments: q('SELECT COUNT(*) as c FROM shipments'),
    tracking: q('SELECT COUNT(*) as c FROM shipment_tracking_items'),
    links: q('SELECT COUNT(*) as c FROM shipment_product_links'),
    receiving: q('SELECT COUNT(*) as c FROM receiving_records'),
  };
}

async function main() {
  const { ensureDataDirs, DB_PATH } = await import('../lib/paths');
  const { runMigrations, getDb, closeDb } = await import('../lib/db');
  const { importSubfolderAsync } = await import('../lib/import-service');
  const { parsePdfBuffer } = await import('../lib/pdf-parser');
  const { parseShipmentExcelBuffer } = await import('../lib/shipment-parser');
  const { runShipmentMatching, getUnmatchedTracking } = await import('../lib/matching');
  const { normalizeTracking } = await import('../lib/tracking');

  if (fs.existsSync(TEST_DATA_ROOT)) {
    fs.rmSync(TEST_DATA_ROOT, { recursive: true, force: true });
  }
  ensureDataDirs();
  runMigrations();
  const db = getDb();

  // Inventory
  const subfolders: Array<{
    name: string;
    pdfCount: number;
    pdfNames: string[];
    numberedImages: string[];
    otherImages: string[];
    missingNumberGaps: number[];
    multiplePdfs: boolean;
    noPdf: boolean;
  }> = [];
  let totalPdfs = 0;
  let totalImages = 0;
  for (const entry of fs.readdirSync(ORDER_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(ORDER_ROOT, entry.name);
    const files = fs.readdirSync(dir);
    const pdfs = files.filter((f) => f.toLowerCase().endsWith('.pdf'));
    const imgs = files.filter((f) => /\.(jpg|jpeg|png|webp)$/i.test(f));
    const numbered = imgs.filter((f) => /^\d+\./i.test(f));
    const other = imgs.filter((f) => !/^\d+\./i.test(f));
    const nums = numbered.map((f) => parseInt(f.split('.')[0], 10)).sort((a, b) => a - b);
    const gaps: number[] = [];
    if (nums.length > 0) {
      for (let i = 1; i < nums[nums.length - 1]; i++) {
        if (!nums.includes(i)) gaps.push(i);
      }
    }
    totalPdfs += pdfs.length;
    totalImages += imgs.length;
    subfolders.push({
      name: entry.name,
      pdfCount: pdfs.length,
      pdfNames: pdfs,
      numberedImages: numbered,
      otherImages: other,
      missingNumberGaps: gaps,
      multiplePdfs: pdfs.length > 1,
      noPdf: pdfs.length === 0,
    });
  }

  const shipmentFiles = fs.readdirSync(SHIPMENT_ROOT).filter((f) => /\.(xlsx|xls)$/i.test(f));
  const selectedExcel = shipmentFiles[0] ?? null;

  // PDF ground truth (read-only)
  const pdfGroundTruth = [];
  for (const sub of subfolders) {
    if (!sub.pdfNames[0]) continue;
    const buf = fs.readFileSync(path.join(ORDER_ROOT, sub.name, sub.pdfNames[0]));
    const parsed = await parsePdfBuffer(buf);
    pdfGroundTruth.push({
      subfolder: sub.name,
      pdfName: sub.pdfNames[0],
      parseStatus: parsed.parseStatus,
      parseError: parsed.parseError,
      orderCount: parsed.orderCount,
      productCount: parsed.orders.reduce((s, o) => s + o.items.length, 0),
      orders: parsed.orders,
    });
  }

  const beforeCounts = getDbCounts(db);

  async function importAll() {
    const results = [];
    for (const sub of subfolders) {
      if (sub.noPdf) {
        results.push({ success: false, subfolderName: sub.name, error: '无 PDF' });
        continue;
      }
      if (sub.multiplePdfs) {
        results.push({ success: false, subfolderName: sub.name, error: `多个 PDF: ${sub.pdfNames.join(', ')}` });
        continue;
      }
      const dir = path.join(ORDER_ROOT, sub.name);
      const pdfName = sub.pdfNames[0];
      const pdfBuffer = fs.readFileSync(path.join(dir, pdfName));
      const images = fs
        .readdirSync(dir)
        .filter((f) => /\.(jpg|jpeg|png|webp)$/i.test(f))
        .map((f) => ({ filename: f, buffer: fs.readFileSync(path.join(dir, f)) }));
      results.push(
        await importSubfolderAsync({
          subfolderName: sub.name,
          pdfBuffer,
          pdfFilename: pdfName,
          images,
        }),
      );
    }
    return results;
  }

  const importResults = await importAll();
  const afterFirst = getDbCounts(db);
  const importResults2 = await importAll();
  const afterSecond = getDbCounts(db);

  // PDF verification from DB
  const pdfSamples = db
    .prepare(
      `SELECT sd.*, o.order_no_original, o.ordered_at, o.shipped_at, o.original_total_rmb,
              p.id as pid, p.pdf_item_index, p.original_name, p.original_color, p.original_spec,
              p.original_quantity, p.original_unit_price_rmb, p.original_line_total_rmb
       FROM source_documents sd
       LEFT JOIN orders o ON o.document_id = sd.id
       LEFT JOIN products p ON p.order_id = o.id
       ORDER BY sd.id, p.pdf_item_index`,
    )
    .all();

  const identifiers = db.prepare(`SELECT oi.*, o.order_no_original FROM order_identifiers oi JOIN orders o ON o.id = oi.order_id`).all();

  const imageDetails = db
    .prepare(
      `SELECT p.id, sd.source_subfolder, p.pdf_item_index, p.original_name,
              pi.original_filename, pi.stored_path
       FROM products p
       JOIN source_documents sd ON sd.id = p.document_id
       LEFT JOIN product_images pi ON pi.product_id = p.id AND pi.active = 1
       ORDER BY sd.id, p.pdf_item_index`,
    )
    .all();

  let shipmentResult: Record<string, unknown> | null = null;
  let rematchResult: Record<string, unknown> | null = null;
  let unmatched: unknown[] = [];
  let matchSamples: unknown[] = [];
  let receiving: unknown[] = [];

  if (selectedExcel) {
    const excelPath = path.join(SHIPMENT_ROOT, selectedExcel);
    const buffer = fs.readFileSync(excelPath);
    const parsed = parseShipmentExcelBuffer(buffer);

    if (parsed.success) {
      const sha = crypto.createHash('sha256').update(buffer).digest('hex');
      const relExcel = `files/shipments/${selectedExcel}`;
      fs.mkdirSync(path.join(TEST_DATA_ROOT, 'files', 'shipments'), { recursive: true });
      fs.copyFileSync(excelPath, path.join(TEST_DATA_ROOT, relExcel));

      let shipmentId = 0;
      db.transaction(() => {
        const r = db
          .prepare(
            `INSERT INTO shipments (shipment_no, display_name, source_excel_path, source_excel_sha256)
             VALUES (?, ?, ?, ?)`,
          )
          .run(parsed.shipmentNo, '真实资料测试第1批', relExcel, sha);
        shipmentId = Number(r.lastInsertRowid);
        const ins = db.prepare(
          `INSERT INTO shipment_tracking_items (shipment_id, tracking_original, tracking_normalized, item_name) VALUES (?, ?, ?, ?)`,
        );
        for (const t of parsed.trackingItems) {
          ins.run(shipmentId, t.tracking, normalizeTracking(t.tracking), t.itemName);
        }
      })();

      const match1 = runShipmentMatching(shipmentId);
      const lastMatched1 = (db.prepare(`SELECT last_matched_at FROM shipments WHERE id = ?`).get(shipmentId) as {
        last_matched_at: string;
      }).last_matched_at;

      unmatched = getUnmatchedTracking(shipmentId);
      matchSamples = db
        .prepare(
          `SELECT sti.tracking_original, sti.item_name, oi.type, oi.original_value, o.order_no_original,
                  (SELECT COUNT(*) FROM products p JOIN shipment_product_links spl ON spl.product_id = p.id
                   WHERE spl.shipment_id = sti.shipment_id AND p.order_id = o.id AND p.active = 1) as products_in_batch
           FROM shipment_tracking_items sti
           JOIN order_identifiers oi ON oi.normalized_value = sti.tracking_normalized
           JOIN orders o ON o.id = oi.order_id
           WHERE sti.shipment_id = ?
           LIMIT 5`,
        )
        .all(shipmentId);

      const countsBefore = getDbCounts(db);
      const lastBefore = lastMatched1;
      const m2 = runShipmentMatching(shipmentId);
      const m3 = runShipmentMatching(shipmentId);
      const countsAfter = getDbCounts(db);
      const lastAfter = (db.prepare(`SELECT last_matched_at FROM shipments WHERE id = ?`).get(shipmentId) as {
        last_matched_at: string;
      }).last_matched_at;

      receiving = db
        .prepare(
          `SELECT rr.received_quantity, rr.default_quantity, rr.product_code, rr.status,
                  p.short_name, p.original_name, p.current_quantity
           FROM receiving_records rr JOIN products p ON p.id = rr.product_id
           WHERE rr.shipment_id = ?`,
        )
        .all(shipmentId);

      rematchResult = {
        countsBefore,
        countsAfter,
        lastBefore,
        lastAfter,
        m2,
        m3,
        linksUnchanged: countsBefore.links === countsAfter.links,
        receivingUnchanged: countsBefore.receiving === countsAfter.receiving,
      };

      shipmentResult = {
        parsed: {
          shipmentNo: parsed.shipmentNo,
          trackingCount: parsed.trackingItems.length,
          uniqueTracking: new Set(parsed.trackingItems.map((t) => t.tracking)).size,
          sampleTrackings: parsed.trackingItems.slice(0, 5),
          warnings: parsed.warnings,
        },
        shipmentId,
        match1,
        lastMatched1,
      };
    } else {
      shipmentResult = { parsed, error: parsed.error };
    }
  }

  const report = {
    startedAt: new Date().toISOString(),
    testDataRoot: TEST_DATA_ROOT,
    dbPath: DB_PATH,
    inventory: { subfolders, totalPdfs, totalImages, shipmentFiles, selectedExcel },
    pdfGroundTruth,
    importResults,
    importResults2,
    counts: { before: beforeCounts, afterFirst, afterSecond },
    pdfSamples,
    identifiers,
    imageDetails,
    shipmentResult,
    unmatched,
    matchSamples,
    rematchResult,
    receiving,
    finalCounts: getDbCounts(db),
  };

  fs.writeFileSync(path.join(PROJECT_ROOT, 'real-data-test-output.json'), JSON.stringify(report, null, 2));
  console.log('DONE', JSON.stringify(report.finalCounts));
  closeDb();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
