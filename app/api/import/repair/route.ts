import { ensureAppReady } from '@/lib/startup';
import { jsonError, jsonOk } from '@/lib/api-utils';
import { getDb } from '@/lib/db';
import {
  createRepairBatch,
  isExecutableRepairStatus,
  repairDocumentWithRetry,
  recheckSourceDocument,
  type RepairAttemptStatus,
} from '@/lib/import-repair';

export const runtime = 'nodejs';

/**
 * Repair writes are blocked unless confirmWrite=true.
 * Formal production repair still requires an explicit operator approval flag.
 */
export async function POST(request: Request) {
  ensureAppReady();
  const body = (await request.json().catch(() => null)) as
    | {
        documentIds?: number[];
        folderNames?: string[];
        importRunId?: number | null;
        confirmWrite?: boolean;
        allowFormalWrite?: boolean;
      }
    | null;

  if (!body?.confirmWrite) {
    return jsonError('请先确认开始重新读取并修复');
  }

  const db = getDb();
  const documentIds = new Set<number>(body.documentIds ?? []);
  if (body.folderNames?.length) {
    for (const folder of body.folderNames) {
      const doc = db
        .prepare(`SELECT id FROM source_documents WHERE source_subfolder = ? ORDER BY id DESC LIMIT 1`)
        .get(folder) as { id: number } | undefined;
      if (doc) documentIds.add(doc.id);
    }
  }

  if (documentIds.size === 0) return jsonError('没有可修复的 PDF');

  const allowFormalWrite = body.allowFormalWrite === true;
  const batchId = createRepairBatch(body.importRunId ?? null, documentIds.size, db);
  const results: Array<{
    sourceDocumentId: number;
    documentId: number;
    folderName: string;
    previousStatus: string;
    finalStatus: string;
    status: RepairAttemptStatus;
    attemptNumber: number;
    productsAdded: number;
    imagesAdded: number;
    skippedReason?: string;
    error?: string;
  }> = [];

  for (const documentId of documentIds) {
    const before = await recheckSourceDocument(documentId, db);
    if (
      !isExecutableRepairStatus(before.repairability) ||
      before.plan.blockedReasons.length > 0 ||
      before.plan.conflicts.length > 0
    ) {
      const skippedReason = before.plan.blockedReasons.join('；') || before.plan.conflicts.join('；') || before.repairability;
      results.push({
        sourceDocumentId: documentId,
        documentId,
        folderName: before.folderName,
        previousStatus: before.repairability,
        finalStatus: before.repairability,
        status: before.repairability === 'parser_fix_required' ? 'parser_fix_required' : 'conflict',
        attemptNumber: 0,
        productsAdded: 0,
        imagesAdded: 0,
        skippedReason,
      });
      continue;
    }

    const repaired = await repairDocumentWithRetry(documentId, {
      allowFormalWrite,
      repairBatchId: batchId,
      maxTransientRetries: 3,
      db,
    });
    const after = await recheckSourceDocument(documentId, db);
    const verified = repaired.status === 'repaired_verified' && after.repairability === 'not_needed';
    const error = verified
      ? undefined
      : repaired.errorMessage ?? `Repair 后仍未完成：${after.repairability}`;
    results.push({
      sourceDocumentId: documentId,
      documentId,
      folderName: repaired.plan.folderName,
      previousStatus: before.repairability,
      finalStatus: after.repairability,
      status: verified ? repaired.status : repaired.status === 'formal_write_blocked' ? repaired.status : 'failed',
      attemptNumber: repaired.attemptNumber,
      productsAdded: repaired.addedProductCount ?? 0,
      imagesAdded: repaired.addedImageCount ?? 0,
      error,
    });
  }

  const summary = {
    totalDocuments: results.length,
    processed: results.length,
    repairedVerified: results.filter((r) => r.status === 'repaired_verified').length,
    repairedDocuments: results.filter((r) => r.status === 'repaired_verified').length,
    skippedDocuments: results.filter((r) => r.skippedReason).length,
    failedDocuments: results.filter((r) => r.status === 'failed').length,
    parserFixRequired: results.filter((r) => r.status === 'parser_fix_required').length,
    conflict: results.filter((r) => r.status === 'conflict').length,
    formalWriteBlocked: results.filter((r) => r.status === 'formal_write_blocked').length,
    failed: results.filter((r) => r.status === 'failed').length,
    addedProducts: results.reduce((sum, result) => sum + result.productsAdded, 0),
    addedImages: results.reduce((sum, result) => sum + result.imagesAdded, 0),
  };

  db.prepare(
    `UPDATE import_repair_batches
     SET finished_at = datetime('now'), status = ?, repaired_count = ?, parser_fix_required_count = ?,
         conflict_count = ?, failed_count = ?, summary_json = ?
     WHERE id = ?`,
  ).run(
    summary.failed > 0 || summary.formalWriteBlocked > 0 ? 'completed_with_warnings' : 'completed',
    summary.repairedVerified,
    summary.parserFixRequired,
    summary.conflict,
    summary.failed + summary.formalWriteBlocked,
    JSON.stringify(summary),
    batchId,
  );

  return jsonOk({
    repairBatchId: batchId,
    allowFormalWrite,
    summary,
    results,
  });
}
