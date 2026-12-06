import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, runMigrations } from '@/lib/db';
import { resetTestDatabase } from '../helpers/db-reset';
import { GET } from '@/app/api/short-names/v2/preview/route';

function seedRows() {
  const db = getDb();
  db.prepare(`INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status, order_count, total_rmb) VALUES (?, ?, ?, 'success', 1, 1)`).run('preview.pdf', 'files/pdfs/preview.pdf', `preview-${Date.now()}`);
  const documentId = (db.prepare(`SELECT id FROM source_documents ORDER BY id DESC LIMIT 1`).get() as { id: number }).id;
  db.prepare(`INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot) VALUES (?, ?, ?, 1, 1.6)`).run(documentId, `preview-${Date.now()}`, `preview-${Date.now()}`);
  const orderId = (db.prepare(`SELECT id FROM orders ORDER BY id DESC LIMIT 1`).get() as { id: number }).id;
  const insert = db.prepare(`INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec, short_name, short_name_status, source_type, active) VALUES (?, ?, ?, ?, ?, ?, ?, 'completed', 'import', 1)`);
  for (let i = 0; i < 8; i += 1) insert.run(orderId, documentId, i + 1, '普通文具', `颜色${i}`, 'A5', `现名${i}`);
  for (let i = 0; i < 8; i += 1) insert.run(orderId, documentId, i + 20, '方块异界TS039弓箭', `款${i}`, 'TS038圣剑', `SKU现名${i}`);
  for (let i = 0; i < 8; i += 1) insert.run(orderId, documentId, i + 40, '怪叫锤钥匙扣', '011#款', '', `编号现名${i}`);
  for (let i = 0; i < 8; i += 1) insert.run(orderId, documentId, i + 60, '展示盒商品', `颜色${i}`, '60/盒', `包装现名${i}`);
}

describe('short-name V2 preview endpoint', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
    seedRows();
  });

  it('returns exactly 20 deterministic items from a readonly SELECT without mutating product data', async () => {
    const db = getDb();
    const before = db.prepare(`SELECT id, original_name, original_color, original_spec, short_name, short_name_revision, short_name_status FROM products ORDER BY id`).all();
    const response = await GET(new Request('http://localhost/api/short-names/v2/preview'));
    const body = await response.json();
    const after = db.prepare(`SELECT id, original_name, original_color, original_spec, short_name, short_name_revision, short_name_status FROM products ORDER BY id`).all();
    expect(response.status).toBe(200);
    expect(body.items).toHaveLength(20);
    expect(body.plannedRequestCount).toBe(40);
    expect(body.candidateActive).toBe(false);
    expect(body.apiCalls).toBe(0);
    expect(body.productionWrites).toBe(0);
    expect(after).toEqual(before);
    expect(db.prepare(`SELECT COUNT(*) AS c FROM short_name_batches`).get()).toMatchObject({ c: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS c FROM lightweight_audit_logs`).get()).toMatchObject({ c: 0 });
  });
});
