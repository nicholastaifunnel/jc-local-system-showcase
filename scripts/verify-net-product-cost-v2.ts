import Database from 'better-sqlite3';
import path from 'path';
import { calculateNetProductUnitCostMyr, roundStoredProductUnitCostMyr } from '../lib/net-product-cost';

const dbArg = process.argv.find((arg) => arg.startsWith('--db='));
if (!dbArg) throw new Error('Missing --db=isolated.db');
const resolvedDatabasePath = path.resolve(dbArg.slice(5));
const formalDatabasePath = path.resolve('data/jc-local.db');
const confirmFormalReadOnly = process.argv.includes('--confirm-formal-read-only-verification');
const normalizePath = (value: string) => {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};
console.log(JSON.stringify({ resolvedDatabasePath }));
if (normalizePath(resolvedDatabasePath) === normalizePath(formalDatabasePath) && !confirmFormalReadOnly) {
  throw new Error('FORMAL_DATABASE_PATH_BLOCKED');
}

const db = new Database(resolvedDatabasePath, { readonly: true, fileMustExist: true });
const rows = db.prepare(`SELECT p.id, p.original_line_total_rmb, p.original_quantity,
  p.reference_unit_cost_myr, o.exchange_rate_snapshot
  FROM products p JOIN orders o ON o.id = p.order_id WHERE p.source_type = 'import' ORDER BY p.id`).all() as Array<{
  id: number; original_line_total_rmb: number; original_quantity: number;
  reference_unit_cost_myr: number | null; exchange_rate_snapshot: number;
}>;
let exactRawMatches = 0, roundedMatches = 0, mismatches = 0, uncomputable = 0;
let maximumRawDifference = 0, maximumRoundedDifference = 0;
const mismatchProductIds: number[] = [];
for (const row of rows) {
  try {
    const raw = calculateNetProductUnitCostMyr({ lineAmountRmb: row.original_line_total_rmb,
      purchaseQuantity: row.original_quantity, cnyPerMyr: row.exchange_rate_snapshot });
    const rounded = roundStoredProductUnitCostMyr(raw);
    const stored = row.reference_unit_cost_myr;
    if (stored == null) { mismatches++; mismatchProductIds.push(row.id); continue; }
    const rawDiff = Math.abs(stored - raw), roundedDiff = Math.abs(stored - rounded);
    maximumRawDifference = Math.max(maximumRawDifference, rawDiff);
    maximumRoundedDifference = Math.max(maximumRoundedDifference, roundedDiff);
    if (rawDiff === 0) exactRawMatches++;
    else if (roundedDiff === 0) roundedMatches++;
    else { mismatches++; mismatchProductIds.push(row.id); }
  } catch { uncomputable++; mismatchProductIds.push(row.id); }
}
const focus = db.prepare(`SELECT p.id, p.reference_unit_cost_myr, p.original_line_total_rmb,
  p.original_quantity, o.exchange_rate_snapshot FROM products p JOIN orders o ON o.id=p.order_id
  WHERE p.id IN (579,580) ORDER BY p.id`).all();
console.log(JSON.stringify({ scannedBaseProducts: rows.length, exactRawMatches, roundedMatches, mismatches,
  uncomputable, maximumRawDifference, maximumRoundedDifference, mismatchProductIds, focus }, null, 2));
db.close();
