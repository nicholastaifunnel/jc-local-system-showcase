import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCollectorServer } from '../../src/server.js';

interface StatusResponseOrder {
  order_number: string;
  diagnostic_eligible: boolean;
  diagnostic_error: string | null;
  diagnostic_result: null;
}

async function availablePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('TEST_PORT_NOT_AVAILABLE');
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}

describe('collector status print diagnostic workload', () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'status-policy-workload-'));
  const systemOrderRoot = path.join(dataRoot, 'system-orders');
  const previous = new Map<string, string | undefined>();
  let fixture: Awaited<ReturnType<typeof startCollectorServer>>;
  let baseUrl = '';

  beforeAll(async () => {
    const port = await availablePort();
    const env = {
      '1688_COLLECTOR_PORT': String(port),
      COLLECTOR_DATA_ROOT: dataRoot,
      SYSTEM_ORDER_ROOT: systemOrderRoot,
      COLLECTOR_1688_BASE_URL: 'http://127.0.0.1:3868',
      COLLECTOR_HEADLESS: '1',
      COLLECTOR_DISABLE_SHELL_OPEN: '1',
      COLLECTOR_TEST_MODE: '1',
      COLLECTOR_BUILD_COMMIT: 'status-policy-workload-test'
    };
    for (const [key, value] of Object.entries(env)) {
      previous.set(key, process.env[key]);
      process.env[key] = value;
    }
    fs.mkdirSync(systemOrderRoot, { recursive: true });
    fixture = await startCollectorServer();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await fixture?.close();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  it('keeps the 604-order status response bounded and preserves per-order error semantics', async () => {
    const database = fixture.database;
    const orderCount = 604;
    const eventCount = 21_047;
    const orderNumbers = Array.from({ length: orderCount }, (_, index) =>
      String(9_000_000_000_000_000_000n + BigInt(index))
    );
    const lastErrors = [
      'PRINT_PAGE_STRUCTURE_UNKNOWN:synthetic',
      'PRODUCT_ORDER_MISMATCH:synthetic',
      'UNLISTED_FAILURE:synthetic',
      null
    ];
    const insertOrder = database.db.prepare(`
      INSERT INTO orders(
        order_number, order_time, raw_status, normalized_status, detail_url,
        collection_status, pdf_status, last_error, last_checked_at
      ) VALUES (?, ?, 'synthetic', 'READY_TO_COLLECT', 'https://example.test/order', ?, ?, ?, ?)
    `);
    const insertEvent = database.db.prepare(`
      INSERT INTO events(run_id, order_number, code, message, created_at)
      VALUES (NULL, ?, ?, ?, '2026-09-25T00:00:00.000Z')
    `);
    const seed = database.db.transaction(() => {
      for (let index = 0; index < orderCount; index += 1) {
        const targetedCase = index < 6;
        const collectionStatus = targetedCase || index % 5 !== 0
          ? 'REVIEW_REQUIRED'
          : 'FAILED';
        const pdfStatus = targetedCase || index % 7 !== 0 ? 'FAILED' : 'COMPLETE';
        const targetedFallbacks = [
          'PRINT_PAGE_STRUCTURE_UNKNOWN:synthetic',
          null,
          'PRODUCT_ORDER_MISMATCH:synthetic',
          'UNLISTED_FAILURE:synthetic',
          'PRINT_PAGE_STRUCTURE_UNKNOWN:synthetic',
          null
        ];
        const lastError = targetedCase ? targetedFallbacks[index] : lastErrors[index % lastErrors.length];
        insertOrder.run(
          orderNumbers[index],
          `2026-09-25 ${String(Math.floor(index / 60) % 24).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}:00`,
          collectionStatus,
          pdfStatus,
          lastError,
          '2026-09-25T00:00:00.000Z'
        );
      }

      const targetedEvents: Array<[number, string, string]> = [
        [0, 'PDF_COLLECTION_FAILED', 'PRODUCT_ORDER_MISMATCH'],
        [0, 'PDF_COLLECTION_FAILED', 'PDF_NO_TEXT_LAYER'],
        [1, 'PDF_COLLECTION_FAILED', 'PRODUCT_ORDER_MISMATCH'],
        [1, 'IMAGE_DOWNLOAD_FAILED', 'PRINT_PAGE_STRUCTURE_UNKNOWN'],
        [2, 'IMAGE_DOWNLOAD_FAILED', 'PRODUCT_ORDER_MISMATCH'],
        [3, 'PDF_COLLECTION_FAILED', 'PDF_NO_TEXT_LAYER']
      ];
      for (const [orderIndex, code, message] of targetedEvents) {
        insertEvent.run(orderNumbers[orderIndex], code, message);
      }

      const generalEventCount = eventCount - targetedEvents.length;
      for (let index = 0; index < generalEventCount; index += 1) {
        const orderIndex = 6 + (index % (orderCount - 6));
        const isPdfFailure = index % 4 === 0;
        const message = index % 3 === 0
          ? 'PRODUCT_ORDER_MISMATCH'
          : index % 3 === 1
            ? 'PRINT_PAGE_STRUCTURE_UNKNOWN'
            : 'PDF_PRODUCT_COUNT_MISMATCH';
        insertEvent.run(
          orderNumbers[orderIndex],
          isPdfFailure ? 'PDF_COLLECTION_FAILED' : 'IMAGE_DOWNLOAD_FAILED',
          message
        );
      }
    });
    seed();

    const orders = database.listOrders();
    const measuredEventCount = Number((database.db.prepare(
      'SELECT COUNT(*) AS count FROM events'
    ).get() as { count: number }).count);
    const reference = orders.map((order) => fixture.collector.printDiagnosticPolicy(order));
    const eventReadExecutions: string[] = [];
    const originalPrepare = database.db.prepare.bind(database.db);
    Object.defineProperty(database.db, 'prepare', {
      configurable: true,
      value: (...parameters: unknown[]) => {
        const sql = parameters[0];
        const statement = Reflect.apply(originalPrepare, database.db, parameters) as object;
        if (typeof sql === 'string' && /\bFROM\s+events\b/i.test(sql)) {
          for (const method of ['get', 'all', 'iterate']) {
            const originalExecution = Reflect.get(statement, method, statement);
            if (typeof originalExecution !== 'function') continue;
            Object.defineProperty(statement, method, {
              configurable: true,
              value: (...bindParameters: unknown[]) => {
                eventReadExecutions.push(method);
                return Reflect.apply(originalExecution, statement, bindParameters);
              }
            });
          }
        }
        return statement;
      }
    });

    const startedAt = performance.now();
    const response = await fetch(`${baseUrl}/api/status`);
    expect(response.status).toBe(200);
    const payload = await response.json() as { orders: StatusResponseOrder[] };
    const elapsedMs = performance.now() - startedAt;
    const actual = payload.orders.map(({ order_number, diagnostic_eligible, diagnostic_error, diagnostic_result }) => ({
      order_number,
      diagnostic_eligible,
      diagnostic_error,
      diagnostic_result
    }));
    const expected = orders.map((order, index) => ({
      order_number: order.order_number,
      diagnostic_eligible: reference[index]?.eligible,
      diagnostic_error: reference[index]?.error,
      diagnostic_result: null
    }));
    const semanticParity = JSON.stringify(actual) === JSON.stringify(expected);
    const policyByOrder = new Map(payload.orders.map((order) => [
      order.order_number,
      order.diagnostic_error
    ] as const));
    console.log(JSON.stringify({
      measurement: 'api-status-workload',
      orderCount: orders.length,
      eventCount: measuredEventCount,
      eventReadExecutionCount: eventReadExecutions.length,
      elapsedMs: Number(elapsedMs.toFixed(2)),
      semanticParity
    }));

    expect(measuredEventCount).toBe(eventCount);
    expect(orders).toHaveLength(orderCount);
    expect(payload.orders).toHaveLength(orderCount);
    expect(semanticParity).toBe(true);
    expect(policyByOrder.get('9000000000000000000')).toBe('PRINT_PAGE_STRUCTURE_UNKNOWN');
    expect(policyByOrder.get('9000000000000000001')).toBe('PRODUCT_ORDER_MISMATCH');
    expect(policyByOrder.get('9000000000000000002')).toBe('PRODUCT_ORDER_MISMATCH');
    expect(policyByOrder.get('9000000000000000003')).toBeNull();
    expect(policyByOrder.get('9000000000000000004')).toBe('PRINT_PAGE_STRUCTURE_UNKNOWN');
    expect(policyByOrder.get('9000000000000000005')).toBeNull();
    expect(eventReadExecutions.length).toBeLessThanOrEqual(1);
  });
});
