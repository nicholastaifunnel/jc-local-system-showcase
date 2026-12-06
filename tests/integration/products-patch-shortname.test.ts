import { beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from '../helpers/db-reset';
import { runMigrations, getDb } from '@/lib/db';
import { PATCH } from '@/app/api/products/[id]/route';

function seedProduct(shortName = '原始短名') {
  const db = getDb();
  db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status, order_count, total_rmb)
     VALUES ('p.pdf', 'files/pdfs/p.pdf', ?, 'success', 1, 10)`,
  ).run(`hash-patch-${Date.now()}`);
  const doc = db.prepare(`SELECT id FROM source_documents ORDER BY id DESC LIMIT 1`).get() as { id: number };
  db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, '5110000000000000001', '5110000000000000001', 10, 1.6)`,
  ).run(doc.id);
  const order = db.prepare(`SELECT id FROM orders WHERE document_id = ?`).get(doc.id) as { id: number };
  const product = db
    .prepare(
      `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
        original_quantity, original_unit_price_rmb, original_line_total_rmb, current_quantity,
        reference_unit_cost_myr, short_name, short_name_status, source_type, active)
       VALUES (?, ?, 1, '测试商品', '红色', '大号', 1, 1, 1, 5, 1.25, ?, 'completed', 'import', 1)`,
    )
    .run(order.id, doc.id, shortName);
  return Number(product.lastInsertRowid);
}

describe('products PATCH short name', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('updates short_name via PATCH', async () => {
    const id = seedProduct('旧短名');
    const res = await PATCH(
      new Request(`http://localhost/api/products/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shortName: '新短名 | 红 | 大' }),
      }),
      { params: Promise.resolve({ id: String(id) }) },
    );
    const body = await res.json();
    expect(body.shortName).toBe('新短名 | 红 | 大');
    expect(body.shortNameStatus).toBe('completed');

    const row = getDb().prepare(`SELECT short_name FROM products WHERE id = ?`).get(id) as {
      short_name: string;
    };
    expect(row.short_name).toBe('新短名 | 红 | 大');
  });

  it('records a real manual before/after edit and does not log a no-op rename', async () => {
    const id = seedProduct('旧短名');
    const same = await PATCH(
      new Request(`http://localhost/api/products/${id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shortName: '旧短名' }),
      }),
      { params: Promise.resolve({ id: String(id) }) },
    );
    expect(same.status).toBe(400);
    expect(getDb().prepare(`SELECT COUNT(*) AS count FROM lightweight_audit_logs WHERE action='short_name_manual_edit' AND entity_id=?`).get(id)).toMatchObject({ count: 0 });

    const changed = await PATCH(
      new Request(`http://localhost/api/products/${id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shortName: '人工新名' }),
      }),
      { params: Promise.resolve({ id: String(id) }) },
    );
    expect(changed.status).toBe(200);
    const audit = getDb().prepare(`SELECT detail_json FROM lightweight_audit_logs WHERE action='short_name_manual_edit' AND entity_id=?`).get(id) as { detail_json: string };
    expect(JSON.parse(audit.detail_json)).toMatchObject({ source: 'manual', beforeShortName: '旧短名', afterShortName: '人工新名', revisionBefore: 0, revisionAfter: 1 });
  });
});
