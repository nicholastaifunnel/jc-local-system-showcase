import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';
import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb, runMigrations } from '@/lib/db';
import { runExport } from '@/lib/export';
import { readExportImageManifest } from '@/lib/export-image-optimization';
import { IMAGE_DIR } from '@/lib/paths';
import { prepareExportUpload } from '@/lib/hotsnet-uploader/prepare';
import { planLargeJob } from '@/lib/hotsnet-uploader/large-job-store';
import { startDryRun, getRun } from '@/lib/hotsnet-uploader/process-manager';
import { createHotsnetExportFixture, fileSha256 } from '@/tests/helpers/hotsnet-export-fixture';
import { resetTestDatabase } from '@/tests/helpers/db-reset';
import { writeTestJpeg } from '@/tests/helpers/test-images';

async function waitForCompleted(runId: string, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let run = getRun(runId);
  while (run.effectiveState !== 'COMPLETED' && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    run = getRun(runId);
  }
  expect(run.effectiveState).toBe('COMPLETED');
  return run;
}

async function seedExportShipment(options: {
  codes: string[];
  missingCodes?: string[];
  corruptCodes?: string[];
  /** Images large enough to skip JPEG passthrough (force encode path). */
  largeEncodeCodes?: string[];
}) {
  const db = getDb();
  const doc = db
    .prepare(
      `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
       VALUES ('opt-export.pdf', 'files/pdfs/opt-export.pdf', 'opt-export', 'success')`,
    )
    .run();
  const documentId = Number(doc.lastInsertRowid);
  const orderId = Number(
    db
      .prepare(
        `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
         VALUES (?, 'OPT-EX', 'OPT-EX', 10, 1.6)`,
      )
      .run(documentId).lastInsertRowid,
  );
  const shipmentNo = `OPT-${crypto.randomBytes(3).toString('hex')}`;
  const shipmentId = Number(
    db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES (?, '图片优化导出')`).run(shipmentNo)
      .lastInsertRowid,
  );
  fs.mkdirSync(IMAGE_DIR, { recursive: true });
  const missing = new Set(options.missingCodes ?? []);
  const corrupt = new Set(options.corruptCodes ?? []);
  const large = new Set(options.largeEncodeCodes ?? []);
  const originals = new Map<string, { path: string; sha: string; code: string }>();
  for (let index = 0; index < options.codes.length; index += 1) {
    const code = options.codes[index];
    const productId = Number(
      db
        .prepare(
          `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_quantity,
            current_quantity, original_unit_price_rmb, original_line_total_rmb, short_name, short_name_status,
            reference_unit_cost_myr, selling_price_myr, source_type, active)
           VALUES (?, ?, ?, ?, 1, 1, 2, 10, ?, 'completed', 1.5, 2.5, 'import', 1)`,
        )
        .run(orderId, documentId, index + 1, `Opt ${code}`, `Opt ${code}`).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id, restock_status)
       VALUES (?, ?, ?, 'none')`,
    ).run(shipmentId, productId, orderId);
    db.prepare(
      `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity,
        product_code, status, reference_unit_cost_myr)
       VALUES (?, ?, 1, 1, ?, 'confirmed', 1.5)`,
    ).run(shipmentId, productId, code);
    if (missing.has(code)) continue;
    const imageName = `opt-${productId}.jpg`;
    const imagePath = path.join(IMAGE_DIR, imageName);
    if (corrupt.has(code)) {
      fs.writeFileSync(imagePath, Buffer.from('corrupt-image-bytes'));
    } else if (large.has(code)) {
      await writeTestJpeg(imagePath, { width: 2200, height: 1600, quality: 92 });
    } else {
      await writeTestJpeg(imagePath, { width: 800, height: 600, quality: 80 });
    }
    const sha = fileSha256(imagePath);
    originals.set(code, { path: imagePath, sha, code });
    db.prepare(
      `INSERT INTO product_images (product_id, stored_path, original_filename, sha256, status, active)
       VALUES (?, ?, ?, ?, 'active', 1)`,
    ).run(productId, `files/images/${imageName}`, imageName, sha);
  }
  return { shipmentId, shipmentNo, originals };
}

describe('Formal Export image optimization integration (fallback policy)', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
    process.env.HOTSNET_FAKE_ITEM_DELAY_MS = '2';
  });

  it('100 件：90 优化 + 8 fallback + 1 缺图 + 1 无效；prepare 98 件', async () => {
    const codes = Array.from({ length: 100 }, (_, i) => `O${String(i + 1).padStart(3, '0')}`);
    const missingCode = codes[98];
    const corruptCode = codes[99];
    const fallbackCodes = codes.slice(90, 98);
    const { shipmentId, shipmentNo, originals } = await seedExportShipment({
      codes,
      missingCodes: [missingCode],
      corruptCodes: [corruptCode],
      largeEncodeCodes: fallbackCodes,
    });

    const fallbackShaSet = new Set(fallbackCodes.map((code) => originals.get(code)!.sha));
    const originalJpeg = sharp.prototype.jpeg;
    let jpegCalls = 0;
    const jpegSpy = vi.spyOn(sharp.prototype, 'jpeg').mockImplementation(function mockedJpeg(this: unknown, ...args: unknown[]) {
      jpegCalls += 1;
      // Throw for the first 8 jpeg() calls (fallback codes use non-passthrough large images).
      if (jpegCalls <= 8) {
        throw new Error('forced encoder failure');
      }
      return Reflect.apply(originalJpeg, this, args);
    });

    const result = await runExport(shipmentId, shipmentNo);
    jpegSpy.mockRestore();

    expect(result.imageOptimization).toMatchObject({
      readyItems: 98,
      missingImageItems: 1,
      invalidImageItems: 1,
      blockedItems: 0,
      readyOriginalFallbackItems: 8,
      readyOptimizedItems: 90,
    });

    const manifest = readExportImageManifest(path.join(result.exportDir, 'export-image-manifest.json'));
    expect(manifest?.items).toHaveLength(100);
    const fallbackItems = manifest!.items.filter((item) => item.imageStatus === 'READY_ORIGINAL_FALLBACK');
    expect(fallbackItems).toHaveLength(8);
    for (const item of fallbackItems) {
      expect(item.exportSha256).toBe(item.originalSha256);
      expect(fallbackShaSet.has(item.originalSha256!)).toBe(true);
      expect(item.fallbackToOriginal).toBe(true);
    }

    const zip = await JSZip.loadAsync(fs.readFileSync(result.zipPath));
    const imageEntries = Object.keys(zip.files).filter((name) => /^images\//.test(name) && !name.endsWith('/'));
    expect(imageEntries).toHaveLength(98);
    expect(zip.file(`images/${missingCode}.jpg`)).toBeNull();
    expect(zip.file(`images/${corruptCode}.jpg`)).toBeNull();

    for (const entry of originals.values()) {
      expect(fileSha256(entry.path)).toBe(entry.sha);
    }

    const prepared = await prepareExportUpload(
      Number((getDb().prepare(`SELECT MAX(id) AS id FROM export_runs`).get() as { id: number }).id),
    );
    expect(prepared.preflight).toMatchObject({
      readyItems: 98,
      missingImageItems: 1,
      invalidImageItems: 1,
      blockedItems: 0,
    });
    const dry = startDryRun(prepared.prepareId);
    await waitForCompleted(dry.runId);
    expect(dry.selectedProductCodes).toHaveLength(98);
    const plan = planLargeJob({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: dry.selectedProductCodes,
    });
    expect(plan.batchPlan.map((batch) => batch.itemCount)).toEqual([10, 10, 10, 10, 10, 10, 10, 10, 10, 8]);
    expect(plan.itemFailurePolicy).toBe('best-effort-continue');
  });

  it('legacy Export without optimization manifest remains readable', async () => {
    const fixture = await createHotsnetExportFixture({ codes: ['LEG1', 'LEG2'] });
    const before = { ...fixture.hashes };
    const prepared = await prepareExportUpload(fixture.exportRunId);
    expect(prepared.preflight).toMatchObject({ readyItems: 2, missingImageItems: 0, blockedItems: 0 });
    expect(fileSha256(fixture.excelPath)).toBe(before.excel);
    expect(fileSha256(fixture.zipPath)).toBe(before.zip);
    expect(fileSha256(fixture.summaryPath)).toBe(before.summary);
  });
});
