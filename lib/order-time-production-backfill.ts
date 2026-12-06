import crypto from 'crypto';
import type Database from 'better-sqlite3';
import {
  RECOVERABLE_ORDER_TIME_CLASSIFICATIONS,
  type OrderTimeRecoveryClassification,
  type OrderTimeRecoveryDryRun,
  type OrderTimeRecoveryRow,
} from './order-time-recovery';

export const PRODUCTION_ORDER_TIME_TARGET_COUNT = 453;
export const PRODUCTION_ORDER_TIME_MIGRATION_VERSION = 17;

export const BACKFILL_ROW_STATUSES = [
  'UPDATED_FROM_NULL',
  'UPDATED_FROM_DATE_ONLY',
  'ALREADY_EXACT',
  'CONFLICT',
  'MISSING',
] as const;

export type BackfillRowStatus = typeof BACKFILL_ROW_STATUSES[number];

export interface ValidatedOrderTimeTarget {
  orderId: number;
  orderNumber: string;
  recoveredOrderedAt: string;
  classification: OrderTimeRecoveryClassification;
  recoveredSource: string | null;
}

export interface OrderTimeBackfillPlanRow extends ValidatedOrderTimeTarget {
  beforeOrderedAt: string | null;
  status: BackfillRowStatus;
  conflictCode: string | null;
}

export interface OrderTimeBackfillCounts {
  UPDATED_FROM_NULL: number;
  UPDATED_FROM_DATE_ONLY: number;
  ALREADY_EXACT: number;
  CONFLICT: number;
  MISSING: number;
}

export interface DatabaseInvariantSnapshot {
  orderCount: number;
  realOrderCount: number;
  orderIdSetHash: string;
  orderNumberSetHash: string;
  productCount: number;
  customerTablePresent: boolean;
  customerCount: number | null;
  orderAmountSummary: {
    originalTotalRmb: number;
    domesticFreightRmb: number;
    discountRmb: number;
  };
  orderStatusDistribution: Record<string, number> | null;
  googleSheetsStatusDistribution: Record<string, number> | null;
  formalExportStatusDistribution: Record<string, number> | null;
  hotsnetStatusDistribution: Record<string, number> | null;
  schemaHash: string;
  schemaMigrationVersion: number;
  userVersion: number;
  tableRowCounts: Record<string, number>;
  ordersWithoutOrderedAtHash: string;
  allOrderTimesHash: string;
  nonTargetOrderTimesHash: string;
  allBusinessDataExceptOrderedAtHash: string;
}

export interface OrderTimeBackfillExecution {
  transactionMode: 'BEGIN IMMEDIATE';
  committed: boolean;
  counts: OrderTimeBackfillCounts;
  updatedCount: number;
  rows: Array<OrderTimeBackfillPlanRow & {
    afterOrderedAt: string;
    changed: boolean;
  }>;
  before: DatabaseInvariantSnapshot;
  after: DatabaseInvariantSnapshot;
}

interface OrderDatabaseRow {
  id: number;
  order_no_original: string;
  ordered_at: string | null;
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function quoteIdentifier(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function normalizeSqlValue(value: unknown): unknown {
  if (Buffer.isBuffer(value)) return { type: 'buffer', hex: value.toString('hex') };
  if (typeof value === 'bigint') return value.toString();
  return value;
}

function stableRowsHash(rows: Array<Record<string, unknown>>): string {
  return sha256(JSON.stringify(rows.map((row) => (
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [key, normalizeSqlValue(value)]),
    )
  ))));
}

function emptyBackfillCounts(): OrderTimeBackfillCounts {
  return {
    UPDATED_FROM_NULL: 0,
    UPDATED_FROM_DATE_ONLY: 0,
    ALREADY_EXACT: 0,
    CONFLICT: 0,
    MISSING: 0,
  };
}

function assertExactTimestamp(value: unknown, label: string): asserts value is string {
  if (
    typeof value !== 'string'
    || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    || Number.isNaN(Date.parse(value.replace(' ', 'T') + '+08:00'))
  ) {
    throw new Error(`ORDER_TIME_BACKFILL_INPUT_INVALID: ${label} 不是有效完整下单时间`);
  }
}

function assertExpectedDuplicateTimes(rows: OrderTimeRecoveryRow[]): void {
  const expected = new Map([
    ['5120964396789015620', '2026-06-21 22:19:20'],
    ['5125021200766006438', '2026-07-18 21:28:20'],
    ['5124770678055133649', '2026-07-18 23:13:54'],
    ['5125612033710006438', '2026-07-22 08:52:59'],
  ]);
  for (const [orderNumber, orderedAt] of expected) {
    const row = rows.find((candidate) => candidate.orderNumber === orderNumber);
    if (
      !row
      || row.recoveredOrderedAt !== orderedAt
      || row.classification !== 'DUPLICATE_PDF_COPIES_SAME_ORDER_TIME'
    ) {
      throw new Error(
        `ORDER_TIME_BACKFILL_INPUT_INVALID: 重复 PDF 订单 ${orderNumber} 未保持已批准结果`,
      );
    }
  }
}

export function validateProductionOrderTimeInput(
  report: OrderTimeRecoveryDryRun,
): ValidatedOrderTimeTarget[] {
  if (
    report.totalRealOrders !== PRODUCTION_ORDER_TIME_TARGET_COUNT
    || report.recoverableTotal !== PRODUCTION_ORDER_TIME_TARGET_COUNT
    || report.blockingTotal !== 0
    || report.status !== 'READY_FOR_ORDER_TIME_BACKFILL_APPROVAL'
    || report.rows.length !== PRODUCTION_ORDER_TIME_TARGET_COUNT
    || report.counts.RECOVERABLE_EXACT !== 449
    || report.counts.DUPLICATE_PDF_COPIES_SAME_ORDER_TIME !== 4
  ) {
    throw new Error('ORDER_TIME_BACKFILL_INPUT_INVALID: Dry Run 汇总不符合已批准的 453/0/449+4');
  }

  const orderIds = new Set<number>();
  const orderNumbers = new Set<string>();
  const targets = report.rows.map((row) => {
    if (!Number.isInteger(row.orderId) || row.orderId <= 0 || orderIds.has(row.orderId)) {
      throw new Error(`ORDER_TIME_BACKFILL_INPUT_INVALID: order ID 重复或无效 ${row.orderId}`);
    }
    if (!row.orderNumber || orderNumbers.has(row.orderNumber)) {
      throw new Error(`ORDER_TIME_BACKFILL_INPUT_INVALID: 订单号重复或缺失 ${row.orderNumber}`);
    }
    if (!RECOVERABLE_ORDER_TIME_CLASSIFICATIONS.has(row.classification)) {
      throw new Error(
        `ORDER_TIME_BACKFILL_INPUT_INVALID: 订单 ${row.orderNumber} 仍为阻断分类`,
      );
    }
    assertExactTimestamp(row.recoveredOrderedAt, `订单 ${row.orderNumber}`);
    orderIds.add(row.orderId);
    orderNumbers.add(row.orderNumber);
    return {
      orderId: row.orderId,
      orderNumber: row.orderNumber,
      recoveredOrderedAt: row.recoveredOrderedAt,
      classification: row.classification,
      recoveredSource: row.sourcePdf,
    };
  });
  assertExpectedDuplicateTimes(report.rows);
  return targets;
}

export function classifyCurrentOrderTime(
  currentOrderedAt: string | null,
  recoveredOrderedAt: string,
): Pick<OrderTimeBackfillPlanRow, 'status' | 'conflictCode'> {
  assertExactTimestamp(recoveredOrderedAt, '恢复结果');
  if (currentOrderedAt == null) {
    return { status: 'UPDATED_FROM_NULL', conflictCode: null };
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(currentOrderedAt)) {
    if (currentOrderedAt === recoveredOrderedAt.slice(0, 10)) {
      return { status: 'UPDATED_FROM_DATE_ONLY', conflictCode: null };
    }
    return { status: 'CONFLICT', conflictCode: 'ORDER_TIME_DATE_CONFLICT' };
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(currentOrderedAt)) {
    return currentOrderedAt === recoveredOrderedAt
      ? { status: 'ALREADY_EXACT', conflictCode: null }
      : { status: 'CONFLICT', conflictCode: 'ORDER_TIME_EXISTING_VALUE_CONFLICT' };
  }
  return { status: 'CONFLICT', conflictCode: 'ORDER_TIME_CURRENT_VALUE_INVALID' };
}

function assertOrdersSchema(db: Database.Database): void {
  const columns = db.pragma('table_info(orders)') as Array<{ name: string; type: string }>;
  const orderedAt = columns.find((column) => column.name === 'ordered_at');
  if (!orderedAt || orderedAt.type.toUpperCase() !== 'TEXT') {
    throw new Error('ORDER_TIME_BACKFILL_SCHEMA_INVALID: orders.ordered_at TEXT 不存在');
  }
  const triggers = db.prepare(
    `SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'orders'`,
  ).all();
  if (triggers.length > 0) {
    throw new Error('ORDER_TIME_BACKFILL_SCHEMA_INVALID: orders 存在未审计 trigger');
  }
  const migrationVersion = Number((
    db.prepare(`SELECT MAX(version) AS version FROM schema_migrations`).get() as {
      version: number | null;
    }
  ).version ?? 0);
  if (migrationVersion !== PRODUCTION_ORDER_TIME_MIGRATION_VERSION) {
    throw new Error(
      `ORDER_TIME_BACKFILL_SCHEMA_INVALID: Migration ${migrationVersion} 不是预期 17`,
    );
  }
}

export function buildProductionOrderTimePlan(
  db: Database.Database,
  targets: ValidatedOrderTimeTarget[],
): { rows: OrderTimeBackfillPlanRow[]; counts: OrderTimeBackfillCounts } {
  assertOrdersSchema(db);
  const findExact = db.prepare(
    `SELECT id, order_no_original, ordered_at
       FROM orders
      WHERE id = ? AND order_no_original = ?`,
  );
  const countOrderNumber = db.prepare(
    `SELECT COUNT(*) AS count FROM orders WHERE order_no_original = ?`,
  );
  const counts = emptyBackfillCounts();
  const rows = targets.map((target) => {
    const orderNumberCount = Number((
      countOrderNumber.get(target.orderNumber) as { count: number }
    ).count);
    const current = findExact.get(target.orderId, target.orderNumber) as
      | OrderDatabaseRow
      | undefined;
    if (!current || orderNumberCount !== 1) {
      counts.MISSING += 1;
      return {
        ...target,
        beforeOrderedAt: current?.ordered_at ?? null,
        status: 'MISSING' as const,
        conflictCode: orderNumberCount > 1
          ? 'ORDER_TIME_DUPLICATE_DATABASE_ORDER'
          : 'ORDER_TIME_TARGET_MISSING',
      };
    }
    const classification = classifyCurrentOrderTime(
      current.ordered_at,
      target.recoveredOrderedAt,
    );
    counts[classification.status] += 1;
    return {
      ...target,
      beforeOrderedAt: current.ordered_at,
      ...classification,
    };
  });
  return { rows, counts };
}

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare(
    `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`,
  ).get(table));
}

function tableStatusDistribution(
  db: Database.Database,
  table: string,
  column: string,
): Record<string, number> | null {
  if (!tableExists(db, table)) return null;
  const columns = db.pragma(`table_info(${quoteIdentifier(table)})`) as Array<{ name: string }>;
  if (!columns.some((candidate) => candidate.name === column)) return null;
  const rows = db.prepare(
    `SELECT COALESCE(CAST(${quoteIdentifier(column)} AS TEXT), '<NULL>') AS value,
            COUNT(*) AS count
       FROM ${quoteIdentifier(table)}
      GROUP BY ${quoteIdentifier(column)}
      ORDER BY value`,
  ).all() as Array<{ value: string; count: number }>;
  return Object.fromEntries(rows.map((row) => [row.value, Number(row.count)]));
}

function schemaHash(db: Database.Database): string {
  const rows = db.prepare(
    `SELECT type, name, tbl_name, sql
       FROM sqlite_master
      WHERE name NOT LIKE 'sqlite_autoindex_%'
      ORDER BY type, name`,
  ).all() as Array<Record<string, unknown>>;
  return stableRowsHash(rows);
}

function businessDataHashExcludingOrderedAt(db: Database.Database): string {
  const tables = db.prepare(
    `SELECT name FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
      ORDER BY name`,
  ).all() as Array<{ name: string }>;
  const hash = crypto.createHash('sha256');
  for (const { name } of tables) {
    const columns = (db.pragma(`table_info(${quoteIdentifier(name)})`) as Array<{ name: string }>)
      .map((column) => column.name)
      .filter((column) => !(name === 'orders' && column === 'ordered_at'));
    const select = columns.map(quoteIdentifier).join(', ');
    const rows = db.prepare(
      `SELECT ${select} FROM ${quoteIdentifier(name)} ORDER BY rowid`,
    ).all() as Array<Record<string, unknown>>;
    hash.update(name);
    hash.update(stableRowsHash(rows));
  }
  return hash.digest('hex');
}

export function captureDatabaseInvariantSnapshot(
  db: Database.Database,
  targetOrderIds: number[],
): DatabaseInvariantSnapshot {
  const tables = db.prepare(
    `SELECT name FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
      ORDER BY name`,
  ).all() as Array<{ name: string }>;
  const tableRowCounts = Object.fromEntries(tables.map(({ name }) => {
    const count = Number((
      db.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(name)}`).get() as {
        count: number;
      }
    ).count);
    return [name, count];
  }));
  const orders = db.prepare(
    `SELECT * FROM orders ORDER BY id`,
  ).all() as Array<Record<string, unknown>>;
  const ordersWithoutOrderedAt = orders.map(({ ordered_at: _orderedAt, ...row }) => row);
  const targetIds = new Set(targetOrderIds);
  const nonTargetTimes = orders
    .filter((row) => !targetIds.has(Number(row.id)))
    .map((row) => ({ id: row.id, ordered_at: row.ordered_at }));
  const realOrderCount = Number((
    db.prepare(
      `SELECT COUNT(*) AS count FROM orders WHERE order_no_original != '__manual__'`,
    ).get() as { count: number }
  ).count);
  const amount = db.prepare(
    `SELECT COALESCE(SUM(original_total_rmb), 0) AS originalTotalRmb,
            COALESCE(SUM(domestic_freight_rmb), 0) AS domesticFreightRmb,
            COALESCE(SUM(discount_rmb), 0) AS discountRmb
       FROM orders`,
  ).get() as {
    originalTotalRmb: number;
    domesticFreightRmb: number;
    discountRmb: number;
  };
  const orderColumns = db.pragma('table_info(orders)') as Array<{ name: string }>;
  const orderStatusColumn = ['status', 'order_status', 'normalized_status']
    .find((candidate) => orderColumns.some((column) => column.name === candidate));
  const customerTable = ['customers', 'customer_profiles']
    .find((candidate) => tableExists(db, candidate));
  const idRows = orders.map((row) => ({ id: row.id }));
  const orderNumberRows = orders.map((row) => ({
    id: row.id,
    order_no_original: row.order_no_original,
  }));
  return {
    orderCount: orders.length,
    realOrderCount,
    orderIdSetHash: stableRowsHash(idRows),
    orderNumberSetHash: stableRowsHash(orderNumberRows),
    productCount: tableRowCounts.products ?? 0,
    customerTablePresent: Boolean(customerTable),
    customerCount: customerTable ? tableRowCounts[customerTable] : null,
    orderAmountSummary: {
      originalTotalRmb: Number(amount.originalTotalRmb),
      domesticFreightRmb: Number(amount.domesticFreightRmb),
      discountRmb: Number(amount.discountRmb),
    },
    orderStatusDistribution: orderStatusColumn
      ? tableStatusDistribution(db, 'orders', orderStatusColumn)
      : null,
    googleSheetsStatusDistribution: tables.some(({ name }) => /google.*sheet/i.test(name))
      ? Object.fromEntries(
        tables.filter(({ name }) => /google.*sheet/i.test(name))
          .map(({ name }) => [name, tableRowCounts[name]]),
      )
      : null,
    formalExportStatusDistribution: tableStatusDistribution(db, 'export_runs', 'status'),
    hotsnetStatusDistribution: tables.some(({ name }) => /hotsnet/i.test(name))
      ? Object.fromEntries(
        tables.filter(({ name }) => /hotsnet/i.test(name))
          .map(({ name }) => [name, tableRowCounts[name]]),
      )
      : null,
    schemaHash: schemaHash(db),
    schemaMigrationVersion: Number((
      db.prepare(`SELECT MAX(version) AS version FROM schema_migrations`).get() as {
        version: number | null;
      }
    ).version ?? 0),
    userVersion: Number(db.pragma('user_version', { simple: true })),
    tableRowCounts,
    ordersWithoutOrderedAtHash: stableRowsHash(ordersWithoutOrderedAt),
    allOrderTimesHash: stableRowsHash(
      orders.map((row) => ({ id: row.id, ordered_at: row.ordered_at })),
    ),
    nonTargetOrderTimesHash: stableRowsHash(nonTargetTimes),
    allBusinessDataExceptOrderedAtHash: businessDataHashExcludingOrderedAt(db),
  };
}

export function assertAuthorizedInvariantsUnchanged(
  before: DatabaseInvariantSnapshot,
  after: DatabaseInvariantSnapshot,
): void {
  const keys: Array<keyof DatabaseInvariantSnapshot> = [
    'orderCount',
    'realOrderCount',
    'orderIdSetHash',
    'orderNumberSetHash',
    'productCount',
    'customerTablePresent',
    'customerCount',
    'orderAmountSummary',
    'orderStatusDistribution',
    'googleSheetsStatusDistribution',
    'formalExportStatusDistribution',
    'hotsnetStatusDistribution',
    'schemaHash',
    'schemaMigrationVersion',
    'userVersion',
    'tableRowCounts',
    'ordersWithoutOrderedAtHash',
    'nonTargetOrderTimesHash',
    'allBusinessDataExceptOrderedAtHash',
  ];
  for (const key of keys) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      throw new Error(`ORDER_TIME_BACKFILL_UNAUTHORIZED_CHANGE: ${key} 前后不一致`);
    }
  }
}

export function assertDatabaseBaselineUnchanged(
  before: DatabaseInvariantSnapshot,
  after: DatabaseInvariantSnapshot,
): void {
  assertAuthorizedInvariantsUnchanged(before, after);
  if (before.allOrderTimesHash !== after.allOrderTimesHash) {
    throw new Error('ORDER_TIME_BACKFILL_BASELINE_CHANGED: allOrderTimesHash 前后不一致');
  }
}

export function executeProductionOrderTimeBackfill(
  db: Database.Database,
  targets: ValidatedOrderTimeTarget[],
  expectedBefore?: {
    snapshot: DatabaseInvariantSnapshot;
    planRows: OrderTimeBackfillPlanRow[];
  },
): OrderTimeBackfillExecution {
  db.pragma('foreign_keys = ON');
  db.exec('BEGIN IMMEDIATE');
  let committed = false;
  try {
    const before = captureDatabaseInvariantSnapshot(
      db,
      targets.map((target) => target.orderId),
    );
    const plan = buildProductionOrderTimePlan(db, targets);
    if (expectedBefore) {
      assertDatabaseBaselineUnchanged(expectedBefore.snapshot, before);
      const expectedRows = expectedBefore.planRows.map((row) => ({
        orderId: row.orderId,
        orderNumber: row.orderNumber,
        beforeOrderedAt: row.beforeOrderedAt,
        status: row.status,
        conflictCode: row.conflictCode,
      }));
      const actualRows = plan.rows.map((row) => ({
        orderId: row.orderId,
        orderNumber: row.orderNumber,
        beforeOrderedAt: row.beforeOrderedAt,
        status: row.status,
        conflictCode: row.conflictCode,
      }));
      if (JSON.stringify(expectedRows) !== JSON.stringify(actualRows)) {
        throw new Error('ORDER_TIME_BACKFILL_BASELINE_CHANGED: 回填计划在备份后发生变化');
      }
    }
    if (plan.counts.CONFLICT > 0 || plan.counts.MISSING > 0) {
      const first = plan.rows.find((row) => row.status === 'CONFLICT' || row.status === 'MISSING');
      throw new Error(
        `${first?.conflictCode ?? 'ORDER_TIME_BACKFILL_BLOCKED'}: ${first?.orderNumber ?? 'unknown'}`,
      );
    }

    const updateNull = db.prepare(
      `UPDATE orders
          SET ordered_at = ?
        WHERE id = ?
          AND order_no_original = ?
          AND ordered_at IS NULL`,
    );
    const updateDateOnly = db.prepare(
      `UPDATE orders
          SET ordered_at = ?
        WHERE id = ?
          AND order_no_original = ?
          AND ordered_at = ?`,
    );
    let updatedCount = 0;
    for (const row of plan.rows) {
      if (row.status === 'ALREADY_EXACT') continue;
      const result = row.status === 'UPDATED_FROM_NULL'
        ? updateNull.run(row.recoveredOrderedAt, row.orderId, row.orderNumber)
        : updateDateOnly.run(
          row.recoveredOrderedAt,
          row.orderId,
          row.orderNumber,
          row.beforeOrderedAt,
        );
      if (result.changes !== 1) {
        throw new Error(
          `ORDER_TIME_BACKFILL_UPDATE_COUNT_INVALID: ${row.orderNumber} changes=${result.changes}`,
        );
      }
      updatedCount += 1;
    }

    const readOrder = db.prepare(
      `SELECT ordered_at FROM orders WHERE id = ? AND order_no_original = ?`,
    );
    const rows = plan.rows.map((row) => {
      const current = readOrder.get(row.orderId, row.orderNumber) as
        | { ordered_at: string | null }
        | undefined;
      if (!current || current.ordered_at !== row.recoveredOrderedAt) {
        throw new Error(`ORDER_TIME_BACKFILL_VERIFY_FAILED: ${row.orderNumber}`);
      }
      return {
        ...row,
        afterOrderedAt: current.ordered_at,
        changed: row.beforeOrderedAt !== current.ordered_at,
      };
    });
    if (rows.length !== targets.length) {
      throw new Error('ORDER_TIME_BACKFILL_VERIFY_FAILED: 事务内目标数量不一致');
    }

    const after = captureDatabaseInvariantSnapshot(
      db,
      targets.map((target) => target.orderId),
    );
    assertAuthorizedInvariantsUnchanged(before, after);
    db.exec('COMMIT');
    committed = true;
    return {
      transactionMode: 'BEGIN IMMEDIATE',
      committed,
      counts: plan.counts,
      updatedCount,
      rows,
      before,
      after,
    };
  } catch (error) {
    if (!committed && db.inTransaction) db.exec('ROLLBACK');
    throw error;
  }
}
