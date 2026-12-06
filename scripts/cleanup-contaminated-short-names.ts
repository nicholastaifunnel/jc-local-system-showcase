/**
 * Safely clear DeepSeek analysis text that was wrongly saved into products.short_name.
 * Does NOT clear normal short names. Does NOT call DeepSeek. Does NOT overwrite manual good names.
 *
 * Usage:
 *   npx tsx scripts/cleanup-contaminated-short-names.ts           # dry-run
 *   npx tsx scripts/cleanup-contaminated-short-names.ts --apply   # write after backup
 */
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { isContaminatedShortName } from '../lib/deepseek';
import { DATA_ROOT, ensureDataDirs } from '../lib/paths';

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function main() {
  const apply = process.argv.includes('--apply');
  ensureDataDirs();
  const dbPath = path.join(DATA_ROOT, 'jc-local.db');
  if (!fs.existsSync(dbPath)) {
    console.error('Database not found:', dbPath);
    process.exit(1);
  }

  const db = new Database(dbPath);
  const rows = db
    .prepare(
      `SELECT id, short_name, short_name_status
       FROM products
       WHERE active = 1 AND short_name IS NOT NULL AND trim(short_name) != ''`,
    )
    .all() as Array<{ id: number; short_name: string; short_name_status: string }>;

  const contaminated = rows.filter((row) => isContaminatedShortName(row.short_name));
  const kept = rows.length - contaminated.length;

  const report = {
    mode: apply ? 'apply' : 'dry-run',
    scannedNamed: rows.length,
    contaminated: contaminated.length,
    keptNormal: kept,
    clearedIds: contaminated.map((row) => row.id),
    samples: contaminated.slice(0, 10).map((row) => ({
      id: row.id,
      length: row.short_name.length,
      preview: row.short_name.slice(0, 80).replace(/\s+/g, ' '),
    })),
  };

  console.log(JSON.stringify(report, null, 2));

  if (!apply) {
    console.log('\nDry-run only. Re-run with --apply to clear contaminated short names.');
    db.close();
    return;
  }

  const projectRoot = path.dirname(DATA_ROOT);
  const backupPath = path.join(projectRoot, `data-backup-pre-shortname-cleanup-${stamp()}`);
  fs.mkdirSync(backupPath, { recursive: true });
  fs.copyFileSync(dbPath, path.join(backupPath, 'jc-local.db'));
  console.log('Backup written to', backupPath);

  const clear = db.prepare(
    `UPDATE products
     SET short_name = '',
         short_name_status = 'pending',
         short_name_error = NULL,
         updated_at = datetime('now')
     WHERE id = ?`,
  );

  const tx = db.transaction((ids: number[]) => {
    for (const id of ids) clear.run(id);
  });
  tx(contaminated.map((row) => row.id));

  const remaining = db
    .prepare(
      `SELECT COUNT(*) as c FROM products
       WHERE active = 1 AND short_name IS NOT NULL AND trim(short_name) != ''`,
    )
    .get() as { c: number };

  const stillBad = (
    db
      .prepare(
        `SELECT id, short_name FROM products
         WHERE active = 1 AND short_name IS NOT NULL AND trim(short_name) != ''`,
      )
      .all() as Array<{ id: number; short_name: string }>
  ).filter((row) => isContaminatedShortName(row.short_name));

  console.log(
    JSON.stringify(
      {
        cleared: contaminated.length,
        remainingNamed: remaining.c,
        remainingContaminated: stillBad.length,
        backup: backupPath,
      },
      null,
      2,
    ),
  );

  const reportPath = path.join(projectRoot, 'SHORT_NAME_CONTAMINATION_CLEANUP_REPORT.md');
  fs.writeFileSync(
    reportPath,
    `# Short Name Contamination Cleanup

- Mode: apply
- Scanned named products: ${rows.length}
- Contaminated cleared: ${contaminated.length}
- Normal short names kept: ${kept}
- Remaining named: ${remaining.c}
- Remaining contaminated: ${stillBad.length}
- Backup: \`${backupPath}\`
- Cleared product ids: ${contaminated.map((r) => r.id).join(', ') || '(none)'}
`,
    'utf8',
  );

  db.close();
}

main();
