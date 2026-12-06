import { ensureAppReady } from '@/lib/startup';
import { jsonError, jsonOk } from '@/lib/api-utils';
import { createImportRun, listImportRunItems, listImportRuns, refreshImportRunSummary } from '@/lib/import-audit';

export const runtime = 'nodejs';

export async function GET() {
  ensureAppReady();
  const runs = listImportRuns(20) as Array<{
    id: number;
    started_at: string;
    finished_at: string | null;
    status: string;
    selected_folder_count: number;
    selected_file_count: number;
    new_import_count: number;
    duplicate_verified_count: number;
    warning_count: number;
    partial_count: number;
    failed_count: number;
    product_count: number;
    image_count: number;
    summary_json: string | null;
  }>;

  return jsonOk({
    runs: runs.map((run) => ({
      ...run,
      items: listImportRunItems(run.id),
    })),
  });
}

export async function POST(request: Request) {
  ensureAppReady();
  const body = (await request.json().catch(() => null)) as
    | { selectedFolderCount?: number; selectedFileCount?: number }
    | null;
  const selectedFolderCount = Number(body?.selectedFolderCount ?? 0);
  const selectedFileCount = Number(body?.selectedFileCount ?? 0);
  if (!Number.isFinite(selectedFolderCount) || selectedFolderCount < 0) return jsonError('选择文件夹数量无效');
  if (!Number.isFinite(selectedFileCount) || selectedFileCount < 0) return jsonError('选择文件数量无效');
  const id = createImportRun(selectedFolderCount, selectedFileCount);
  return jsonOk({ id });
}

export async function PATCH(request: Request) {
  ensureAppReady();
  const body = (await request.json().catch(() => null)) as { runId?: number } | null;
  const runId = Number(body?.runId ?? 0);
  if (!Number.isFinite(runId) || runId <= 0) return jsonError('导入运行记录无效');
  refreshImportRunSummary(runId);
  return jsonOk({ id: runId });
}
