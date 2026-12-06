import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { ensureGoogleSheetsAppDataDir, getGoogleSheetsAppDataDir } from './config';

export type SyncRequestState = 'RUNNING' | 'COMPLETED' | 'FAILED';

export interface SyncRequestRecord {
  requestKey: string;
  state: SyncRequestState;
  createdAt: string;
  updatedAt: string;
  result?: unknown;
  error?: string;
}

function storePath(): string {
  return path.join(getGoogleSheetsAppDataDir(), 'sync-requests.json');
}

function readAll(): Record<string, SyncRequestRecord> {
  const file = storePath();
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, SyncRequestRecord>;
  } catch {
    return {};
  }
}

function writeAll(data: Record<string, SyncRequestRecord>): void {
  ensureGoogleSheetsAppDataDir();
  const file = storePath();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

export function buildSyncRequestKey(input: {
  spreadsheetId: string;
  orderIds: number[];
  payloadHashes: string[];
  updateOrderIds: number[];
}): string {
  const canonical = JSON.stringify({
    spreadsheetId: input.spreadsheetId,
    orderIds: [...input.orderIds].sort((a, b) => a - b),
    payloadHashes: [...input.payloadHashes].sort(),
    updateOrderIds: [...input.updateOrderIds].sort((a, b) => a - b),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function getSyncRequest(requestKey: string): SyncRequestRecord | null {
  return readAll()[requestKey] ?? null;
}

export function beginSyncRequest(requestKey: string): SyncRequestRecord {
  const all = readAll();
  const existing = all[requestKey];
  if (existing?.state === 'RUNNING' || existing?.state === 'COMPLETED') return existing;
  const now = new Date().toISOString();
  const record: SyncRequestRecord = {
    requestKey,
    state: 'RUNNING',
    createdAt: now,
    updatedAt: now,
  };
  all[requestKey] = record;
  writeAll(all);
  return record;
}

export function completeSyncRequest(requestKey: string, result: unknown): SyncRequestRecord {
  const all = readAll();
  const now = new Date().toISOString();
  const previous = all[requestKey];
  const record: SyncRequestRecord = {
    requestKey,
    state: 'COMPLETED',
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
    result,
  };
  all[requestKey] = record;
  writeAll(all);
  return record;
}

export function failSyncRequest(requestKey: string, error: string): SyncRequestRecord {
  const all = readAll();
  const now = new Date().toISOString();
  const previous = all[requestKey];
  const record: SyncRequestRecord = {
    requestKey,
    state: 'FAILED',
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
    error,
  };
  all[requestKey] = record;
  writeAll(all);
  return record;
}
