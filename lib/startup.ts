import { getDb, runMigrations } from '@/lib/db';
import { logger } from '@/lib/logger';
import { ensureDataDirs } from '@/lib/paths';

let initialized = false;

export function ensureAppReady(): void {
  if (initialized) return;
  ensureDataDirs();
  runMigrations();
  logger.info('JC Local System database ready');
  initialized = true;
}

export function initOnStartup(): void {
  ensureAppReady();
}
