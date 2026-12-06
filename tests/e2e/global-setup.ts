import fs from 'fs';
import path from 'path';
import productionIntegrityGlobalSetup from '../helpers/production-integrity';
import { closeDb, getDb, runMigrations } from '../../lib/db';
import { IMAGE_DIR, ensureDataDirs } from '../../lib/paths';
import { createHotsnetExportFixture } from '../helpers/hotsnet-export-fixture';

function utf16BeHex(value: string): string {
  const bytes = Buffer.alloc(value.length * 2);
  for (let index = 0; index < value.length; index += 1) bytes.writeUInt16BE(value.charCodeAt(index), index * 2);
  return bytes.toString('hex').toUpperCase();
}

function createTextPdf(lines: string[]): Buffer {
  const content = [
    'BT',
    '/F1 9 Tf',
    '40 800 Td',
    '12 TL',
    ...lines.flatMap((line) => [`<${utf16BeHex(line)}> Tj`, 'T*']),
    'ET',
  ].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(content, 'ascii')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [6 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /FontDescriptor 7 0 R /DW 1000 >>',
    '<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 80 >>',
  ];
  let pdf = '%PDF-1.4\n%JC-E2E\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

function fixturePdf(orderNo: string, itemCount: number): Buffer {
  const lines = [
    `交易订单号：${orderNo} 下单时间：2026-08-01 10:00:00`,
    '序号 货号 货品名称 规格 数量 单价 优惠（元） 金额（元）',
    ...Array.from({ length: itemCount }, (_, index) =>
      `${index + 1} TEST-${index + 1} E2E测试商品${index + 1} 颜色：款式${index + 1} 1 10.00 元/件 0.00 10.00`,
    ),
    `货品合计：${itemCount * 10}.00 元`,
    '运费：0.00 元',
    `实付款：${itemCount * 10}.00 元`,
    `货品总量：${itemCount}`,
    '优惠：0.00 元',
  ];
  return createTextPdf(lines);
}

function createSystemOrderSourceFixtures(): void {
  const root = process.env.JC_SYSTEM_ORDER_IMPORT_ROOT;
  if (!root) throw new Error('E2E requires an isolated JC_SYSTEM_ORDER_IMPORT_ROOT.');
  const fixtures = [
    { folder: '系统订单 1', pdf: 'fixture-order-1.pdf', orderNo: '5990000000000000001', images: ['1.jpg'] },
    { folder: '系统订单 2', pdf: 'fixture-order-2.pdf', orderNo: '5990000000000000002', images: ['1.jpg', '2.jpg'] },
  ];
  for (const fixture of fixtures) {
    const folderPath = path.join(root, fixture.folder);
    fs.mkdirSync(folderPath, { recursive: true });
    fs.writeFileSync(path.join(folderPath, fixture.pdf), fixturePdf(fixture.orderNo, fixture.images.length));
    for (const image of fixture.images) {
      fs.writeFileSync(path.join(folderPath, image), `isolated-${fixture.folder}-${image}`);
    }
  }
}

export default async function setupE2eDatabase() {
  const verifyProductionUnchanged = productionIntegrityGlobalSetup();
  // Playwright creates a fresh temp root per invocation. Do not unlink an
  // already-open SQLite handle on Windows; migrations are idempotent.
  closeDb();
  ensureDataDirs();
  runMigrations();
  createSystemOrderSourceFixtures();

  const db = getDb();
  const document = db
    .prepare(
      `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status, order_count, parser_version)
       VALUES ('e2e-fixture.pdf', 'files/pdfs/e2e-fixture.pdf', 'e2e-fixture', 'success', 1, 'deterministic-parser-v7')`,
    )
    .run();
  const documentId = Number(document.lastInsertRowid);
  const order = db
    .prepare(
      `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
       VALUES (?, '5119000000000000001', '5119000000000000001', 20, 1.6)`,
    )
    .run(documentId);
  const orderId = Number(order.lastInsertRowid);
  const productIds: number[] = [];
  for (const [index, name, shortName, color, spec] of [
    [1, 'E2E 测试商品一', '测试商品一', '', '规格: E2E'],
    [2, 'E2E 测试商品二', '测试商品二', '', '规格: E2E'],
    [
      3,
      '新款卡通3D立体浮雕叠叠乐贴纸创意儿童手工装饰粘贴解压桌面摆件',
      '叠叠乐短名',
      '星空漫游家',
      '颜色：星空漫游家',
    ],
    [
      4,
      '艺蓝169.0造景贴纸草原农场3d立体微缩场景贴纸diy解压手账贴画',
      '造景贴纸短名',
      '丰收农场（169.0）高透亮膜',
      '颜色：丰收农场（169.0）高透亮膜',
    ],
  ] as const) {
    const product = db.prepare(
      `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
        original_quantity, original_unit_price_rmb, original_line_total_rmb, short_name, short_name_status,
        current_quantity, source_type, active)
       VALUES (?, ?, ?, ?, ?, ?, 1, 10, 10, ?, 'success', 1, 'import', 1)`,
    ).run(orderId, documentId, index, name, color, spec, shortName);
    productIds.push(Number(product.lastInsertRowid));
  }
  const shipment = db
    .prepare(`INSERT INTO shipments (shipment_no, display_name, next_product_code) VALUES ('E2E-SHIP-001', 'E2E 海运', 'E2E001')`)
    .run();
  const shipmentId = Number(shipment.lastInsertRowid);
  db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id) VALUES (?, ?, ?)`)
    .run(shipmentId, productIds[0], orderId);
  fs.mkdirSync(IMAGE_DIR, { recursive: true });
  fs.writeFileSync(path.join(IMAGE_DIR, 'e2e-placeholder.jpg'), 'e2e-image');
  closeDb();

  await createHotsnetExportFixture({
    codes: ['E2E-ONLY-MISSING'],
    missingCodes: ['E2E-ONLY-MISSING'],
    inactiveProducts: true,
    existingShipment: { id: shipmentId, shipmentNo: 'E2E-SHIP-001' },
  });

  await createHotsnetExportFixture({
    codes: [
      ...Array.from({ length: 201 }, (_, index) => `E2E${String(index + 1).padStart(3, '0')}`),
      'E2E-AUTH',
      'E2E-UNVERIFIED',
    ],
    missingCodes: ['E2E201'],
    inactiveProducts: true,
    existingShipment: { id: shipmentId, shipmentNo: 'E2E-SHIP-001' },
  });

  return async () => verifyProductionUnchanged();
}
