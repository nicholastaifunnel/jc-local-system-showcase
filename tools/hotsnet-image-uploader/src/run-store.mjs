import { access, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

function csvEscape(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function createRunId() {
  const timestamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const suffix = Math.random().toString(36).slice(2, 8);
  return `${timestamp}-${suffix}`;
}

async function atomicWrite(filePath, content) {
  const temporaryPath = `${filePath}.tmp`;
  await writeFile(temporaryPath, content, 'utf8');
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(temporaryPath, filePath);
      return;
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

export class RunStore {
  constructor(runtimeRoot, document) {
    this.runtimeRoot = path.resolve(runtimeRoot);
    this.document = document;
    this.runDirectory = path.join(this.runtimeRoot, 'runs', document.runId);
    this.resultsJsonPath = path.join(this.runDirectory, 'results.json');
    this.resultsCsvPath = path.join(this.runDirectory, 'results.csv');
    this.screenshotDirectory = path.join(this.runDirectory, 'screenshots');
    this.backupDirectory = path.join(this.runDirectory, 'backups');
    this.controlPath = path.join(this.runDirectory, 'control.json');
  }

  static async create({ runtimeRoot, mode, sourceManifest, preflight, limit, runId }) {
    const now = new Date().toISOString();
    const document = {
      schemaVersion: 1,
      runId: runId ?? createRunId(),
      mode,
      state: 'CREATED',
      createdAt: now,
      updatedAt: now,
      sourceManifest,
      limit: limit ?? null,
      preflight,
      consecutiveFailures: 0,
      items: [],
    };
    const store = new RunStore(runtimeRoot, document);
    await access(store.resultsJsonPath)
      .then(() => {
        throw new Error(`runId 已存在，禁止覆盖：${document.runId}`);
      })
      .catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
    await store.initializeDirectories();
    await store.save();
    return store;
  }

  static async load(runtimeRoot, runId) {
    const resultsPath = path.resolve(runtimeRoot, 'runs', runId, 'results.json');
    const document = JSON.parse(await readFile(resultsPath, 'utf8'));
    const store = new RunStore(runtimeRoot, document);
    await store.initializeDirectories();
    return store;
  }

  async initializeDirectories() {
    await mkdir(this.screenshotDirectory, { recursive: true });
    await mkdir(this.backupDirectory, { recursive: true });
  }

  setItems(items) {
    this.document.items = items.map((item) => ({ ...item }));
  }

  async updateRun(patch) {
    Object.assign(this.document, patch);
    await this.save();
  }

  async updateItem(index, patch) {
    const position = this.document.items.findIndex((item) => item.index === index);
    if (position < 0) throw new Error(`找不到运行项目 index=${index}`);
    this.document.items[position] = {
      ...this.document.items[position],
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    await this.save();
    return this.document.items[position];
  }

  async save() {
    this.document.updatedAt = new Date().toISOString();
    await this.initializeDirectories();
    await atomicWrite(this.resultsJsonPath, `${JSON.stringify(this.document, null, 2)}\n`);
    await atomicWrite(this.resultsCsvPath, this.toCsv());
  }

  toCsv() {
    const headers = [
      'productCode',
      'imagePath',
      'status',
      'errorMessage',
      'attempts',
      'saveAttempted',
      'saveAttemptCount',
      'editProductCodeVerified',
      'preSaveProductCodeVerified',
      'boundFileName',
      'boundFileSize',
      'boundFileMime',
      'beforeImageUrl',
      'afterImageUrl',
      'backupPath',
      'successTextObserved',
      'saveDialogAccepted',
      'saveDialogMessage',
      'returnedToProductList',
      'imageComplete',
      'naturalWidth',
      'naturalHeight',
      'visualSimilarity',
      'visualSimilarityThreshold',
      'hashSimilarity',
      'normalizedLumaSimilarity',
      'remoteFetched',
      'responseStatus',
      'responseContentType',
      'remoteBytes',
      'verificationScreenshotPath',
      'urlChanged',
      'updatedAt',
    ];
    const lines = [headers.join(',')];
    for (const item of this.document.items) {
      lines.push(headers.map((header) => csvEscape(item[header])).join(','));
    }
    return `${lines.join('\n')}\n`;
  }

  async readControl() {
    try {
      return JSON.parse(await readFile(this.controlPath, 'utf8'));
    } catch {
      return { action: 'run' };
    }
  }
}

export async function writeRunControl(runtimeRoot, runId, action) {
  const runDirectory = path.resolve(runtimeRoot, 'runs', runId);
  await mkdir(runDirectory, { recursive: true });
  const controlPath = path.join(runDirectory, 'control.json');
  const document = { action, updatedAt: new Date().toISOString() };
  await atomicWrite(controlPath, `${JSON.stringify(document, null, 2)}\n`);
  return controlPath;
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

export async function acquireRunLock(runDirectory) {
  const lockPath = path.join(runDirectory, 'active.lock');
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const lockDocument = {
    pid: process.pid,
    token,
    acquiredAt: new Date().toISOString(),
  };
  await mkdir(runDirectory, { recursive: true });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await writeFile(lockPath, `${JSON.stringify(lockDocument, null, 2)}\n`, {
        encoding: 'utf8',
        flag: 'wx',
      });
      return async () => {
        try {
          const current = JSON.parse(await readFile(lockPath, 'utf8'));
          if (current.token === token) await unlink(lockPath);
        } catch {
          // The lock may already be gone after a hard process termination cleanup.
        }
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let existing = null;
      try {
        existing = JSON.parse(await readFile(lockPath, 'utf8'));
      } catch {
        // An unreadable lock is treated as stale and replaced once.
      }
      if (existing && isProcessAlive(Number(existing.pid))) {
        throw new Error(`runId 已由活动进程 PID ${existing.pid} 执行，禁止并发恢复。`);
      }
      await unlink(lockPath).catch(() => {});
    }
  }
  throw new Error('无法取得运行锁。');
}
