import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';

interface ProductionSnapshot {
  dbSha256: string | null;
  dbMtimeMs: number | null;
  products: number | null;
  productImages: number | null;
  storageManifestSha256: string;
}

const productionRoot = path.join(process.cwd(), 'data');
const productionDb = path.join(productionRoot, 'jc-local.db');
const productionStorage = path.join(productionRoot, 'files');

function hashFile(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function storageManifest(root: string): string {
  if (!fs.existsSync(root)) return crypto.createHash('sha256').update('missing').digest('hex');
  const entries: string[] = [];
  const visit = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) {
        const stat = fs.statSync(full);
        entries.push(`${path.relative(root, full)}:${stat.size}:${stat.mtimeMs}`);
      }
    }
  };
  visit(root);
  return crypto.createHash('sha256').update(entries.sort().join('\n')).digest('hex');
}

function snapshotProduction(): ProductionSnapshot {
  if (!fs.existsSync(productionDb)) {
    return {
      dbSha256: null,
      dbMtimeMs: null,
      products: null,
      productImages: null,
      storageManifestSha256: storageManifest(productionStorage),
    };
  }
  const db = new Database(productionDb, { readonly: true });
  try {
    return {
      dbSha256: hashFile(productionDb),
      dbMtimeMs: fs.statSync(productionDb).mtimeMs,
      products: Number((db.prepare('SELECT COUNT(*) AS c FROM products').get() as { c: number }).c),
      productImages: Number((db.prepare('SELECT COUNT(*) AS c FROM product_images').get() as { c: number }).c),
      storageManifestSha256: storageManifest(productionStorage),
    };
  } finally {
    db.close();
  }
}

export default function productionIntegrityGlobalSetup() {
  if (!process.env.TEST_DB_PATH || !process.env.TEST_STORAGE_PATH) {
    throw new Error('测试隔离失败：缺少 TEST_DB_PATH 或 TEST_STORAGE_PATH。');
  }
  const testDb = path.resolve(process.env.TEST_DB_PATH);
  const testStorage = path.resolve(process.env.TEST_STORAGE_PATH);
  if (testDb === productionDb || testStorage === productionStorage || testStorage.startsWith(productionStorage + path.sep)) {
    throw new Error('测试隔离失败：测试路径与正式资料重叠。');
  }
  const before = snapshotProduction();
  return () => {
    const after = snapshotProduction();
    if (JSON.stringify(after) !== JSON.stringify(before)) {
      throw new Error(`正式 DB/storage 在测试期间发生变化：before=${JSON.stringify(before)} after=${JSON.stringify(after)}`);
    }
  };
}
