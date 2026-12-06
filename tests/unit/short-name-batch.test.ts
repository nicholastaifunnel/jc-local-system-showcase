import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import {
  claimNextWaitingItem,
  recomputeBatchCounters,
  tryWriteShortName,
} from '@/lib/short-name-batch';

const databases: Database.Database[] = [];
function db() {
  const value = new Database(':memory:');
  databases.push(value);
  value.exec(`
    CREATE TABLE products (id INTEGER PRIMARY KEY, short_name TEXT NOT NULL DEFAULT '', short_name_status TEXT NOT NULL DEFAULT 'pending', short_name_error TEXT, short_name_revision INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT '2026-01-01 00:00:00');
    CREATE TABLE short_name_batches (id INTEGER PRIMARY KEY, success_count INTEGER NOT NULL DEFAULT 0, final_failed_count INTEGER NOT NULL DEFAULT 0, skipped_changed_count INTEGER NOT NULL DEFAULT 0, cancelled_count INTEGER NOT NULL DEFAULT 0, retry_count INTEGER NOT NULL DEFAULT 0, waiting_count INTEGER NOT NULL DEFAULT 0, running_count INTEGER NOT NULL DEFAULT 0, total_duration_ms INTEGER NOT NULL DEFAULT 0, prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0, prompt_cache_hit_tokens INTEGER NOT NULL DEFAULT 0, prompt_cache_miss_tokens INTEGER NOT NULL DEFAULT 0, error_summary_json TEXT NOT NULL DEFAULT '{}');
    CREATE TABLE short_name_batch_items (id INTEGER PRIMARY KEY, batch_id INTEGER NOT NULL, product_id INTEGER NOT NULL, status TEXT NOT NULL, attempt_count INTEGER NOT NULL DEFAULT 0, error_code TEXT, duration_ms INTEGER NOT NULL DEFAULT 0, prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0, prompt_cache_hit_tokens INTEGER NOT NULL DEFAULT 0, prompt_cache_miss_tokens INTEGER NOT NULL DEFAULT 0, expected_updated_at TEXT NOT NULL DEFAULT '', expected_revision INTEGER NOT NULL DEFAULT 0, expected_short_name TEXT NOT NULL DEFAULT '', started_at TEXT, updated_at TEXT);
  `);
  return value;
}
afterEach(() => databases.splice(0).forEach((value) => value.close()));

describe('short-name batch persistence', () => {
  it('recomputes final counters and retry totals from item rows', () => {
    const database = db();
    database.prepare(`INSERT INTO short_name_batches (id) VALUES (1)`).run();
    database.prepare(`INSERT INTO short_name_batch_items (id,batch_id,product_id,status,attempt_count,error_code) VALUES (1,1,1,'success',1,NULL),(2,1,2,'final_failed',2,'http_429'),(3,1,3,'waiting',0,NULL)`).run();
    recomputeBatchCounters(database, 1);
    expect(database.prepare(`SELECT success_count,final_failed_count,retry_count,waiting_count,error_summary_json FROM short_name_batches WHERE id=1`).get())
      .toMatchObject({ success_count: 1, final_failed_count: 1, retry_count: 1, waiting_count: 1, error_summary_json: '{"http_429":1}' });
  });

  it('keeps completed <= total and waiting+running+completed = total', () => {
    const database = db();
    database.prepare(`INSERT INTO short_name_batches (id) VALUES (1)`).run();
    database.prepare(`INSERT INTO short_name_batch_items (id,batch_id,product_id,status,attempt_count) VALUES
      (1,1,1,'success',1),(2,1,2,'final_failed',2),(3,1,3,'skipped_changed',1),(4,1,4,'waiting',0),(5,1,5,'running',1)`).run();
    recomputeBatchCounters(database, 1);
    const row = database.prepare(`SELECT success_count,final_failed_count,skipped_changed_count,waiting_count,running_count FROM short_name_batches WHERE id=1`).get() as {
      success_count: number; final_failed_count: number; skipped_changed_count: number; waiting_count: number; running_count: number;
    };
    const completed = row.success_count + row.final_failed_count + row.skipped_changed_count;
    expect(completed).toBeLessThanOrEqual(5);
    expect(row.waiting_count + row.running_count + completed).toBe(5);
  });
  it('claims a waiting item only once', () => {
    const database = db();
    database.prepare(`INSERT INTO short_name_batches (id) VALUES (1)`).run();
    database.prepare(`INSERT INTO short_name_batch_items (id,batch_id,product_id,status) VALUES (1,1,1,'waiting')`).run();
    expect(claimNextWaitingItem(database, 1)?.attempt_count).toBe(1);
    expect(claimNextWaitingItem(database, 1)).toBeNull();
  });
  it('skips an optimistic write after a manual revision change', () => {
    const database = db();
    database.prepare(`INSERT INTO products (id,short_name,short_name_revision,updated_at) VALUES (1,'手动短名',1,'2026-01-01 00:00:01')`).run();
    expect(tryWriteShortName(database, { productId: 1, shortName: 'AI 短名', expectedRevision: 0, expectedShortName: '', expectedUpdatedAt: '2026-01-01 00:00:00' })).toBe('skipped_changed');
  });
});
