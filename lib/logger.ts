import fs from 'fs';
import path from 'path';
import { LOG_DIR, ensureDataDirs } from './paths';

function logFilePath(): string {
  ensureDataDirs();
  const date = new Date().toISOString().slice(0, 10);
  return path.join(LOG_DIR, `app-${date}.log`);
}

export function log(level: 'info' | 'warn' | 'error', message: string, detail?: unknown): void {
  const ts = new Date().toISOString();
  const line = detail
    ? `[${ts}] [${level.toUpperCase()}] ${message} ${JSON.stringify(detail)}\n`
    : `[${ts}] [${level.toUpperCase()}] ${message}\n`;
  try {
    fs.appendFileSync(logFilePath(), line, 'utf8');
  } catch {
    // ignore log write failures
  }
  if (level === 'error') {
    console.error(message, detail ?? '');
  }
}

export const logger = {
  info: (msg: string, detail?: unknown) => log('info', msg, detail),
  warn: (msg: string, detail?: unknown) => log('warn', msg, detail),
  error: (msg: string, detail?: unknown) => log('error', msg, detail),
};
