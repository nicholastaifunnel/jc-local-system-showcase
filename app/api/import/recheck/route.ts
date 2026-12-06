import { ensureAppReady } from '@/lib/startup';
import { jsonError, jsonOk } from '@/lib/api-utils';
import { classifyImportDiagnostic, explainImportWarning, explainTechnicalImportDiagnostic } from '@/lib/import-audit';
import {
  isExecutableRepairStatus,
  recheckFolders,
  recheckSourceDocument,
  type RecheckItemResult,
} from '@/lib/import-repair';
import { getDb } from '@/lib/db';

export const runtime = 'nodejs';

function summarize(results: RecheckItemResult[]) {
  return {
    total: results.length,
    complete: results.filter((r) => r.repairability === 'not_needed').length,
    repairable: results.filter((r) => isExecutableRepairStatus(r.repairability)).length,
    imageRepairable: results.filter((r) => r.repairability === 'image_repairable').length,
    pdfAndImageRepairable: results.filter((r) => r.repairability === 'pdf_and_image_repairable').length,
    parserFixRequired: results.filter((r) => r.repairability === 'parser_fix_required').length,
    manualReview: results.filter((r) => r.repairability === 'manual_review').length,
    transient: results.filter((r) => r.repairability === 'transient_repairable').length,
  };
}

function decorate(result: RecheckItemResult) {
  return {
    ...result,
    warningMessages: result.plan.warnings.filter((code) => classifyImportDiagnostic(code).userActionRequired).map(explainImportWarning).filter(Boolean),
    technicalMessages: result.plan.warnings.filter((code) => !classifyImportDiagnostic(code).userActionRequired).map(explainTechnicalImportDiagnostic),
    canRepair:
      isExecutableRepairStatus(result.repairability) &&
      result.plan.blockedReasons.length === 0 &&
      result.plan.conflicts.length === 0,
  };
}

export async function POST(request: Request) {
  ensureAppReady();
  const body = (await request.json().catch(() => null)) as
    | { folderNames?: string[]; documentIds?: number[]; importRunId?: number }
    | null;

  const db = getDb();
  let results: RecheckItemResult[] = [];

  if (body?.documentIds?.length) {
    for (const id of body.documentIds) {
      results.push(await recheckSourceDocument(id, db));
    }
  } else if (body?.folderNames?.length) {
    results = await recheckFolders(body.folderNames, db);
  } else if (body?.importRunId) {
    const items = db
      .prepare(`SELECT folder_name FROM import_run_items WHERE run_id = ? ORDER BY id`)
      .all(body.importRunId) as Array<{ folder_name: string }>;
    results = await recheckFolders(
      items.map((item) => item.folder_name),
      db,
    );
  } else {
    return jsonError('请提供 folderNames、documentIds 或 importRunId');
  }

  const decorated = results.map(decorate);
  return jsonOk({
    readonly: true,
    summary: summarize(results),
    items: decorated,
  });
}
