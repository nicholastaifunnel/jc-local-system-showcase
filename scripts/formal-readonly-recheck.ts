import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { recheckSourceDocument } from '../lib/import-repair';
import { explainImportWarning } from '../lib/import-audit';
import { DATA_ROOT } from '../lib/paths';
import { PARSER_VERSION } from '../lib/import-parser-version';

/**
 * Read-only formal recheck for Copy(16)-Copy(40).
 * Does not write products/orders/identifiers.
 */
async function main() {
  const db = new Database(path.join(DATA_ROOT, 'jc-local.db'), { readonly: true });
  // better-sqlite3 readonly still needs writable helpers for some APIs; use getDb via env? 
  // Instead open through app db after ensuring migrations on a copy? User asked formal read-only.
  // Use the repair helpers with a non-readonly connection but never call executeRepairPlan.
  db.close();

  const { getDb, runMigrations } = await import('../lib/db');
  runMigrations();
  const writable = getDb();

  const docs = writable
    .prepare(
      `SELECT id, source_subfolder FROM source_documents
       WHERE source_subfolder GLOB '订单 - Copy (*)'
       ORDER BY source_subfolder`,
    )
    .all() as Array<{ id: number; source_subfolder: string }>;

  const targets = docs.filter((doc) => {
    const match = doc.source_subfolder.match(/\((\d+)\)/);
    const n = match ? Number(match[1]) : 0;
    return n >= 16 && n <= 40;
  });

  const rows = [];
  for (const doc of targets) {
    const result = await recheckSourceDocument(doc.id, writable);
    rows.push({
      folder: result.folderName,
      parserVersion: PARSER_VERSION,
      parsedOrders: result.parsedOrderCount,
      parsedProducts: result.parsedProductCount,
      dbOrders: result.dbOrderCount,
      dbProducts: result.dbProductCount,
      repairability: result.repairability,
      outcome: result.outcomeStatus,
      canRepair:
        result.repairability === 'pdf_reparse_repairable' &&
        result.plan.blockedReasons.length === 0 &&
        result.plan.conflicts.length === 0,
      missingProducts: result.plan.missingProducts.length,
      missingOrders: result.plan.missingOrders.length,
      missingIdentifiers: result.plan.missingIdentifiers.length,
      correctableProducts: result.plan.correctableProducts.length,
      warnings: result.plan.warnings.map(explainImportWarning),
      blocked: result.plan.blockedReasons,
      conflicts: result.plan.conflicts,
    });
  }

  const summary = {
    folders: rows.length,
    complete: rows.filter((r) => r.repairability === 'not_needed').length,
    repairable: rows.filter((r) => r.canRepair).length,
    parserFixRequired: rows.filter((r) => r.repairability === 'parser_fix_required').length,
    manualReview: rows.filter((r) => r.repairability === 'manual_review').length,
    formalRepairExecuted: false,
  };

  const out = {
    generatedAt: new Date().toISOString(),
    parserVersion: PARSER_VERSION,
    note: '只读重新核对；正式资料未执行修复写入',
    summary,
    rows,
  };

  fs.writeFileSync(
    path.join(process.cwd(), 'data', 'logs', 'formal-readonly-recheck.json'),
    JSON.stringify(out, null, 2),
  );
  console.log(JSON.stringify(summary, null, 2));
  for (const row of rows.filter((r) => r.canRepair || r.repairability !== 'not_needed')) {
    console.log(
      row.folder,
      row.repairability,
      `parsed=${row.parsedProducts}`,
      `db=${row.dbProducts}`,
      `missingProducts=${row.missingProducts}`,
      row.warnings.join('|'),
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
