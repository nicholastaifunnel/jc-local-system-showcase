import fs from 'fs';
import path from 'path';
import { PROJECT_ROOT } from '@/lib/paths';

export const HOTSNET_RUNTIME_ROOT = path.resolve(
  process.env.HOTSNET_RUNTIME_ROOT?.trim() ||
    path.join(PROJECT_ROOT, 'runtime', 'hotsnet-image-uploader'),
);
export const HOTSNET_PREPARED_ROOT = path.join(HOTSNET_RUNTIME_ROOT, 'prepared');
export const HOTSNET_RUNS_ROOT = path.join(HOTSNET_RUNTIME_ROOT, 'runs');
export const HOTSNET_VERIFICATIONS_ROOT = path.join(HOTSNET_RUNTIME_ROOT, 'verifications');
export const HOTSNET_LARGE_JOBS_ROOT = path.join(HOTSNET_RUNTIME_ROOT, 'large-jobs');
export const HOTSNET_LOCKS_ROOT = path.join(HOTSNET_RUNTIME_ROOT, 'locks');
export const HOTSNET_LOGS_ROOT = path.join(HOTSNET_RUNTIME_ROOT, 'logs');
export const HOTSNET_ENGINE_ROOT = path.join(PROJECT_ROOT, 'tools', 'hotsnet-image-uploader');

export function ensureHotsnetRuntimeDirs(): void {
  for (const directory of [
    HOTSNET_RUNTIME_ROOT,
    HOTSNET_PREPARED_ROOT,
    HOTSNET_RUNS_ROOT,
    HOTSNET_VERIFICATIONS_ROOT,
    HOTSNET_LARGE_JOBS_ROOT,
    HOTSNET_LOCKS_ROOT,
    HOTSNET_LOGS_ROOT,
  ]) {
    fs.mkdirSync(directory, { recursive: true });
  }
}

export function isWithin(parent: string, target: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(target));
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
}

export function resolveWithin(parent: string, ...segments: string[]): string {
  const resolved = path.resolve(parent, ...segments);
  if (!isWithin(parent, resolved)) throw new Error('路径超出允许目录。');
  return resolved;
}
