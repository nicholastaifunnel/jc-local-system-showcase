import crypto from 'crypto';
import path from 'path';

const dbArg = process.argv.find((arg) => arg.startsWith('--db='));
if (!dbArg) throw new Error('Missing --db=isolated.db');
const resolvedDatabasePath = path.resolve(dbArg.slice(5));
const formalDatabasePath = path.resolve('data/jc-local.db');
console.log(JSON.stringify({ resolvedDatabasePath }));
if (resolvedDatabasePath === formalDatabasePath) throw new Error('FORMAL_DATABASE_PATH_BLOCKED');
process.env.TEST_DB_PATH = resolvedDatabasePath;
process.env.TEST_STORAGE_PATH = path.join(path.dirname(resolvedDatabasePath), 'net-cost-undo-files');
process.env.JC_LOCAL_DATA_ROOT = path.dirname(resolvedDatabasePath);

async function main() {
const { getDb, closeDb } = await import('../lib/db');
const { cancelTransformation } = await import('../lib/transformation-cancel');
const db = getDb();
const hashRows = (sql: string) => crypto.createHash('sha256').update(JSON.stringify(db.prepare(sql).all())).digest('hex');
const exportRunsBefore = hashRows('SELECT * FROM export_runs ORDER BY id');
const exportItemsBefore = hashRows('SELECT * FROM export_items ORDER BY id');
const tx = db.prepare(`SELECT pt.* FROM product_transformations pt
  WHERE pt.status='active' AND pt.transformation_type='bundle'
    AND NOT EXISTS (SELECT 1 FROM bundle_components downstream WHERE downstream.component_product_id=pt.result_product_id)
  ORDER BY pt.id DESC LIMIT 1`).get() as Record<string, unknown> | undefined;
if (!tx) throw new Error('No leaf active Bundle');
const before = JSON.parse(String(tx.before_snapshot_json)) as { products: Array<{productId:number;referenceUnitCostMyr:number}> };
const outputProductId = Number(tx.result_product_id);
const sourceProductIds = before.products.map((p) => p.productId);
const sourceBefore = db.prepare(`SELECT id,active,current_quantity,reference_unit_cost_myr FROM products WHERE id IN (${sourceProductIds.map(()=>'?').join(',')}) ORDER BY id`).all(...sourceProductIds);
const outputBefore = db.prepare('SELECT id,active,current_quantity,reference_unit_cost_myr FROM products WHERE id=?').get(outputProductId);
const receivingCountBefore = Number((db.prepare(`SELECT COUNT(*) n FROM receiving_records WHERE product_id IN (${sourceProductIds.map(()=>'?').join(',')})`).get(...sourceProductIds) as {n:number}).n);
const linkCountBefore = Number((db.prepare(`SELECT COUNT(*) n FROM shipment_product_links WHERE product_id IN (${sourceProductIds.map(()=>'?').join(',')})`).get(...sourceProductIds) as {n:number}).n);
cancelTransformation({ productId: outputProductId, reason: 'isolated_net_cost_v2_undo_validation' });
const sourceAfter = db.prepare(`SELECT id,active,current_quantity,reference_unit_cost_myr FROM products WHERE id IN (${sourceProductIds.map(()=>'?').join(',')}) ORDER BY id`).all(...sourceProductIds) as Array<{id:number;active:number;reference_unit_cost_myr:number}>;
const outputAfter = db.prepare('SELECT id,active,current_quantity,reference_unit_cost_myr FROM products WHERE id=?').get(outputProductId);
const receivingBad = Number((db.prepare(`SELECT COUNT(*) n FROM receiving_records rr JOIN products p ON p.id=rr.product_id
  WHERE rr.product_id IN (${sourceProductIds.map(()=>'?').join(',')}) AND rr.reference_unit_cost_myr IS NOT p.reference_unit_cost_myr`).get(...sourceProductIds) as {n:number}).n);
const receivingCountAfter = Number((db.prepare(`SELECT COUNT(*) n FROM receiving_records WHERE product_id IN (${sourceProductIds.map(()=>'?').join(',')})`).get(...sourceProductIds) as {n:number}).n);
const linkCountAfter = Number((db.prepare(`SELECT COUNT(*) n FROM shipment_product_links WHERE product_id IN (${sourceProductIds.map(()=>'?').join(',')})`).get(...sourceProductIds) as {n:number}).n);
const legacyRestored = sourceAfter.filter((row) => before.products.find((p)=>p.productId===row.id)?.referenceUnitCostMyr !== row.reference_unit_cost_myr).map((r)=>r.id);
console.log(JSON.stringify({ transformationId:Number(tx.id), outputProductId, sourceProductIds,
  snapshotCosts:before.products.map(p=>({id:p.productId,cost:p.referenceUnitCostMyr})), sourceBefore, outputBefore,
  sourceAfter, outputAfter, receivingBad, duplicateReceivingDelta:receivingCountAfter-receivingCountBefore,
  duplicateLinkDelta:linkCountAfter-linkCountBefore, legacyRestored,
  changedExportRuns:exportRunsBefore===hashRows('SELECT * FROM export_runs ORDER BY id')?0:1,
  changedExportItems:exportItemsBefore===hashRows('SELECT * FROM export_items ORDER BY id')?0:1 },null,2));
closeDb();
}

void main();
