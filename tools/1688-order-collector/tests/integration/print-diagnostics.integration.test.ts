import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { chromium, type Browser } from 'playwright';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CollectorDatabase } from '../../src/database.js';
import {
  capturePrintDiagnostic,
  collectorDiagnosticDatabaseSnapshot,
  productionDatabaseSnapshot
} from '../../src/print-diagnostics.js';
import type { OrderDetail, ProductLine } from '../../src/types.js';

const orderId = '5126636125394042448';
const products: ProductLine[] = [
  {
    lineIndex: 1,
    productTitle: '诊断商品一',
    specification: '红色 货号: ITEM A',
    quantity: '1',
    unitPrice: '10.00',
    productStatus: '待收货',
    snapshotUrl: 'https://example.test/1',
    imageStatus: 'COMPLETE',
    finalImageFilename: '1.jpg'
  },
  {
    lineIndex: 2,
    productTitle: '诊断商品二',
    specification: '蓝色 货号: ITEM B',
    quantity: '2',
    unitPrice: '20.00',
    productStatus: '待收货',
    snapshotUrl: 'https://example.test/2',
    imageStatus: 'COMPLETE',
    finalImageFilename: '2.jpg'
  },
  {
    lineIndex: 3,
    productTitle: '诊断商品三',
    specification: '绿色 货号: ITEM C',
    quantity: '3',
    unitPrice: '30.00',
    productStatus: '待收货',
    snapshotUrl: 'https://example.test/3',
    imageStatus: 'COMPLETE',
    finalImageFilename: '3.jpg'
  }
];

let root = '';
let browser: Browser | null = null;
let server: http.Server | null = null;
const databases: CollectorDatabase[] = [];

function createProductionDatabase(filename: string): void {
  const db = new Database(filename);
  db.exec('CREATE TABLE orders(id INTEGER PRIMARY KEY); CREATE TABLE products(id INTEGER PRIMARY KEY);');
  db.prepare('INSERT INTO orders(id) VALUES (1)').run();
  db.prepare('INSERT INTO products(id) VALUES (1), (2), (3)').run();
  db.close();
}

function printHtml(kind: string): string {
  if (kind === 'login') return '<!doctype html><h1>请登录</h1>';
  if (kind === 'captcha') return '<!doctype html><h1>安全验证码</h1>';
  if (kind === 'error') return '<!doctype html><h1>订单不存在或无权限</h1>';
  return `<!doctype html><html><head><title>订单详情单</title></head><body>
    <h1>订单详情单</h1><p>交易订单号：${orderId}</p><p>下单时间：2026-07-29 11:18:46</p>
    <table class="cell-info-box buyer"><tbody><tr><td>买家会员名：private-buyer</td>
      <td>收货人：Private Person 电话：13812345678 地址：Private Street 99</td></tr></tbody></table>
    <div id="loading" class="loading">加载中</div>
    <table id="products"><thead><tr><th rowspan="2">序号</th><th>货号</th>
      <th colspan="2">货品名称</th><th>规格</th><th>数量</th><th>单价</th></tr></thead>
      <tbody>
        <tr><td>1</td><td>ITEM A</td><td colspan="2">诊断商品一</td><td>红色</td><td>1</td><td>10.00</td></tr>
        <tr><td>2</td><td>ITEM B</td><td colspan="2">诊断商品二</td><td>蓝色</td><td>2</td><td>20.00</td></tr>
        <tr><td>3</td><td>ITEM C</td><td colspan="2">诊断商品三</td><td>绿色</td><td>3</td><td>30.00</td></tr>
      </tbody></table>
    <table style="display:none"><thead><tr><th>序号</th><th>货号</th><th>货品名称</th><th>规格</th><th>数量</th><th>单价</th></tr></thead>
      <tbody><tr><td>9</td><td>HIDDEN</td><td>隐藏商品</td><td>隐藏</td><td>9</td><td>9</td></tr></tbody></table>
    <p>货品合计：140.00</p><p>实付款：140.00</p><p>买家留言：无</p>
    <script data-token="private-token">
      document.cookie = 'private_cookie=private';
      setTimeout(() => {
        const row = document.querySelector('#products tbody tr:nth-child(2)').cloneNode(true);
        row.querySelector('td').textContent = '4';
        document.querySelector('#products tbody').append(row);
      }, 80);
      setTimeout(() => document.querySelector('#loading').remove(), 150);
    </script>
  </body></html>`;
}

async function startServer(): Promise<number> {
  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(printHtml(url.searchParams.get('kind') ?? 'variant'));
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return (server.address() as { port: number }).port;
}

function prepareCollectorDatabase(filename: string, detailUrl: string): CollectorDatabase {
  const database = new CollectorDatabase(filename);
  databases.push(database);
  const detail: OrderDetail = {
    orderNumber: orderId,
    orderTime: '2026-07-29 11:18:46',
    rawStatus: '待收货',
    normalizedStatus: 'READY_TO_COLLECT',
    detailUrl,
    sellerName: 'fixture',
    freight: '0',
    amountPayable: '140',
    printUrl: '',
    productLines: products
  };
  database.upsertSummary(detail);
  database.applyDetail(detail, 'diagnostic-fixture');
  database.updateCollection(orderId, {
    status: 'REVIEW_REQUIRED',
    imageCompleteCount: 3,
    pdfStatus: 'FAILED',
    manifestStatus: 'COMPLETE',
    complete: false,
    error: 'PRINT_PAGE_STRUCTURE_UNKNOWN'
  });
  database.event('fixture-run', orderId, 'PDF_COLLECTION_FAILED',
    'PRINT_PAGE_STRUCTURE_UNKNOWN:PRODUCT_ORDER_MISMATCH');
  return database;
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'print-diagnostic-integration-'));
  browser = await chromium.launch({ headless: true });
});

afterEach(async () => {
  await browser?.close();
  browser = null;
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = null;
  for (const database of databases.splice(0)) {
    if (database.db.open) database.close();
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe('print diagnostic capture', () => {
  it('exports only a sanitized seven-file package and explains expected three/detected four', async () => {
    const port = await startServer();
    const collectorDbPath = path.join(root, 'collector.db');
    const productionDbPath = path.join(root, 'jc-local.db');
    createProductionDatabase(productionDbPath);
    const database = prepareCollectorDatabase(
      collectorDbPath,
      `http://127.0.0.1:${port}/detail?scenario=variant`
    );
    const order = database.getOrder(orderId)!;
    const collectorBefore = collectorDiagnosticDatabaseSnapshot(database, orderId);
    const productionBefore = productionDatabaseSnapshot(productionDbPath);
    const page = await browser!.newPage();
    const outputRoot = path.join(root, 'runtime', 'diagnostics');
    const result = await capturePrintDiagnostic({
      page,
      order,
      expectedProducts: products,
      requestedUrl: new URL(
        `http://127.0.0.1:${port}/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=${orderId}`
      ),
      outputRoot,
      timeoutMs: 2_000,
      pollIntervalMs: 50,
      collectorDbBefore: collectorBefore,
      productionDbBefore: productionBefore,
      afterSnapshots: () => ({
        collector: collectorDiagnosticDatabaseSnapshot(database, orderId),
        production: productionDatabaseSnapshot(productionDbPath)
      }),
      now: new Date('2026-07-31T06:00:00.000Z')
    });
    expect(result.stable).toBe(true);
    expect(result.mismatchReasons).toEqual(expect.arrayContaining([
      'EXPECTED_3_DETECTED_4',
      'DUPLICATE_PRINT_PRODUCT',
      'HIDDEN_ROW_PRESENT'
    ]));
    const filenames = fs.readdirSync(result.outputDirectory).sort();
    expect(filenames).toEqual([
      'hashes.json',
      'print-product-area.png',
      'product-structure.json',
      'readiness-timeline.json',
      'sanitized-print-page.html',
      'selector-summary.json',
      'summary.json'
    ]);
    expect(filenames.some((name) => /\.(?:pdf|jpe?g|webp)$/i.test(name))).toBe(false);
    const sanitized = fs.readFileSync(
      path.join(result.outputDirectory, 'sanitized-print-page.html'),
      'utf8'
    );
    expect(sanitized).toContain(orderId);
    expect(sanitized).toMatch(/\[REDACTED_(?:BUYER|PHONE)\]/);
    expect(sanitized).not.toMatch(/private-buyer|Private Person|13812345678|Private Street|private-token|private_cookie/i);
    expect(sanitized).not.toContain('<script');
    const allTextDiagnostics = filenames
      .filter((name) => /\.(?:json|html)$/i.test(name))
      .map((name) => fs.readFileSync(path.join(result.outputDirectory, name), 'utf8'))
      .join('\n');
    expect(allTextDiagnostics).not.toMatch(
      /private-buyer|Private Person|13812345678|Private Street|private-token|private_cookie/i
    );
    const structure = JSON.parse(fs.readFileSync(
      path.join(result.outputDirectory, 'product-structure.json'),
      'utf8'
    )) as {
      detectedPrintProducts: Array<{
        rowSpan: number[];
        colSpan: number[];
        hidden: boolean;
        suspectedDuplicateRow: boolean;
      }>;
    };
    expect(structure.detectedPrintProducts.some((entry) => entry.hidden)).toBe(true);
    expect(structure.detectedPrintProducts.some((entry) => entry.colSpan.includes(2))).toBe(true);
    expect(structure.detectedPrintProducts.filter((entry) => entry.suspectedDuplicateRow)).toHaveLength(2);
    const timeline = JSON.parse(fs.readFileSync(
      path.join(result.outputDirectory, 'readiness-timeline.json'),
      'utf8'
    )) as { stable: boolean; timeline: Array<{ detectedProductRows: number; loading: boolean }> };
    expect(timeline.stable).toBe(true);
    expect(timeline.timeline.some((entry) => entry.loading)).toBe(true);
    expect(timeline.timeline.at(-1)).toMatchObject({ detectedProductRows: 4, loading: false });
    const hashes = JSON.parse(fs.readFileSync(
      path.join(result.outputDirectory, 'hashes.json'),
      'utf8'
    )) as {
      collectorDatabase: { unchanged: boolean };
      productionDatabase: { unchanged: boolean };
      rawHtmlStored: boolean;
      pdfGenerated: boolean;
      imagesDownloaded: boolean;
    };
    expect(hashes).toMatchObject({
      collectorDatabase: { unchanged: true },
      productionDatabase: { unchanged: true },
      rawHtmlStored: false,
      pdfGenerated: false,
      imagesDownloaded: false
    });
    expect(collectorDiagnosticDatabaseSnapshot(database, orderId)).toEqual(collectorBefore);
    expect(productionDatabaseSnapshot(productionDbPath)).toEqual(productionBefore);
    await page.close();
  });

  it.each([
    ['login', { loginRequired: true, captcha: false, errorContent: false }],
    ['captcha', { loginRequired: false, captcha: true, errorContent: false }],
    ['error', { loginRequired: false, captcha: false, errorContent: true }]
  ])('records %s pages without claiming readiness', async (kind, expected) => {
    const port = await startServer();
    const collectorDbPath = path.join(root, `collector-${kind}.db`);
    const productionDbPath = path.join(root, `jc-${kind}.db`);
    createProductionDatabase(productionDbPath);
    const database = prepareCollectorDatabase(collectorDbPath, `http://127.0.0.1:${port}/detail`);
    const order = database.getOrder(orderId)!;
    const before = collectorDiagnosticDatabaseSnapshot(database, orderId);
    const productionBefore = productionDatabaseSnapshot(productionDbPath);
    const page = await browser!.newPage();
    const result = await capturePrintDiagnostic({
      page,
      order,
      expectedProducts: products,
      requestedUrl: new URL(
        `http://127.0.0.1:${port}/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=${orderId}&kind=${kind}`
      ),
      outputRoot: path.join(root, 'runtime', 'diagnostics'),
      timeoutMs: 250,
      pollIntervalMs: 40,
      collectorDbBefore: before,
      productionDbBefore: productionBefore,
      afterSnapshots: () => ({
        collector: collectorDiagnosticDatabaseSnapshot(database, orderId),
        production: productionDatabaseSnapshot(productionDbPath)
      }),
      now: new Date(`2026-07-31T06:00:0${kind === 'login' ? 1 : kind === 'captcha' ? 2 : 3}.000Z`)
    });
    expect(result.stable).toBe(false);
    const summary = JSON.parse(fs.readFileSync(result.summaryPath, 'utf8')) as Record<string, unknown>;
    expect(summary).toMatchObject({ ...expected, readiness: 'PAGE_NOT_STABLE', pdfGenerated: false });
    expect(collectorDiagnosticDatabaseSnapshot(database, orderId)).toEqual(before);
    await page.close();
  });
});
