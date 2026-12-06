import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { acquireProcessLock } from '../../src/lock.js';
import { redact } from '../../src/logger.js';
import { loadConfig } from '../../src/config.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('single instance and privacy', () => {
  it('acquires and releases a process lock', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-lock-')); roots.push(root);
    const lockPath = path.join(root, 'collector.lock');
    const lock = acquireProcessLock(lockPath);
    expect(fs.existsSync(lockPath)).toBe(true);
    lock.release();
    expect(fs.existsSync(lockPath)).toBe(false);
  });
  it('blocks a second live-process lock', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-lock-')); roots.push(root);
    const lockPath = path.join(root, 'collector.lock');
    const lock = acquireProcessLock(lockPath);
    expect(() => acquireProcessLock(lockPath)).toThrow('COLLECTOR_ALREADY_RUNNING');
    lock.release();
  });
  it('reclaims a stale lock', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-lock-')); roots.push(root);
    const lockPath = path.join(root, 'collector.lock');
    fs.writeFileSync(lockPath, '99999999');
    const lock = acquireProcessLock(lockPath);
    expect(fs.readFileSync(lockPath, 'utf8')).toContain(String(process.pid));
    lock.release();
  });
  it('redacts Cookie and token keys', () => {
    expect(redact({ Cookie: 'secret', token: 'secret', safe: 'ok' })).toEqual({ Cookie: '[REDACTED]', token: '[REDACTED]', safe: 'ok' });
  });
  it('redacts phone-like values from log strings', () => {
    expect(redact('call 13812345678')).toBe('call [REDACTED_PHONE]');
  });
  it('uses an isolated collector DB, never the formal DB', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-config-')); roots.push(root);
    const config = loadConfig({ COLLECTOR_DATA_ROOT: root });
    expect(config.paths.db).toBe(path.join(root, 'collector.db'));
    expect(config.paths.db).not.toBe('C:\\jc-local-system\\data\\jc-local.db');
  });
  it('defaults to port 3858 without random fallback', () => expect(loadConfig({ COLLECTOR_DATA_ROOT: 'C:\\temp\\collector' }).port).toBe(3858));
  it('rejects an invalid port', () => expect(() => loadConfig({ COLLECTOR_DATA_ROOT: 'C:\\temp\\collector', '1688_COLLECTOR_PORT': '70000' })).toThrow());
});
