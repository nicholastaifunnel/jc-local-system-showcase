import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import {
  assertDatabaseBaselineUnchanged,
  buildProductionOrderTimePlan,
  captureDatabaseInvariantSnapshot,
  executeProductionOrderTimeBackfill,
  validateProductionOrderTimeInput,
} from '../lib/order-time-production-backfill';
import type { OrderTimeRecoveryDryRun } from '../lib/order-time-recovery';

const projectRoot = path.resolve(process.cwd());
const databasePath = path.join(projectRoot, 'data', 'jc-local.db');
const inputPath = path.join(projectRoot, 'reports', 'order-time-recovery-dry-run.json');
const outputPath = path.join(projectRoot, 'reports', 'order-time-production-backfill-audit.json');
const backupRoot = path.join(projectRoot, 'backups', 'order-time-backfill');
const args = process.argv.slice(2);
const apply = args.includes('--confirm-production-order-time-backfill');
const expectedShaArg = args.find((arg) => arg.startsWith('--expected-main-sha256='));
const expectedMainSha256 = expectedShaArg?.slice('--expected-main-sha256='.length).toUpperCase();

function fileSha256(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toUpperCase();
}

function logicalDatabaseSha256(db: Database.Database): string {
  return crypto.createHash('sha256').update(db.serialize()).digest('hex').toUpperCase();
}

function databaseFileFingerprint(filePath: string): {
  path: string;
  size: number;
  mtimeUtc: string;
  sha256: string;
} {
  const stats = fs.statSync(filePath);
  return {
    path: filePath,
    size: stats.size,
    mtimeUtc: stats.mtime.toISOString(),
    sha256: fileSha256(filePath),
  };
}

function databaseHealth(db: Database.Database): {
  integrity: string;
  foreignKeyErrors: number;
  journalMode: string;
  userVersion: number;
  schemaMigrationVersion: number;
  logicalSha256: string;
} {
  return {
    integrity: String(db.pragma('integrity_check', { simple: true })),
    foreignKeyErrors: (db.pragma('foreign_key_check') as unknown[]).length,
    journalMode: String(db.pragma('journal_mode', { simple: true })),
    userVersion: Number(db.pragma('user_version', { simple: true })),
    schemaMigrationVersion: Number((
      db.prepare(`SELECT MAX(version) AS version FROM schema_migrations`).get() as {
        version: number | null;
      }
    ).version ?? 0),
    logicalSha256: logicalDatabaseSha256(db),
  };
}

function assertHealthy(health: ReturnType<typeof databaseHealth>, label: string): void {
  if (
    health.integrity !== 'ok'
    || health.foreignKeyErrors !== 0
    || health.schemaMigrationVersion !== 17
  ) {
    throw new Error(`ORDER_TIME_BACKFILL_BLOCKED: ${label} 数据库健康检查失败`);
  }
}

function timestampSegment(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

async function createVerifiedBackup(
  sourcePath: string,
  beforeSnapshot: ReturnType<typeof captureDatabaseInvariantSnapshot>,
  targetOrderIds: number[],
): Promise<{
  directory: string;
  database: ReturnType<typeof databaseFileFingerprint>;
  health: ReturnType<typeof databaseHealth>;
}> {
  const directory = path.join(backupRoot, timestampSegment());
  const backupPath = path.join(directory, 'jc-local.db');
  fs.mkdirSync(directory, { recursive: true });
  const source = new Database(sourcePath, { readonly: true, fileMustExist: true });
  try {
    source.pragma('query_only = ON');
    await source.backup(backupPath);
  } finally {
    source.close();
  }
  const backup = new Database(backupPath, { readonly: true, fileMustExist: true });
  try {
    backup.pragma('query_only = ON');
    const health = databaseHealth(backup);
    assertHealthy(health, '备份');
    const snapshot = captureDatabaseInvariantSnapshot(
      backup,
      targetOrderIds,
    );
    assertDatabaseBaselineUnchanged(beforeSnapshot, snapshot);
    return {
      directory,
      database: databaseFileFingerprint(backupPath),
      health,
    };
  } finally {
    backup.close();
  }
}

async function main(): Promise<void> {
  if (!fs.existsSync(inputPath)) {
    throw new Error(`ORDER_TIME_BACKFILL_BLOCKED: 机器可读报告不存在 ${inputPath}`);
  }
  if (!fs.existsSync(databasePath)) {
    throw new Error(`ORDER_TIME_BACKFILL_BLOCKED: 正式数据库不存在 ${databasePath}`);
  }
  const report = JSON.parse(fs.readFileSync(inputPath, 'utf8')) as OrderTimeRecoveryDryRun;
  const targets = validateProductionOrderTimeInput(report);
  const beforeFile = databaseFileFingerprint(databasePath);
  if (apply && (!expectedMainSha256 || beforeFile.sha256 !== expectedMainSha256)) {
    throw new Error(
      `ORDER_TIME_BACKFILL_BLOCKED: 正式 DB SHA256 ${beforeFile.sha256} 与批准基线不一致`,
    );
  }

  const preflight = new Database(databasePath, { fileMustExist: true });
  let beforeHealth: ReturnType<typeof databaseHealth>;
  let beforeSnapshot: ReturnType<typeof captureDatabaseInvariantSnapshot>;
  let plan: ReturnType<typeof buildProductionOrderTimePlan>;
  try {
    preflight.pragma('busy_timeout = 0');
    preflight.pragma('foreign_keys = ON');
    preflight.exec('BEGIN IMMEDIATE');
    beforeHealth = databaseHealth(preflight);
    assertHealthy(beforeHealth, '正式');
    beforeSnapshot = captureDatabaseInvariantSnapshot(
      preflight,
      targets.map((target) => target.orderId),
    );
    plan = buildProductionOrderTimePlan(preflight, targets);
    preflight.exec('ROLLBACK');
  } catch (error) {
    if (preflight.inTransaction) preflight.exec('ROLLBACK');
    throw error;
  } finally {
    preflight.close();
  }

  if (plan.counts.CONFLICT > 0 || plan.counts.MISSING > 0) {
    throw new Error('ORDER_TIME_BACKFILL_BLOCKED: 正式写入前计划仍有冲突或缺失');
  }
  if (!apply) {
    console.log(JSON.stringify({
      mode: 'dry-run',
      targets: targets.length,
      counts: plan.counts,
      beforeFile,
      beforeHealth,
      status: plan.counts.ALREADY_EXACT === targets.length
        ? 'ORDER_TIME_BACKFILL_ALREADY_APPLIED'
        : 'READY_TO_APPLY_ORDER_TIME_BACKFILL',
    }, null, 2));
    return;
  }

  const backup = await createVerifiedBackup(
    databasePath,
    beforeSnapshot,
    targets.map((target) => target.orderId),
  );
  const writer = new Database(databasePath, { fileMustExist: true });
  let execution: ReturnType<typeof executeProductionOrderTimeBackfill>;
  try {
    writer.pragma('busy_timeout = 5000');
    execution = executeProductionOrderTimeBackfill(writer, targets, {
      snapshot: beforeSnapshot,
      planRows: plan.rows,
    });
  } finally {
    writer.close();
  }

  const post = new Database(databasePath, { readonly: true, fileMustExist: true });
  let afterHealth: ReturnType<typeof databaseHealth>;
  let afterSnapshot: ReturnType<typeof captureDatabaseInvariantSnapshot>;
  let idempotentPlan: ReturnType<typeof buildProductionOrderTimePlan>;
  try {
    post.pragma('query_only = ON');
    afterHealth = databaseHealth(post);
    assertHealthy(afterHealth, '回填后正式');
    afterSnapshot = captureDatabaseInvariantSnapshot(
      post,
      targets.map((target) => target.orderId),
    );
    idempotentPlan = buildProductionOrderTimePlan(post, targets);
  } finally {
    post.close();
  }
  if (
    idempotentPlan.counts.ALREADY_EXACT !== targets.length
    || idempotentPlan.counts.UPDATED_FROM_NULL !== 0
    || idempotentPlan.counts.UPDATED_FROM_DATE_ONLY !== 0
    || idempotentPlan.counts.CONFLICT !== 0
    || idempotentPlan.counts.MISSING !== 0
  ) {
    throw new Error('ORDER_TIME_BACKFILL_POST_COMMIT_VALIDATION_FAILED: 幂等 Dry Run 不通过');
  }

  const result = {
    generatedAt: new Date().toISOString(),
    status: 'ORDER_TIME_PRODUCTION_BACKFILL_COMPLETED',
    input: {
      path: inputPath,
      targetCount: targets.length,
      uniqueOrderCount: new Set(targets.map((target) => target.orderNumber)).size,
      classifications: report.counts,
    },
    lockProbe: {
      mode: 'BEGIN IMMEDIATE',
      acquired: true,
    },
    before: {
      file: beforeFile,
      health: beforeHealth,
      invariants: beforeSnapshot,
    },
    backup,
    execution,
    after: {
      file: databaseFileFingerprint(databasePath),
      health: afterHealth,
      invariants: afterSnapshot,
    },
    idempotentDryRun: {
      target: targets.length,
      wouldUpdate: (
        idempotentPlan.counts.UPDATED_FROM_NULL
        + idempotentPlan.counts.UPDATED_FROM_DATE_ONLY
      ),
      alreadyExact: idempotentPlan.counts.ALREADY_EXACT,
      conflicts: idempotentPlan.counts.CONFLICT,
      missing: idempotentPlan.counts.MISSING,
      duplicates: 0,
      status: 'ORDER_TIME_BACKFILL_ALREADY_APPLIED',
    },
  };
  fs.writeFileSync(outputPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({
    output: path.relative(projectRoot, outputPath).replace(/\\/g, '/'),
    status: result.status,
    backup: backup.database,
    execution: {
      counts: execution.counts,
      updatedCount: execution.updatedCount,
      committed: execution.committed,
    },
    idempotentDryRun: result.idempotentDryRun,
  }, null, 2));
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
