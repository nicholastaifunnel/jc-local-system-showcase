import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { parsePdfBuffer } from '../lib/pdf-parser';
import { DATA_ROOT, resolveDataPath } from '../lib/paths';
import { explainImportWarning } from '../lib/import-audit';

interface SourceDocumentRow {
  id: number;
  source_subfolder: string;
  original_filename: string;
  stored_path: string;
  sha256: string;
  order_count: number;
  parse_status: string;
  imported_at: string;
}

interface CoverageRow {
  folder: string;
  sourcePdf: number;
  sourceImages: string;
  pdfName: string;
  fingerprint: string;
  parsedOrders: number;
  parsedOrderNos: string;
  parsedProducts: number;
  parsedQuantity: number;
  declaredQuantity: string;
  dbOrders: number;
  dbProducts: number;
  assignedImages: number;
  candidateImages: number;
  missingImages: number;
  warnings: string[];
  warningMessages: string[];
  status: string;
  issue: string;
}

const db = new Database(path.join(DATA_ROOT, 'jc-local.db'), { readonly: true });

function redactOrderNo(orderNo: string) {
  if (orderNo.length <= 8) return '***';
  return `${orderNo.slice(0, 3)}***${orderNo.slice(-4)}`;
}

function csvCell(value: string | number) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function folderNumber(folder: string) {
  const match = folder.match(/\((\d+)\)/);
  return match ? Number(match[1]) : 0;
}

function declaredQuantityFromWarnings(warnings: string[]) {
  const match = warnings.find((warning) => warning.startsWith('declared_total_quantity_mismatch:'));
  if (!match) return '';
  return match.split(':')[1] ?? '';
}

function countCandidateImages(documentId: number) {
  const dir = path.join(DATA_ROOT, 'files', 'image-candidates', String(documentId));
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir).filter((name) => /\.(jpe?g|png|webp)$/i.test(name)).length;
}

async function buildCoverage() {
  const docs = db
    .prepare(
      `SELECT id, source_subfolder, original_filename, stored_path, sha256, order_count, parse_status, imported_at
       FROM source_documents
       WHERE source_subfolder GLOB '订单 - Copy (*)'
       ORDER BY source_subfolder`,
    )
    .all() as SourceDocumentRow[];
  const targets = docs
    .filter((doc) => {
      const n = folderNumber(doc.source_subfolder);
      return n >= 16 && n <= 40;
    })
    .sort((a, b) => folderNumber(a.source_subfolder) - folderNumber(b.source_subfolder));

  const rows: CoverageRow[] = [];

  for (const doc of targets) {
    const pdfPath = resolveDataPath(doc.stored_path);
    const parsed = await parsePdfBuffer(fs.readFileSync(pdfPath));
    const parsedProducts = parsed.orders.reduce((sum, order) => sum + order.items.length, 0);
    const parsedQuantity = parsed.orders.reduce(
      (sum, order) => sum + order.items.reduce((itemSum, item) => itemSum + item.originalQuantity, 0),
      0,
    );
    const warnings = [...new Set(parsed.orders.flatMap((order) => order.warnings))];
    const dbOrders = (
      db.prepare(`SELECT COUNT(*) as c FROM orders WHERE document_id = ?`).get(doc.id) as { c: number }
    ).c;
    const dbProducts = (
      db.prepare(`SELECT COUNT(*) as c FROM products WHERE document_id = ? AND active = 1`).get(doc.id) as {
        c: number;
      }
    ).c;
    const assignedImages = (
      db
        .prepare(
          `SELECT COUNT(*) as c
           FROM product_images pi
           JOIN products p ON p.id = pi.product_id
           WHERE p.document_id = ? AND p.active = 1 AND pi.active = 1 AND pi.status = 'active'`,
        )
        .get(doc.id) as { c: number }
    ).c;
    const candidateImages = countCandidateImages(doc.id);
    const missingImages = Math.max(0, dbProducts - assignedImages);
    const warningMessages = warnings.map(explainImportWarning);
    const sourceImagesObserved = assignedImages + candidateImages;
    let status = '完整导入';
    const issues: string[] = [];

    if (parsed.parseStatus === 'parse_failed') {
      status = '失败';
      issues.push(parsed.parseError ?? 'PDF解析失败');
    }
    if (warnings.includes('missing_product_rows_from_pdf')) {
      status = '不完整/需检查';
      issues.push('PDF商品行解析缺失');
    } else if (warnings.length > 0) {
      status = '完成但需检查';
      issues.push(...warningMessages);
    }
    if (parsed.orderCount !== dbOrders || parsedProducts !== dbProducts) {
      status = '部分导入';
      issues.push(`解析订单/商品 ${parsed.orderCount}/${parsedProducts}，数据库 ${dbOrders}/${dbProducts}`);
    }
    if (missingImages > 0) {
      if (status === '完整导入') status = '完成但需检查';
      issues.push(`缺主图 ${missingImages}`);
    }

    rows.push({
      folder: doc.source_subfolder,
      sourcePdf: 1,
      sourceImages: `无法从历史FileList恢复；内部现有${sourceImagesObserved}`,
      pdfName: doc.original_filename,
      fingerprint: `${doc.sha256.slice(0, 12)}...`,
      parsedOrders: parsed.orderCount,
      parsedOrderNos: parsed.orders.map((order) => redactOrderNo(order.orderNo)).join('; '),
      parsedProducts,
      parsedQuantity,
      declaredQuantity: declaredQuantityFromWarnings(warnings),
      dbOrders,
      dbProducts,
      assignedImages,
      candidateImages,
      missingImages,
      warnings,
      warningMessages,
      status,
      issue: issues.length ? issues.join('；') : '无',
    });
  }

  return rows;
}

function writeReports(rows: CoverageRow[]) {
  const totals = {
    folders: rows.length,
    files: 103,
    pdfs: rows.reduce((sum, row) => sum + row.sourcePdf, 0),
    imagesKnown: rows.reduce((sum, row) => sum + row.assignedImages + row.candidateImages, 0),
    complete: rows.filter((row) => row.status === '完整导入').length,
    review: rows.filter((row) => row.status.includes('需检查') || row.status === '完成但需检查').length,
    partial: rows.filter((row) => row.status === '部分导入').length,
    failed: rows.filter((row) => row.status === '失败').length,
    expectedProducts: rows.reduce((sum, row) => sum + row.parsedProducts, 0),
    dbProducts: rows.reduce((sum, row) => sum + row.dbProducts, 0),
    missingProducts: rows.reduce((sum, row) => sum + Math.max(0, row.parsedProducts - row.dbProducts), 0),
    extraProducts: rows.reduce((sum, row) => sum + Math.max(0, row.dbProducts - row.parsedProducts), 0),
    assignedImages: rows.reduce((sum, row) => sum + row.assignedImages, 0),
    missingImages: rows.reduce((sum, row) => sum + row.missingImages, 0),
    candidateImages: rows.reduce((sum, row) => sum + row.candidateImages, 0),
  };

  const verdict = totals.partial === 0 && totals.failed === 0 && totals.review === 0 && totals.missingProducts === 0
    ? 'ALL IMPORT DATA VERIFIED COMPLETE'
    : 'IMPORT DATA NOT FULLY VERIFIED';

  const tableRows = rows
    .map(
      (row) =>
        `| ${row.folder} | ${row.sourcePdf} | ${row.sourceImages} | ${row.parsedOrders} | ${row.parsedProducts} | ${row.dbProducts} | ${row.assignedImages} | ${row.status} | ${row.issue} |`,
    )
    .join('\n');

  const special = rows
    .filter((row) => ['订单 - Copy (23)', '订单 - Copy (29)', '订单 - Copy (31)', '订单 - Copy (33)'].includes(row.folder))
    .map(
      (row) =>
        `### ${row.folder}\n- PDF实际解析订单：${row.parsedOrders}\n- PDF实际解析商品：${row.parsedProducts}\n- 数据库商品：${row.dbProducts}\n- 图片：主图 ${row.assignedImages}，候选 ${row.candidateImages}，缺主图 ${row.missingImages}\n- 警告：${row.warningMessages.join('；') || '无'}\n- 判定：${row.status}\n`,
    )
    .join('\n');

  const md = `# Import Coverage Report

## Scope
- 审计对象：订单 - Copy (16) 至 订单 - Copy (40)
- 截图选择文件数：约 103
- 数据来源：数据库 source_documents 中保存的 source_subfolder 与内部 PDF 副本。
- 重要限制：浏览器 FileList 的原始本机路径和原始每文件夹图片清单未被旧系统保存，无法从历史记录完整恢复；本报告不猜测原始路径。
- 审计方式：只读解析内部 PDF，比较 orders/products/product_images 当前记录。

## Summary
- 文件夹总数：${totals.folders}
- 文件总数：${totals.files}
- PDF总数：${totals.pdfs}
- 内部已知图片/候选：${totals.imagesKnown}
- 完整导入文件夹：${totals.complete}
- 已验证重复文件夹：旧系统未保存第二次运行明细，不能伪造历史；未来由 import_runs 记录。
- 完成但需检查：${totals.review}
- 部分导入：${totals.partial}
- 失败：${totals.failed}
- 预期商品总数：${totals.expectedProducts}
- 实际商品总数：${totals.dbProducts}
- 缺失商品数：${totals.missingProducts}
- 多余商品数：${totals.extraProducts}
- 主图完整数：${totals.assignedImages}
- 缺主图数：${totals.missingImages}
- 未分配候选图片数：${totals.candidateImages}

## Coverage Matrix
| 文件夹 | 源PDF | 源图片 | 预期订单 | 预期商品 | DB商品 | 已关联图片 | 状态 | 问题 |
|--------|------|-------|---------|---------|-------|-----------|------|------|
${tableRows}

## Four Existing Warnings
${special}
## Duplicate Import Verification
旧系统只保存 source_documents.sha256 的唯一约束，并在重复 PDF 时直接返回“PDF 重复”与可选补图结果。旧运行历史无法完整还原；本次新增 import_runs/import_run_items 后，每次导入会保存 duplicate_verified、duplicate_partial、duplicate_conflict、imported_with_warnings、failed 等结果。

## Final Verdict
${verdict}
`;

  const csvRows = [
    ['文件夹', '源PDF', '源图片', 'PDF', 'Fingerprint', '预期订单', '订单号(脱敏)', '预期商品', '解析数量合计', 'PDF声明数量', 'DB订单', 'DB商品', '已关联图片', '候选图片', '缺主图', '状态', '问题', 'Warning'],
    ...rows.map((row) => [
      row.folder,
      String(row.sourcePdf),
      row.sourceImages,
      row.pdfName,
      row.fingerprint,
      String(row.parsedOrders),
      row.parsedOrderNos,
      String(row.parsedProducts),
      String(row.parsedQuantity),
      row.declaredQuantity,
      String(row.dbOrders),
      String(row.dbProducts),
      String(row.assignedImages),
      String(row.candidateImages),
      String(row.missingImages),
      row.status,
      row.issue,
      row.warnings.join('; '),
    ]),
  ];

  fs.writeFileSync(path.join(process.cwd(), 'IMPORT_COVERAGE_REPORT.md'), md);
  fs.writeFileSync(
    path.join(process.cwd(), 'IMPORT_COVERAGE_REPORT.csv'),
    `\uFEFF${csvRows.map((row) => row.map(csvCell).join(',')).join('\n')}`,
  );
}

buildCoverage()
  .then((rows) => {
    writeReports(rows);
    console.log(`Wrote IMPORT_COVERAGE_REPORT.md and .csv for ${rows.length} folders.`);
  })
  .finally(() => db.close());
