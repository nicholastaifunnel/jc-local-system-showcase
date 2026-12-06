import fs from 'node:fs';
import path from 'node:path';
import type { CollectorConfig } from './config.js';
import {
  CollectorDatabase,
  type SystemOrderAllocation
} from './database.js';
import { processExists } from './lock.js';
import {
  prepareSystemOrderIndexStorage,
  readSystemOrderIndex,
  SYSTEM_ORDER_INDEX_STORAGE,
  systemOrderIndexBytes,
  type SystemOrderIndex,
  type SystemOrderIndexAllocation,
  type SystemOrderIndexMigration,
  writeSystemOrderIndexAtomically
} from './system-order-index.js';
import {
  atomicWrite,
  directorySize,
  stagingImportShape,
  verifyImage
} from './storage.js';

const LOCK_FILENAME = '.jc-system-order-sequence.lock';
const FINAL_FOLDER_PATTERN = /^系统订单 ([1-9]\d*)$/;
const PENDING_FOLDER_PATTERN = /^\.系统订单 ([1-9]\d*)\.pending-[A-Za-z0-9._-]+$/;

export interface SystemOrderRootAudit {
  root: string;
  exists: boolean;
  compliantFolderCount: number;
  maximumFolderNumber: number;
  pendingMaximumNumber: number;
  nextNumber: number;
  allocatedCount: number;
  formalBytes: number;
  warnings: string[];
  indexExists: boolean;
  indexHealthy: boolean;
  indexStorage: typeof SYSTEM_ORDER_INDEX_STORAGE;
  legacyIndexExists: boolean;
}

export interface PublishedSystemOrder {
  orderNumber: string;
  systemOrderNumber: number;
  folderName: string;
  folderPath: string;
  folderExists: boolean;
  reused: boolean;
  movedOrMissing: boolean;
  fingerprint: string;
}

interface ReadIndexResult {
  index: SystemOrderIndex | null;
  exists: boolean;
  healthy: boolean;
  warnings: string[];
}

function safeRoot(root: string): string {
  const resolved = path.resolve(root);
  if (!path.isAbsolute(resolved) || resolved === path.parse(resolved).root) {
    throw new Error('SYSTEM_ORDER_ROOT_UNSAFE');
  }
  const relativeToDrive = path.relative(path.parse(resolved).root, resolved);
  if (!relativeToDrive || relativeToDrive.split(path.sep).filter(Boolean).length < 2) {
    throw new Error('SYSTEM_ORDER_ROOT_UNSAFE');
  }
  return resolved;
}

export function parseSystemOrderFolderName(name: string): number | null {
  const match = name.match(FINAL_FOLDER_PATTERN);
  return match ? Number(match[1]) : null;
}

function folderName(number: number): string {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('SYSTEM_ORDER_NUMBER_INVALID');
  return `系统订单 ${number}`;
}

function readIndex(target: string): ReadIndexResult {
  try {
    const read = readSystemOrderIndex(target);
    return {
      index: read.index,
      exists: read.exists,
      healthy: true,
      warnings: []
    };
  } catch {
    return {
      index: null,
      exists: fs.existsSync(target),
      healthy: false,
      warnings: ['Collector内部永久编号索引损坏；已阻断编号分配，不会自动重置为 1。']
    };
  }
}

function rootEntries(root: string): fs.Dirent[] {
  return fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }) : [];
}

function maximum(values: Iterable<number>): number {
  let result = 0;
  for (const value of values) if (Number.isSafeInteger(value) && value > result) result = value;
  return result;
}

function orderNumberFromPublishedFolder(folderPath: string): string | null {
  const shape = stagingImportShape(folderPath);
  if (!shape.valid || shape.pdfs.length !== 1) return null;
  const basename = path.basename(shape.pdfs[0]!, path.extname(shape.pdfs[0]!));
  return /^\d+$/.test(basename) ? basename : null;
}

function mergeAllocation(
  byOrder: Map<string, SystemOrderAllocation>,
  byNumber: Map<number, SystemOrderAllocation>,
  allocation: SystemOrderAllocation
): void {
  const orderExisting = byOrder.get(allocation.order_number);
  const numberExisting = byNumber.get(allocation.system_order_number);
  if ((orderExisting && orderExisting.system_order_number !== allocation.system_order_number) ||
      (numberExisting && numberExisting.order_number !== allocation.order_number)) {
    throw new Error('SYSTEM_ORDER_ALLOCATION_CONFLICT');
  }
  const merged: SystemOrderAllocation = {
    ...allocation,
    fingerprint: allocation.fingerprint || orderExisting?.fingerprint || numberExisting?.fingerprint || '',
    allocated_at: allocation.allocated_at || orderExisting?.allocated_at || numberExisting?.allocated_at ||
      new Date().toISOString()
  };
  byOrder.set(merged.order_number, merged);
  byNumber.set(merged.system_order_number, merged);
}

function collectKnownAllocations(
  root: string,
  database: CollectorDatabase,
  read: ReadIndexResult
): {
  byOrder: Map<string, SystemOrderAllocation>;
  byNumber: Map<number, SystemOrderAllocation>;
  folderNumbers: number[];
  pendingNumbers: number[];
  warnings: string[];
} {
  const byOrder = new Map<string, SystemOrderAllocation>();
  const byNumber = new Map<number, SystemOrderAllocation>();
  for (const allocation of database.listSystemOrderAllocations()) mergeAllocation(byOrder, byNumber, allocation);
  if (read.index) {
    for (const [orderNumber, allocation] of Object.entries(read.index.allocations)) {
      mergeAllocation(byOrder, byNumber, {
        order_number: orderNumber,
        system_order_number: allocation.systemOrderNumber,
        folder_name: allocation.folderName,
        allocated_at: allocation.allocatedAt,
        completion_status: allocation.completionStatus,
        fingerprint: allocation.fingerprint
      });
    }
  }
  const folderNumbers: number[] = [];
  const pendingNumbers: number[] = [];
  const warnings = [...read.warnings];
  for (const entry of rootEntries(root)) {
    if (!entry.isDirectory()) continue;
    const number = parseSystemOrderFolderName(entry.name);
    if (number != null) {
      folderNumbers.push(number);
      const full = path.join(root, entry.name);
      const orderNumber = orderNumberFromPublishedFolder(full);
      if (orderNumber) {
        mergeAllocation(byOrder, byNumber, {
          order_number: orderNumber,
          system_order_number: number,
          folder_name: entry.name,
          allocated_at: byNumber.get(number)?.allocated_at ?? fs.statSync(full).birthtime.toISOString(),
          completion_status: 'PUBLISHED',
          fingerprint: byOrder.get(orderNumber)?.fingerprint ?? ''
        });
      }
      continue;
    }
    const pending = entry.name.match(PENDING_FOLDER_PATTERN);
    if (pending) {
      pendingNumbers.push(Number(pending[1]));
      warnings.push(`发现未完成发布目录：${entry.name}`);
    } else if (entry.name.includes('系统订单')) {
      warnings.push(`忽略异常目录名称：${entry.name}`);
    }
  }
  return { byOrder, byNumber, folderNumbers, pendingNumbers, warnings };
}

function lastAllocated(
  database: CollectorDatabase,
  read: ReadIndexResult,
  known: ReturnType<typeof collectKnownAllocations>
): number {
  return maximum([
    read.index?.lastAllocatedNumber ?? 0,
    database.maxSystemOrderNumber(),
    maximum(known.pendingNumbers),
    maximum(known.byNumber.keys())
  ]);
}

function indexFromKnown(
  known: ReturnType<typeof collectKnownAllocations>,
  lastAllocatedNumber: number
): SystemOrderIndex {
  const allocations: Record<string, SystemOrderIndexAllocation> = {};
  for (const allocation of [...known.byOrder.values()].sort(
    (left, right) => left.system_order_number - right.system_order_number
  )) {
    allocations[allocation.order_number] = {
      systemOrderNumber: allocation.system_order_number,
      folderName: allocation.folder_name,
      allocatedAt: allocation.allocated_at,
      completionStatus: allocation.completion_status,
      fingerprint: allocation.fingerprint
    };
  }
  return {
    schemaVersion: 1,
    lastAllocatedNumber,
    updatedAt: new Date().toISOString(),
    allocations
  };
}

function writeIndex(target: string, index: SystemOrderIndex): void {
  writeSystemOrderIndexAtomically(target, systemOrderIndexBytes(index), { replace: true });
}

function acquireSequenceLock(root: string): () => void {
  fs.mkdirSync(root, { recursive: true });
  const target = path.join(root, LOCK_FILENAME);
  const claim = () => {
    const fd = fs.openSync(target, 'wx');
    fs.writeFileSync(fd, `${process.pid}\n${new Date().toISOString()}\n`, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
  };
  try {
    claim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const pid = Number.parseInt(fs.readFileSync(target, 'utf8').split(/\r?\n/, 1)[0] ?? '', 10);
    if (Number.isInteger(pid) && processExists(pid)) throw new Error('SYSTEM_ORDER_SEQUENCE_LOCKED');
    fs.unlinkSync(target);
    claim();
  }
  return () => {
    if (!fs.existsSync(target)) return;
    const pid = Number.parseInt(fs.readFileSync(target, 'utf8').split(/\r?\n/, 1)[0] ?? '', 10);
    if (pid === process.pid) fs.unlinkSync(target);
  };
}

function assertWithin(parent: string, child: string): void {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('SYSTEM_ORDER_PATH_OUTSIDE_ROOT');
  }
}

async function verifyPublishDirectory(directory: string, expectedProducts: number): Promise<void> {
  const shape = stagingImportShape(directory);
  if (!shape.valid || shape.pdfs.length !== 1 || shape.images.length !== expectedProducts) {
    throw new Error('SYSTEM_ORDER_FOLDER_SHAPE_INVALID');
  }
  const ordinals = shape.images.map((name) => Number(name.match(/^(\d+)\./)?.[1])).sort((a, b) => a - b);
  if (ordinals.some((value, index) => value !== index + 1)) {
    throw new Error('SYSTEM_ORDER_IMAGE_ORDINAL_GAP');
  }
  const pdf = fs.readFileSync(path.join(directory, shape.pdfs[0]!));
  if (pdf.subarray(0, 4).toString('ascii') !== '%PDF') throw new Error('SYSTEM_ORDER_PDF_INVALID');
  for (const image of shape.images) {
    await verifyImage(fs.readFileSync(path.join(directory, image)), '');
  }
}

function moveToPending(source: string, pending: string): 'MOVED' | 'COPIED' {
  fs.mkdirSync(path.dirname(pending), { recursive: true });
  try {
    fs.renameSync(source, pending);
    return 'MOVED';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    fs.mkdirSync(pending, { recursive: false });
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
      if (!entry.isFile()) throw new Error('SYSTEM_ORDER_SOURCE_NOT_FLAT');
      atomicWrite(path.join(pending, entry.name), fs.readFileSync(path.join(source, entry.name)), pending);
    }
    return 'COPIED';
  }
}

function recoverPending(root: string): void {
  for (const entry of rootEntries(root)) {
    if (!entry.isDirectory()) continue;
    const match = entry.name.match(PENDING_FOLDER_PATTERN);
    if (!match) continue;
    const number = Number(match[1]);
    const pending = path.join(root, entry.name);
    const final = path.join(root, folderName(number));
    if (!orderNumberFromPublishedFolder(pending)) continue;
    if (fs.existsSync(final)) throw new Error('SYSTEM_ORDER_ALLOCATION_CONFLICT');
    fs.renameSync(pending, final);
  }
}

export class SystemOrderOutput {
  readonly root: string;
  readonly indexPath: string;
  readonly indexMigration: SystemOrderIndexMigration;

  constructor(
    private readonly config: CollectorConfig,
    private readonly database: CollectorDatabase
  ) {
    this.root = safeRoot(config.systemOrderRoot);
    this.indexPath = path.resolve(config.systemOrderIndexPath);
    if (this.indexPath !== path.resolve(config.dataRoot, '.jc-system-order-index.json')) {
      throw new Error('SYSTEM_ORDER_INDEX_PATH_UNSAFE');
    }
    this.indexMigration = prepareSystemOrderIndexStorage({
      collectorRoot: config.dataRoot,
      systemOrderRoot: this.root,
      databaseAllocations: database.listSystemOrderAllocations()
    });
  }

  audit(): SystemOrderRootAudit {
    const read = readIndex(this.indexPath);
    const known = collectKnownAllocations(this.root, this.database, read);
    const last = lastAllocated(this.database, read, known);
    return {
      root: this.root,
      exists: fs.existsSync(this.root),
      compliantFolderCount: known.folderNumbers.length,
      maximumFolderNumber: maximum(known.folderNumbers),
      pendingMaximumNumber: maximum(known.pendingNumbers),
      nextNumber: last + 1,
      allocatedCount: Math.max(
        known.byOrder.size,
        known.folderNumbers.length,
        read.index ? Object.keys(read.index.allocations).length : 0
      ),
      formalBytes: directorySize(this.root),
      warnings: known.warnings,
      indexExists: read.exists,
      indexHealthy: read.healthy,
      indexStorage: SYSTEM_ORDER_INDEX_STORAGE,
      legacyIndexExists: fs.existsSync(path.join(this.root, '.jc-system-order-index.json'))
    };
  }

  findExisting(orderNumber: string, fingerprint?: string): PublishedSystemOrder | null {
    const read = readIndex(this.indexPath);
    if (read.exists && !read.healthy) throw new Error('SYSTEM_ORDER_INDEX_INVALID');
    const known = collectKnownAllocations(this.root, this.database, read);
    const allocation = known.byOrder.get(orderNumber);
    if (!allocation) return null;
    if (fingerprint && allocation.fingerprint && allocation.fingerprint !== fingerprint) {
      throw new Error('ORDER_CHANGED');
    }
    this.database.saveSystemOrderAllocation(allocation);
    const folderPath = path.join(this.root, allocation.folder_name);
    const exists = fs.existsSync(folderPath);
    return {
      orderNumber,
      systemOrderNumber: allocation.system_order_number,
      folderName: allocation.folder_name,
      folderPath,
      folderExists: exists,
      reused: true,
      movedOrMissing: !exists,
      fingerprint: allocation.fingerprint
    };
  }

  async publish(input: {
    orderNumber: string;
    fingerprint: string;
    runId: string;
    expectedProducts: number;
  }): Promise<PublishedSystemOrder> {
    fs.mkdirSync(this.root, { recursive: true });
    const release = acquireSequenceLock(this.root);
    try {
      recoverPending(this.root);
      let read = readIndex(this.indexPath);
      if (read.exists && !read.healthy) throw new Error('SYSTEM_ORDER_INDEX_INVALID');
      let known = collectKnownAllocations(this.root, this.database, read);
      for (const recovered of known.byOrder.values()) {
        this.database.saveSystemOrderAllocation(recovered);
      }
      const existing = known.byOrder.get(input.orderNumber);
      if (existing) {
        if (existing.fingerprint && existing.fingerprint !== input.fingerprint) {
          throw new Error('ORDER_CHANGED');
        }
        const existingPath = path.join(this.root, existing.folder_name);
        return {
          orderNumber: input.orderNumber,
          systemOrderNumber: existing.system_order_number,
          folderName: existing.folder_name,
          folderPath: existingPath,
          folderExists: fs.existsSync(existingPath),
          reused: true,
          movedOrMissing: !fs.existsSync(existingPath),
          fingerprint: existing.fingerprint
        };
      }
      let next = lastAllocated(this.database, read, known) + 1;
      while (fs.existsSync(path.join(this.root, folderName(next))) ||
             known.byNumber.has(next) ||
             known.pendingNumbers.includes(next)) {
        next += 1;
      }
      const finalName = folderName(next);
      const finalPath = path.join(this.root, finalName);
      const pendingPath = path.join(this.root, `.${finalName}.pending-${input.runId}`);
      const staging = path.join(this.config.paths.staging, input.orderNumber);
      assertWithin(this.config.paths.staging, staging);
      assertWithin(this.root, pendingPath);
      assertWithin(this.root, finalPath);
      await verifyPublishDirectory(staging, input.expectedProducts);
      if (fs.existsSync(finalPath) || fs.existsSync(pendingPath)) {
        throw new Error('SYSTEM_ORDER_TARGET_EXISTS');
      }
      const transfer = moveToPending(staging, pendingPath);
      try {
        await verifyPublishDirectory(pendingPath, input.expectedProducts);
        fs.renameSync(pendingPath, finalPath);
      } catch (error) {
        if (transfer === 'MOVED' && fs.existsSync(pendingPath) && !fs.existsSync(staging)) {
          fs.renameSync(pendingPath, staging);
        } else if (transfer === 'COPIED' && fs.existsSync(pendingPath)) {
          fs.rmSync(pendingPath, { recursive: true, force: false });
        }
        throw error;
      }
      if (transfer === 'COPIED' && fs.existsSync(staging)) {
        assertWithin(this.config.paths.staging, staging);
        fs.rmSync(staging, { recursive: true, force: false });
      }
      const allocation: SystemOrderAllocation = {
        order_number: input.orderNumber,
        system_order_number: next,
        folder_name: finalName,
        allocated_at: new Date().toISOString(),
        completion_status: 'PUBLISHED',
        fingerprint: input.fingerprint
      };
      read = readIndex(this.indexPath);
      known = collectKnownAllocations(this.root, this.database, read);
      mergeAllocation(known.byOrder, known.byNumber, allocation);
      writeIndex(this.indexPath, indexFromKnown(
        known,
        Math.max(next, lastAllocated(this.database, read, known))
      ));
      this.database.saveSystemOrderAllocation(allocation);
      return {
        orderNumber: input.orderNumber,
        systemOrderNumber: next,
        folderName: finalName,
        folderPath: finalPath,
        folderExists: true,
        reused: false,
        movedOrMissing: false,
        fingerprint: input.fingerprint
      };
    } finally {
      release();
    }
  }
}
