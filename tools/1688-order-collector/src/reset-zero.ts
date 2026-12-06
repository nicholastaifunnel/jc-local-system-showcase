import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { CollectorDatabase, type SystemOrderAllocation } from './database.js';
import { processExists } from './lock.js';
import {
  legacySystemOrderIndexPath,
  privateSystemOrderIndexPath,
  readSystemOrderIndex,
  SYSTEM_ORDER_INDEX_STORAGE,
  type SystemOrderIndexAllocation
} from './system-order-index.js';

export const ZERO_RESET_PHRASE = 'RESET_COLLECTOR_TO_ZERO';

const OPERATIONAL_DIRECTORIES = [
  'staging',
  'metadata',
  'partial',
  'failures',
  'runtime',
  'logs',
  'locks'
] as const;
const SYSTEM_ORDER_PATTERN = /^系统订单 ([1-9]\d*)$/;
const IMAGE_PATTERN = /^([1-9]\d*)\.(?:jpe?g|png|webp)$/i;

export interface FileInventory {
  files: number;
  directories: number;
  bytes: number;
}

export interface ZeroResetPreview {
  collectorRoot: string;
  systemOrderRoot: string;
  databaseRows: Record<string, number>;
  files: Record<string, FileInventory>;
  profile: FileInventory & { exists: boolean };
  bindingPreserved: boolean;
  systemOrders: {
    folders: number;
    minimumNumber: number | null;
    maximumNumber: number | null;
    pdfs: number;
    images: number;
    bytes: number;
    indexExists: boolean;
    indexStorage: typeof SYSTEM_ORDER_INDEX_STORAGE;
    indexPath: string;
    legacyIndexExists: boolean;
    indexLastAllocatedNumber: number | null;
    allocationRows: number;
  };
  unknownItems: string[];
  deletableFolders: string[];
  auditPath: string | null;
}

function normalized(value: string): string {
  return path.resolve(value).replace(/[\\/]+$/, '').toLowerCase();
}

function requireExact(actual: string, expected: string, code: string): string {
  if (normalized(actual) !== normalized(expected)) throw new Error(code);
  const resolved = path.resolve(actual);
  if (resolved === path.parse(resolved).root) throw new Error(code);
  return resolved;
}

function directChild(root: string, child: string): boolean {
  const relative = path.relative(root, child);
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative) &&
    !relative.includes(path.sep);
}

function inventory(root: string): FileInventory {
  if (!fs.existsSync(root)) return { files: 0, directories: 0, bytes: 0 };
  let files = 0;
  let directories = 0;
  let bytes = 0;
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop()!;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const target = path.join(current, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`RESET_REPARSE_POINT_BLOCKED:${target}`);
      if (entry.isDirectory()) {
        directories += 1;
        pending.push(target);
      } else if (entry.isFile()) {
        files += 1;
        bytes += fs.statSync(target).size;
      } else {
        throw new Error(`RESET_UNKNOWN_FILE_TYPE:${target}`);
      }
    }
  }
  return { files, directories, bytes };
}

function activeCollectorPid(root: string): number | null {
  const lockPath = path.join(root, 'locks', 'collector.lock');
  if (!fs.existsSync(lockPath)) return null;
  const pid = Number.parseInt(fs.readFileSync(lockPath, 'utf8'), 10);
  return processExists(pid) ? pid : null;
}

function tableCount(database: Database.Database, table: string): number {
  const exists = database.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?"
  ).get(table);
  if (!exists) return 0;
  return Number((database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as {
    count: number;
  }).count);
}

function validateFolder(
  root: string,
  folderName: string,
  byNumber: Map<number, SystemOrderAllocation>,
  indexByOrder: Map<string, SystemOrderIndexAllocation>
): { number: number; orderNumber: string; pdfs: number; images: number; bytes: number } {
  const match = folderName.match(SYSTEM_ORDER_PATTERN);
  if (!match) throw new Error(`RESET_SYSTEM_ORDER_NAME_INVALID:${folderName}`);
  const number = Number(match[1]);
  const folder = path.join(root, folderName);
  if (!directChild(root, folder)) throw new Error(`RESET_PATH_ESCAPE:${folder}`);
  const stat = fs.lstatSync(folder);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`RESET_REPARSE_POINT_BLOCKED:${folder}`);
  }
  const entries = fs.readdirSync(folder, { withFileTypes: true });
  if (entries.some((entry) => entry.isDirectory() || entry.isSymbolicLink() || !entry.isFile())) {
    throw new Error(`RESET_SYSTEM_ORDER_NOT_FLAT:${folder}`);
  }
  const files = entries.map((entry) => entry.name);
  const pdfs = files.filter((name) => /\.pdf$/i.test(name));
  const images = files.filter((name) => IMAGE_PATTERN.test(name));
  const other = files.filter((name) => !pdfs.includes(name) && !images.includes(name));
  if (pdfs.length !== 1 || images.length < 1 || other.length > 0) {
    throw new Error(`RESET_SYSTEM_ORDER_SHAPE_INVALID:${folder}`);
  }
  const ordinals = images.map((name) => Number(name.match(IMAGE_PATTERN)![1])).sort((a, b) => a - b);
  if (ordinals.some((ordinal, index) => ordinal !== index + 1)) {
    throw new Error(`RESET_SYSTEM_ORDER_IMAGE_SEQUENCE_INVALID:${folder}`);
  }
  const orderNumber = path.basename(pdfs[0]!, path.extname(pdfs[0]!));
  if (!/^\d+$/.test(orderNumber)) throw new Error(`RESET_PDF_ORDER_NUMBER_INVALID:${folder}`);
  const databaseAllocation = byNumber.get(number);
  const indexAllocation = indexByOrder.get(orderNumber);
  if (!databaseAllocation && !indexAllocation) {
    throw new Error(`RESET_SYSTEM_ORDER_UNCLAIMED:${folder}`);
  }
  if (databaseAllocation &&
      (databaseAllocation.order_number !== orderNumber || databaseAllocation.folder_name !== folderName)) {
    throw new Error(`RESET_ALLOCATION_CONFLICT:${folder}`);
  }
  if (indexAllocation &&
      (indexAllocation.systemOrderNumber !== number || indexAllocation.folderName !== folderName)) {
    throw new Error(`RESET_INDEX_CONFLICT:${folder}`);
  }
  if (databaseAllocation && indexAllocation &&
      databaseAllocation.system_order_number !== indexAllocation.systemOrderNumber) {
    throw new Error(`RESET_INDEX_ALLOCATION_CONFLICT:${folder}`);
  }
  return {
    number,
    orderNumber,
    pdfs: 1,
    images: images.length,
    bytes: files.reduce((total, name) => total + fs.statSync(path.join(folder, name)).size, 0)
  };
}

export function previewCollectorZeroReset(input: {
  collectorRoot: string;
  expectedCollectorRoot: string;
  systemOrderRoot: string;
  expectedSystemOrderRoot: string;
}): ZeroResetPreview {
  const collectorRoot = requireExact(
    input.collectorRoot,
    input.expectedCollectorRoot,
    'RESET_COLLECTOR_ROOT_NOT_EXACT'
  );
  const systemOrderRoot = requireExact(
    input.systemOrderRoot,
    input.expectedSystemOrderRoot,
    'RESET_SYSTEM_ORDER_ROOT_NOT_EXACT'
  );
  const activePid = activeCollectorPid(collectorRoot);
  if (activePid) throw new Error(`COLLECTOR_STILL_RUNNING:${activePid}`);

  const databaseRows: Record<string, number> = {};
  const allocations: SystemOrderAllocation[] = [];
  let bindingPreserved = false;
  const databasePath = path.join(collectorRoot, 'collector.db');
  if (fs.existsSync(databasePath)) {
    const database = new Database(databasePath, { readonly: true, fileMustExist: true });
    for (const table of [
      'orders',
      'order_revisions',
      'runs',
      'run_queue',
      'events',
      'processed_order_history',
      'system_order_allocations'
    ]) {
      databaseRows[table] = tableCount(database, table);
    }
    if (databaseRows.system_order_allocations) {
      allocations.push(...database.prepare(
        'SELECT * FROM system_order_allocations ORDER BY system_order_number'
      ).all() as SystemOrderAllocation[]);
    }
    const meta = (key: string) => (database.prepare(
      'SELECT value FROM collector_meta WHERE key=?'
    ).get(key) as { value?: string } | undefined)?.value;
    bindingPreserved = Boolean(meta('bound_account_id') && meta('bound_account_name'));
    const activeRuns = tableCount(database, 'runs') > 0
      ? Number((database.prepare(`
          SELECT COUNT(*) AS count FROM runs
          WHERE finished_at IS NULL OR status IN ('RUNNING','STARTING','SCANNING','COLLECTING')
        `).get() as { count: number }).count)
      : 0;
    database.close();
    if (activeRuns > 0) throw new Error(`COLLECTOR_ACTIVE_RUNS:${activeRuns}`);
  }

  const privateIndexPath = privateSystemOrderIndexPath(collectorRoot);
  const legacyIndexPath = legacySystemOrderIndexPath(systemOrderRoot);
  const unknownItems: string[] = [];
  let indexExists = false;
  let indexLastAllocatedNumber: number | null = null;
  let indexByOrder = new Map<string, SystemOrderIndexAllocation>();
  try {
    const index = readSystemOrderIndex(privateIndexPath);
    indexExists = index.exists;
    indexLastAllocatedNumber = index.index?.lastAllocatedNumber ?? null;
    indexByOrder = new Map(Object.entries(index.index?.allocations ?? {}));
  } catch {
    indexExists = fs.existsSync(privateIndexPath);
    unknownItems.push(privateIndexPath);
  }
  const legacyIndexExists = fs.existsSync(legacyIndexPath);
  if (legacyIndexExists) unknownItems.push(legacyIndexPath);
  const byNumber = new Map(allocations.map((allocation) => [
    allocation.system_order_number,
    allocation
  ]));
  const databaseByOrder = new Map(allocations.map((allocation) => [
    allocation.order_number,
    allocation
  ]));
  for (const allocation of allocations) {
    const indexed = indexByOrder.get(allocation.order_number);
    if (!indexed ||
        indexed.systemOrderNumber !== allocation.system_order_number ||
        indexed.folderName !== allocation.folder_name ||
        indexed.allocatedAt !== allocation.allocated_at ||
        indexed.completionStatus !== allocation.completion_status ||
        indexed.fingerprint !== allocation.fingerprint) {
      unknownItems.push(`INDEX_DB:${allocation.order_number}:系统订单 ${allocation.system_order_number}`);
    }
  }
  for (const [orderNumber, indexed] of indexByOrder) {
    if (!databaseByOrder.has(orderNumber)) {
      unknownItems.push(`INDEX_ONLY:${orderNumber}:系统订单 ${indexed.systemOrderNumber}`);
    }
  }
  const folderResults: ReturnType<typeof validateFolder>[] = [];
  if (fs.existsSync(systemOrderRoot)) {
    for (const entry of fs.readdirSync(systemOrderRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !SYSTEM_ORDER_PATTERN.test(entry.name)) {
        unknownItems.push(path.join(systemOrderRoot, entry.name));
        continue;
      }
      try {
        folderResults.push(validateFolder(systemOrderRoot, entry.name, byNumber, indexByOrder));
      } catch {
        unknownItems.push(path.join(systemOrderRoot, entry.name));
      }
    }
  }
  const files = Object.fromEntries(OPERATIONAL_DIRECTORIES.map((name) => [
    name,
    inventory(path.join(collectorRoot, name))
  ]));
  const profilePath = path.join(collectorRoot, 'profile');
  const profileInventory = inventory(profilePath);
  const numbers = folderResults.map((folder) => folder.number).sort((a, b) => a - b);
  return {
    collectorRoot,
    systemOrderRoot,
    databaseRows,
    files,
    profile: { exists: fs.existsSync(profilePath), ...profileInventory },
    bindingPreserved,
    systemOrders: {
      folders: folderResults.length,
      minimumNumber: numbers[0] ?? null,
      maximumNumber: numbers.at(-1) ?? null,
      pdfs: folderResults.reduce((sum, folder) => sum + folder.pdfs, 0),
      images: folderResults.reduce((sum, folder) => sum + folder.images, 0),
      bytes: folderResults.reduce((sum, folder) => sum + folder.bytes, 0),
      indexExists,
      indexStorage: SYSTEM_ORDER_INDEX_STORAGE,
      indexPath: privateIndexPath,
      legacyIndexExists,
      indexLastAllocatedNumber,
      allocationRows: allocations.length
    },
    unknownItems: [...new Set(unknownItems)].sort(),
    deletableFolders: folderResults
      .sort((left, right) => left.number - right.number)
      .map((folder) => `系统订单 ${folder.number}`),
    auditPath: null
  };
}

function writeAudit(root: string, preview: ZeroResetPreview): string {
  const auditRoot = path.join(root, 'backups');
  fs.mkdirSync(auditRoot, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(auditRoot, `reset-zero-audit-${stamp}.json`);
  fs.writeFileSync(target, `${JSON.stringify({ createdAt: new Date().toISOString(), ...preview }, null, 2)}\n`);
  return target;
}

export function resetCollectorToZero(
  input: Parameters<typeof previewCollectorZeroReset>[0] & { confirmation: string }
): ZeroResetPreview {
  if (input.confirmation !== ZERO_RESET_PHRASE) throw new Error('RESET_CONFIRMATION_INVALID');
  const before = previewCollectorZeroReset(input);
  if (before.unknownItems.length > 0) {
    throw new Error(`RESET_UNKNOWN_ITEMS:${before.unknownItems.join('|')}`);
  }
  const auditPath = writeAudit(before.collectorRoot, before);
  const databasePath = path.join(before.collectorRoot, 'collector.db');
  if (fs.existsSync(databasePath)) {
    const database = new CollectorDatabase(databasePath);
    database.resetToZero();
    database.close();
  }
  for (const name of OPERATIONAL_DIRECTORIES) {
    const directory = path.join(before.collectorRoot, name);
    fs.mkdirSync(directory, { recursive: true });
    for (const entry of fs.readdirSync(directory)) {
      const target = path.join(directory, entry);
      if (!directChild(directory, target)) throw new Error(`RESET_PATH_ESCAPE:${target}`);
      fs.rmSync(target, { recursive: true, force: false });
    }
  }
  for (const folderName of before.deletableFolders) {
    const target = path.join(before.systemOrderRoot, folderName);
    if (!directChild(before.systemOrderRoot, target)) throw new Error(`RESET_PATH_ESCAPE:${target}`);
    fs.rmSync(target, { recursive: true, force: false });
  }
  const privateIndex = privateSystemOrderIndexPath(before.collectorRoot);
  const legacyIndex = legacySystemOrderIndexPath(before.systemOrderRoot);
  if (fs.existsSync(privateIndex)) fs.unlinkSync(privateIndex);
  if (fs.existsSync(legacyIndex)) fs.unlinkSync(legacyIndex);

  const after = previewCollectorZeroReset(input);
  const databaseEmpty = [
    'orders',
    'order_revisions',
    'runs',
    'run_queue',
    'events',
    'processed_order_history',
    'system_order_allocations'
  ].every((table) => (after.databaseRows[table] ?? 0) === 0);
  const filesEmpty = Object.values(after.files).every(
    ({ files, directories, bytes }) => files === 0 && directories === 0 && bytes === 0
  );
  if (!databaseEmpty ||
      !filesEmpty ||
      after.systemOrders.folders !== 0 ||
      after.systemOrders.indexExists ||
      after.systemOrders.legacyIndexExists ||
      after.unknownItems.length > 0 ||
      after.profile.exists !== before.profile.exists ||
      after.bindingPreserved !== before.bindingPreserved) {
    throw new Error('RESET_ZERO_VERIFICATION_FAILED');
  }
  return { ...after, auditPath };
}
