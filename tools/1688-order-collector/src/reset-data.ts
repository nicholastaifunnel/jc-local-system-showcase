import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { CollectorDatabase } from './database.js';
import { processExists } from './lock.js';

export interface ResetPreview {
  root: string;
  databaseRows: Record<string, number>;
  preservedDatabaseRows: Record<string, number>;
  files: Record<string, { count: number; bytes: number }>;
  profilePreserved: true;
  bindingPreserved: boolean;
}

const OPERATIONAL_DIRECTORIES = ['staging', 'metadata', 'partial', 'failures', 'runtime', 'logs', 'locks'] as const;

function samePath(left: string, right: string): boolean {
  const normalize = (value: string) => path.resolve(value).replace(/[\\/]+$/, '').toLowerCase();
  return normalize(left) === normalize(right);
}

function directoryInventory(root: string): { count: number; bytes: number } {
  if (!fs.existsSync(root)) return { count: 0, bytes: 0 };
  let count = 0;
  let bytes = 0;
  const visit = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) {
        count += 1;
        bytes += fs.statSync(full).size;
      }
    }
  };
  visit(root);
  return { count, bytes };
}

function activeCollectorPid(root: string): number | null {
  const lockPath = path.join(root, 'locks', 'collector.lock');
  if (!fs.existsSync(lockPath)) return null;
  const pid = Number.parseInt(fs.readFileSync(lockPath, 'utf8'), 10);
  return processExists(pid) ? pid : null;
}

export function previewCollectorReset(root: string, expectedRoot: string): ResetPreview {
  if (!samePath(root, expectedRoot)) throw new Error('RESET_ROOT_NOT_EXACT');
  const activePid = activeCollectorPid(root);
  if (activePid) throw new Error(`COLLECTOR_STILL_RUNNING:${activePid}`);
  const dbPath = path.join(root, 'collector.db');
  const databaseRows: Record<string, number> = {};
  const preservedDatabaseRows: Record<string, number> = {};
  let bindingPreserved = false;
  if (fs.existsSync(dbPath)) {
    const database = new Database(dbPath, { readonly: true, fileMustExist: true });
    for (const table of ['orders', 'order_revisions', 'runs', 'run_queue', 'events']) {
      databaseRows[table] = Number((database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count);
    }
    const hasAllocations = Boolean(database.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='system_order_allocations'"
    ).get());
    preservedDatabaseRows.system_order_allocations = hasAllocations
      ? Number((
        database.prepare('SELECT COUNT(*) AS count FROM system_order_allocations').get() as { count: number }
      ).count)
      : 0;
    const hasProcessedHistory = Boolean(database.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='processed_order_history'"
    ).get());
    preservedDatabaseRows.processed_order_history = hasProcessedHistory
      ? Number((
        database.prepare('SELECT COUNT(*) AS count FROM processed_order_history').get() as { count: number }
      ).count)
      : 0;
    const meta = (key: string) =>
      (database.prepare('SELECT value FROM collector_meta WHERE key = ?').get(key) as { value: string } | undefined)?.value;
    bindingPreserved = Boolean(meta('bound_account_id') && meta('bound_account_name'));
    database.close();
  }
  const files = Object.fromEntries(
    OPERATIONAL_DIRECTORIES.map((name) => [name, directoryInventory(path.join(root, name))])
  );
  return {
    root: path.resolve(root),
    databaseRows,
    preservedDatabaseRows,
    files,
    profilePreserved: true,
    bindingPreserved
  };
}

export function resetCollectorData(root: string, expectedRoot: string): ResetPreview {
  const before = previewCollectorReset(root, expectedRoot);
  const dbPath = path.join(root, 'collector.db');
  if (fs.existsSync(dbPath)) {
    const database = new CollectorDatabase(dbPath);
    database.resetOperationalData();
    database.close();
  }
  for (const name of OPERATIONAL_DIRECTORIES) {
    const directory = path.join(root, name);
    fs.mkdirSync(directory, { recursive: true });
    for (const entry of fs.readdirSync(directory)) {
      fs.rmSync(path.join(directory, entry), { recursive: true, force: false });
    }
  }
  const after = previewCollectorReset(root, expectedRoot);
  if (Object.values(after.databaseRows).some((count) => count !== 0) ||
      Object.values(after.files).some(({ count, bytes }) => count !== 0 || bytes !== 0) ||
      after.preservedDatabaseRows.system_order_allocations !== before.preservedDatabaseRows.system_order_allocations ||
      after.preservedDatabaseRows.processed_order_history !== before.preservedDatabaseRows.processed_order_history ||
      after.bindingPreserved !== before.bindingPreserved) {
    throw new Error('RESET_VERIFICATION_FAILED');
  }
  return after;
}
