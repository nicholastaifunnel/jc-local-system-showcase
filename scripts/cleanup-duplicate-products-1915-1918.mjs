import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');
const DATABASE_PATH = path.join(PROJECT_ROOT, 'data', 'jc-local.db');
const BACKUP_DIRECTORY = path.join(PROJECT_ROOT, 'backups');
const TARGET_IDS = [1915, 1916, 1917, 1918];
const ORIGINAL_IDS = [1903, 1904, 1905, 1906];
const TARGET_ORDER_ID = 524;
const TARGET_DOCUMENT_ID = 530;
const TARGET_ORDER_NUMBER = '5126656575001006438';
const TARGET_BUNDLE_ID = 1909;

function fail(message, detail) {
  const suffix = detail === undefined ? '' : `\n${JSON.stringify(detail, null, 2)}`;
  throw new Error(`${message}${suffix}`);
}

function assert(condition, message, detail) {
  if (!condition) fail(message, detail);
}

function sqlList(values) {
  return values.map(() => '?').join(', ');
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function getTableNames(db) {
  return db
    .prepare(
      `SELECT name
       FROM sqlite_master
       WHERE type = 'table'
         AND name NOT LIKE 'sqlite_%'
       ORDER BY name`,
    )
    .all()
    .map((row) => row.name);
}

function getTableCounts(db) {
  return Object.fromEntries(
    getTableNames(db).map((table) => {
      const quoted = `"${table.replaceAll('"', '""')}"`;
      return [table, Number(db.prepare(`SELECT COUNT(*) AS count FROM ${quoted}`).get().count)];
    }),
  );
}

function getDatabaseChecks(db) {
  return {
    integrityCheck: db.pragma('integrity_check', { simple: true }),
    foreignKeyCheck: db.pragma('foreign_key_check'),
    migrationMax: Number(
      db.prepare('SELECT COALESCE(MAX(version), 0) AS value FROM schema_migrations').get().value,
    ),
  };
}

function getInventory(db) {
  return {
    globalCurrentQuantity: Number(
      db.prepare('SELECT COALESCE(SUM(current_quantity), 0) AS value FROM products').get().value,
    ),
    activeCurrentQuantity: Number(
      db
        .prepare(
          'SELECT COALESCE(SUM(current_quantity), 0) AS value FROM products WHERE active = 1',
        )
        .get().value,
    ),
    targetOrderCurrentQuantity: Number(
      db
        .prepare(
          'SELECT COALESCE(SUM(current_quantity), 0) AS value FROM products WHERE order_id = ?',
        )
        .get(TARGET_ORDER_ID).value,
    ),
    targetCurrentQuantity: Number(
      db
        .prepare(
          `SELECT COALESCE(SUM(current_quantity), 0) AS value
           FROM products
           WHERE id IN (${sqlList(TARGET_IDS)})`,
        )
        .get(...TARGET_IDS).value,
    ),
  };
}

function getCompletionFact(db) {
  const orders = db
    .prepare(
      `SELECT o.id, o.document_id, sd.parse_status, sd.imported_at, sd.source_subfolder
       FROM orders o
       JOIN source_documents sd ON sd.id = o.document_id
       WHERE o.order_no_normalized = ?
       ORDER BY o.id`,
    )
    .all(TARGET_ORDER_NUMBER);

  if (orders.length !== 1) {
    return {
      state: 'UNKNOWN',
      orderRowCount: orders.length,
      importProductCount: null,
      activeImportProductCount: null,
      reasonCode: 'ORDER_IMPORT_STATE_REQUIRES_REVIEW',
    };
  }

  const order = orders[0];
  const counts = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END) AS active_total
       FROM products
       WHERE order_id = ?
         AND pdf_item_index > 0
         AND source_type = 'import'`,
    )
    .get(order.id);
  const importProductCount = Number(counts.total) || 0;
  const activeImportProductCount = Number(counts.active_total) || 0;
  const completed = order.parse_status === 'success' && importProductCount > 0;

  return {
    state: completed ? 'IMPORT_COMPLETED' : 'IMPORT_PARTIAL',
    orderId: order.id,
    documentId: order.document_id,
    importedAt: order.imported_at,
    sourceSubfolder: order.source_subfolder,
    parseStatus: order.parse_status,
    orderRowCount: 1,
    importProductCount,
    activeImportProductCount,
    reasonCode: completed ? 'ORDER_ALREADY_IMPORTED_SKIP' : 'ORDER_IMPORT_PARTIAL_USE_REPAIR',
  };
}

function getProductForeignKeyReferences(db) {
  const references = [];
  for (const table of getTableNames(db)) {
    const escaped = table.replaceAll("'", "''");
    const foreignKeys = db
      .pragma(`foreign_key_list('${escaped}')`)
      .filter((foreignKey) => foreignKey.table === 'products');

    for (const foreignKey of foreignKeys) {
      const quotedTable = `"${table.replaceAll('"', '""')}"`;
      const quotedColumn = `"${foreignKey.from.replaceAll('"', '""')}"`;
      const rows = db
        .prepare(
          `SELECT *
           FROM ${quotedTable}
           WHERE ${quotedColumn} IN (${sqlList(TARGET_IDS)})
           ORDER BY rowid`,
        )
        .all(...TARGET_IDS);
      if (rows.length > 0) {
        references.push({
          table,
          column: foreignKey.from,
          onDelete: foreignKey.on_delete,
          rows,
        });
      }
    }
  }
  return references;
}

function assertTargetIdentityAndSafety(db) {
  const targets = db
    .prepare(
      `SELECT *
       FROM products
       WHERE id IN (${sqlList(TARGET_IDS)})
       ORDER BY id`,
    )
    .all(...TARGET_IDS);
  assert(targets.length === 4, 'TARGET_PRODUCT_SET_MISMATCH', targets);

  const originals = db
    .prepare(
      `SELECT *
       FROM products
       WHERE id IN (${sqlList(ORIGINAL_IDS)})
       ORDER BY id`,
    )
    .all(...ORIGINAL_IDS);
  assert(originals.length === 4, 'ORIGINAL_PRODUCT_SET_MISMATCH', originals);

  const expectedIndexes = [2, 3, 4, 5];
  for (let index = 0; index < TARGET_IDS.length; index += 1) {
    const target = targets[index];
    const original = originals[index];
    const expectedId = TARGET_IDS[index];
    const expectedOriginalId = ORIGINAL_IDS[index];
    const expectedPdfItemIndex = expectedIndexes[index];

    assert(
      target.id === expectedId &&
        target.order_id === TARGET_ORDER_ID &&
        target.document_id === TARGET_DOCUMENT_ID &&
        target.pdf_item_index === expectedPdfItemIndex &&
        target.source_type === 'import' &&
        target.active === 1 &&
        target.parent_product_id === null &&
        target.selling_price_myr === null &&
        target.created_at === '2026-08-03 12:14:22',
      `TARGET_IDENTITY_MISMATCH_${expectedId}`,
      target,
    );
    assert(
      original.id === expectedOriginalId &&
        original.order_id === TARGET_ORDER_ID &&
        original.document_id === TARGET_DOCUMENT_ID &&
        original.pdf_item_index === expectedPdfItemIndex &&
        original.source_type === 'import' &&
        original.active === 0 &&
        original.current_quantity === 0 &&
        original.created_at === '2026-08-03 08:04:53',
      `ORIGINAL_IDENTITY_MISMATCH_${expectedOriginalId}`,
      original,
    );

    for (const field of [
      'original_name',
      'original_color',
      'original_spec',
      'original_quantity',
      'original_unit_price_rmb',
      'original_line_total_rmb',
    ]) {
      assert(
        target[field] === original[field],
        `DUPLICATE_FIELD_MISMATCH_${expectedId}_${field}`,
        { target: target[field], original: original[field] },
      );
    }
  }

  const order = db
    .prepare(
      `SELECT o.*, sd.original_filename, sd.source_subfolder, sd.parse_status, sd.sha256
       FROM orders o
       JOIN source_documents sd ON sd.id = o.document_id
       WHERE o.id = ?`,
    )
    .get(TARGET_ORDER_ID);
  assert(
    order &&
      order.document_id === TARGET_DOCUMENT_ID &&
      order.order_no_normalized === TARGET_ORDER_NUMBER &&
      order.order_no_original === TARGET_ORDER_NUMBER &&
      order.original_filename === `${TARGET_ORDER_NUMBER}.pdf` &&
      order.source_subfolder === '系统订单 101' &&
      order.parse_status === 'success' &&
      order.sha256 === 'f5b144ffb1d430f11a4d1d8e24df86827b66c314bf169b13487d680a25137b81',
    'TARGET_ORDER_IDENTITY_MISMATCH',
    order,
  );

  const orderRows = Number(
    db
      .prepare('SELECT COUNT(*) AS count FROM orders WHERE order_no_normalized = ?')
      .get(TARGET_ORDER_NUMBER).count,
  );
  assert(orderRows === 1, 'TARGET_ORDER_NUMBER_NOT_UNIQUE', { orderRows });

  const bundle = db.prepare('SELECT * FROM products WHERE id = ?').get(TARGET_BUNDLE_ID);
  assert(
    bundle &&
      bundle.order_id === TARGET_ORDER_ID &&
      bundle.document_id === TARGET_DOCUMENT_ID &&
      bundle.source_type === 'bundle' &&
      bundle.active === 1 &&
      bundle.original_name === '夜光小海豹摆件-4个' &&
      bundle.current_quantity === 15,
    'TARGET_BUNDLE_IDENTITY_MISMATCH',
    bundle,
  );

  const components = db
    .prepare(
      `SELECT component_product_id, quantity_per_bundle, bundle_quantity, total_quantity_consumed
       FROM bundle_components
       WHERE bundle_product_id = ?
       ORDER BY component_product_id`,
    )
    .all(TARGET_BUNDLE_ID);
  assert(
    JSON.stringify(components.map((row) => row.component_product_id)) ===
      JSON.stringify(ORIGINAL_IDS),
    'BUNDLE_COMPONENT_SET_MISMATCH',
    components,
  );
  assert(
    components.every(
      (row) =>
        row.quantity_per_bundle === 1 &&
        row.bundle_quantity === 15 &&
        row.total_quantity_consumed === 15,
    ),
    'BUNDLE_COMPONENT_QUANTITY_MISMATCH',
    components,
  );

  const bundleImageSources = db
    .prepare(
      `SELECT source_product_id
       FROM bundle_image_candidates
       WHERE bundle_product_id = ?
       ORDER BY source_product_id`,
    )
    .all(TARGET_BUNDLE_ID)
    .map((row) => row.source_product_id);
  assert(
    JSON.stringify(bundleImageSources) === JSON.stringify(ORIGINAL_IDS),
    'BUNDLE_IMAGE_SOURCE_SET_MISMATCH',
    bundleImageSources,
  );

  const targetImages = db
    .prepare(
      `SELECT *
       FROM product_images
       WHERE product_id IN (${sqlList(TARGET_IDS)})
       ORDER BY product_id`,
    )
    .all(...TARGET_IDS);
  const originalImages = db
    .prepare(
      `SELECT *
       FROM product_images
       WHERE product_id IN (${sqlList(ORIGINAL_IDS)})
       ORDER BY product_id`,
    )
    .all(...ORIGINAL_IDS);
  assert(targetImages.length === 4 && originalImages.length === 4, 'IMAGE_ROW_SET_MISMATCH', {
    targetImages,
    originalImages,
  });

  for (let index = 0; index < targetImages.length; index += 1) {
    const targetImage = targetImages[index];
    const originalImage = originalImages[index];
    assert(
      targetImage.stored_path === originalImage.stored_path &&
        targetImage.sha256 === originalImage.sha256 &&
        targetImage.original_filename === originalImage.original_filename,
      `SHARED_IMAGE_IDENTITY_MISMATCH_${targetImage.product_id}`,
      { targetImage, originalImage },
    );
    const imagePath = path.resolve(path.join(PROJECT_ROOT, 'data', targetImage.stored_path));
    const imageRoot = `${path.resolve(path.join(PROJECT_ROOT, 'data', 'files', 'images'))}${path.sep}`;
    assert(imagePath.startsWith(imageRoot), 'IMAGE_PATH_OUTSIDE_MANAGED_DIRECTORY', imagePath);
    assert(fs.existsSync(imagePath), 'SHARED_IMAGE_FILE_MISSING', imagePath);
    assert(sha256File(imagePath) === targetImage.sha256, 'SHARED_IMAGE_FILE_HASH_MISMATCH', {
      imagePath,
      expected: targetImage.sha256,
      actual: sha256File(imagePath),
    });
  }

  const targetLogistics = db
    .prepare(
      `SELECT product_id, product_sequence, logistics_section_index, carrier,
              waybill_raw, waybill_normalized, logistics_number_raw, logistics_number_normalized
       FROM product_source_logistics
       WHERE product_id IN (${sqlList(TARGET_IDS)})
       ORDER BY product_id`,
    )
    .all(...TARGET_IDS);
  const originalLogistics = db
    .prepare(
      `SELECT product_id, product_sequence, logistics_section_index, carrier,
              waybill_raw, waybill_normalized, logistics_number_raw, logistics_number_normalized
       FROM product_source_logistics
       WHERE product_id IN (${sqlList(ORIGINAL_IDS)})
       ORDER BY product_id`,
    )
    .all(...ORIGINAL_IDS);
  assert(
    targetLogistics.length === 4 && originalLogistics.length === 4,
    'SOURCE_LOGISTICS_ROW_SET_MISMATCH',
    { targetLogistics, originalLogistics },
  );
  for (let index = 0; index < targetLogistics.length; index += 1) {
    const targetLogistic = { ...targetLogistics[index], product_id: null };
    const originalLogistic = { ...originalLogistics[index], product_id: null };
    assert(
      JSON.stringify(targetLogistic) === JSON.stringify(originalLogistic),
      `SOURCE_LOGISTICS_DUPLICATE_MISMATCH_${TARGET_IDS[index]}`,
      { targetLogistic, originalLogistic },
    );
  }

  const references = getProductForeignKeyReferences(db);
  const actualReferenceShape = references.map((reference) => ({
    table: reference.table,
    column: reference.column,
    onDelete: reference.onDelete,
    count: reference.rows.length,
  }));
  const expectedReferenceShape = [
    { table: 'product_images', column: 'product_id', onDelete: 'CASCADE', count: 4 },
    {
      table: 'product_source_logistics',
      column: 'product_id',
      onDelete: 'CASCADE',
      count: 4,
    },
    {
      table: 'short_name_batch_items',
      column: 'product_id',
      onDelete: 'CASCADE',
      count: 4,
    },
  ];
  assert(
    JSON.stringify(actualReferenceShape) === JSON.stringify(expectedReferenceShape),
    'UNEXPECTED_PRODUCT_FOREIGN_KEY_REFERENCE',
    actualReferenceShape,
  );

  const shortNameItems = references.find(
    (reference) =>
      reference.table === 'short_name_batch_items' && reference.column === 'product_id',
  ).rows;
  assert(
    shortNameItems.every(
      (row) => row.batch_id === 30 && row.status === 'success' && row.attempt_count === 1,
    ),
    'SHORT_NAME_BATCH_ITEM_MISMATCH',
    shortNameItems,
  );

  const localBusinessMentions = {
    lightweightAuditLogs: Number(
      db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM lightweight_audit_logs
           WHERE detail_json LIKE '%1915%'
              OR detail_json LIKE '%1916%'
              OR detail_json LIKE '%1917%'
              OR detail_json LIKE '%1918%'`,
        )
        .get().count,
    ),
    maintenanceRuns: Number(
      db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM maintenance_runs
           WHERE detail_json LIKE '%1915%'
              OR detail_json LIKE '%1916%'
              OR detail_json LIKE '%1917%'
              OR detail_json LIKE '%1918%'`,
        )
        .get().count,
    ),
    googleOrExportSettings: Number(
      db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM app_settings
           WHERE lower(key) LIKE '%google%'
              OR lower(key) LIKE '%sheet%'
              OR lower(key) LIKE '%export%'`,
        )
        .get().count,
    ),
  };
  assert(
    localBusinessMentions.lightweightAuditLogs === 0 &&
      localBusinessMentions.maintenanceRuns === 0,
    'LOCAL_BUSINESS_LOG_REFERENCE_FOUND',
    localBusinessMentions,
  );

  const repairAttempt = db
    .prepare(
      `SELECT id, pdf_id, status, added_product_count, added_relation_count,
              started_at, finished_at
       FROM import_repair_attempts
       WHERE id = 38`,
    )
    .get();
  assert(
    repairAttempt &&
      repairAttempt.pdf_id === TARGET_DOCUMENT_ID &&
      repairAttempt.status === 'repaired_verified' &&
      repairAttempt.added_product_count === 4 &&
      repairAttempt.added_relation_count === 4 &&
      repairAttempt.started_at === '2026-08-03 12:14:22',
    'DUPLICATE_CREATION_AUDIT_EVIDENCE_MISMATCH',
    repairAttempt,
  );

  const completion = getCompletionFact(db);
  assert(
    completion.state === 'IMPORT_COMPLETED' &&
      completion.orderId === TARGET_ORDER_ID &&
      completion.documentId === TARGET_DOCUMENT_ID,
    'PRE_DELETE_IMPORT_COMPLETION_STATE_MISMATCH',
    completion,
  );

  return {
    targets,
    originals,
    order,
    bundle,
    components,
    bundleImageSources,
    targetImages,
    originalImages,
    targetLogistics,
    references: actualReferenceShape,
    localBusinessMentions,
    repairAttempt,
    completion,
  };
}

function assertDatabaseChecks(checks, stage) {
  assert(checks.integrityCheck === 'ok', `${stage}_INTEGRITY_CHECK_FAILED`, checks);
  assert(checks.foreignKeyCheck.length === 0, `${stage}_FOREIGN_KEY_CHECK_FAILED`, checks);
  assert(checks.migrationMax === 17, `${stage}_MIGRATION_VERSION_CHANGED`, checks);
}

function assertTableCountDeltas(before, after) {
  const expectedDeltas = {
    product_images: -4,
    product_source_logistics: -4,
    products: -4,
    short_name_batch_items: -4,
  };
  for (const [table, beforeCount] of Object.entries(before)) {
    const expectedDelta = expectedDeltas[table] ?? 0;
    const actualDelta = after[table] - beforeCount;
    assert(actualDelta === expectedDelta, `UNEXPECTED_TABLE_COUNT_DELTA_${table}`, {
      before: beforeCount,
      after: after[table],
      expectedDelta,
      actualDelta,
    });
  }
}

function assertRetainedState(db, preState) {
  const remainingTargets = db
    .prepare(
      `SELECT id
       FROM products
       WHERE id IN (${sqlList(TARGET_IDS)})
       ORDER BY id`,
    )
    .all(...TARGET_IDS);
  assert(remainingTargets.length === 0, 'TARGET_PRODUCTS_STILL_PRESENT', remainingTargets);

  const originals = db
    .prepare(
      `SELECT *
       FROM products
       WHERE id IN (${sqlList(ORIGINAL_IDS)})
       ORDER BY id`,
    )
    .all(...ORIGINAL_IDS);
  assert(
    JSON.stringify(originals) === JSON.stringify(preState.originals),
    'ORIGINAL_PRODUCTS_CHANGED',
    { before: preState.originals, after: originals },
  );

  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(TARGET_ORDER_ID);
  for (const field of [
    'id',
    'document_id',
    'order_no_original',
    'order_no_normalized',
    'ordered_at',
    'shipped_at',
    'original_total_rmb',
    'domestic_freight_rmb',
    'discount_rmb',
    'exchange_rate_snapshot',
  ]) {
    assert(order?.[field] === preState.order[field], `TARGET_ORDER_CHANGED_${field}`, {
      before: preState.order[field],
      after: order?.[field],
    });
  }

  const bundle = db.prepare('SELECT * FROM products WHERE id = ?').get(TARGET_BUNDLE_ID);
  assert(
    JSON.stringify(bundle) === JSON.stringify(preState.bundle),
    'TARGET_BUNDLE_CHANGED',
    { before: preState.bundle, after: bundle },
  );

  const components = db
    .prepare(
      `SELECT component_product_id, quantity_per_bundle, bundle_quantity, total_quantity_consumed
       FROM bundle_components
       WHERE bundle_product_id = ?
       ORDER BY component_product_id`,
    )
    .all(TARGET_BUNDLE_ID);
  assert(
    JSON.stringify(components) === JSON.stringify(preState.components),
    'TARGET_BUNDLE_COMPONENTS_CHANGED',
    { before: preState.components, after: components },
  );

  const completion = getCompletionFact(db);
  assert(
    completion.state === 'IMPORT_COMPLETED' &&
      completion.reasonCode === 'ORDER_ALREADY_IMPORTED_SKIP' &&
      completion.orderId === TARGET_ORDER_ID &&
      completion.importProductCount === 5 &&
      completion.activeImportProductCount === 1,
    'POST_DELETE_IMPORT_COMPLETION_STATE_MISMATCH',
    completion,
  );

  for (const image of preState.targetImages) {
    const imagePath = path.resolve(path.join(PROJECT_ROOT, 'data', image.stored_path));
    assert(fs.existsSync(imagePath), 'SHARED_IMAGE_FILE_WAS_REMOVED', imagePath);
    assert(sha256File(imagePath) === image.sha256, 'SHARED_IMAGE_FILE_WAS_CHANGED', imagePath);
    const retainedReference = Number(
      db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM product_images
           WHERE stored_path = ?
             AND sha256 = ?
             AND product_id IN (${sqlList(ORIGINAL_IDS)})`,
        )
        .get(image.stored_path, image.sha256, ...ORIGINAL_IDS).count,
    );
    assert(retainedReference === 1, 'ORIGINAL_SHARED_IMAGE_REFERENCE_MISSING', image);
  }

  return { originals, order, bundle, components, completion };
}

async function execute() {
  assert(
    process.argv.length === 3 && process.argv[2] === '--execute-authorized-production-cleanup',
    'EXPLICIT_EXECUTION_FLAG_REQUIRED',
  );
  assert(path.resolve(DATABASE_PATH) === 'C:\\jc-local-system\\data\\jc-local.db', 'DATABASE_PATH_BLOCKED', {
    DATABASE_PATH,
  });
  assert(fs.existsSync(DATABASE_PATH), 'FORMAL_DATABASE_NOT_FOUND', DATABASE_PATH);

  fs.mkdirSync(BACKUP_DIRECTORY, { recursive: true });
  const timestamp = new Date().toISOString().replaceAll(/[-:.]/g, '').replace('Z', 'Z');
  const backupPath = path.join(
    BACKUP_DIRECTORY,
    `pre-delete-duplicate-products-1915-1918-${timestamp}.db`,
  );
  assert(!fs.existsSync(backupPath), 'BACKUP_PATH_ALREADY_EXISTS', backupPath);

  const db = new Database(DATABASE_PATH, { fileMustExist: true });
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 10000');

  let transactionOpen = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    transactionOpen = true;

    const preChecks = getDatabaseChecks(db);
    assertDatabaseChecks(preChecks, 'PRE_DELETE');
    const preState = assertTargetIdentityAndSafety(db);
    const preCounts = getTableCounts(db);
    const preInventory = getInventory(db);
    assert(preInventory.targetCurrentQuantity === 60, 'TARGET_INVENTORY_MISMATCH', preInventory);

    const backupSource = new Database(DATABASE_PATH, { readonly: true, fileMustExist: true });
    try {
      backupSource.pragma('busy_timeout = 10000');
      await backupSource.backup(backupPath);
    } finally {
      backupSource.close();
    }

    const backup = new Database(backupPath, { readonly: true, fileMustExist: true });
    let backupEvidence;
    try {
      const backupChecks = getDatabaseChecks(backup);
      assertDatabaseChecks(backupChecks, 'BACKUP');
      const backupState = assertTargetIdentityAndSafety(backup);
      const backupCounts = getTableCounts(backup);
      const backupInventory = getInventory(backup);
      assert(
        JSON.stringify(backupCounts) === JSON.stringify(preCounts),
        'BACKUP_TABLE_COUNTS_MISMATCH',
        { preCounts, backupCounts },
      );
      assert(
        JSON.stringify(backupInventory) === JSON.stringify(preInventory),
        'BACKUP_INVENTORY_MISMATCH',
        { preInventory, backupInventory },
      );
      assert(
        JSON.stringify(backupState.targets) === JSON.stringify(preState.targets),
        'BACKUP_TARGET_ROWS_MISMATCH',
      );
      backupEvidence = {
        path: backupPath,
        size: fs.statSync(backupPath).size,
        sha256: sha256File(backupPath),
        checks: backupChecks,
        tableCountsMatch: true,
        inventoryMatch: true,
        targetRowsMatch: true,
      };
    } finally {
      backup.close();
    }

    const deleted = {
      productImages: db
        .prepare(
          `DELETE FROM product_images
           WHERE product_id IN (${sqlList(TARGET_IDS)})`,
        )
        .run(...TARGET_IDS).changes,
      productSourceLogistics: db
        .prepare(
          `DELETE FROM product_source_logistics
           WHERE product_id IN (${sqlList(TARGET_IDS)})`,
        )
        .run(...TARGET_IDS).changes,
      shortNameBatchItems: db
        .prepare(
          `DELETE FROM short_name_batch_items
           WHERE product_id IN (${sqlList(TARGET_IDS)})`,
        )
        .run(...TARGET_IDS).changes,
      products: db
        .prepare(
          `DELETE FROM products
           WHERE id IN (${sqlList(TARGET_IDS)})
             AND order_id = ?
             AND document_id = ?
             AND source_type = 'import'
             AND created_at = '2026-08-03 12:14:22'`,
        )
        .run(...TARGET_IDS, TARGET_ORDER_ID, TARGET_DOCUMENT_ID).changes,
    };
    assert(
      deleted.productImages === 4 &&
        deleted.productSourceLogistics === 4 &&
        deleted.shortNameBatchItems === 4 &&
        deleted.products === 4,
      'DELETE_COUNT_MISMATCH',
      deleted,
    );

    assertRetainedState(db, preState);
    const postCounts = getTableCounts(db);
    assertTableCountDeltas(preCounts, postCounts);
    const postInventory = getInventory(db);
    assert(
      postInventory.globalCurrentQuantity === preInventory.globalCurrentQuantity - 60 &&
        postInventory.activeCurrentQuantity === preInventory.activeCurrentQuantity - 60 &&
        postInventory.targetOrderCurrentQuantity ===
          preInventory.targetOrderCurrentQuantity - 60 &&
        postInventory.targetCurrentQuantity === 0,
      'POST_DELETE_INVENTORY_MISMATCH',
      { preInventory, postInventory },
    );

    const postChecksInsideTransaction = getDatabaseChecks(db);
    assertDatabaseChecks(postChecksInsideTransaction, 'POST_DELETE_TRANSACTION');

    db.exec('COMMIT');
    transactionOpen = false;

    const finalChecks = getDatabaseChecks(db);
    assertDatabaseChecks(finalChecks, 'POST_DELETE_COMMIT');
    const finalCounts = getTableCounts(db);
    const finalInventory = getInventory(db);
    assert(
      JSON.stringify(finalCounts) === JSON.stringify(postCounts),
      'POST_COMMIT_TABLE_COUNTS_CHANGED',
      { postCounts, finalCounts },
    );
    assert(
      JSON.stringify(finalInventory) === JSON.stringify(postInventory),
      'POST_COMMIT_INVENTORY_CHANGED',
      { postInventory, finalInventory },
    );
    const finalState = assertRetainedState(db, preState);

    console.log(
      JSON.stringify(
        {
          status: 'AUTHORIZED_PRODUCTION_CLEANUP_COMPLETED',
          databasePath: DATABASE_PATH,
          backup: backupEvidence,
          pre: {
            checks: preChecks,
            counts: preCounts,
            inventory: preInventory,
            completion: preState.completion,
            targetIds: preState.targets.map((row) => row.id),
            originalIds: preState.originals.map((row) => row.id),
            bundleId: preState.bundle.id,
            references: preState.references,
            repairAttempt: preState.repairAttempt,
          },
          deleted,
          post: {
            checks: finalChecks,
            counts: finalCounts,
            inventory: finalInventory,
            completion: finalState.completion,
            targetIdsRemaining: [],
            originalIdsRetained: finalState.originals.map((row) => row.id),
            bundleIdRetained: finalState.bundle.id,
            imageFilesDeleted: 0,
          },
        },
        null,
        2,
      ),
    );
  } catch (error) {
    if (transactionOpen) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Preserve the original failure.
      }
    }
    throw error;
  } finally {
    db.close();
  }
}

await execute();
