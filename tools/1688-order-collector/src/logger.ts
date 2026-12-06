import fs from 'node:fs';
import path from 'node:path';

const SENSITIVE = /(cookie|authorization|token|password|localstorage|indexeddb|收货人|电话|地址)/i;

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, SENSITIVE.test(key) ? '[REDACTED]' : redact(item)]));
  }
  if (typeof value === 'string') {
    return value
      .replace(/(cookie|authorization|token|password)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
      .replace(/\b1\d{10}\b/g, '[REDACTED_PHONE]');
  }
  return value;
}

export class CollectorLogger {
  constructor(private readonly logDir: string) {}

  write(level: 'INFO' | 'WARN' | 'ERROR', event: string, details: unknown = {}): void {
    fs.mkdirSync(this.logDir, { recursive: true });
    const line = JSON.stringify({ at: new Date().toISOString(), level, event, details: redact(details) });
    fs.appendFileSync(path.join(this.logDir, 'collector.log'), `${line}\n`, 'utf8');
  }
}
