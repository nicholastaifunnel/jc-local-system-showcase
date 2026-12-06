import { ensureAppReady } from '@/lib/startup';
import { getDb, getSetting } from '@/lib/db';
import { formatPdfDownloadName, type PdfDateBasis } from '@/lib/pdf-download-name';
import { jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  ensureAppReady();
  const { searchParams } = new URL(request.url);
  const subfolder = searchParams.get('subfolder')?.trim();
  const parseStatus = searchParams.get('parseStatus')?.trim();
  const search = searchParams.get('search')?.trim();
  const dateFrom = searchParams.get('dateFrom')?.trim();
  const dateTo = searchParams.get('dateTo')?.trim();

  const db = getDb();
  const dateBasis = (getSetting('pdf_date_basis', 'ordered_at') || 'ordered_at') as PdfDateBasis;

  let sql = `
    SELECT sd.id, sd.original_filename, sd.source_subfolder, sd.parse_status, sd.parse_error,
           sd.order_count, sd.total_rmb, sd.imported_at, sd.parser_version,
           sd.order_date_min, sd.order_date_max,
           (SELECT MIN(o.ordered_at) FROM orders o WHERE o.document_id = sd.id) as ordered_at_min,
           (SELECT MAX(o.shipped_at) FROM orders o WHERE o.document_id = sd.id) as shipped_at_max,
           (SELECT COUNT(*) FROM products p WHERE p.document_id = sd.id) as product_count
    FROM source_documents sd
    WHERE 1=1
  `;
  const params: unknown[] = [];

  if (subfolder) {
    sql += ` AND sd.source_subfolder LIKE ?`;
    params.push(`%${subfolder}%`);
  }
  if (parseStatus) {
    sql += ` AND sd.parse_status = ?`;
    params.push(parseStatus);
  }
  if (search) {
    sql += ` AND (sd.original_filename LIKE ? OR sd.source_subfolder LIKE ?)`;
    params.push(`%${search}%`, `%${search}%`);
  }
  if (dateFrom) {
    sql += ` AND date(sd.imported_at) >= date(?)`;
    params.push(dateFrom);
  }
  if (dateTo) {
    sql += ` AND date(sd.imported_at) <= date(?)`;
    params.push(dateTo);
  }

  sql += ` ORDER BY sd.imported_at DESC`;

  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;

  const items = rows.map((row) => ({
    id: row.id,
    originalFilename: row.original_filename,
    sourceSubfolder: row.source_subfolder,
    parseStatus: row.parse_status,
    parseError: row.parse_error,
    orderCount: row.order_count,
    totalRmb: row.total_rmb,
    importedAt: row.imported_at,
    orderDateMin: row.order_date_min,
    orderDateMax: row.order_date_max,
    productCount: row.product_count,
    parserVersion: row.parser_version,
    downloadName: formatPdfDownloadName({
      dateBasis,
      orderedAt: row.ordered_at_min as string | null,
      shippedAt: row.shipped_at_max as string | null,
      importedAt: String(row.imported_at),
      orderCount: Number(row.order_count),
      totalRmb: Number(row.total_rmb),
      orderDateMin: row.order_date_min as string | null,
      orderDateMax: row.order_date_max as string | null,
    }),
  }));

  return jsonOk({ items, count: items.length });
}
