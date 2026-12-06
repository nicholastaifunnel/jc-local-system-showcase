import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, runMigrations } from '@/lib/db';
import { resetTestDatabase } from '../helpers/db-reset';
import { applyQuantityUpdate, previewQuantityUpdate } from '@/lib/product-quantity';

function seedCatalog() {
  const db = getDb();
  db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
     VALUES ('qty.pdf', 'files/pdfs/qty.pdf', 'qtyhash', 'success')`,
  ).run();
  const doc = db.prepare(`SELECT id FROM source_documents`).get() as { id: number };
  db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, '5999999999999999999', '5999999999999999999', 100, 1.6)`,
  ).run(doc.id);
  const order = db.prepare(`SELECT id FROM orders`).get() as { id: number };

  const insertProduct = (
    name: string,
    sourceType: string,
    quantity: number,
    lineTotal: number,
    unitCost: number | null,
  ) => {
    db.prepare(
      `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
        original_quantity, current_quantity, original_unit_price_rmb, original_line_total_rmb,
        reference_unit_cost_myr, short_name, short_name_status, source_type, active)
       VALUES (?, ?, 1, ?, '', '', ?, ?, 10, ?, ?, ?, 'completed', ?, 1)`,
    ).run(order.id, doc.id, name, quantity, quantity, lineTotal, unitCost, name, sourceType);
    return (db.prepare(`SELECT id FROM products WHERE short_name = ?`).get(name) as { id: number }).id;
  };

  const imported = insertProduct('导入商品', 'import', 10, 100, 3);
  const importedAgain = insertProduct('导入商品二次', 'import', 20, 34, 1.13);
  const bundle = insertProduct('配套商品', 'bundle', 10, 0, 5.22);
  const manual = insertProduct('手动商品', 'manual_receiving', 50, 0, 2.06);
  const zeroCost = insertProduct('零本钱商品', 'import', 8, 0, 0);
  const nullCost = insertProduct('空本钱商品', 'import', 8, 40, null);

  const insertShipment = (no: string) => {
    db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES (?, ?)`).run(no, no);
    return (db.prepare(`SELECT id FROM shipments WHERE shipment_no = ?`).get(no) as { id: number }).id;
  };
  const syncedShipment = insertShipment('60979991');
  const unsyncedShipment = insertShipment('60979992');
  const confirmedShipment = insertShipment('60979993');
  db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, reference_unit_cost_myr, status, is_hidden)
     VALUES (?, ?, 10, 10, 3, 'draft', 0)`,
  ).run(syncedShipment, imported);
  db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, reference_unit_cost_myr, status, is_hidden)
     VALUES (?, ?, 10, 7, 3, 'draft', 0)`,
  ).run(unsyncedShipment, imported);
  db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, reference_unit_cost_myr, status, is_hidden)
     VALUES (?, ?, 10, 10, 3, 'confirmed', 0)`,
  ).run(confirmedShipment, imported);

  return { imported, importedAgain, bundle, manual, zeroCost, nullCost };
}

function productRow(id: number) {
  return getDb()
    .prepare(`SELECT current_quantity, reference_unit_cost_myr, quantity_cost_mode FROM products WHERE id = ?`)
    .get(id) as { current_quantity: number; reference_unit_cost_myr: number | null; quantity_cost_mode: string | null };
}

describe('product quantity cost update', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('keeps unit cost when using keep mode twice', () => {
    const { imported } = seedCatalog();
    const first = applyQuantityUpdate({ productId: imported, newQuantity: 12, costMode: 'keep_unit_cost' });
    expect(first.afterUnitCostMyr).toBe(3);
    const second = applyQuantityUpdate({ productId: imported, newQuantity: 15, costMode: 'keep_unit_cost' });
    expect(second.beforeUnitCostMyr).toBe(3);
    expect(second.afterUnitCostMyr).toBe(3);
    expect(productRow(imported).reference_unit_cost_myr).toBe(3);
    expect(productRow(imported).current_quantity).toBe(15);
  });

  it('spreads current total instead of original line amount, including a second spread', () => {
    const { importedAgain } = seedCatalog();
    // Old formula would be 34 / 10 / 1.6 = 2.125; new formula is 1.13 * 20 / 10 = 2.26
    const first = applyQuantityUpdate({ productId: importedAgain, newQuantity: 10, costMode: 'spread_by_quantity' });
    expect(first.afterUnitCostMyr).toBe(2.26);
    expect(first.afterUnitCostMyr).not.toBe(2.13);
    const second = applyQuantityUpdate({ productId: importedAgain, newQuantity: 5, costMode: 'spread_by_quantity' });
    expect(second.afterUnitCostMyr).toBe(4.52);
    expect(productRow(importedAgain).reference_unit_cost_myr).toBe(4.52);
  });

  it('spreads bundle and manual products from current unit cost without writing zero', () => {
    const { bundle, manual } = seedCatalog();
    const bundleResult = applyQuantityUpdate({ productId: bundle, newQuantity: 19, costMode: 'spread_by_quantity' });
    expect(bundleResult.afterUnitCostMyr).toBe(2.75);
    expect(productRow(bundle).reference_unit_cost_myr).toBe(2.75);

    const keepManual = applyQuantityUpdate({ productId: manual, newQuantity: 51, costMode: 'keep_unit_cost' });
    expect(keepManual.afterUnitCostMyr).toBe(2.06);
    const spreadManual = applyQuantityUpdate({ productId: manual, newQuantity: 52, costMode: 'spread_by_quantity' });
    expect(spreadManual.afterUnitCostMyr).toBe(2.02);
    expect(productRow(manual).reference_unit_cost_myr).toBe(2.02);
  });

  it('rejects spread when cost is zero or missing and does not write zero over a kept cost', () => {
    const { zeroCost, nullCost, imported } = seedCatalog();
    expect(() =>
      applyQuantityUpdate({ productId: zeroCost, newQuantity: 4, costMode: 'spread_by_quantity' }),
    ).toThrow('当前本钱为 0 或未填写，不能按新数量摊分本钱。请改用「保持原单位本钱」。');
    expect(productRow(zeroCost).reference_unit_cost_myr).toBe(0);
    expect(productRow(zeroCost).current_quantity).toBe(8);

    expect(() =>
      previewQuantityUpdate(nullCost, 4, 'spread_by_quantity'),
    ).toThrow('当前本钱为 0 或未填写，不能按新数量摊分本钱。请改用「保持原单位本钱」。');
    expect(productRow(nullCost).reference_unit_cost_myr).toBeNull();

    const keptZero = applyQuantityUpdate({ productId: zeroCost, newQuantity: 9, costMode: 'keep_unit_cost' });
    expect(keptZero.afterUnitCostMyr).toBe(0);
    expect(productRow(zeroCost).reference_unit_cost_myr).toBe(0);

    const keptNull = applyQuantityUpdate({ productId: nullCost, newQuantity: 9, costMode: 'keep_unit_cost' });
    expect(keptNull.afterUnitCostMyr).toBeNull();
    expect(productRow(nullCost).reference_unit_cost_myr).toBeNull();

    const kept = applyQuantityUpdate({ productId: imported, newQuantity: 11, costMode: 'keep_unit_cost' });
    expect(kept.afterUnitCostMyr).toBe(3);
  });

  it('syncs draft receiving cost only when received quantity already matches default', () => {
    const { imported } = seedCatalog();
    applyQuantityUpdate({ productId: imported, newQuantity: 5, costMode: 'spread_by_quantity' });
    const rows = getDb()
      .prepare(
        `SELECT status, default_quantity, received_quantity, reference_unit_cost_myr AS cost
         FROM receiving_records WHERE product_id = ? ORDER BY id`,
      )
      .all(imported) as Array<{
      status: string;
      default_quantity: number;
      received_quantity: number;
      cost: number | null;
    }>;
    // 3 * 10 / 5 = 6
    expect(rows[0]).toMatchObject({ status: 'draft', default_quantity: 5, received_quantity: 5, cost: 6 });
    expect(rows[1]).toMatchObject({ status: 'draft', default_quantity: 10, received_quantity: 7, cost: 3 });
    expect(rows[2]).toMatchObject({ status: 'confirmed', default_quantity: 10, received_quantity: 10, cost: 3 });
    expect(productRow(imported).reference_unit_cost_myr).toBe(6);
  });
});