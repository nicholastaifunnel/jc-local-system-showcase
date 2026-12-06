import { compareOrdersChronologically, getOrderedDate } from './order-chronology';

export type PdfDateBasis = 'ordered_at' | 'shipped_at' | 'imported_at';

export function sortPdfLibraryDocumentsChronologically<
  T extends {
    id: number | string;
    ordered_at_min: string | null;
    order_no_min: string | null;
  },
>(rows: readonly T[]): T[] {
  return [...rows].sort((left, right) => compareOrdersChronologically(
    {
      orderedAt: left.ordered_at_min,
      orderNo: left.order_no_min,
      orderId: left.id,
    },
    {
      orderedAt: right.ordered_at_min,
      orderNo: right.order_no_min,
      orderId: right.id,
    },
  ));
}

export function formatPdfDownloadName(params: {
  dateBasis: PdfDateBasis;
  orderedAt: string | null;
  shippedAt: string | null;
  importedAt: string;
  orderCount: number;
  totalRmb: number;
  orderDateMin: string | null;
  orderDateMax: string | null;
}): string {
  let dateStr = resolveDate(params);
  if (params.orderDateMin && params.orderDateMax && params.orderDateMin !== params.orderDateMax) {
    const min = formatDateOnly(params.orderDateMin);
    const max = formatDateOnly(params.orderDateMax);
    if (min && max && min !== max) {
      dateStr = `${min}至${max}`;
    }
  }

  const rmb = params.totalRmb.toFixed(2);
  return `${dateStr}_${params.orderCount}单_RMB${rmb}.pdf`;
}

function resolveDate(params: {
  dateBasis: PdfDateBasis;
  orderedAt: string | null;
  shippedAt: string | null;
  importedAt: string;
}): string {
  if (params.dateBasis === 'shipped_at') {
    return formatDateOnly(params.shippedAt) || formatDateOnly(params.orderedAt) || formatDateOnly(params.importedAt);
  }
  if (params.dateBasis === 'imported_at') {
    return formatDateOnly(params.importedAt);
  }
  return formatDateOnly(params.orderedAt) || formatDateOnly(params.importedAt);
}

function formatDateOnly(value: string | null): string {
  if (!value) return '';
  const sourceDate = getOrderedDate(value);
  if (sourceDate) return sourceDate;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    const m = value.match(/(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[1]}-${m[2]}-${m[3]}` : value.slice(0, 10);
  }
  return d.toISOString().slice(0, 10);
}

export function dedupeFilename(base: string, existing: string[]): string {
  if (!existing.includes(base)) return base;
  const ext = '.pdf';
  const name = base.endsWith(ext) ? base.slice(0, -4) : base;
  let i = 2;
  while (existing.includes(`${name}_${String(i).padStart(2, '0')}${ext}`)) i += 1;
  return `${name}_${String(i).padStart(2, '0')}${ext}`;
}
