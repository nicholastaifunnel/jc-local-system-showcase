import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { createBatch, runBatch, tryWriteShortName } from '@/lib/short-name-batch';
import { SHORT_NAME_RULE_PRESETS } from '@/lib/short-name-v2/preset';
import { SHORT_NAME_V2_RULE_METADATA } from '@/lib/short-name-v2/rules';
import { DEFAULT_DEEPSEEK_PROMPT, type DeepSeekCallResult } from '@/lib/deepseek';

const opened: Database.Database[] = [];

function db() {
  const value = new Database(':memory:');
  opened.push(value);
  value.exec(`
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE products (
      id INTEGER PRIMARY KEY, active INTEGER NOT NULL DEFAULT 1, source_type TEXT NOT NULL DEFAULT 'import',
      short_name_status TEXT NOT NULL DEFAULT 'pending', short_name TEXT NOT NULL DEFAULT '', short_name_error TEXT,
      short_name_revision INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
      original_name TEXT NOT NULL DEFAULT '', original_color TEXT NOT NULL DEFAULT '', original_spec TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE short_name_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT NOT NULL DEFAULT 'queued', created_at TEXT NOT NULL DEFAULT (datetime('now')),
      started_at TEXT, finished_at TEXT, total_count INTEGER NOT NULL DEFAULT 0, concurrency INTEGER NOT NULL DEFAULT 4,
      model TEXT NOT NULL DEFAULT '', prompt_hash TEXT NOT NULL DEFAULT '', success_count INTEGER NOT NULL DEFAULT 0,
      final_failed_count INTEGER NOT NULL DEFAULT 0, skipped_changed_count INTEGER NOT NULL DEFAULT 0, cancelled_count INTEGER NOT NULL DEFAULT 0,
      retry_count INTEGER NOT NULL DEFAULT 0, waiting_count INTEGER NOT NULL DEFAULT 0, running_count INTEGER NOT NULL DEFAULT 0,
      total_duration_ms INTEGER NOT NULL DEFAULT 0, prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0,
      prompt_cache_hit_tokens INTEGER NOT NULL DEFAULT 0, prompt_cache_miss_tokens INTEGER NOT NULL DEFAULT 0, error_summary_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE short_name_batch_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'waiting', attempt_count INTEGER NOT NULL DEFAULT 0, error_code TEXT, http_status INTEGER,
      finish_reason TEXT, duration_ms INTEGER NOT NULL DEFAULT 0, started_at TEXT, finished_at TEXT,
      expected_updated_at TEXT, expected_revision INTEGER NOT NULL DEFAULT 0, expected_short_name TEXT NOT NULL DEFAULT '',
      reasoning_content_present INTEGER NOT NULL DEFAULT 0, prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0,
      prompt_cache_hit_tokens INTEGER NOT NULL DEFAULT 0, prompt_cache_miss_tokens INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE lightweight_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL, entity_type TEXT, entity_id INTEGER, detail_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  return value;
}

afterEach(() => opened.splice(0).forEach((value) => value.close()));

describe('short-name V2 batch evidence', () => {
  it('freezes the complete V2 configuration in an audit snapshot', () => {
    const database = db();
    database.prepare(`INSERT INTO products (id, updated_at, original_name) VALUES (1, '2026-01-01 00:00:00', '测试商品')`).run();
    const batchId = createBatch(database, {
      model: 'deepseek-v4-flash', prompt: 'legacy prompt should not be used for V2', rulePreset: SHORT_NAME_RULE_PRESETS.V2_CANDIDATE,
    });
    const row = database.prepare(`SELECT action, entity_type, entity_id, detail_json FROM lightweight_audit_logs WHERE action='short_name_batch_config_snapshot'`).get() as {
      action: string; entity_type: string; entity_id: number; detail_json: string;
    };
    const detail = JSON.parse(row.detail_json) as Record<string, unknown>;
    expect(batchId).toBe(row.entity_id);
    expect(row.entity_type).toBe('short_name_batch');
    expect(detail.prompt).toBe(SHORT_NAME_V2_RULE_METADATA.prompt);
    expect(detail.promptHash).toBe(SHORT_NAME_V2_RULE_METADATA.promptSha256);
    expect(detail.rulePreset).toBe('v2_candidate');
    expect(detail.maxTokens).toBe(128);
    expect(detail.temperature).toBe(0.1);
  });

  it('writes AI applied evidence atomically and rolls back when the audit insert fails', () => {
    const database = db();
    database.prepare(`INSERT INTO products (id, short_name, short_name_revision, updated_at) VALUES (1, '旧名', 2, '2026-01-01 00:00:00')`).run();
    expect(tryWriteShortName(database, {
      productId: 1, shortName: '新名', expectedRevision: 2, expectedShortName: '旧名', expectedUpdatedAt: '2026-01-01 00:00:00',
      audit: { batchId: 3, batchItemId: 4, model: 'm', promptHash: 'h', rulePreset: SHORT_NAME_RULE_PRESETS.V2_CANDIDATE, configSource: 'snapshot' },
    })).toBe('written');
    expect(database.prepare(`SELECT short_name, short_name_revision FROM products WHERE id=1`).get()).toMatchObject({ short_name: '新名', short_name_revision: 3 });
    expect(database.prepare(`SELECT action FROM lightweight_audit_logs WHERE action='short_name_ai_applied'`).get()).toBeTruthy();

    database.prepare(`UPDATE products SET short_name='再旧名', short_name_revision=4, updated_at='2026-01-01 00:00:00' WHERE id=1`).run();
    database.exec(`CREATE TRIGGER reject_audit BEFORE INSERT ON lightweight_audit_logs BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END;`);
    expect(tryWriteShortName(database, {
      productId: 1, shortName: '不会落库', expectedRevision: 4, expectedShortName: '再旧名', expectedUpdatedAt: '2026-01-01 00:00:00',
      audit: { batchId: 3, batchItemId: 5, model: 'm', promptHash: 'h', rulePreset: SHORT_NAME_RULE_PRESETS.V2_CANDIDATE, configSource: 'snapshot' },
    })).toBe('audit_failed');
    expect(database.prepare(`SELECT short_name, short_name_revision FROM products WHERE id=1`).get()).toMatchObject({ short_name: '再旧名', short_name_revision: 4 });
  });

  it('uses the frozen V2 prompt after settings drift and applies only a passing candidate', async () => {
    const database = db();
    database.prepare(`INSERT INTO app_settings (key, value) VALUES ('deepseek_api_key', 'test-key'), ('deepseek_model', 'drifted-model'), ('deepseek_prompt', 'drifted prompt'), ('short_name_rule_preset', 'legacy')`).run();
    database.prepare(`INSERT INTO products (id, updated_at, original_name, original_color, original_spec) VALUES (1, '2026-01-01 00:00:00', '2.6mm拼豆补充装', '黑豆H7(1000粒补充装)', '每格330粒')`).run();
    const batchId = createBatch(database, { model: 'snap-model', prompt: 'snap prompt', rulePreset: SHORT_NAME_RULE_PRESETS.V2_CANDIDATE });
    const calls: Array<Record<string, unknown>> = [];
    await runBatch(batchId, {
      db: database,
      callApi: async (input) => {
        calls.push(input as unknown as Record<string, unknown>);
        return { success: true, shortName: '拼豆补充包-2.6MM-黑色H7-1000粒', finalContent: JSON.stringify({ shortName: '拼豆补充包-2.6MM-黑色H7-1000粒' }), durationMs: 1, reasoningContentPresent: false, finishReason: 'stop' };
      },
    });
    expect(calls[0]?.model).toBe('snap-model');
    expect(calls[0]?.namingPrompt).toBe(SHORT_NAME_V2_RULE_METADATA.prompt);
    expect(database.prepare(`SELECT short_name, short_name_status FROM products WHERE id=1`).get()).toMatchObject({ short_name: '拼豆补充包-2.6MM-黑色H7-1000粒', short_name_status: 'completed' });
    expect(database.prepare(`SELECT action FROM lightweight_audit_logs WHERE action='short_name_ai_candidate'`).get()).toBeTruthy();
  });

  it('never upgrades an unsnapshotted legacy batch when the current preset later becomes V2', async () => {
    const database = db();
    database.prepare(`INSERT INTO app_settings (key, value) VALUES ('deepseek_api_key', 'test-key'), ('deepseek_model', 'current-model'), ('deepseek_prompt', 'current legacy prompt'), ('short_name_rule_preset', 'v2_candidate')`).run();
    database.prepare(`INSERT INTO products (id, updated_at, original_name, original_color, original_spec) VALUES (1, '2026-01-01 00:00:00', '原始名称', '颜色', '规格')`).run();
    const batchId = createBatch(database, { model: 'old-model', prompt: DEFAULT_DEEPSEEK_PROMPT });
    database.prepare(`DELETE FROM lightweight_audit_logs WHERE action='short_name_batch_config_snapshot' AND entity_id=?`).run(batchId);
    const calls: Array<Record<string, unknown>> = [];
    await runBatch(batchId, {
      db: database,
      callApi: async (input) => {
        calls.push(input as unknown as Record<string, unknown>);
        return { success: true, shortName: '旧链路短名', durationMs: 1, reasoningContentPresent: false, finishReason: 'stop' };
      },
    });
    expect(calls[0]?.namingPrompt).toBe('current legacy prompt');
    expect(calls[0]?.name).toBe('原始名称');
    expect(database.prepare(`SELECT short_name FROM products WHERE id=1`).get()).toMatchObject({ short_name: '旧链路短名' });
  });

  it('preserves legacy retry behavior even when a retryable failure reports finish_reason=length', async () => {
    const database = db();
    database.prepare(`INSERT INTO app_settings (key, value) VALUES ('deepseek_api_key', 'test-key'), ('deepseek_model', 'legacy-model'), ('deepseek_prompt', 'legacy prompt'), ('short_name_rule_preset', 'legacy')`).run();
    database.prepare(`INSERT INTO products (id, updated_at, original_name) VALUES (1, '2026-01-01 00:00:00', '原始名称')`).run();
    const batchId = createBatch(database, { model: 'legacy-model', prompt: 'legacy prompt' });
    let attempts = 0;
    await runBatch(batchId, {
      db: database,
      callApi: async () => {
        attempts += 1;
        if (attempts === 1) return { success: false, errorCode: 'invalid_json_output', finishReason: 'length', durationMs: 1, reasoningContentPresent: false };
        return { success: true, shortName: '重试成功', durationMs: 1, reasoningContentPresent: false, finishReason: 'stop' };
      },
    });
    expect(attempts).toBe(2);
    expect(database.prepare(`SELECT short_name FROM products WHERE id=1`).get()).toMatchObject({ short_name: '重试成功' });
  });

  it('uses one semantic corrective retry, counts it, and warning-accepts a safe packaging output', async () => {
    const database = db();
    database.prepare(`INSERT INTO app_settings (key, value) VALUES ('deepseek_api_key', 'test-key')`).run();
    database.prepare(`INSERT INTO products (id, updated_at, original_name, original_spec) VALUES (1, '2026-01-01 00:00:00', '星空夜光弹力球', '一盒20个；按20倍数拍')`).run();
    const batchId = createBatch(database, { model: 'mock-model', prompt: 'ignored for V2', rulePreset: SHORT_NAME_RULE_PRESETS.V2_CANDIDATE, concurrency: 1 });
    const calls: Array<Record<string, unknown>> = [];
    await runBatch(batchId, {
      db: database,
      callApi: async (input) => {
        calls.push(input as unknown as Record<string, unknown>);
        const retry = calls.length === 2;
        return {
          success: true,
          shortName: retry ? '星空夜光弹力球' : '星空夜光弹力球-20个装',
          finalContent: JSON.stringify({ shortName: retry ? '星空夜光弹力球' : '星空夜光弹力球-20个装' }),
          durationMs: retry ? 7 : 5,
          reasoningContentPresent: false,
          finishReason: 'stop',
          usage: { prompt_tokens: retry ? 11 : 9, completion_tokens: retry ? 4 : 3, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 0 },
        };
      },
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.correctionInstruction).toContain('供应商起批/整盒数量');
    expect(database.prepare(`SELECT short_name, short_name_status FROM products WHERE id=1`).get()).toMatchObject({ short_name: '星空夜光弹力球', short_name_status: 'completed' });
    expect(database.prepare(`SELECT attempt_count, status, duration_ms, prompt_tokens, completion_tokens FROM short_name_batch_items WHERE product_id=1`).get()).toMatchObject({ attempt_count: 2, status: 'success', duration_ms: 12, prompt_tokens: 20, completion_tokens: 7 });
    expect(database.prepare(`SELECT retry_count FROM short_name_batches WHERE id=?`).get(batchId)).toMatchObject({ retry_count: 1 });
    expect(database.prepare(`SELECT COUNT(*) AS count FROM lightweight_audit_logs WHERE action='short_name_ai_candidate_rejected'`).get()).toMatchObject({ count: 1 });
    expect(database.prepare(`SELECT COUNT(*) AS count FROM lightweight_audit_logs WHERE action='short_name_ai_quality_warning'`).get()).toMatchObject({ count: 1 });
    expect(database.prepare(`SELECT COUNT(*) AS count FROM lightweight_audit_logs WHERE action='short_name_ai_applied'`).get()).toMatchObject({ count: 1 });
  });

  it('accepts genuine content quantity without retry when procurement quantity shares the field', async () => {
    const database = db();
    database.prepare(`INSERT INTO app_settings (key, value) VALUES ('deepseek_api_key', 'test-key')`).run();
    database.prepare(`INSERT INTO products (id, updated_at, original_name, original_spec) VALUES (1, '2026-01-01 00:00:00', '贴纸胶带礼盒', '单盒价，一盒4张贴纸+4张胶带；20个起批')`).run();
    const batchId = createBatch(database, { model: 'mock-model', prompt: 'ignored for V2', rulePreset: SHORT_NAME_RULE_PRESETS.V2_CANDIDATE, concurrency: 1 });
    let calls = 0;
    await runBatch(batchId, {
      db: database,
      callApi: async () => {
        calls += 1;
        return {
          success: true,
          shortName: '贴纸胶带礼盒-4张贴纸+4张胶带',
          finalContent: JSON.stringify({ shortName: '贴纸胶带礼盒-4张贴纸+4张胶带' }),
          durationMs: 1,
          reasoningContentPresent: false,
          finishReason: 'stop',
        };
      },
    });
    expect(calls).toBe(1);
    expect(database.prepare(`SELECT short_name, short_name_status FROM products WHERE id=1`).get())
      .toMatchObject({ short_name: '贴纸胶带礼盒-4张贴纸+4张胶带', short_name_status: 'completed' });
    expect(database.prepare(`SELECT attempt_count, status FROM short_name_batch_items WHERE product_id=1`).get())
      .toMatchObject({ attempt_count: 1, status: 'success' });
    expect(database.prepare(`SELECT COUNT(*) AS count FROM lightweight_audit_logs WHERE action='short_name_ai_candidate_rejected'`).get())
      .toMatchObject({ count: 0 });
    expect(database.prepare(`SELECT COUNT(*) AS count FROM lightweight_audit_logs WHERE action='short_name_ai_quality_warning'`).get())
      .toMatchObject({ count: 1 });
  });

  it('completes a repeated semantic violation at attempt two with warning evidence and continues the next item', async () => {
    const database = db();
    database.prepare(`INSERT INTO app_settings (key, value) VALUES ('deepseek_api_key', 'test-key')`).run();
    database.prepare(`INSERT INTO products (id, updated_at, original_name, original_spec) VALUES
      (1, '2026-01-01 00:00:00', '星空夜光弹力球', '一盒20个；按20倍数拍'),
      (2, '2026-01-01 00:00:00', '安全商品', '')`).run();
    const batchId = createBatch(database, { model: 'mock-model', prompt: 'ignored for V2', rulePreset: SHORT_NAME_RULE_PRESETS.V2_CANDIDATE, concurrency: 1 });
    const calls: Array<number> = [];
    await runBatch(batchId, {
      db: database,
      callApi: async (input) => {
        calls.push(Number(input.productId));
        if (Number(input.productId) === 1) {
          return { success: true, shortName: '星空夜光弹力球-20个装', finalContent: JSON.stringify({ shortName: '星空夜光弹力球-20个装' }), durationMs: 1, reasoningContentPresent: false, finishReason: 'stop' };
        }
        return { success: true, shortName: '安全商品', finalContent: JSON.stringify({ shortName: '安全商品' }), durationMs: 1, reasoningContentPresent: false, finishReason: 'stop' };
      },
    });
    expect(calls).toEqual([1, 1, 2]);
    expect(database.prepare(`SELECT status, attempt_count FROM short_name_batch_items WHERE product_id=1`).get()).toMatchObject({ status: 'success', attempt_count: 2 });
    expect(database.prepare(`SELECT short_name, short_name_status, short_name_revision FROM products WHERE id=1`).get())
      .toMatchObject({ short_name: '星空夜光弹力球-20个装', short_name_status: 'completed', short_name_revision: 1 });
    expect(database.prepare(`SELECT status, success_count, final_failed_count, retry_count FROM short_name_batches WHERE id=?`).get(batchId))
      .toMatchObject({ status: 'completed', success_count: 2, final_failed_count: 0, retry_count: 1 });
    const audit = database.prepare(`SELECT detail_json FROM lightweight_audit_logs WHERE action='short_name_ai_candidate' AND json_extract(detail_json, '$.productId')=1`).get() as { detail_json: string };
    expect(JSON.parse(audit.detail_json)).toMatchObject({
      disposition: 'WARNING_ACCEPT', candidateShortName: '星空夜光弹力球-20个装',
      reasonCodes: expect.arrayContaining(['SHORT_NAME_OUTPUT_SALES_UNIT_VIOLATION']),
    });
    expect(database.prepare(`SELECT COUNT(*) AS count FROM lightweight_audit_logs WHERE action='short_name_ai_quality_warning'`).get()).toMatchObject({ count: 1 });
    expect(database.prepare(`SELECT short_name_status FROM products WHERE id=2`).get()).toMatchObject({ short_name_status: 'completed' });
    expect(database.prepare(`SELECT COUNT(*) AS count FROM short_name_batch_items WHERE attempt_count > 2`).get()).toMatchObject({ count: 0 });
  });

  it('preserves a V2 transport failure code when no candidate exists', async () => {
    const database = db();
    database.prepare(`INSERT INTO app_settings (key, value) VALUES ('deepseek_api_key', 'test-key')`).run();
    database.prepare(`INSERT INTO products (id, updated_at, original_name) VALUES (1, '2026-01-01 00:00:00', '测试商品')`).run();
    const batchId = createBatch(database, { model: 'mock-model', prompt: 'ignored for V2', rulePreset: SHORT_NAME_RULE_PRESETS.V2_CANDIDATE, concurrency: 1 });
    await runBatch(batchId, {
      db: database,
      callApi: async () => ({
        success: false,
        errorCode: 'configuration_error',
        durationMs: 1,
        reasoningContentPresent: false,
      }),
    });
    expect(database.prepare(`SELECT status, attempt_count, error_code FROM short_name_batch_items WHERE product_id=1`).get())
      .toMatchObject({ status: 'final_failed', attempt_count: 1, error_code: 'configuration_error' });
  });

  it('warning-accepts incomplete input when the candidate does not use the fragment', async () => {
    const database = db();
    database.prepare(`INSERT INTO app_settings (key, value) VALUES ('deepseek_api_key', 'test-key')`).run();
    database.prepare(`INSERT INTO products (id, updated_at, original_name, original_spec) VALUES (1, '2026-01-01 00:00:00', '礼品袋-涂鸦-白卡纸', '30*2')`).run();
    const batchId = createBatch(database, { model: 'mock-model', prompt: 'ignored for V2', rulePreset: SHORT_NAME_RULE_PRESETS.V2_CANDIDATE, concurrency: 1 });
    await runBatch(batchId, {
      db: database,
      callApi: async () => ({
        success: true,
        shortName: '礼品袋-涂鸦-白卡纸',
        finalContent: JSON.stringify({ shortName: '礼品袋-涂鸦-白卡纸' }),
        durationMs: 1,
        reasoningContentPresent: false,
        finishReason: 'stop',
      }),
    });
    expect(database.prepare(`SELECT short_name, short_name_status FROM products WHERE id=1`).get())
      .toMatchObject({ short_name: '礼品袋-涂鸦-白卡纸', short_name_status: 'completed' });
    expect(database.prepare(`SELECT COUNT(*) AS count FROM lightweight_audit_logs WHERE action='short_name_ai_quality_warning'`).get())
      .toMatchObject({ count: 1 });
  });

  it('retains a repeated selected-model contradiction for manual editing after two attempts', async () => {
    const database = db();
    database.prepare(`INSERT INTO app_settings (key, value) VALUES ('deepseek_api_key', 'test-key')`).run();
    database.prepare(`INSERT INTO products (id, updated_at, original_name, original_spec) VALUES (1, '2026-01-01 00:00:00', 'TS039弓箭', 'TS038 圣剑')`).run();
    const batchId = createBatch(database, { model: 'mock-model', prompt: 'ignored for V2', rulePreset: SHORT_NAME_RULE_PRESETS.V2_CANDIDATE, concurrency: 1 });
    let calls = 0;
    await runBatch(batchId, {
      db: database,
      callApi: async () => {
        calls += 1;
        return {
          success: true,
          shortName: 'TS039弓箭',
          finalContent: JSON.stringify({ shortName: 'TS039弓箭' }),
          durationMs: 1,
          reasoningContentPresent: false,
          finishReason: 'stop',
        };
      },
    });
    expect(calls).toBe(2);
    expect(database.prepare(`SELECT short_name, short_name_status, short_name_revision FROM products WHERE id=1`).get())
      .toMatchObject({ short_name: 'TS039弓箭', short_name_status: 'completed', short_name_revision: 1 });
    expect(database.prepare(`SELECT status, attempt_count FROM short_name_batch_items WHERE product_id=1`).get())
      .toMatchObject({ status: 'success', attempt_count: 2 });
    const audit = database.prepare(`SELECT detail_json FROM lightweight_audit_logs WHERE action='short_name_ai_candidate'`).get() as { detail_json: string };
    expect(JSON.parse(audit.detail_json)).toMatchObject({ qualityStatus: 'FAIL', disposition: 'WARNING_ACCEPT' });
  });

  it.each(['manual-edit', 'applied-audit-failure'] as const)('keeps %s protection on the second warning-accepted candidate', async (scenario) => {
    const database = db();
    database.prepare(`INSERT INTO app_settings (key,value) VALUES ('deepseek_api_key','test-key')`).run();
    database.prepare(`INSERT INTO products (id,updated_at,original_name,original_spec) VALUES (1,'2026-01-01 00:00:00','测试手提袋','大号30*24*12cm')`).run();
    const batchId = createBatch(database, { model: 'mock-model', prompt: '', rulePreset: SHORT_NAME_RULE_PRESETS.V2_CANDIDATE, concurrency: 1 });
    let calls = 0;
    await runBatch(batchId, { db: database, callApi: async () => {
      calls += 1;
      if (calls === 2) {
        if (scenario === 'manual-edit') {
          database.prepare(`UPDATE products SET short_name='手动保留',short_name_status='completed',short_name_revision=1 WHERE id=1`).run();
        } else {
          database.exec(`CREATE TRIGGER reject_applied BEFORE INSERT ON lightweight_audit_logs WHEN NEW.action='short_name_ai_applied' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END;`);
        }
      }
      return { success: true, shortName: '测试手提袋', finalContent: '{"shortName":"测试手提袋"}', durationMs: 1, reasoningContentPresent: false, finishReason: 'stop' };
    } });
    expect(calls).toBe(2);
    expect(database.prepare(`SELECT status,attempt_count FROM short_name_batch_items WHERE product_id=1`).get())
      .toMatchObject({ status: scenario === 'manual-edit' ? 'skipped_changed' : 'final_failed', attempt_count: 2 });
    expect(database.prepare(`SELECT short_name,short_name_revision FROM products WHERE id=1`).get())
      .toMatchObject(scenario === 'manual-edit' ? { short_name: '手动保留', short_name_revision: 1 } : { short_name: '', short_name_revision: 0 });
    expect(database.prepare(`SELECT COUNT(*) AS count FROM lightweight_audit_logs WHERE action='short_name_ai_applied'`).get()).toMatchObject({ count: 0 });
  });

  it.each([
    { label: 'empty', result: { success: false, finalContent: '{"shortName":""}', errorCode: 'invalid_json_output' } },
    { label: 'invalid JSON', result: { success: false, finalContent: '{"shortName":', errorCode: 'invalid_json_output' } },
    { label: 'analysis', result: { success: true, shortName: '分析：测试商品', finalContent: '{"shortName":"分析：测试商品"}' } },
    { label: 'truncated', result: { success: true, shortName: '测试商品', finalContent: '{"shortName":"测试商品"}', finishReason: 'length' } },
    { label: 'network', result: { success: false, errorCode: 'network_error' } },
    { label: 'auth', result: { success: false, errorCode: 'authentication_failed', httpStatus: 401 } },
  ])('does not invent a completed name or a third call when the second response is $label', async ({ result }) => {
    const database = db();
    database.prepare(`INSERT INTO app_settings (key,value) VALUES ('deepseek_api_key','test-key')`).run();
    database.prepare(`INSERT INTO products (id,updated_at,original_name,original_spec) VALUES (1,'2026-01-01 00:00:00','测试商品','H2034')`).run();
    const batchId = createBatch(database, { model: 'mock-model', prompt: '', rulePreset: SHORT_NAME_RULE_PRESETS.V2_CANDIDATE, concurrency: 1 });
    let calls = 0;
    await runBatch(batchId, { db: database, callApi: async () => {
      calls += 1;
      return {
        durationMs: 1, reasoningContentPresent: false, finishReason: 'stop',
        ...(calls === 1 ? { success: true, shortName: '测试商品', finalContent: '{"shortName":"测试商品"}' } : result),
      } as DeepSeekCallResult;
    } });
    expect(calls).toBe(2);
    expect(database.prepare(`SELECT short_name,short_name_status,short_name_revision FROM products WHERE id=1`).get())
      .toMatchObject({ short_name: '', short_name_status: 'pending', short_name_revision: 0 });
    expect(database.prepare(`SELECT status,attempt_count FROM short_name_batch_items WHERE product_id=1`).get())
      .toMatchObject({ status: 'final_failed', attempt_count: 2 });
    expect(database.prepare(`SELECT COUNT(*) AS count FROM lightweight_audit_logs WHERE action='short_name_ai_applied'`).get()).toMatchObject({ count: 0 });
  });

  it('keeps legacy auth blocking and ordinary item isolation', async () => {
    const authDb = db();
    authDb.prepare(`INSERT INTO app_settings (key, value) VALUES ('deepseek_api_key', 'test-key'), ('deepseek_prompt', 'legacy prompt')`).run();
    authDb.prepare(`INSERT INTO products (id, updated_at, original_name) VALUES (1, '2026-01-01 00:00:00', '商品一')`).run();
    const authBatchId = createBatch(authDb, { model: 'legacy-model', prompt: 'legacy prompt', concurrency: 1 });
    await runBatch(authBatchId, {
      db: authDb,
      callApi: async () => ({ success: false, errorCode: 'authentication_failed', httpStatus: 401, durationMs: 1, reasoningContentPresent: false }),
    });
    expect(authDb.prepare(`SELECT status FROM short_name_batches WHERE id=?`).get(authBatchId)).toMatchObject({ status: 'blocked_configuration' });

    const isolatedDb = db();
    isolatedDb.prepare(`INSERT INTO app_settings (key, value) VALUES ('deepseek_api_key', 'test-key'), ('deepseek_prompt', 'legacy prompt')`).run();
    isolatedDb.prepare(`INSERT INTO products (id, updated_at, original_name) VALUES
      (1, '2026-01-01 00:00:00', '商品一'),
      (2, '2026-01-01 00:00:00', '商品二')`).run();
    const isolatedBatchId = createBatch(isolatedDb, { model: 'legacy-model', prompt: 'legacy prompt', concurrency: 1 });
    await runBatch(isolatedBatchId, {
      db: isolatedDb,
      callApi: async (input) => Number(input.productId) === 1
        ? { success: false, errorCode: 'configuration_error', durationMs: 1, reasoningContentPresent: false }
        : { success: true, shortName: '商品二短名', durationMs: 1, reasoningContentPresent: false },
    });
    expect(isolatedDb.prepare(`SELECT status FROM short_name_batch_items WHERE product_id=1`).get()).toMatchObject({ status: 'final_failed' });
    expect(isolatedDb.prepare(`SELECT short_name_status, short_name FROM products WHERE id=2`).get())
      .toMatchObject({ short_name_status: 'completed', short_name: '商品二短名' });
  });
});
