import { closeDb, runMigrations } from '../lib/db';
import { ensureDataDirs } from '../lib/paths';

async function main() {
  ensureDataDirs();
  runMigrations();
  closeDb();
  console.log('Database migrations completed.');
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
