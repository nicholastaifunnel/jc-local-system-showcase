import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import {
  runOrderTimeRecoveryDryRun,
  type DocumentAnalysis,
  type DocumentRecord,
} from '@/lib/order-time-recovery';

function fakeAnalysis(document: DocumentRecord): DocumentAnalysis {
  const absolutePath = `C:\\test-data\\${document.stored_path.replace(/\//g, '\\')}`;
  return {
    document,
    absolutePath,
    realPath: absolutePath,
    normalizedPathKey: absolutePath.toLowerCase(),
    fileIdentity: `1:${document.id}`,
    exists: true,
    sizeBytes: document.id === 1 ? 2000 : 1800,
    createdAt: '2026-07-23T10:00:00.000Z',
    modifiedAt: '2026-07-23T10:00:00.000Z',
    sourceHash: document.sha256,
    hashMatches: true,
    pageCount: document.id === 1 ? 2 : 1,
    parserVersion: 'deterministic-parser-v11',
    currentParserStatus: 'success',
    parseError: null,
    rawOrderTimePresent: true,
    parsedOrders: [{
      orderNo: '5120000000000000001',
      orderedAt: '2026-07-23 08:15:00',
      shippedAt: '2026-07-24 11:00:00',
      pdfInternalShippedAt: '2026-07-24 11:00:00',
      warnings: [],
      itemCount: 2,
      parserResultHash: 'same-parser-result',
    }],
  };
}

describe('order time recovery read-only integration', () => {
  it('uses only registered source_documents and performs no database writes', async () => {
    const db = new Database(':memory:');
    db.exec(`
      CREATE TABLE source_documents (
        id INTEGER PRIMARY KEY,
        original_filename TEXT NOT NULL,
        stored_path TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        imported_at TEXT,
        source_subfolder TEXT,
        parse_status TEXT NOT NULL,
        parse_error TEXT,
        parser_version TEXT
      );
      CREATE TABLE orders (
        id INTEGER PRIMARY KEY,
        document_id INTEGER NOT NULL,
        order_no_original TEXT NOT NULL,
        order_no_normalized TEXT NOT NULL,
        ordered_at TEXT
      );
    `);
    db.prepare(`
      INSERT INTO source_documents
        (id, original_filename, stored_path, sha256, source_subfolder, parse_status, parser_version)
      VALUES
        (1, '订单详情预览.pdf', 'files/pdfs/first.pdf', 'first-hash', '订单 - Copy (1)', 'success', 'deterministic-parser-v10'),
        (2, '5120000000000000001.pdf', 'files/pdfs/second.pdf', 'second-hash', '系统订单 1', 'success', 'deterministic-parser-v11')
    `).run();
    db.prepare(`
      INSERT INTO orders
        (id, document_id, order_no_original, order_no_normalized, ordered_at)
      VALUES
        (1, 1, '5120000000000000001', '5120000000000000001', '2026-07-23')
    `).run();
    const beforeChanges = db.prepare('SELECT total_changes() AS count').get() as { count: number };
    const beforeRows = db.prepare('SELECT * FROM orders').all();

    const report = await runOrderTimeRecoveryDryRun({
      db,
      databasePath: 'C:\\test-data\\test.db',
      dataRoot: 'C:\\test-data',
      analyzeRegisteredDocument: async (document) => fakeAnalysis(document),
    });

    expect(report.totalRealOrders).toBe(1);
    expect(report.recoverableTotal).toBe(1);
    expect(report.blockingTotal).toBe(0);
    expect(report.status).toBe('READY_FOR_ORDER_TIME_BACKFILL_APPROVAL');
    expect(report.rows[0].classification).toBe('DUPLICATE_PDF_COPIES_SAME_ORDER_TIME');
    expect(report.rows[0].candidatePdfs).toHaveLength(2);
    expect(report.rows[0].candidatePdfs?.[0].pageCount).toBe(2);
    expect(report.searchScope.discoveryMethod).toBe('REGISTERED_SOURCE_DOCUMENTS_ONLY');
    expect(report.searchScope.filesystemCrawl).toBe(false);
    expect(report.searchScope.directScopes.fixtures).toBe(false);
    expect(report.searchScope.directScopes.tests).toBe(false);
    expect(report.searchScope.directScopes.reports).toBe(false);
    expect(report.searchScope.directScopes.temp).toBe(false);
    expect(db.prepare('SELECT * FROM orders').all()).toEqual(beforeRows);
    expect((db.prepare('SELECT total_changes() AS count').get() as { count: number }).count)
      .toBe(beforeChanges.count);
    db.close();
  });
});
