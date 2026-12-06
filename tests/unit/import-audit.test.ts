import { describe, expect, it } from 'vitest';
import { auditImportResult, classifyImportDiagnostic, explainImportWarning } from '@/lib/import-audit';
import type { ParsedDocument } from '@/lib/pdf-parser';

function parsedDoc(): ParsedDocument {
  return {
    parserVersion: 'deterministic-parser-v6',
    parseStatus: 'success',
    parseError: null,
    orderCount: 1,
    totalRmb: 10,
    orderDateMin: null,
    orderDateMax: null,
    shipmentDateMin: null,
    shipmentDateMax: null,
    orders: [
      {
        orderNo: '5110000000000000001',
        orderedAt: null,
        shippedAt: null,
        originalTotalRmb: 10,
        domesticFreightRmb: 0,
        discountRmb: 0,
        waybillNumbers: [],
        logisticsNumbers: [],
        identifiers: [],
        warnings: [],
        items: [
          {
            pdfItemIndex: 1,
            originalName: '商品A',
            originalColor: '红色',
            originalSpec: '大号',
            originalQuantity: 2,
            originalUnitPriceRmb: 5,
            originalLineTotalRmb: 10,
          },
        ],
      },
    ],
  };
}

function fakeDb(products: unknown[]) {
  return {
    prepare(sql: string) {
      return {
        all() {
          if (sql.includes('FROM products')) return products;
          return [];
        },
        get() {
          if (sql.includes('FROM product_images')) return { c: products.length };
          return { c: products.length };
        },
      };
    },
  };
}

describe('import audit classification', () => {
  it('marks a complete duplicate as duplicate_verified', () => {
    const result = auditImportResult(
      {
        subfolderName: '订单 - Copy (16)',
        pdfName: '订单详情预览.pdf',
        pdfFingerprint: 'hash',
        sourcePdfCount: 1,
        sourceImageCount: 1,
        parsed: parsedDoc(),
        existingDocumentId: 1,
        duplicatePdf: true,
      },
      fakeDb([
        {
          pdf_item_index: 1,
          original_name: '商品A',
          original_color: '红色',
          original_spec: '大号',
          original_quantity: 2,
          original_unit_price_rmb: 5,
          original_line_total_rmb: 10,
        },
      ]) as never,
    );

    expect(result.outcomeStatus).toBe('duplicate_verified');
  });

  it('does not verify a duplicate when an expected product is missing', () => {
    const result = auditImportResult(
      {
        subfolderName: '订单 - Copy (16)',
        pdfName: '订单详情预览.pdf',
        pdfFingerprint: 'hash',
        sourcePdfCount: 1,
        sourceImageCount: 1,
        parsed: parsedDoc(),
        existingDocumentId: 1,
        duplicatePdf: true,
      },
      fakeDb([]) as never,
    );

    expect(result.outcomeStatus).toBe('duplicate_partial');
    expect(result.reasonCode).toBe('duplicate_existing_data_incomplete');
  });

  it('classifies parser warnings as needs-review outcomes', () => {
    const doc = parsedDoc();
    doc.orders[0].warnings = ['declared_total_quantity_mismatch:720:360'];

    const result = auditImportResult(
      {
        subfolderName: '订单 - Copy (31)',
        pdfName: '订单详情预览.pdf',
        pdfFingerprint: 'hash',
        sourcePdfCount: 1,
        sourceImageCount: 1,
        parsed: doc,
        documentId: 1,
        warnings: doc.orders[0].warnings,
      },
      fakeDb([
        {
          pdf_item_index: 1,
          original_name: '商品A',
          original_color: '红色',
          original_spec: '大号',
          original_quantity: 2,
          original_unit_price_rmb: 5,
          original_line_total_rmb: 10,
        },
      ]) as never,
    );

    expect(result.outcomeStatus).toBe('imported_with_warnings');
    expect(result.warningMessages[0]).toContain('商品读取不完整');
    expect(result.warningMessages[0]).toContain('720');
  });

  it('translates known warning codes to Chinese', () => {
    expect(explainImportWarning('missing_product_rows_from_pdf')).toContain('系统暂时无法完整读取');
    expect(explainImportWarning('declared_total_quantity_mismatch:260:20')).toContain('260');
    expect(explainImportWarning('declared_total_quantity_mismatch:260:20')).not.toContain('货品总量错误');
    expect(explainImportWarning('source_summary_quantity_mismatch:99:10')).toContain('技术详情');
  });

  it('classifies lineage and discount diagnostics as nonblocking audit details', () => {
    expect(classifyImportDiagnostic('logistics_lineage_incomplete:1,2')).toMatchObject({ severity: 'info', blocking: false, userActionRequired: false });
    expect(classifyImportDiagnostic('discount_missing_defaulted:2')).toMatchObject({ severity: 'info', blocking: false, userActionRequired: false });
    expect(explainImportWarning('logistics_lineage_incomplete:1')).toBe('');
  });
});
