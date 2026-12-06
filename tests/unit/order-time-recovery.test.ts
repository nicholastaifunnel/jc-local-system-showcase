import { describe, expect, it } from 'vitest';
import {
  classifyOrderTimeRecovery,
  deduplicatePdfCandidateInputs,
  extractPdfInternalShippedAt,
  type CandidateDocumentInput,
  type DocumentAnalysis,
} from '@/lib/order-time-recovery';

const order = {
  id: 1,
  document_id: 10,
  order_no_original: '5120000000000000001',
  order_no_normalized: '5120000000000000001',
  ordered_at: '2026-07-23',
};

function analysis(options: {
  id?: number;
  storedPath?: string;
  absolutePath?: string;
  realPath?: string | null;
  fileIdentity?: string | null;
  sourceHash?: string | null;
  pageCount?: number | null;
  exists?: boolean;
  hashMatches?: boolean;
  parseError?: string | null;
  parserStatus?: 'success' | 'parse_failed' | null;
  orderNo?: string;
  orderedAt?: string | null;
  parserResultHash?: string;
  warnings?: string[];
  parsedOrders?: DocumentAnalysis['parsedOrders'];
} = {}): DocumentAnalysis {
  const id = options.id ?? 10;
  const storedPath = options.storedPath ?? `files/pdfs/source-${id}.pdf`;
  const absolutePath = options.absolutePath ?? `C:\\jc-local-system\\data\\${storedPath.replace(/\//g, '\\')}`;
  const exists = options.exists ?? true;
  const parseError = options.parseError ?? null;
  return {
    document: {
      id,
      original_filename: storedPath.split('/').at(-1) ?? `source-${id}.pdf`,
      stored_path: storedPath,
      sha256: options.sourceHash ?? `hash-${id}`,
      imported_at: '2026-07-23 10:00:00',
      source_subfolder: `订单 - Copy (${id})`,
      parse_status: 'success',
      parse_error: null,
      parser_version: 'deterministic-parser-v11',
    },
    absolutePath,
    realPath: options.realPath === undefined ? absolutePath : options.realPath,
    normalizedPathKey: absolutePath.toLowerCase(),
    fileIdentity: options.fileIdentity === undefined ? `1:${id}` : options.fileIdentity,
    exists,
    sizeBytes: exists ? 1234 : null,
    createdAt: exists ? '2026-07-23T10:00:00.000Z' : null,
    modifiedAt: exists ? '2026-07-23T10:00:00.000Z' : null,
    sourceHash: options.sourceHash === undefined ? `hash-${id}` : options.sourceHash,
    hashMatches: options.hashMatches ?? true,
    pageCount: options.pageCount === undefined ? 1 : options.pageCount,
    parserVersion: 'deterministic-parser-v11',
    currentParserStatus: options.parserStatus ?? (parseError ? 'parse_failed' : 'success'),
    parseError,
    rawOrderTimePresent: true,
    parsedOrders: options.parsedOrders ?? [{
      orderNo: options.orderNo ?? order.order_no_original,
      orderedAt: options.orderedAt === undefined ? '2026-07-23 08:15:00' : options.orderedAt,
      shippedAt: null,
      pdfInternalShippedAt: '2026-07-24 11:00:00',
      warnings: options.warnings ?? [],
      itemCount: 2,
      parserResultHash: options.parserResultHash ?? 'same-parser-result',
    }],
  };
}

function candidate(
  value: DocumentAnalysis,
  includedBecause = '当前 parser 从已登记受管理 PDF 解析到该订单号',
): CandidateDocumentInput {
  return { analysis: value, includedBecause: [includedBecause] };
}

function classify(candidates: CandidateDocumentInput[], duplicateDatabaseOrder = false) {
  return classifyOrderTimeRecovery({
    order,
    duplicateDatabaseOrder,
    candidateDocuments: candidates,
  });
}

describe('order time recovery candidate identity', () => {
  it('records the PDF-visible shipment time without treating it as the order time', () => {
    const text = `
      交易订单号：5120000000000000001
      下单时间：2026-07-23 08:15:00
      发货时间：2026/07/24 11:00:00
    `;
    expect(extractPdfInternalShippedAt(text, order.order_no_original, 1))
      .toBe('2026-07-24 11:00:00');
  });

  it('deduplicates the same absolute path added twice', () => {
    const value = analysis();
    expect(deduplicatePdfCandidateInputs([candidate(value), candidate(value)])).toHaveLength(1);
  });

  it('deduplicates Windows paths that differ only by case or slash style', () => {
    const first = analysis({
      id: 10,
      absolutePath: 'C:\\JC-LOCAL-SYSTEM\\data\\files\\pdfs\\Order.PDF',
      realPath: null,
      fileIdentity: null,
    });
    const second = analysis({
      id: 11,
      absolutePath: 'c:/jc-local-system/data/files/pdfs/order.pdf',
      realPath: null,
      fileIdentity: null,
    });
    expect(deduplicatePdfCandidateInputs([candidate(first), candidate(second)])).toHaveLength(1);
  });

  it('deduplicates symlink or junction aliases that resolve to the same real path', () => {
    const first = analysis({
      id: 10,
      absolutePath: 'C:\\links\\source.pdf',
      realPath: 'C:\\data\\files\\pdfs\\source.pdf',
      fileIdentity: '1:99',
    });
    const second = analysis({
      id: 11,
      absolutePath: 'C:\\data\\files\\pdfs\\source.pdf',
      realPath: 'c:\\DATA\\files\\pdfs\\SOURCE.pdf',
      fileIdentity: '1:99',
    });
    const groups = deduplicatePdfCandidateInputs([candidate(first), candidate(second)]);
    expect(groups).toHaveLength(1);
    expect(groups[0].registrations.map((item) => item.analysis.document.id)).toEqual([10, 11]);
  });
});

describe('order time recovery classification', () => {
  it('treats one two-page PDF as one exact candidate file', () => {
    const row = classify([candidate(analysis({ pageCount: 2 }))]);
    expect(row.classification).toBe('RECOVERABLE_EXACT');
    expect(row.candidateFileCount).toBe(1);
    expect(row.reason).toContain('2 页');
  });

  it('classifies separate byte-identical PDF files as identical copies', () => {
    const row = classify([
      candidate(analysis({ id: 10, sourceHash: 'identical' })),
      candidate(analysis({ id: 11, sourceHash: 'identical' })),
    ]);
    expect(row.classification).toBe('DUPLICATE_PDF_COPIES_IDENTICAL');
    expect(row.recoveredOrderedAt).toBe('2026-07-23 08:15:00');
  });

  it('classifies different bytes with the same order, time, and parser result as same-time copies', () => {
    const row = classify([
      candidate(analysis({ id: 10, sourceHash: 'first' })),
      candidate(analysis({
        id: 11,
        sourceHash: 'second',
        storedPath: 'files/pdfs/订单详情预览 (1).pdf',
      })),
    ]);
    expect(row.classification).toBe('DUPLICATE_PDF_COPIES_SAME_ORDER_TIME');
    expect(row.candidateFileCount).toBe(2);
  });

  it('does not treat different filenames as a time conflict', () => {
    const row = classify([
      candidate(analysis({ id: 10, storedPath: 'files/pdfs/订单详情预览.pdf' })),
      candidate(analysis({ id: 11, storedPath: 'files/pdfs/5120000000000000001.pdf' })),
    ]);
    expect(row.classification).toBe('DUPLICATE_PDF_COPIES_SAME_ORDER_TIME');
  });

  it('recovers from one valid PDF plus one damaged duplicate', () => {
    const row = classify([
      candidate(analysis({ id: 10 })),
      candidate(analysis({
        id: 11,
        sourceHash: null,
        hashMatches: false,
        parseError: 'PDF 无可用文字层',
        parsedOrders: [],
      })),
    ]);
    expect(row.classification).toBe('RECOVERABLE_WITH_INVALID_DUPLICATE');
  });

  it('blocks two valid PDFs with different order times', () => {
    const row = classify([
      candidate(analysis({ id: 10, orderedAt: '2026-07-23 08:15:00' })),
      candidate(analysis({ id: 11, orderedAt: '2026-07-23 09:15:00' })),
    ]);
    expect(row.classification).toBe('MULTIPLE_PDFS_CONFLICTING_ORDER_TIME');
  });

  it('blocks a candidate that resolves to another order ID', () => {
    const row = classify([
      candidate(analysis({ id: 10 })),
      candidate(
        analysis({ id: 11, orderNo: '5129999999999999999' }),
        '订单当前 document_id 绑定',
      ),
    ]);
    expect(row.classification).toBe('MULTIPLE_PDFS_ORDER_ID_CONFLICT');
  });

  it('requires review when same-time PDF parser results differ', () => {
    const row = classify([
      candidate(analysis({ id: 10, parserResultHash: 'first' })),
      candidate(analysis({ id: 11, parserResultHash: 'second' })),
    ]);
    expect(row.classification).toBe('MULTIPLE_PDFS_REQUIRES_REVIEW');
  });

  it('preserves the existing single-candidate safety classifications', () => {
    expect(classify([], true).classification).toBe('DUPLICATE_DATABASE_ORDER');
    expect(classify([]).classification).toBe('PDF_NOT_FOUND');
    expect(classify([
      candidate(analysis({ orderNo: 'wrong' }), '订单当前 document_id 绑定'),
    ]).classification).toBe('ORDER_NUMBER_MISMATCH');
    expect(classify([
      candidate(analysis({ orderedAt: '2026-07-23', warnings: ['ORDER_TIME_MISSING'] })),
    ]).classification).toBe('ORDER_TIME_NOT_FOUND');
    expect(classify([
      candidate(analysis({ warnings: ['MULTIPLE_ORDER_TIMES'] })),
    ]).classification).toBe('MULTIPLE_ORDER_TIMES');
    expect(classify([
      candidate(analysis({ orderedAt: '2026-07-24 08:15:00' })),
    ]).classification).toBe('DATE_MISMATCH');
    expect(classify([
      candidate(analysis({ parseError: 'PDF 无可用文字层', parsedOrders: [] })),
    ]).classification).toBe('PDF_TEXT_INVALID');
    expect(classify([
      candidate(analysis({ orderedAt: null })),
    ]).classification).toBe('UNSUPPORTED_FORMAT');
  });
});
