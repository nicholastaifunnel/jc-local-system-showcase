import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import {
  ORDER_TIME_RECOVERY_CLASSIFICATIONS,
  runOrderTimeRecoveryDryRun,
} from '../lib/order-time-recovery';

const projectRoot = path.resolve(process.cwd());
const dataRoot = path.join(projectRoot, 'data');
const databasePath = path.join(dataRoot, 'jc-local.db');
const reportPath = path.join(projectRoot, 'reports', 'order-time-recovery-dry-run.json');

if (!fs.existsSync(databasePath)) {
  throw new Error(`正式数据库不存在：${databasePath}`);
}

async function main(): Promise<void> {
  const db = new Database(databasePath, {
    readonly: true,
    fileMustExist: true,
  });
  try {
    db.pragma('query_only = ON');
    const dryRun = await runOrderTimeRecoveryDryRun({ db, databasePath, dataRoot });
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, `${JSON.stringify(dryRun, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({
      output: path.relative(projectRoot, reportPath).replace(/\\/g, '/'),
      totalRealOrders: dryRun.totalRealOrders,
      recoverableTotal: dryRun.recoverableTotal,
      blockingTotal: dryRun.blockingTotal,
      status: dryRun.status,
      counts: Object.fromEntries(
        ORDER_TIME_RECOVERY_CLASSIFICATIONS.map((classification) => [
          classification,
          dryRun.counts[classification],
        ]),
      ),
    }, null, 2));
  } finally {
    db.close();
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
