import Database from 'better-sqlite3';
import path from 'path';
import { calculateNetProductUnitCostMyr, roundStoredProductUnitCostMyr } from '../lib/net-product-cost';

type CostMap = Map<number, number>;
type Result = { baseUpdated: number; bundleUpdated: number; receivingUpdated: number; snapshotUpdated: number; unchanged: number; totalOld: number; totalNew: number };
const args = new Set(process.argv.slice(2));
const dbArg = process.argv.find((arg) => arg.startsWith('--db='));
const dbPath = dbArg ? path.resolve(dbArg.slice(5)) : path.resolve('data/jc-local.db');
const apply = args.has('--apply');
const isolated = args.has('--confirm-isolated-net-cost-backfill');
const formal = args.has('--confirm-formal-net-cost-backfill');
const formalDbPath = path.resolve('data/jc-local.db');
const sameDatabasePath = (left: string, right: string) => {
  const normalize = (value: string) => {
    const resolved = path.resolve(value);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return normalize(left) === normalize(right);
};
console.log(JSON.stringify({ resolvedDatabasePath: dbPath }));
if (apply && !isolated && !formal) throw new Error('Apply requires an explicit isolated or formal confirmation.');
if (apply && isolated && sameDatabasePath(dbPath, formalDbPath)) throw new Error('FORMAL_DATABASE_PATH_BLOCKED');
if (formal && !sameDatabasePath(dbPath, formalDbPath)) throw new Error('Formal confirmation may only target the formal DB path.');
if (!apply && (isolated || formal)) throw new Error('Confirmation flags require --apply.');

const db = new Database(dbPath, { readonly: !apply, fileMustExist: true });
db.pragma('foreign_keys = ON');
const products = db.prepare(`SELECT p.*, o.exchange_rate_snapshot FROM products p LEFT JOIN orders o ON o.id = p.order_id`).all() as Array<Record<string, unknown>>;
const components = db.prepare('SELECT bundle_product_id, component_product_id, quantity_per_bundle FROM bundle_components').all() as Array<{ bundle_product_id: number; component_product_id: number; quantity_per_bundle: number }>;
const transformations = db.prepare('SELECT id, status, result_product_id, before_snapshot_json, after_snapshot_json FROM product_transformations ORDER BY id').all() as Array<{ id: number; status: string; result_product_id: number | null; before_snapshot_json: string; after_snapshot_json: string }>;
const byId = new Map(products.map((p) => [Number(p.id), p]));
const byBundle = new Map<number, typeof components>();
for (const component of components) byBundle.set(component.bundle_product_id, [...(byBundle.get(component.bundle_product_id) ?? []), component]);

const map: CostMap = new Map();
const sourceIds = new Set<number>();
for (const product of products) {
  const id = Number(product.id);
  if (product.source_type !== 'import') continue;
  const line = Number(product.original_line_total_rmb), qty = Number(product.original_quantity), rate = Number(product.exchange_rate_snapshot);
  if (!Number.isFinite(line) || line < 0 || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(rate) || rate <= 0) {
    throw new Error(`UNRECALCULABLE_SOURCE_COST_GAP product=${id}`);
  }
  map.set(id, roundStoredProductUnitCostMyr(calculateNetProductUnitCostMyr({ lineAmountRmb: line, purchaseQuantity: qty, cnyPerMyr: rate })));
  sourceIds.add(id);
}

const visiting = new Set<number>();
function resolveBundle(id: number): number {
  if (map.has(id)) return map.get(id)!;
  if (visiting.has(id)) throw new Error(`TRANSFORMATION_COST_TOPOLOGY_BLOCKED cycle=${id}`);
  const product = byId.get(id), parts = byBundle.get(id);
  if (!product || product.source_type !== 'bundle' || !parts?.length) throw new Error(`TRANSFORMATION_COST_TOPOLOGY_BLOCKED bundle=${id}`);
  visiting.add(id);
  const value = parts.reduce((sum, part) => sum + resolveBundleOrSource(part.component_product_id) * part.quantity_per_bundle, 0);
  visiting.delete(id);
  const rounded = roundStoredProductUnitCostMyr(value);
  map.set(id, rounded);
  return rounded;
}
function resolveBundleOrSource(id: number): number {
  if (map.has(id)) return map.get(id)!;
  const product = byId.get(id);
  if (!product) throw new Error(`TRANSFORMATION_COST_TOPOLOGY_BLOCKED missing=${id}`);
  if (product.source_type === 'bundle') return resolveBundle(id);
  throw new Error(`TRANSFORMATION_COST_TOPOLOGY_BLOCKED unresolved-source=${id}`);
}
for (const product of products) if (product.source_type === 'bundle') resolveBundle(Number(product.id));

function rewriteSnapshot(text: string): [string, number] {
  const value = JSON.parse(text) as { products?: Array<{ productId: number; referenceUnitCostMyr?: number | null }>; receivingRecords?: Array<{ productId: number; referenceUnitCostMyr?: number | null }> };
  let updates = 0;
  for (const item of value.products ?? []) if (map.has(item.productId) && item.referenceUnitCostMyr !== map.get(item.productId)) { item.referenceUnitCostMyr = map.get(item.productId)!; updates++; }
  for (const item of value.receivingRecords ?? []) if (map.has(item.productId) && item.referenceUnitCostMyr !== map.get(item.productId)) { item.referenceUnitCostMyr = map.get(item.productId)!; updates++; }
  return [JSON.stringify(value), updates];
}

const result: Result = { baseUpdated: 0, bundleUpdated: 0, receivingUpdated: 0, snapshotUpdated: 0, unchanged: 0, totalOld: 0, totalNew: 0 };
const run = db.transaction(() => {
  const updateProduct = db.prepare('UPDATE products SET reference_unit_cost_myr = ? WHERE id = ?');
  for (const [id, cost] of map) {
    const old = Number(byId.get(id)?.reference_unit_cost_myr);
    if (old === cost) { result.unchanged++; continue; }
    if (apply) updateProduct.run(cost, id); result.totalOld += old; result.totalNew += cost;
    if (sourceIds.has(id)) result.baseUpdated++; else result.bundleUpdated++;
  }
  const updateReceiving = db.prepare('UPDATE receiving_records SET reference_unit_cost_myr = ? WHERE product_id = ? AND reference_unit_cost_myr IS NOT ?');
  for (const [id, cost] of map) {
    const count = db.prepare('SELECT COUNT(*) n FROM receiving_records WHERE product_id = ? AND reference_unit_cost_myr IS NOT ?').get(id, cost) as { n: number };
    result.receivingUpdated += count.n;
    if (apply) updateReceiving.run(cost, id, cost);
  }
  const updateSnapshot = db.prepare('UPDATE product_transformations SET before_snapshot_json = ?, after_snapshot_json = ? WHERE id = ?');
  for (const tx of transformations) {
    const [before, beforeN] = rewriteSnapshot(tx.before_snapshot_json); const [after, afterN] = rewriteSnapshot(tx.after_snapshot_json);
    if (beforeN || afterN) { if (apply) updateSnapshot.run(before, after, tx.id); result.snapshotUpdated += beforeN + afterN; }
  }
});
run();
console.log(JSON.stringify({ mode: apply ? (formal ? 'formal' : 'isolated') : 'dry-run', dbPath, productsWithComputedCost: map.size, transforms: transformations.length, splitRows: db.prepare('SELECT COUNT(*) n FROM product_splits').get(), result }, null, 2));
db.close();
