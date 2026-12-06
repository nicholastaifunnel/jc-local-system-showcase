import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import type { StoredOrder } from '../../src/database.js';
import {
  analyzeProductStructure,
  buildPrintDiagnosticUrl,
  expectedDiagnosticProducts,
  printDiagnosticEligible,
  resolvePrintDiagnosticDirectory,
  sanitizeDiagnosticHtml,
  type RawTable
} from '../../src/print-diagnostics.js';
import { duplicatedPrintWFixture } from '../fixtures/duplicated-print-w.js';
import { emptySpecificationPrintFixture } from '../fixtures/empty-specification-print.js';
import type { ProductLine } from '../../src/types.js';

const product = (
  ordinal: number,
  overrides: Partial<ProductLine> = {}
): ProductLine => ({
  lineIndex: ordinal,
  productTitle: `脱敏商品${ordinal}`,
  specification: `颜色：规格${ordinal} 货号: CODE ${ordinal}`,
  quantity: String(ordinal),
  unitPrice: `${ordinal}.00`,
  productStatus: '待收货',
  snapshotUrl: `https://example.test/${ordinal}`,
  imageStatus: 'COMPLETE',
  finalImageFilename: `${ordinal}.jpg`,
  ...overrides
});

const cell = (text: string, rowSpan = 1, colSpan = 1) => ({
  text,
  rowSpan,
  colSpan,
  tag: 'TD',
  className: '',
  id: '',
  data: {}
});

function table(rows: string[][], options: { hiddenRow?: number; splitRow?: number } = {}): RawTable {
  const header = ['序号', '货号', '货品名称', '规格', '数量', '单价'];
  return {
    frameIndex: 0,
    frameUrl: 'https://air.1688.com/app/ctf-page/vm-seller-print/buyer-order-print.html',
    tableIndex: 0,
    className: 'print-products',
    id: 'products',
    hidden: false,
    display: 'table',
    visibility: 'visible',
    ariaHidden: null,
    rows: [
      {
        rowIndex: 0,
        section: 'THEAD',
        text: header.join(' '),
        hidden: false,
        display: 'table-row',
        visibility: 'visible',
        ariaHidden: null,
        directCells: header.map((value) => cell(value)),
        gridCells: header.map((value) => cell(value))
      },
      ...rows.map((values, index) => {
        const cells = values.map((value, cellIndex) =>
          cell(value, options.splitRow === index && cellIndex === 2 ? 2 : 1, cellIndex === 3 ? 2 : 1)
        );
        return {
          rowIndex: index + 1,
          section: 'TBODY' as const,
          text: values.join(' '),
          hidden: options.hiddenRow === index,
          display: options.hiddenRow === index ? 'none' : 'table-row',
          visibility: 'visible',
          ariaHidden: options.hiddenRow === index ? 'true' : null,
          directCells: cells,
          gridCells: cells
        };
      })
    ]
  };
}

const storedOrder = (overrides: Partial<StoredOrder> = {}): StoredOrder => ({
  order_number: '5126636125394042448',
  order_time: '2026-07-29 11:18:46',
  raw_status: '待收货',
  normalized_status: 'READY_TO_COLLECT',
  detail_url: 'https://air.1688.com/app/ctf-page/trade-order-detail/index.html',
  fingerprint: 'fixture',
  revision: 1,
  collection_status: 'REVIEW_REQUIRED',
  product_line_count: 3,
  image_complete_count: 3,
  pdf_status: 'FAILED',
  manifest_status: 'COMPLETE',
  complete: 0,
  possible_jc_import: 0,
  manual_ignored: 0,
  last_error: 'PRINT_PAGE_STRUCTURE_UNKNOWN',
  last_checked_at: '2026-07-31T00:00:00.000Z',
  system_order_number: null,
  system_order_folder: null,
  system_order_completion_status: null,
  handled_status: null,
  handled_source: null,
  ...overrides
});

describe('sanitized print diagnostics', () => {
  it('removes scripts, handlers, URLs, tokens, phones and private attributes without removing the order ID', () => {
    const orderId = '5126636125394042448';
    const html = `<html><body data-token="secret"><script>cookie="private"</script>
      <a href="https://example.test/?token=secret" onclick="steal()">订单 ${orderId}</a>
      <p>电话：13812345678</p><p>地址：[REDACTED_ADDRESS]</p></body></html>`;
    const sanitized = sanitizeDiagnosticHtml(html, orderId);
    expect(sanitized).toContain(orderId);
    expect(sanitized).toContain('[REDACTED_PHONE]');
    expect(sanitized).not.toMatch(/<script|onclick|13812345678|data-token=|href=/i);
  });

  it('records the exact expected-three/detected-four and duplicate difference', () => {
    const products = [product(1), product(2), product(3)];
    const expected = expectedDiagnosticProducts(products);
    const rows = expected.map((entry) => [
      String(entry.ordinal),
      entry.itemCode,
      entry.productTitle,
      entry.specification,
      entry.quantity,
      `${entry.ordinal}.00`
    ]);
    rows.push([...rows[1]!]);
    const result = analyzeProductStructure([table(rows)], products);
    expect(result.visibleDetectedPrintProducts).toHaveLength(4);
    expect(result.mismatchReasons).toContain('EXPECTED_3_DETECTED_4');
    expect(result.mismatchReasons).toContain('DUPLICATE_PRINT_PRODUCT');
    expect(result.detectedPrintProducts.filter((entry) => entry.suspectedDuplicateRow)).toHaveLength(2);
  });

  it('preserves raw placeholders while matching the sanitized three-product diagnostic fixture', () => {
    const rows = emptySpecificationPrintFixture.detectedPrintRows.map((entry) => [
      String(entry.ordinal),
      entry.itemCode,
      entry.productTitle,
      entry.specification,
      entry.quantity,
      entry.unitPrice
    ]);
    const result = analyzeProductStructure(
      [table(rows)],
      emptySpecificationPrintFixture.expectedProducts
    );
    expect(result.expectedProducts).toHaveLength(3);
    expect(result.visibleDetectedPrintProducts).toHaveLength(3);
    expect(result.mismatchReasons).not.toContain('EXPECTED_PRODUCT_NOT_FOUND');
    expect(result.mismatchReasons).toEqual([]);
    expect(result.visibleDetectedPrintProducts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          specification: '--',
          specificationRaw: '--',
          specificationComparable: '',
          signatureRaw: expect.stringContaining('|--|'),
          signatureComparable: expect.not.stringContaining('|--|'),
          signature: expect.not.stringContaining('|--|'),
          comparisonNotes: ['SPECIFICATION_PLACEHOLDER_NORMALIZED'],
          suspectedGiftRow: true,
          matchResult: 'MATCHED',
          mismatchReasons: []
        })
      ])
    );
    expect(result.expectedProducts.every((entry) =>
      entry.specificationRaw === '' &&
      entry.specificationComparable === '' &&
      entry.signatureRaw === entry.signatureComparable
    )).toBe(true);
  });

  it('records the narrow duplicated-W adjustment while matching both sanitized target products', () => {
    const fixture = duplicatedPrintWFixture;
    const rows = fixture.detectedPrintRows.map((entry) => [
      String(entry.ordinal),
      entry.itemCode,
      entry.productTitle,
      entry.specification,
      entry.quantity,
      entry.unitPrice
    ]);
    const result = analyzeProductStructure([table(rows)], fixture.expectedProducts);

    expect(fixture.orderId).toBe('5126829302445006438');
    expect(result.expectedProducts).toHaveLength(2);
    expect(result.visibleDetectedPrintProducts).toHaveLength(2);
    expect(result.mismatchReasons).toEqual([]);
    expect(result.mismatchReasons).not.toContain('EXPECTED_PRODUCT_NOT_FOUND');
    expect(result.visibleDetectedPrintProducts[0]).toMatchObject({
      itemCode: 'G276001',
      specificationRaw: '灯光颜色：汉堡灯 光源功率：1.6WW',
      specificationComparable: '灯光颜色:汉堡灯 光源功率:1.6WW',
      comparisonAdjustment: 'PRINT_DUPLICATED_TRAILING_W',
      comparisonNotes: ['PRINT_DUPLICATED_TRAILING_W'],
      matchResult: 'MATCHED_WITH_PRINT_ARTIFACT_NORMALIZATION',
      mismatchReasons: []
    });
    expect(result.expectedProducts[0]).toMatchObject({
      itemCode: 'G276001',
      specificationRaw: '灯光颜色: 汉堡灯 光源功率: 1.6W',
      comparisonAdjustment: null
    });
    expect(result.visibleDetectedPrintProducts[1]).toMatchObject({
      itemCode: 'H581001',
      specificationRaw: '颜色：蓝色格纹收纳包',
      comparisonAdjustment: null,
      comparisonNotes: [],
      matchResult: 'MATCHED',
      mismatchReasons: []
    });
  });

  it('distinguishes order-only changes from missing, hidden, split and quantity mismatches', () => {
    const products = [product(1), product(2), product(3)];
    const expected = expectedDiagnosticProducts(products);
    const row = (entry: typeof expected[number], quantity = entry.quantity) => [
      String(entry.ordinal), entry.itemCode, entry.productTitle, entry.specification, quantity, '1.00'
    ];
    const reordered = analyzeProductStructure([
      table([row(expected[2]!), row(expected[0]!), row(expected[1]!)])
    ], products);
    expect(reordered.mismatchReasons).toEqual(['ORDER_DIFFERENCE_ONLY']);

    const irregular = analyzeProductStructure([
      table([
        row(expected[0]!),
        row(expected[1]!, '99'),
        ['', '', '', 'continued specification', '3', ''],
        row(expected[2]!)
      ], { hiddenRow: 3, splitRow: 2 })
    ], products);
    expect(irregular.mismatchReasons).toEqual(expect.arrayContaining([
      'EXPECTED_PRODUCT_NOT_FOUND',
      'QUANTITY_MISMATCH',
      'SPLIT_PRODUCT_ROW',
      'HIDDEN_ROW_PRESENT'
    ]));
    expect(irregular.detectedPrintProducts[2]).toMatchObject({
      suspectedBlankContinuationRow: true,
      rowSpan: expect.arrayContaining([2]),
      colSpan: expect.arrayContaining([2])
    });
  });

  it('only enables diagnostics for review PDF failures with an approved print error', () => {
    expect(printDiagnosticEligible(storedOrder(), 'PRODUCT_ORDER_MISMATCH')).toBe(true);
    expect(printDiagnosticEligible(storedOrder({ pdf_status: 'COMPLETE' }), 'PRODUCT_ORDER_MISMATCH')).toBe(false);
    expect(printDiagnosticEligible(storedOrder({ collection_status: 'FAILED' }), 'PRODUCT_ORDER_MISMATCH')).toBe(false);
    expect(printDiagnosticEligible(storedOrder(), 'PDF_EMPTY')).toBe(false);
  });

  it('builds only the validated official print route and resolves only controlled diagnostic folders', () => {
    const config = loadConfig({
      COLLECTOR_DATA_ROOT: 'C:\\fixture\\collector',
      COLLECTOR_1688_BASE_URL: 'https://trade.1688.com'
    });
    expect(buildPrintDiagnosticUrl(config, storedOrder()).toString()).toBe(
      'https://air.1688.com/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=5126636125394042448'
    );
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'diagnostic-dir-'));
    const target = path.join(root, 'diagnostics', '5126636125394042448', 'capture');
    fs.mkdirSync(target, { recursive: true });
    try {
      expect(resolvePrintDiagnosticDirectory(root, target)).toBe(fs.realpathSync.native(target));
      expect(() => resolvePrintDiagnosticDirectory(root, path.dirname(root))).toThrow(
        'LOCAL_DIRECTORY_NOT_ALLOWED'
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
