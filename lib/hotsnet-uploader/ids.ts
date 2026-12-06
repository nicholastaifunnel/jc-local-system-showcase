import crypto from 'crypto';

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{5,79}$/;

export function assertSafeId(value: unknown, label: string): string {
  const text = String(value ?? '');
  if (!SAFE_ID.test(text)) throw new Error(`${label} 格式不合法。`);
  return text;
}

export function assertExportRunId(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isInteger(parsed) || parsed <= 0 || String(parsed) !== String(value).trim()) {
    throw new Error('exportRunId 格式不合法。');
  }
  return parsed;
}

export function createLocalId(prefix: 'prepare' | 'run' | 'verify' | 'large-job'): string {
  const timestamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `${prefix}-${timestamp}-${crypto.randomBytes(4).toString('hex')}`;
}
