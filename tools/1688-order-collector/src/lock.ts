import fs from 'node:fs';
import path from 'node:path';

export interface ProcessLock {
  release(): void;
  existingPid?: number;
}

export function processExists(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function acquireProcessLock(lockPath: string): ProcessLock {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  if (fs.existsSync(lockPath)) {
    const existingPid = Number.parseInt(fs.readFileSync(lockPath, 'utf8'), 10);
    if (processExists(existingPid)) {
      const error = new Error(`COLLECTOR_ALREADY_RUNNING:${existingPid}`) as Error & { existingPid?: number };
      error.existingPid = existingPid;
      throw error;
    }
    fs.unlinkSync(lockPath);
  }
  const fd = fs.openSync(lockPath, 'wx');
  fs.writeFileSync(fd, `${process.pid}\n`);
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      if (fs.existsSync(lockPath) && Number.parseInt(fs.readFileSync(lockPath, 'utf8'), 10) === process.pid) {
        fs.unlinkSync(lockPath);
      }
    }
  };
}
