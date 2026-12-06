import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SystemOrderAllocation } from './database.js';

export const SYSTEM_ORDER_INDEX_FILENAME = '.jc-system-order-index.json';
export const SYSTEM_ORDER_INDEX_STORAGE = 'COLLECTOR_PRIVATE_DATA';

export interface SystemOrderIndexAllocation {
  systemOrderNumber: number;
  folderName: string;
  allocatedAt: string;
  completionStatus: string;
  fingerprint: string;
}

export interface SystemOrderIndex {
  schemaVersion: 1;
  lastAllocatedNumber: number;
  updatedAt: string;
  allocations: Record<string, SystemOrderIndexAllocation>;
}

export interface SystemOrderIndexRead {
  path: string;
  exists: boolean;
  index: SystemOrderIndex | null;
  bytes: Buffer | null;
  sha256: string | null;
}

export interface SystemOrderIndexMigration {
  status:
    | 'PRIVATE_ONLY'
    | 'MIGRATED'
    | 'REDUNDANT_LEGACY_REMOVED'
    | 'RECOVERED_FROM_DATABASE'
    | 'EMPTY';
  privatePath: string;
  legacyPath: string;
  backupPath: string | null;
  sha256: string | null;
  lastAllocatedNumber: number | null;
  allocationCount: number;
}

export interface SystemOrderIndexMigrationDependencies {
  writeAtomically?: (target: string, bytes: Buffer) => void;
  readFile?: (target: string) => Buffer;
  unlink?: (target: string) => void;
  now?: () => Date;
}

function folderName(number: number): string {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('SYSTEM_ORDER_NUMBER_INVALID');
  return `系统订单 ${number}`;
}

function safeConfiguredRoot(root: string): string {
  if (!path.isAbsolute(root) || root.startsWith('\\\\') || root.startsWith('//')) {
    throw new Error('SYSTEM_ORDER_INDEX_PATH_UNSAFE');
  }
  const resolved = path.resolve(root);
  if (resolved === path.parse(resolved).root) throw new Error('SYSTEM_ORDER_INDEX_PATH_UNSAFE');
  return resolved;
}

function directChild(root: string, filename: string): string {
  const resolvedRoot = safeConfiguredRoot(root);
  const target = path.resolve(resolvedRoot, filename);
  const relative = path.relative(resolvedRoot, target);
  if (!relative || relative.includes(path.sep) || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('SYSTEM_ORDER_INDEX_PATH_UNSAFE');
  }
  return target;
}

export function privateSystemOrderIndexPath(collectorRoot: string): string {
  return directChild(collectorRoot, SYSTEM_ORDER_INDEX_FILENAME);
}

export function legacySystemOrderIndexPath(systemOrderRoot: string): string {
  return directChild(systemOrderRoot, SYSTEM_ORDER_INDEX_FILENAME);
}

function validIndexAllocation(value: unknown): value is SystemOrderIndexAllocation {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return Number.isSafeInteger(record.systemOrderNumber) &&
    Number(record.systemOrderNumber) > 0 &&
    record.folderName === folderName(Number(record.systemOrderNumber)) &&
    typeof record.allocatedAt === 'string' &&
    typeof record.completionStatus === 'string' &&
    typeof record.fingerprint === 'string';
}

export function parseSystemOrderIndex(bytes: Buffer): SystemOrderIndex {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new Error('SYSTEM_ORDER_INDEX_INVALID');
  }
  if (parsed.schemaVersion !== 1 ||
      !Number.isSafeInteger(parsed.lastAllocatedNumber) ||
      Number(parsed.lastAllocatedNumber) < 0 ||
      !parsed.allocations ||
      typeof parsed.allocations !== 'object') {
    throw new Error('SYSTEM_ORDER_INDEX_INVALID');
  }
  const allocations = parsed.allocations as Record<string, unknown>;
  if (Object.entries(allocations).some(
    ([order, value]) => !/^\d+$/.test(order) || !validIndexAllocation(value)
  )) {
    throw new Error('SYSTEM_ORDER_INDEX_INVALID');
  }
  const highestAllocation = Math.max(
    0,
    ...Object.values(allocations).map(
      (allocation) => Number((allocation as SystemOrderIndexAllocation).systemOrderNumber)
    )
  );
  if (Number(parsed.lastAllocatedNumber) < highestAllocation) {
    throw new Error('SYSTEM_ORDER_INDEX_INVALID');
  }
  return {
    schemaVersion: 1,
    lastAllocatedNumber: Number(parsed.lastAllocatedNumber),
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    allocations: allocations as Record<string, SystemOrderIndexAllocation>
  };
}

export function readSystemOrderIndex(
  target: string,
  readFile: (path: string) => Buffer = (file) => fs.readFileSync(file)
): SystemOrderIndexRead {
  if (!fs.existsSync(target)) {
    return { path: target, exists: false, index: null, bytes: null, sha256: null };
  }
  const bytes = readFile(target);
  const index = parseSystemOrderIndex(bytes);
  return {
    path: target,
    exists: true,
    index,
    bytes,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase()
  };
}

export function indexFromDatabaseAllocations(
  allocations: SystemOrderAllocation[],
  updatedAt = new Date().toISOString()
): SystemOrderIndex {
  const byOrder: Record<string, SystemOrderIndexAllocation> = {};
  const byNumber = new Set<number>();
  for (const allocation of [...allocations].sort(
    (left, right) => left.system_order_number - right.system_order_number
  )) {
    if (byOrder[allocation.order_number] || byNumber.has(allocation.system_order_number)) {
      throw new Error('SYSTEM_ORDER_ALLOCATION_CONFLICT');
    }
    if (allocation.folder_name !== folderName(allocation.system_order_number)) {
      throw new Error('SYSTEM_ORDER_ALLOCATION_CONFLICT');
    }
    byNumber.add(allocation.system_order_number);
    byOrder[allocation.order_number] = {
      systemOrderNumber: allocation.system_order_number,
      folderName: allocation.folder_name,
      allocatedAt: allocation.allocated_at,
      completionStatus: allocation.completion_status,
      fingerprint: allocation.fingerprint
    };
  }
  return {
    schemaVersion: 1,
    lastAllocatedNumber: Math.max(0, ...byNumber),
    updatedAt,
    allocations: byOrder
  };
}

export function systemOrderIndexBytes(index: SystemOrderIndex): Buffer {
  return Buffer.from(`${JSON.stringify(index, null, 2)}\n`, 'utf8');
}

function assertMatchesDatabase(index: SystemOrderIndex, allocations: SystemOrderAllocation[]): void {
  const databaseIndex = indexFromDatabaseAllocations(allocations, index.updatedAt);
  if (index.lastAllocatedNumber < databaseIndex.lastAllocatedNumber ||
      Object.keys(index.allocations).length !== Object.keys(databaseIndex.allocations).length) {
    throw new Error('SYSTEM_ORDER_INDEX_DATABASE_CONFLICT');
  }
  for (const [orderNumber, expected] of Object.entries(databaseIndex.allocations)) {
    const actual = index.allocations[orderNumber];
    if (!actual ||
        actual.systemOrderNumber !== expected.systemOrderNumber ||
        actual.folderName !== expected.folderName ||
        actual.allocatedAt !== expected.allocatedAt ||
        actual.completionStatus !== expected.completionStatus ||
        actual.fingerprint !== expected.fingerprint) {
      throw new Error('SYSTEM_ORDER_INDEX_DATABASE_CONFLICT');
    }
  }
}

function syncDirectoryBestEffort(directory: string): void {
  let fd: number | undefined;
  try {
    fd = fs.openSync(directory, 'r');
    fs.fsyncSync(fd);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!['EACCES', 'EPERM', 'EISDIR', 'EINVAL', 'ENOTSUP'].includes(code ?? '')) throw error;
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

export function writeSystemOrderIndexAtomically(
  target: string,
  bytes: Buffer,
  options: { replace?: boolean } = {}
): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = path.join(
    path.dirname(target),
    `${path.basename(target)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  );
  let fd: number | undefined;
  try {
    fd = fs.openSync(temp, 'wx');
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    if (fs.statSync(temp).size !== bytes.length) throw new Error('SYSTEM_ORDER_INDEX_WRITE_INCOMPLETE');
    if (fs.existsSync(target) && !options.replace) throw new Error('SYSTEM_ORDER_INDEX_CONFLICT');
    fs.renameSync(temp, target);
    syncDirectoryBestEffort(path.dirname(target));
  } finally {
    if (fd != null) fs.closeSync(fd);
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

function migrationBackupPath(
  collectorRoot: string,
  sha256: string,
  now: Date
): string {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  return path.join(
    safeConfiguredRoot(collectorRoot),
    'backups',
    `system-order-index-migration-${stamp}-${sha256.slice(0, 12)}.json`
  );
}

function assertNoLegacyMigrationHazards(systemOrderRoot: string): void {
  if (!fs.existsSync(systemOrderRoot)) return;
  for (const entry of fs.readdirSync(systemOrderRoot, { withFileTypes: true })) {
    if (/^\.系统订单 ([1-9]\d*)\.pending-/.test(entry.name) ||
        entry.name === '.jc-system-order-sequence.lock') {
      throw new Error('SYSTEM_ORDER_INDEX_MIGRATION_BLOCKED');
    }
  }
}

export function prepareSystemOrderIndexStorage(input: {
  collectorRoot: string;
  systemOrderRoot: string;
  databaseAllocations: SystemOrderAllocation[];
}, dependencies: SystemOrderIndexMigrationDependencies = {}): SystemOrderIndexMigration {
  const privatePath = privateSystemOrderIndexPath(input.collectorRoot);
  const legacyPath = legacySystemOrderIndexPath(input.systemOrderRoot);
  const readFile = dependencies.readFile ?? ((target: string) => fs.readFileSync(target));
  const writeAtomically = dependencies.writeAtomically ?? writeSystemOrderIndexAtomically;
  const unlink = dependencies.unlink ?? ((target: string) => fs.unlinkSync(target));
  const now = dependencies.now ?? (() => new Date());
  const privateRead = readSystemOrderIndex(privatePath, readFile);
  const legacyRead = readSystemOrderIndex(legacyPath, readFile);

  if (privateRead.index) assertMatchesDatabase(privateRead.index, input.databaseAllocations);
  if (legacyRead.index) assertMatchesDatabase(legacyRead.index, input.databaseAllocations);

  if (privateRead.exists && legacyRead.exists) {
    if (!privateRead.bytes?.equals(legacyRead.bytes ?? Buffer.alloc(0))) {
      throw new Error('SYSTEM_ORDER_INDEX_CONFLICT');
    }
    assertNoLegacyMigrationHazards(input.systemOrderRoot);
    const backupPath = migrationBackupPath(input.collectorRoot, privateRead.sha256!, now());
    writeAtomically(backupPath, legacyRead.bytes!);
    const backupRead = readSystemOrderIndex(backupPath, readFile);
    if (!backupRead.bytes?.equals(legacyRead.bytes!)) throw new Error('SYSTEM_ORDER_INDEX_BACKUP_FAILED');
    unlink(legacyPath);
    syncDirectoryBestEffort(path.dirname(legacyPath));
    return {
      status: 'REDUNDANT_LEGACY_REMOVED',
      privatePath,
      legacyPath,
      backupPath,
      sha256: privateRead.sha256,
      lastAllocatedNumber: privateRead.index!.lastAllocatedNumber,
      allocationCount: Object.keys(privateRead.index!.allocations).length
    };
  }

  if (privateRead.index) {
    return {
      status: 'PRIVATE_ONLY',
      privatePath,
      legacyPath,
      backupPath: null,
      sha256: privateRead.sha256,
      lastAllocatedNumber: privateRead.index.lastAllocatedNumber,
      allocationCount: Object.keys(privateRead.index.allocations).length
    };
  }

  if (legacyRead.index) {
    assertNoLegacyMigrationHazards(input.systemOrderRoot);
    const backupPath = migrationBackupPath(input.collectorRoot, legacyRead.sha256!, now());
    writeAtomically(backupPath, legacyRead.bytes!);
    const backupRead = readSystemOrderIndex(backupPath, readFile);
    if (!backupRead.bytes?.equals(legacyRead.bytes!)) throw new Error('SYSTEM_ORDER_INDEX_BACKUP_FAILED');
    writeAtomically(privatePath, legacyRead.bytes!);
    let verified: SystemOrderIndexRead;
    try {
      verified = readSystemOrderIndex(privatePath, readFile);
      if (!verified.bytes?.equals(legacyRead.bytes!) ||
          verified.sha256 !== legacyRead.sha256) {
        throw new Error('SYSTEM_ORDER_INDEX_MIGRATION_VERIFICATION_FAILED');
      }
    } catch {
      if (fs.existsSync(privatePath)) unlink(privatePath);
      throw new Error('SYSTEM_ORDER_INDEX_MIGRATION_VERIFICATION_FAILED');
    }
    unlink(legacyPath);
    syncDirectoryBestEffort(path.dirname(legacyPath));
    return {
      status: 'MIGRATED',
      privatePath,
      legacyPath,
      backupPath,
      sha256: verified.sha256,
      lastAllocatedNumber: verified.index!.lastAllocatedNumber,
      allocationCount: Object.keys(verified.index!.allocations).length
    };
  }

  if (input.databaseAllocations.length > 0) {
    const recovered = indexFromDatabaseAllocations(input.databaseAllocations, now().toISOString());
    const bytes = systemOrderIndexBytes(recovered);
    writeAtomically(privatePath, bytes);
    const verified = readSystemOrderIndex(privatePath, readFile);
    if (!verified.bytes?.equals(bytes)) throw new Error('SYSTEM_ORDER_INDEX_RECOVERY_FAILED');
    return {
      status: 'RECOVERED_FROM_DATABASE',
      privatePath,
      legacyPath,
      backupPath: null,
      sha256: verified.sha256,
      lastAllocatedNumber: recovered.lastAllocatedNumber,
      allocationCount: Object.keys(recovered.allocations).length
    };
  }

  return {
    status: 'EMPTY',
    privatePath,
    legacyPath,
    backupPath: null,
    sha256: null,
    lastAllocatedNumber: null,
    allocationCount: 0
  };
}
