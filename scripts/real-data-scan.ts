/**
 * Read-only scan of real order/shipment dirs → masked match matrix.
 * Does not write to DB or git private data.
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const ORDER_ROOT = path.join('C:\\Users\\HP\\Desktop\\JC SYSTEM 订单', '订单');
const SHIPMENT_ROOT = 'C:\\Users\\HP\\Desktop\\JC SYSTEM 海运';
const PROJECT_ROOT = path.resolve(__dirname, '..');

function maskTracking(v: string): string {
  const s = v.trim();
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}${'*'.repeat(Math.min(s.length - 8, 8))}${s.slice(-4)}`;
}

function sha256File(p: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function walkPdfs(root: string): string[] {
  const results: string[] = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.name.toLowerCase().endsWith('.pdf')) results.push(full);
    }
  }
  return results;
}

function walkExcels(root: string): string[] {
  const results: string[] = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (/\.(xlsx|xls|csv)$/i.test(e.name)) results.push(full);
    }
  }
  return results;
}

function parentKey(pdfPath: string): string {
  const rel = path.relative(ORDER_ROOT, pdfPath);
  const parts = rel.split(path.sep);
  return parts.length > 1 ? parts[0] : path.dirname(rel);
}

async function main() {
  const { parsePdfBuffer } = await import('../lib/pdf-parser');
  const { parseShipmentExcelBuffer } = await import('../lib/shipment-parser');
  const { normalizeTracking } = await import('../lib/tracking');

  const pdfPaths = walkPdfs(ORDER_ROOT);
  const excelPaths = walkExcels(SHIPMENT_ROOT);

  const orderParents = new Map<
    string,
    {
      pdfs: number;
      orders: number;
      products: number;
      identifiers: Set<string>;
      missingOrderNo: number;
      parseFailed: number;
    }
  >();

  let parseOk = 0;
  let parseFail = 0;

  for (const pdfPath of pdfPaths) {
    const key = parentKey(pdfPath);
    if (!orderParents.has(key)) {
      orderParents.set(key, {
        pdfs: 0,
        orders: 0,
        products: 0,
        identifiers: new Set(),
        missingOrderNo: 0,
        parseFailed: 0,
      });
    }
    const entry = orderParents.get(key)!;
    entry.pdfs += 1;

    try {
      const doc = await parsePdfBuffer(fs.readFileSync(pdfPath));
      if (doc.parseStatus === 'parse_failed') {
        entry.parseFailed += 1;
        parseFail += 1;
        continue;
      }
      parseOk += 1;
      for (const order of doc.orders) {
        entry.orders += 1;
        if (!order.orderNo) entry.missingOrderNo += 1;
        entry.products += order.items.length;
        for (const id of order.identifiers) {
          entry.identifiers.add(normalizeTracking(id.normalized));
        }
      }
    } catch {
      entry.parseFailed += 1;
      parseFail += 1;
    }
  }

  const shipments: Array<{
    rel: string;
    shipmentNo: string;
    tracking: Set<string>;
    trackingCount: number;
    parseOk: boolean;
    error?: string;
  }> = [];

  for (const excelPath of excelPaths) {
    const buf = fs.readFileSync(excelPath);
    const parsed = parseShipmentExcelBuffer(buf);
    const rel = path.relative(SHIPMENT_ROOT, excelPath);
    if (!parsed.success) {
      shipments.push({
        rel,
        shipmentNo: '',
        tracking: new Set(),
        trackingCount: 0,
        parseOk: false,
        error: parsed.error,
      });
      continue;
    }
    const tracking = new Set(parsed.trackingItems.map((t) => normalizeTracking(t.tracking)));
    shipments.push({
      rel,
      shipmentNo: parsed.shipmentNo,
      tracking,
      trackingCount: tracking.size,
      parseOk: true,
    });
  }

  const matrix: Array<{
    orderParent: string;
    shipmentRel: string;
    shipmentNo: string;
    orderIdCount: number;
    trackingCount: number;
    overlapCount: number;
    matchedOrders: number;
    estimatedProducts: number;
  }> = [];

  for (const [orderParent, orderData] of orderParents) {
    for (const ship of shipments) {
      if (!ship.parseOk) continue;
      const overlap: string[] = [];
      for (const t of ship.tracking) {
        if (orderData.identifiers.has(t)) overlap.push(t);
      }
      matrix.push({
        orderParent,
        shipmentRel: ship.rel,
        shipmentNo: ship.shipmentNo,
        orderIdCount: orderData.identifiers.size,
        trackingCount: ship.trackingCount,
        overlapCount: overlap.length,
        matchedOrders: 0,
        estimatedProducts: 0,
      });
    }
  }

  matrix.sort((a, b) => b.overlapCount - a.overlapCount);

  const best = matrix.find((m) => m.overlapCount > 0);

  const summary = {
    scannedAt: new Date().toISOString(),
    orderParents: orderParents.size,
    pdfTotal: pdfPaths.length,
    parseOk,
    parseFail,
    shipmentFiles: excelPaths.length,
    bestCombo: best ?? null,
    top10: matrix.filter((m) => m.overlapCount > 0).slice(0, 10),
  };

  fs.writeFileSync(path.join(PROJECT_ROOT, 'real-data-scan-output.json'), JSON.stringify(summary, null, 2));

  const lines: string[] = [
    '# Real Data Tracking Match Matrix (Masked)',
    '',
    `Scanned: ${summary.scannedAt}`,
    '',
    '## Order Inventory Summary',
    '',
    `| Metric | Count |`,
    `|--------|------:|`,
    `| Parent folders | ${orderParents.size} |`,
    `| PDF total | ${pdfPaths.length} |`,
    `| Parse OK | ${parseOk} |`,
    `| Parse failed | ${parseFail} |`,
    '',
    '## Shipment Inventory Summary',
    '',
    `| File | Batch | Trackings | Status |`,
    `|------|-------|----------:|--------|`,
  ];

  for (const s of shipments) {
    lines.push(`| ${s.rel} | ${s.shipmentNo || '—'} | ${s.trackingCount} | ${s.parseOk ? 'OK' : s.error} |`);
  }

  lines.push('', '## Top Overlap Combinations (masked)', '');
  lines.push('| Order folder | Shipment Excel | Batch | Overlap | Order IDs | Trackings |');
  lines.push('|--------------|----------------|-------|--------:|----------:|----------:|');

  for (const row of matrix.filter((m) => m.overlapCount > 0).slice(0, 20)) {
    lines.push(
      `| ${row.orderParent} | ${row.shipmentRel} | ${row.shipmentNo} | ${row.overlapCount} | ${row.orderIdCount} | ${row.trackingCount} |`,
    );
  }

  if (!matrix.some((m) => m.overlapCount > 0)) {
    lines.push('', '**NO MATCHING REAL DATA FOUND** — all overlap counts are 0.');
  }

  fs.writeFileSync(path.join(PROJECT_ROOT, 'REAL_DATA_MATCH_MATRIX.md'), lines.join('\n'));
  console.log('SCAN DONE', JSON.stringify({ best: best?.overlapCount, parents: orderParents.size }));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
