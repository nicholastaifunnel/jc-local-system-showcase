import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  backupDatabase,
  runDailyBackupIfNeeded,
  validateDatabaseBackup,
} from '@/lib/backup';
import { getDb, getSetting, runMigrations, setSetting } from '@/lib/db';
import { BACKUP_DB_DIR, DB_PATH } from '@/lib/paths';
import { resetTestDatabase } from '../helpers/db-reset';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('daily database backup completion marker', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
    fs.mkdirSync(BACKUP_DB_DIR, { recursive: true });
    setSetting('last_daily_maintenance_date', '2026-09-09');
  });

  it('does not mark completion before the backup resolves, then marks the captured UTC date', async () => {
    const pending = deferred<string>();
    const dates: string[] = [];
    const result = runDailyBackupIfNeeded({
      now: () => new Date('2026-09-10T23:59:59.000Z'),
      backup: () => pending.promise,
      getLastCompletedDate: () => '2026-09-09',
      markCompleted: (date) => dates.push(date),
    });
    await Promise.resolve();
    expect(dates).toEqual([]);
    pending.resolve('ok.db');
    await expect(result).resolves.toBe(true);
    expect(dates).toEqual(['2026-09-10']);
  });

  it.each([
    ['backup rejection', new Error('backup failed')],
    ['permission error', Object.assign(new Error('private path'), { code: 'EACCES' })],
    ['disk full', Object.assign(new Error('private path'), { code: 'ENOSPC' })],
    ['corrupt target', new Error('数据库备份 integrity_check 失败')],
  ])('catches %s without advancing the marker and logs only sanitized details', async (_label, failure) => {
    const logs: Array<{ name: string; code?: string }> = [];
    const completed: string[] = [];
    await expect(runDailyBackupIfNeeded({
      now: () => new Date('2026-09-10T10:00:00.000Z'),
      backup: async () => { throw failure; },
      getLastCompletedDate: () => '2026-09-09',
      markCompleted: (date) => completed.push(date),
      logError: (detail) => logs.push(detail),
    })).resolves.toBe(false);
    expect(completed).toEqual([]);
    expect(logs).toEqual([{ name: 'Error', ...('code' in failure ? { code: failure.code } : {}) }]);
    expect(JSON.stringify(logs)).not.toContain('private path');
  });

  it('releases a failed in-flight run so a later same-day call can succeed', async () => {
    let attempts = 0;
    let marker = '2026-09-09';
    const dependencies = {
      now: () => new Date('2026-09-10T10:00:00.000Z'),
      backup: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('first failure');
        return 'ok.db';
      },
      getLastCompletedDate: () => marker,
      markCompleted: (date: string) => { marker = date; },
      logError: () => undefined,
    };
    await expect(runDailyBackupIfNeeded(dependencies)).resolves.toBe(false);
    await expect(runDailyBackupIfNeeded(dependencies)).resolves.toBe(true);
    expect(attempts).toBe(2);
    expect(marker).toBe('2026-09-10');
  });

  it('shares one in-flight backup across concurrent calls and skips an already completed date', async () => {
    const pending = deferred<string>();
    let attempts = 0;
    let marker = '2026-09-09';
    const dependencies = {
      now: () => new Date('2026-09-10T10:00:00.000Z'),
      backup: () => { attempts += 1; return pending.promise; },
      getLastCompletedDate: () => marker,
      markCompleted: (date: string) => { marker = date; },
    };
    const first = runDailyBackupIfNeeded(dependencies);
    const second = runDailyBackupIfNeeded(dependencies);
    expect(second).toBe(first);
    await Promise.resolve();
    expect(attempts).toBe(1);
    pending.resolve('ok.db');
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    await expect(runDailyBackupIfNeeded(dependencies)).resolves.toBe(true);
    expect(attempts).toBe(1);
  });

  it('marks the start date across midnight and backs up the new date on the next call', async () => {
    let marker = '2026-09-09';
    let now = new Date('2026-09-10T23:59:59.000Z');
    let attempts = 0;
    const dependencies = {
      now: () => now,
      backup: async () => { attempts += 1; now = new Date('2026-09-11T00:00:01.000Z'); return 'ok.db'; },
      getLastCompletedDate: () => marker,
      markCompleted: (date: string) => { marker = date; },
    };
    await expect(runDailyBackupIfNeeded(dependencies)).resolves.toBe(true);
    expect(marker).toBe('2026-09-10');
    await expect(runDailyBackupIfNeeded(dependencies)).resolves.toBe(true);
    expect(marker).toBe('2026-09-11');
    expect(attempts).toBe(2);
  });

  it('reports failure when writing the success marker fails', async () => {
    const logs: Array<{ name: string; code?: string }> = [];
    await expect(runDailyBackupIfNeeded({
      now: () => new Date('2026-09-10T10:00:00.000Z'),
      backup: async () => 'ok.db',
      getLastCompletedDate: () => '2026-09-09',
      markCompleted: () => { throw new Error('marker write failed'); },
      logError: (detail) => logs.push(detail),
    })).resolves.toBe(false);
    expect(logs).toEqual([{ name: 'Error' }]);
  });
});

describe('verified SQLite online backup', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
    fs.mkdirSync(BACKUP_DB_DIR, { recursive: true });
  });

  it('captures uncheckpointed WAL data, validates it, and publishes unique files', async () => {
    const db = getDb();
    db.pragma('journal_mode = WAL');
    db.prepare(`INSERT INTO app_settings (key, value) VALUES ('wal-only-fixture', 'present')`).run();
    const walPath = `${DB_PATH}-wal`;
    expect(fs.existsSync(walPath)).toBe(true);
    expect(fs.statSync(walPath).size).toBeGreaterThan(0);

    const first = await backupDatabase();
    const second = await backupDatabase();
    expect(first).not.toBe(second);
    for (const backupPath of [first, second]) {
      expect(path.extname(backupPath)).toBe('.db');
      validateDatabaseBackup(backupPath);
      const restored = new Database(backupPath, { readonly: true, fileMustExist: true });
      expect(restored.prepare(`SELECT value FROM app_settings WHERE key = 'wal-only-fixture'`).get())
        .toEqual({ value: 'present' });
      restored.close();
    }
    expect(getSetting('last_db_backup_at', '')).not.toBe('');
    expect(fs.readdirSync(BACKUP_DB_DIR).some((name) => name.endsWith('.partial'))).toBe(false);
  });

  it('rejects a corrupt target and does not mistake it for a valid database backup', () => {
    const corrupt = path.join(BACKUP_DB_DIR, 'corrupt.partial');
    fs.writeFileSync(corrupt, 'not a sqlite database');
    expect(() => validateDatabaseBackup(corrupt)).toThrow();
  });

  it('does not publish or mark a backup whose foreign-key verification fails', async () => {
    const db = getDb();
    const publishedBefore = fs.readdirSync(BACKUP_DB_DIR).filter((name) => name.endsWith('.db')).sort();
    const partialBefore = fs.readdirSync(BACKUP_DB_DIR).filter((name) => name.endsWith('.partial')).sort();
    const lastBackupBefore = getSetting('last_db_backup_at', '');
    db.pragma('foreign_keys = OFF');
    db.prepare(
      `INSERT INTO shipment_product_links (shipment_id, product_id)
       VALUES (987654321, 987654321)`,
    ).run();
    db.pragma('foreign_keys = ON');

    await expect(backupDatabase()).rejects.toThrow('foreign_key_check');
    expect(fs.readdirSync(BACKUP_DB_DIR).filter((name) => name.endsWith('.db')).sort()).toEqual(publishedBefore);
    expect(fs.readdirSync(BACKUP_DB_DIR).filter((name) => name.endsWith('.partial')).sort()).toEqual(partialBefore);
    expect(getSetting('last_db_backup_at', '')).toBe(lastBackupBefore);
  });

  it('a failed daily attempt preserves earlier valid backup files and its database markers', async () => {
    const valid = await backupDatabase();
    const validHash = fs.readFileSync(valid);
    const lastBackup = getSetting('last_db_backup_at', '');
    setSetting('last_daily_maintenance_date', '2026-09-09');

    await expect(runDailyBackupIfNeeded({
      now: () => new Date('2026-09-10T10:00:00.000Z'),
      backup: async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); },
      logError: () => undefined,
    })).resolves.toBe(false);

    expect(fs.readFileSync(valid)).toEqual(validHash);
    expect(getSetting('last_db_backup_at', '')).toBe(lastBackup);
    expect(getSetting('last_daily_maintenance_date', '')).toBe('2026-09-09');
  });
});
