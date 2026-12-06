import Database from 'better-sqlite3';
import type {
  CollectionQueueEntry,
  CollectionStatus,
  NormalizedStatus,
  OrderDetail,
  OrderManifest,
  OrderSummary
} from './types.js';

export interface StoredOrder {
  order_number: string;
  order_time: string;
  raw_status: string;
  normalized_status: NormalizedStatus;
  detail_url: string;
  fingerprint: string | null;
  revision: number;
  collection_status: CollectionStatus;
  product_line_count: number;
  image_complete_count: number;
  pdf_status: string;
  manifest_status: string;
  complete: number;
  possible_jc_import: number;
  manual_ignored: number;
  last_error: string | null;
  last_checked_at: string;
  system_order_number: number | null;
  system_order_folder: string | null;
  system_order_completion_status: string | null;
  handled_status: string | null;
  handled_source: string | null;
}

export interface SystemOrderAllocation {
  order_number: string;
  system_order_number: number;
  folder_name: string;
  allocated_at: string;
  completion_status: string;
  fingerprint: string;
}

export interface ProcessedOrderHistory {
  order_number: string;
  fingerprint: string;
  handled_status: 'LEGACY_IMPORTED';
  recorded_at: string;
  source: 'pre_numbered_folder_feature';
}

export interface StoredRun {
  run_id: string;
  mode: string;
  status: string;
  summary_json: string;
  started_at: string;
  finished_at: string | null;
  processing_order: string;
  queue_created_at: string | null;
  queue_candidate_count: number;
  oldest_candidate_time: string | null;
  newest_candidate_time: string | null;
}

export interface StoredRunQueueEntry {
  run_id: string;
  order_number: string;
  queue_position: number;
  source_page: number | null;
  source_card_index: number | null;
  order_time: string;
  raw_status: string;
  normalized_status: NormalizedStatus;
  detail_url: string;
  status: string;
  final_sequence: number | null;
}

export class CollectorDatabase {
  readonly db: Database.Database;

  constructor(filename: string) {
    this.db = new Database(filename);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS collector_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS orders (
        order_number TEXT PRIMARY KEY,
        order_time TEXT NOT NULL,
        raw_status TEXT NOT NULL,
        normalized_status TEXT NOT NULL,
        detail_url TEXT NOT NULL,
        fingerprint TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        collection_status TEXT NOT NULL DEFAULT 'DISCOVERED',
        product_line_count INTEGER NOT NULL DEFAULT 0,
        image_complete_count INTEGER NOT NULL DEFAULT 0,
        pdf_status TEXT NOT NULL DEFAULT 'PENDING',
        manifest_status TEXT NOT NULL DEFAULT 'PENDING',
        complete INTEGER NOT NULL DEFAULT 0,
        possible_jc_import INTEGER NOT NULL DEFAULT 0,
        manual_ignored INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        last_checked_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS order_revisions (
        order_number TEXT NOT NULL,
        revision INTEGER NOT NULL,
        fingerprint TEXT NOT NULL,
        manifest_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY(order_number, revision),
        FOREIGN KEY(order_number) REFERENCES orders(order_number)
      );
      CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        summary_json TEXT NOT NULL DEFAULT '{}',
        started_at TEXT NOT NULL,
        finished_at TEXT,
        processing_order TEXT NOT NULL DEFAULT 'OLDEST_FIRST',
        queue_created_at TEXT,
        queue_candidate_count INTEGER NOT NULL DEFAULT 0,
        oldest_candidate_time TEXT,
        newest_candidate_time TEXT
      );
      CREATE TABLE IF NOT EXISTS run_queue (
        run_id TEXT NOT NULL,
        order_number TEXT NOT NULL,
        queue_position INTEGER NOT NULL CHECK(queue_position > 0),
        source_page INTEGER,
        source_card_index INTEGER,
        order_time TEXT NOT NULL,
        raw_status TEXT NOT NULL,
        normalized_status TEXT NOT NULL,
        detail_url TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        final_sequence INTEGER,
        PRIMARY KEY(run_id, order_number),
        UNIQUE(run_id, queue_position),
        FOREIGN KEY(run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT,
        order_number TEXT,
        code TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS system_order_allocations (
        order_number TEXT PRIMARY KEY,
        system_order_number INTEGER NOT NULL UNIQUE CHECK(system_order_number > 0),
        folder_name TEXT NOT NULL,
        allocated_at TEXT NOT NULL,
        completion_status TEXT NOT NULL,
        fingerprint TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS processed_order_history (
        order_number TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL,
        handled_status TEXT NOT NULL CHECK(handled_status = 'LEGACY_IMPORTED'),
        recorded_at TEXT NOT NULL,
        source TEXT NOT NULL CHECK(source = 'pre_numbered_folder_feature')
      );
    `);
    const runColumns = new Set(
      (this.db.pragma('table_info(runs)') as Array<{ name: string }>).map((column) => column.name)
    );
    for (const [name, definition] of [
      ['processing_order', "TEXT NOT NULL DEFAULT 'OLDEST_FIRST'"],
      ['queue_created_at', 'TEXT'],
      ['queue_candidate_count', 'INTEGER NOT NULL DEFAULT 0'],
      ['oldest_candidate_time', 'TEXT'],
      ['newest_candidate_time', 'TEXT']
    ] as const) {
      if (!runColumns.has(name)) this.db.exec(`ALTER TABLE runs ADD COLUMN ${name} ${definition}`);
    }
  }

  close(): void {
    this.db.close();
  }

  getMeta(key: string): string | null {
    return (this.db.prepare('SELECT value FROM collector_meta WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare(`
      INSERT INTO collector_meta(key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, value);
  }

  bindOrVerifyAccount(visibleName: string, stableId: string): void {
    const boundId = this.getMeta('bound_account_id');
    const boundIsProvisional = boundId?.startsWith('profile:') ?? false;
    const incomingIsProvisional = stableId.startsWith('profile:');
    if (boundId && boundId !== stableId && !boundIsProvisional && !incomingIsProvisional) {
      throw new Error('ACCOUNT_SWITCH_BLOCKED');
    }
    if (!boundId) {
      this.setMeta('bound_account_id', stableId);
      this.setMeta('bound_account_name', visibleName);
      this.setMeta('bound_at', new Date().toISOString());
    } else if (boundIsProvisional && !incomingIsProvisional) {
      this.setMeta('bound_account_id', stableId);
      this.setMeta('bound_account_name', visibleName);
      this.setMeta('bound_identity_upgraded_at', new Date().toISOString());
    }
    this.setMeta('last_account_verified_at', new Date().toISOString());
  }

  upsertSummary(order: OrderSummary): void {
    this.db.prepare(`
      INSERT INTO orders(order_number, order_time, raw_status, normalized_status, detail_url, last_checked_at)
      VALUES (@orderNumber, @orderTime, @rawStatus, @normalizedStatus, @detailUrl, @now)
      ON CONFLICT(order_number) DO UPDATE SET
        order_time=excluded.order_time,
        raw_status=excluded.raw_status,
        normalized_status=excluded.normalized_status,
        detail_url=excluded.detail_url,
        last_checked_at=excluded.last_checked_at
    `).run({ ...order, now: new Date().toISOString() });
  }

  getOrder(orderNumber: string): StoredOrder | null {
    return (this.db.prepare(`
      SELECT o.*, a.system_order_number, a.folder_name AS system_order_folder,
        a.completion_status AS system_order_completion_status,
        h.handled_status, h.source AS handled_source
      FROM orders o
      LEFT JOIN system_order_allocations a ON a.order_number = o.order_number
      LEFT JOIN processed_order_history h ON h.order_number = o.order_number
      WHERE o.order_number = ?
    `).get(orderNumber) as StoredOrder | undefined) ?? null;
  }

  listOrders(): StoredOrder[] {
    return this.db.prepare(`
      SELECT o.*, a.system_order_number, a.folder_name AS system_order_folder,
        a.completion_status AS system_order_completion_status,
        h.handled_status, h.source AS handled_source
      FROM orders o
      LEFT JOIN system_order_allocations a ON a.order_number = o.order_number
      LEFT JOIN processed_order_history h ON h.order_number = o.order_number
      ORDER BY o.order_time DESC, o.order_number DESC
    `).all() as StoredOrder[];
  }

  historicalTracked(): StoredOrder[] {
    return this.db.prepare(`
      SELECT * FROM orders
      WHERE manual_ignored = 0
        AND normalized_status IN ('WAITING_PAYMENT','WAITING_SHIPMENT','PARTIALLY_SHIPPED','REFUND_REVIEW','UNKNOWN')
      ORDER BY order_time
    `).all() as StoredOrder[];
  }

  failedOrReview(): StoredOrder[] {
    return this.db.prepare(`
      SELECT * FROM orders
      WHERE manual_ignored = 0
        AND collection_status = 'FAILED'
        AND COALESCE(last_error, '') NOT LIKE '%STRUCTURE_UNKNOWN%'
        AND COALESCE(last_error, '') NOT LIKE '%SNAPSHOT_PAGE_NOT_CONFIRMED%'
        AND COALESCE(last_error, '') NOT LIKE '%ORDER_CHANGED%'
        AND COALESCE(last_error, '') NOT LIKE '%PRODUCT_ORDER_MISMATCH%'
        AND COALESCE(last_error, '') NOT LIKE '%SYSTEM_ORDER_%'
        AND COALESCE(last_error, '') NOT IN ('CAPTCHA_REQUIRED', 'ACCOUNT_SWITCH_BLOCKED')
      ORDER BY order_time
    `).all() as StoredOrder[];
  }

  applyDetail(order: OrderDetail, fingerprint: string): { revision: number; changed: boolean; alreadyComplete: boolean } {
    const existing = this.getOrder(order.orderNumber);
    const changed = Boolean(existing?.fingerprint && existing.fingerprint !== fingerprint);
    const revision = changed ? Number(existing?.revision ?? 1) + 1 : Number(existing?.revision ?? 1);
    this.db.prepare(`
      UPDATE orders SET fingerprint=?, revision=?, product_line_count=?, raw_status=?, normalized_status=?,
        last_checked_at=?, collection_status=CASE WHEN ? THEN 'REVIEW_REQUIRED' ELSE collection_status END,
        last_error=CASE WHEN ? THEN 'ORDER_CHANGED' ELSE last_error END
      WHERE order_number=?
    `).run(
      fingerprint,
      revision,
      order.productLines.length,
      order.rawStatus,
      order.normalizedStatus,
      new Date().toISOString(),
      changed ? 1 : 0,
      changed ? 1 : 0,
      order.orderNumber
    );
    return { revision, changed, alreadyComplete: Boolean(existing?.complete && !changed) };
  }

  saveManifestRevision(manifest: OrderManifest): void {
    this.db.prepare(`
      INSERT OR REPLACE INTO order_revisions(order_number, revision, fingerprint, manifest_json, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      manifest.orderNumber,
      manifest.collectionRevision,
      manifest.orderFingerprint,
      JSON.stringify(manifest),
      new Date().toISOString()
    );
  }

  hasSuccessfulManifest(orderNumber: string): boolean {
    const rows = this.db.prepare(`
      SELECT manifest_json FROM order_revisions
      WHERE order_number = ?
      ORDER BY revision DESC
    `).all(orderNumber) as Array<{ manifest_json: string }>;
    return rows.some(({ manifest_json }) => {
      try {
        return (JSON.parse(manifest_json) as { collectionStatus?: string }).collectionStatus === 'COLLECTED_COMPLETE';
      } catch {
        return false;
      }
    });
  }

  updateCollection(orderNumber: string, input: {
    status: CollectionStatus;
    imageCompleteCount?: number;
    pdfStatus?: string;
    manifestStatus?: string;
    complete?: boolean;
    error?: string | null;
  }): void {
    const existing = this.getOrder(orderNumber);
    if (!existing) throw new Error('ORDER_NOT_FOUND');
    this.db.prepare(`
      UPDATE orders SET collection_status=?, image_complete_count=?, pdf_status=?, manifest_status=?,
        complete=?, last_error=?, last_checked_at=? WHERE order_number=?
    `).run(
      input.status,
      input.imageCompleteCount ?? existing.image_complete_count,
      input.pdfStatus ?? existing.pdf_status,
      input.manifestStatus ?? existing.manifest_status,
      input.complete == null ? existing.complete : input.complete ? 1 : 0,
      input.error === undefined ? existing.last_error : input.error,
      new Date().toISOString(),
      orderNumber
    );
  }

  setManualIgnored(orderNumber: string, ignored: boolean): void {
    this.db.prepare(`
      UPDATE orders SET manual_ignored=?, collection_status=? WHERE order_number=?
    `).run(ignored ? 1 : 0, ignored ? 'MANUALLY_IGNORED' : 'SCANNED', orderNumber);
  }

  startRun(runId: string, mode: string): void {
    this.db.prepare(`
      INSERT INTO runs(run_id, mode, status, started_at, processing_order)
      VALUES (?, ?, ?, ?, 'OLDEST_FIRST')
    `).run(runId, mode, 'RUNNING', new Date().toISOString());
  }

  saveRunQueue(runId: string, queue: CollectionQueueEntry[]): void {
    const createdAt = new Date().toISOString();
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM run_queue WHERE run_id=?').run(runId);
      const insert = this.db.prepare(`
        INSERT INTO run_queue(
          run_id, order_number, queue_position, source_page, source_card_index,
          order_time, raw_status, normalized_status, detail_url, status
        ) VALUES (
          @runId, @orderNumber, @queuePosition, @sourcePage, @sourceCardIndex,
          @orderTime, @rawStatus, @normalizedStatus, @detailUrl, 'PENDING'
        )
      `);
      for (const entry of queue) {
        insert.run({
          ...entry,
          runId,
          sourcePage: entry.sourcePage ?? null,
          sourceCardIndex: entry.sourceCardIndex ?? null
        });
      }
      this.db.prepare(`
        UPDATE runs SET
          processing_order='OLDEST_FIRST',
          queue_created_at=?,
          queue_candidate_count=?,
          oldest_candidate_time=?,
          newest_candidate_time=?
        WHERE run_id=?
      `).run(
        createdAt,
        queue.length,
        queue[0]?.orderTime ?? null,
        queue.at(-1)?.orderTime ?? null,
        runId
      );
    })();
  }

  recordRunQueuePreview(runId: string, queue: CollectionQueueEntry[]): void {
    this.db.prepare(`
      UPDATE runs SET
        processing_order='OLDEST_FIRST',
        queue_created_at=?,
        queue_candidate_count=?,
        oldest_candidate_time=?,
        newest_candidate_time=?
      WHERE run_id=?
    `).run(
      new Date().toISOString(),
      queue.length,
      queue[0]?.orderTime ?? null,
      queue.at(-1)?.orderTime ?? null,
      runId
    );
  }

  listRunQueue(runId: string): StoredRunQueueEntry[] {
    return this.db.prepare(`
      SELECT * FROM run_queue
      WHERE run_id=?
      ORDER BY queue_position
    `).all(runId) as StoredRunQueueEntry[];
  }

  markRunQueueEntry(
    runId: string,
    orderNumber: string,
    status: string,
    finalSequence: number | null = null
  ): void {
    this.db.prepare(`
      UPDATE run_queue SET status=?, final_sequence=COALESCE(?, final_sequence)
      WHERE run_id=? AND order_number=?
    `).run(status, finalSequence, runId, orderNumber);
  }

  latestResumableRun(): StoredRun | null {
    return (this.db.prepare(`
      SELECT r.*
      FROM runs r
      WHERE r.status='INTERRUPTED_BY_SHUTDOWN'
        AND r.finished_at IS NULL
        AND EXISTS (
          SELECT 1 FROM run_queue q
          WHERE q.run_id=r.run_id AND q.status IN ('PENDING','PROCESSING')
        )
      ORDER BY r.started_at DESC
      LIMIT 1
    `).get() as StoredRun | undefined) ?? null;
  }

  resumeRun(runId: string): void {
    this.db.prepare(`
      UPDATE runs SET status='RUNNING', finished_at=NULL
      WHERE run_id=? AND processing_order='OLDEST_FIRST'
    `).run(runId);
  }

  finishRun(runId: string, status: string, summary: unknown): void {
    this.db.prepare('UPDATE runs SET status=?, summary_json=?, finished_at=? WHERE run_id=?')
      .run(status, JSON.stringify(summary), new Date().toISOString(), runId);
  }

  updateRunProgress(runId: string, status: string, summary: unknown): void {
    this.db.prepare('UPDATE runs SET status=?, summary_json=? WHERE run_id=?')
      .run(status, JSON.stringify(summary), runId);
  }

  latestFinishedRun(): StoredRun | null {
    return (this.db.prepare(`
      SELECT *
      FROM runs
      WHERE finished_at IS NOT NULL
      ORDER BY finished_at DESC, started_at DESC
      LIMIT 1
    `).get() as StoredRun | undefined) ?? null;
  }

  interruptUnfinishedRuns(): string[] {
    const unfinished = this.db.prepare(`
      SELECT run_id,
        EXISTS (
          SELECT 1 FROM run_queue q
          WHERE q.run_id=runs.run_id AND q.status IN ('PENDING','PROCESSING')
        ) AS has_queue
      FROM runs
      WHERE finished_at IS NULL OR status IN ('RUNNING','STARTING','SCANNING','COLLECTING')
      ORDER BY started_at
    `).all() as Array<{ run_id: string; has_queue: number }>;
    if (unfinished.length === 0) return [];
    const finishedAt = new Date().toISOString();
    this.db.transaction(() => {
      for (const { run_id, has_queue } of unfinished) {
        if (has_queue) {
          this.db.prepare(`
            UPDATE runs
            SET status='INTERRUPTED_BY_SHUTDOWN', finished_at=NULL
            WHERE run_id=?
          `).run(run_id);
          this.db.prepare(`
            UPDATE run_queue SET status='PENDING'
            WHERE run_id=? AND status='PROCESSING'
          `).run(run_id);
        } else {
          this.db.prepare(`
            UPDATE runs
            SET status='INTERRUPTED_BY_SHUTDOWN', finished_at=?
            WHERE run_id=?
          `).run(finishedAt, run_id);
        }
        this.event(run_id, null, 'INTERRUPTED_BY_SHUTDOWN', 'Collector restarted after an unfinished run');
      }
      this.db.prepare(`
        UPDATE orders
        SET collection_status='FAILED',
            last_error='INTERRUPTED_BY_SHUTDOWN',
            last_checked_at=?
        WHERE collection_status='COLLECTING'
      `).run(finishedAt);
    })();
    return unfinished.map(({ run_id }) => run_id);
  }

  event(runId: string | null, orderNumber: string | null, code: string, message: string): void {
    this.db.prepare('INSERT INTO events(run_id, order_number, code, message, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(runId, orderNumber, code, message, new Date().toISOString());
  }

  getSystemOrderAllocation(orderNumber: string): SystemOrderAllocation | null {
    return (this.db.prepare(
      'SELECT * FROM system_order_allocations WHERE order_number = ?'
    ).get(orderNumber) as SystemOrderAllocation | undefined) ?? null;
  }

  getSystemOrderAllocationByNumber(systemOrderNumber: number): SystemOrderAllocation | null {
    return (this.db.prepare(
      'SELECT * FROM system_order_allocations WHERE system_order_number = ?'
    ).get(systemOrderNumber) as SystemOrderAllocation | undefined) ?? null;
  }

  listSystemOrderAllocations(): SystemOrderAllocation[] {
    return this.db.prepare(
      'SELECT * FROM system_order_allocations ORDER BY system_order_number'
    ).all() as SystemOrderAllocation[];
  }

  maxSystemOrderNumber(): number {
    return Number((this.db.prepare(
      'SELECT COALESCE(MAX(system_order_number), 0) AS value FROM system_order_allocations'
    ).get() as { value: number }).value);
  }

  saveSystemOrderAllocation(allocation: SystemOrderAllocation): void {
    this.db.transaction(() => {
      const byOrder = this.getSystemOrderAllocation(allocation.order_number);
      const byNumber = this.getSystemOrderAllocationByNumber(allocation.system_order_number);
      if (byOrder && byOrder.system_order_number !== allocation.system_order_number) {
        throw new Error('SYSTEM_ORDER_ALLOCATION_CONFLICT');
      }
      if (byNumber && byNumber.order_number !== allocation.order_number) {
        throw new Error('SYSTEM_ORDER_ALLOCATION_CONFLICT');
      }
      this.db.prepare(`
        INSERT INTO system_order_allocations(
          order_number, system_order_number, folder_name, allocated_at, completion_status, fingerprint
        ) VALUES (
          @order_number, @system_order_number, @folder_name, @allocated_at, @completion_status, @fingerprint
        )
        ON CONFLICT(order_number) DO UPDATE SET
          system_order_number=excluded.system_order_number,
          folder_name=excluded.folder_name,
          completion_status=excluded.completion_status,
          fingerprint=excluded.fingerprint
      `).run(allocation);
    })();
  }

  getProcessedOrder(orderNumber: string): ProcessedOrderHistory | null {
    return (this.db.prepare(
      'SELECT * FROM processed_order_history WHERE order_number = ?'
    ).get(orderNumber) as ProcessedOrderHistory | undefined) ?? null;
  }

  listProcessedOrders(): ProcessedOrderHistory[] {
    return this.db.prepare(
      'SELECT * FROM processed_order_history ORDER BY recorded_at, order_number'
    ).all() as ProcessedOrderHistory[];
  }

  saveProcessedOrder(record: ProcessedOrderHistory): void {
    const existing = this.getProcessedOrder(record.order_number);
    if (existing && existing.fingerprint !== record.fingerprint) {
      throw new Error('PROCESSED_ORDER_FINGERPRINT_CONFLICT');
    }
    this.db.prepare(`
      INSERT INTO processed_order_history(
        order_number, fingerprint, handled_status, recorded_at, source
      ) VALUES (
        @order_number, @fingerprint, @handled_status, @recorded_at, @source
      )
      ON CONFLICT(order_number) DO NOTHING
    `).run(record);
  }

  migrateLegacyProcessedHistory(): {
    alreadyApplied: boolean;
    migrated: number;
    total: number;
  } {
    const migrationKey = 'processed_history_migration_v1';
    if (this.getMeta(migrationKey)) {
      return { alreadyApplied: true, migrated: 0, total: this.listProcessedOrders().length };
    }
    let migrated = 0;
    this.db.transaction(() => {
      const candidates = this.db.prepare(`
        SELECT o.order_number, o.fingerprint
        FROM orders o
        LEFT JOIN system_order_allocations a ON a.order_number = o.order_number
        WHERE o.complete = 1
          AND o.collection_status = 'COLLECTED_COMPLETE'
          AND o.fingerprint IS NOT NULL
          AND o.fingerprint <> ''
          AND o.pdf_status = 'COMPLETE'
          AND o.manifest_status = 'COMPLETE'
          AND o.product_line_count > 0
          AND o.image_complete_count = o.product_line_count
          AND a.order_number IS NULL
      `).all() as Array<{ order_number: string; fingerprint: string }>;
      for (const candidate of candidates) {
        if (!this.hasSuccessfulManifest(candidate.order_number)) continue;
        this.saveProcessedOrder({
          order_number: candidate.order_number,
          fingerprint: candidate.fingerprint,
          handled_status: 'LEGACY_IMPORTED',
          recorded_at: new Date().toISOString(),
          source: 'pre_numbered_folder_feature'
        });
        migrated += 1;
      }
      this.setMeta(migrationKey, new Date().toISOString());
    })();
    return { alreadyApplied: false, migrated, total: this.listProcessedOrders().length };
  }

  resetOperationalData(): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM events').run();
      this.db.prepare('DELETE FROM order_revisions').run();
      this.db.prepare('DELETE FROM orders').run();
      this.db.prepare('DELETE FROM run_queue').run();
      this.db.prepare('DELETE FROM runs').run();
      this.db.prepare(`
        DELETE FROM collector_meta
        WHERE key NOT IN (
          'bound_account_id',
          'bound_account_name',
          'bound_at',
          'bound_identity_upgraded_at',
          'last_account_verified_at',
          'processed_history_migration_v1'
        )
      `).run();
      this.db.prepare("DELETE FROM sqlite_sequence WHERE name = 'events'").run();
    })();
  }

  resetToZero(): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM events').run();
      this.db.prepare('DELETE FROM order_revisions').run();
      this.db.prepare('DELETE FROM orders').run();
      this.db.prepare('DELETE FROM run_queue').run();
      this.db.prepare('DELETE FROM runs').run();
      this.db.prepare('DELETE FROM system_order_allocations').run();
      this.db.prepare('DELETE FROM processed_order_history').run();
      this.db.prepare(`
        DELETE FROM collector_meta
        WHERE key NOT IN (
          'bound_account_id',
          'bound_account_name',
          'bound_at',
          'bound_identity_upgraded_at',
          'last_account_verified_at'
        )
      `).run();
      this.db.prepare("DELETE FROM sqlite_sequence WHERE name = 'events'").run();
    })();
    this.db.pragma('wal_checkpoint(TRUNCATE)');
  }
}
