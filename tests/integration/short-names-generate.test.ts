import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetTestDatabase } from '../helpers/db-reset';
import { getDb, runMigrations, setSetting } from '@/lib/db';
import { POST } from '@/app/api/short-names/generate/route';
import { GET as GETShortNames } from '@/app/api/short-names/route';
import { PATCH as PATCHProduct } from '@/app/api/products/[id]/route';
import { getBatchSnapshot } from '@/lib/short-name-batch';

vi.mock('@/lib/deepseek', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/deepseek')>();
  return { ...actual, callDeepSeekForProduct: vi.fn() };
});
import { callDeepSeekForProduct } from '@/lib/deepseek';

const mockedCall = vi.mocked(callDeepSeekForProduct);
const request = (body: object) =>
  new Request('http://localhost/api/short-names/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

function seedPendingProducts(count: number) {
  const db = getDb();
  db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status, order_count, total_rmb)
     VALUES ('p.pdf', 'files/pdfs/p.pdf', 'hash-shortname', 'success', 1, 10)`,
  ).run();
  const doc = db.prepare(`SELECT id FROM source_documents WHERE sha256 = 'hash-shortname'`).get() as { id: number };
  db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, '5110000000000000001', '5110000000000000001', 10, 1.6)`,
  ).run(doc.id);
  const order = db.prepare(`SELECT id FROM orders WHERE document_id = ?`).get(doc.id) as { id: number };
  for (let i = 1; i <= count; i += 1) {
    db.prepare(
      `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
        original_quantity, original_unit_price_rmb, original_line_total_rmb, current_quantity,
        reference_unit_cost_myr, short_name_status, source_type, active)
       VALUES (?, ?, ?, ?, ?, ?, 1, 1, 1, 1, 1, 'pending', 'import', 1)`,
    ).run(order.id, doc.id, i, `商品${i}`, `颜色${i}`, `规格${i}`);
  }
}

async function waitForBatchDone(batchId: number, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const snap = getBatchSnapshot(getDb(), batchId) as Record<string, unknown> | null;
    if (snap && !['queued', 'running', 'stopping'].includes(String(snap.status))) {
      return snap as {
        status: string;
        success_count: number;
        total_count: number;
        final_failed_count: number;
        skipped_changed_count: number;
        cancelled_count: number;
        retry_count: number;
      };
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`batch ${batchId} did not finish`);
}

describe('short-name batch generate API', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
    mockedCall.mockReset();
    setSetting('deepseek_api_key', 'sk-test-key');
    setSetting('deepseek_model', 'deepseek-v4-flash');
  });

  it('does not create a batch without an API key', async () => {
    setSetting('deepseek_api_key', '');
    seedPendingProducts(3);
    const body = await (await POST(request({ action: 'start' }))).json();
    expect(body.skipped).toBe(true);
    expect(getDb().prepare(`SELECT COUNT(*) AS c FROM short_name_batches`).get()).toMatchObject({ c: 0 });
    expect(mockedCall).not.toHaveBeenCalled();
  });

  it('creates one durable batch for all pending and processes with concurrency', async () => {
    seedPendingProducts(7);
    let inflight = 0;
    let maxInflight = 0;
    mockedCall.mockImplementation(async () => {
      inflight += 1;
      maxInflight = Math.max(maxInflight, inflight);
      await new Promise((r) => setTimeout(r, 30));
      inflight -= 1;
      return {
        success: true,
        shortName: '短名-红-大',
        durationMs: 30,
        reasoningContentPresent: false,
        usage: { prompt_tokens: 10, completion_tokens: 5, prompt_cache_hit_tokens: 8, prompt_cache_miss_tokens: 2 },
      };
    });

    const body = await (await POST(request({ action: 'start' }))).json();
    expect(body.batch.total_count).toBe(7);
    const done = await waitForBatchDone(body.batch.id);
    expect(done.success_count).toBe(7);
    expect(mockedCall).toHaveBeenCalledTimes(7);
    expect(maxInflight).toBeGreaterThan(1);
    expect(maxInflight).toBeLessThanOrEqual(4);
    expect(
      (getDb().prepare(`SELECT COUNT(*) as c FROM products WHERE short_name_status='completed'`).get() as { c: number }).c,
    ).toBe(7);
  });

  it('does not start a new batch when nothing is pending', async () => {
    seedPendingProducts(2);
    mockedCall.mockResolvedValue({
      success: true,
      shortName: '短名-红-大',
      durationMs: 1,
      reasoningContentPresent: false,
    });
    const first = await (await POST(request({ action: 'start' }))).json();
    await waitForBatchDone(first.batch.id);
    mockedCall.mockClear();
    const body = await (await POST(request({ action: 'start' }))).json();
    expect(body.batch).toBeNull();
    expect(mockedCall).not.toHaveBeenCalled();
  });

  it('keeps total fixed and does not count retries as failed products', async () => {
    seedPendingProducts(3);
    let calls = 0;
    mockedCall.mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        return {
          success: false,
          error: '429',
          errorCode: 'http_429' as const,
          httpStatus: 429,
          durationMs: 1,
          reasoningContentPresent: false,
        };
      }
      return {
        success: true,
        shortName: '短名-红-大',
        durationMs: 1,
        reasoningContentPresent: false,
      };
    });
    const body = await (await POST(request({ action: 'start' }))).json();
    const done = await waitForBatchDone(body.batch.id);
    expect(done.total_count).toBe(3);
    expect(done.success_count + done.final_failed_count + done.skipped_changed_count + done.cancelled_count).toBe(3);
    expect(done.success_count).toBe(3);
    expect(done.retry_count).toBeGreaterThanOrEqual(1);
    expect(done.final_failed_count).toBe(0);
  });

  it('exposes the latest final failure read-only after the batch is no longer active', async () => {
    seedPendingProducts(1);
    const database = getDb();
    const batch = database.prepare(`INSERT INTO short_name_batches (status, total_count, final_failed_count) VALUES ('completed_with_failures', 1, 1)`).run();
    const batchId = Number(batch.lastInsertRowid);
    database.prepare(`INSERT INTO short_name_batch_items (batch_id, product_id, status, attempt_count, error_code, expected_updated_at, expected_revision, expected_short_name) VALUES (?, 1, 'final_failed', 2, 'SHORT_NAME_EXPLICIT_FACT_REPLACED', '2026-01-01 00:00:00', 0, '')`).run(batchId);
    const response = await GETShortNames();
    const body = await response.json();
    expect(body.activeBatch).toBeNull();
    expect(body.items[0]).toMatchObject({
      latest_batch_id: batchId,
      latest_batch_status: 'final_failed',
      latest_error_code: 'SHORT_NAME_EXPLICIT_FACT_REPLACED',
      short_name_error: '关键规格未通过检查',
    });
    expect(database.prepare(`SELECT short_name_error, updated_at FROM products WHERE id=1`).get()).toMatchObject({ short_name_error: null });
  });

  it('completes the second V2 candidate despite quality failure and allows the existing manual edit workflow', async () => {
    seedPendingProducts(1);
    setSetting('short_name_rule_preset', 'v2_candidate');
    const database = getDb();
    database.prepare(`UPDATE products SET original_name='卡通手提袋', original_color='', original_spec='规格:【大号30*24*12cm】' WHERE id=1`).run();
    const candidates = ['卡通大号手提袋', '卡通大号手提袋-30*24*12cm'];
    mockedCall.mockImplementation(async () => {
      const shortName = candidates[mockedCall.mock.calls.length - 1];
      return { success: true, shortName, finalContent: JSON.stringify({ shortName }), durationMs: 1, reasoningContentPresent: false, finishReason: 'stop' };
    });
    const started = await (await POST(request({ action: 'start' }))).json();
    const done = await waitForBatchDone(started.batch.id);
    expect(done).toMatchObject({ status: 'completed', success_count: 1, final_failed_count: 0, retry_count: 1 });
    expect(mockedCall).toHaveBeenCalledTimes(2);
    expect(mockedCall.mock.calls[1][0].correctionInstruction).toBeTruthy();
    expect(database.prepare(`SELECT short_name,short_name_status,short_name_revision FROM products WHERE id=1`).get())
      .toMatchObject({ short_name: candidates[1], short_name_status: 'completed', short_name_revision: 1 });
    const audit = database.prepare(`SELECT detail_json FROM lightweight_audit_logs WHERE action='short_name_ai_candidate'`).get() as { detail_json: string };
    expect(JSON.parse(audit.detail_json)).toMatchObject({ qualityStatus: 'FAIL', disposition: 'WARNING_ACCEPT', candidateShortName: candidates[1] });
    expect((await (await GETShortNames()).json()).items).toEqual([]);

    const edited = await PATCHProduct(new Request('http://localhost/api/products/1', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shortName: '人工确认的手提袋' }),
    }), { params: Promise.resolve({ id: '1' }) });
    expect(edited.status).toBe(200);
    expect(database.prepare(`SELECT short_name,short_name_status,short_name_revision,original_name,original_spec FROM products WHERE id=1`).get())
      .toMatchObject({ short_name: '人工确认的手提袋', short_name_status: 'completed', short_name_revision: 2, original_name: '卡通手提袋', original_spec: '规格:【大号30*24*12cm】' });
    expect(database.prepare(`SELECT COUNT(*) AS count FROM lightweight_audit_logs WHERE action='short_name_manual_edit'`).get()).toMatchObject({ count: 1 });
    expect((await (await POST(request({ action: 'start' }))).json()).batch).toBeNull();
    expect(mockedCall).toHaveBeenCalledTimes(2);
  });
});
