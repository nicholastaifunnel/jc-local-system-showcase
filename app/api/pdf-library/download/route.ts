import fs from 'fs';
import JSZip from 'jszip';
import { ensureAppReady } from '@/lib/startup';
import { getDb, getSetting } from '@/lib/db';
import { resolveDataPath } from '@/lib/paths';
import {
  formatPdfDownloadName,
  dedupeFilename,
  sortPdfLibraryDocumentsChronologically,
  type PdfDateBasis,
} from '@/lib/pdf-download-name';
import { jsonError } from '@/lib/api-utils';

export const runtime = 'nodejs';

interface PdfLibraryBatchRow extends Record<string, unknown> {
  id: number;
  ordered_at_min: string | null;
  order_no_min: string | null;
}

export async function GET(request: Request) {
  ensureAppReady();
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  const idsParam = searchParams.get('ids');

  const db = getDb();
  const dateBasis = (getSetting('pdf_date_basis', 'ordered_at') || 'ordered_at') as PdfDateBasis;

  if (id) {
    const docId = parseInt(id, 10);
    if (!Number.isFinite(docId)) return jsonError('无效 ID');

    const row = db
      .prepare(
        `SELECT sd.*,
                (SELECT MIN(o.ordered_at) FROM orders o WHERE o.document_id = sd.id) as ordered_at_min,
                (SELECT MAX(o.shipped_at) FROM orders o WHERE o.document_id = sd.id) as shipped_at_max
         FROM source_documents sd WHERE sd.id = ?`,
      )
      .get(docId) as Record<string, unknown> | undefined;

    if (!row) return jsonError('文档不存在', 404);

    const absPath = resolveDataPath(String(row.stored_path));
    if (!fs.existsSync(absPath)) return jsonError('PDF 文件缺失', 404);

    const filename = formatPdfDownloadName({
      dateBasis,
      orderedAt: row.ordered_at_min as string | null,
      shippedAt: row.shipped_at_max as string | null,
      importedAt: String(row.imported_at),
      orderCount: Number(row.order_count),
      totalRmb: Number(row.total_rmb),
      orderDateMin: row.order_date_min as string | null,
      orderDateMax: row.order_date_max as string | null,
    });

    const buffer = fs.readFileSync(absPath);
    return new Response(new Uint8Array(buffer), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      },
    });
  }

  const ids = idsParam
    ? idsParam
        .split(',')
        .map((v) => parseInt(v.trim(), 10))
        .filter((v) => Number.isFinite(v))
    : [];

  if (ids.length === 0) return jsonError('缺少 id 或 ids 参数');

  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT sd.*,
              (SELECT MIN(o.ordered_at) FROM orders o WHERE o.document_id = sd.id) as ordered_at_min,
              (SELECT MIN(o.order_no_original) FROM orders o WHERE o.document_id = sd.id) as order_no_min,
              (SELECT MAX(o.shipped_at) FROM orders o WHERE o.document_id = sd.id) as shipped_at_max
       FROM source_documents sd WHERE sd.id IN (${placeholders})`,
    )
    .all(...ids) as PdfLibraryBatchRow[];
  const chronologicalRows = sortPdfLibraryDocumentsChronologically(rows);

  if (chronologicalRows.length === 0) return jsonError('未找到文档', 404);

  const usedNames: string[] = [];
  const zipFiles: Array<{ path: string; name: string }> = [];

  for (const row of chronologicalRows) {
    const absPath = resolveDataPath(String(row.stored_path));
    if (!fs.existsSync(absPath)) continue;

    let name = formatPdfDownloadName({
      dateBasis,
      orderedAt: row.ordered_at_min as string | null,
      shippedAt: row.shipped_at_max as string | null,
      importedAt: String(row.imported_at),
      orderCount: Number(row.order_count),
      totalRmb: Number(row.total_rmb),
      orderDateMin: row.order_date_min as string | null,
      orderDateMax: row.order_date_max as string | null,
    });
    name = dedupeFilename(name, usedNames);
    usedNames.push(name);
    zipFiles.push({ path: absPath, name });
  }

  if (zipFiles.length === 0) return jsonError('PDF 文件缺失', 404);

  const zip = new JSZip();
  for (const file of zipFiles) {
    zip.file(file.name, fs.readFileSync(file.path));
  }
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });

  return new Response(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="pdf-library-${Date.now()}.zip"`,
    },
  });
}
