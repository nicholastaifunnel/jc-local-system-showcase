'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PageHeader, Card, Btn, Badge } from '@/components/ui';
import { parseJsonResponse } from '@/lib/fetch-json-client';

interface ManualSourceGroup {
  source: 'manual';
  name: string;
  pdf: File | null;
  images: File[];
}

interface BoundSourceGroup {
  source: 'bound';
  name: string;
  pdfFilename: string;
  imageFilenames: string[];
  fileCount: number;
  sourceRevision: string;
}

type ImportSourceGroup = ManualSourceGroup | BoundSourceGroup;

interface SystemOrderSourceScan {
  rootPath: string;
  exists: boolean;
  readable: boolean;
  systemOrderFolderCount: number;
  groups: Array<Omit<BoundSourceGroup, 'source'>>;
  invalidGroups: Array<{ name: string; reasonCode: string; message: string }>;
  ignoredEntries: Array<{ name: string; reasonCode: string; message: string }>;
}

interface ImportResult {
  subfolderName: string;
  success: boolean;
  error?: string;
  duplicatePdf?: boolean;
  outcomeStatus?: ImportOutcomeStatus;
  reasonCode?: string;
  orderCount?: number;
  productCount?: number;
  imageMapped?: number;
  imageMissing?: number;
  imageNumericMapped?: number;
  imageSingleNonNumericMapped?: number;
  imageUnmappedNonNumeric?: number;
  imageMultiCandidate?: number;
  warnings?: string[];
  warningMessages?: string[];
  skippedCompletedOrders?: string[];
  skippedOrderMessages?: string[];
}

type ImportOutcomeStatus =
  | 'imported_new'
  | 'duplicate_verified'
  | 'already_imported_skip'
  | 'imported_with_warnings'
  | 'duplicate_partial'
  | 'duplicate_conflict'
  | 'failed'
  | 'skipped_invalid';

type ProgressStatus = 'pending' | 'uploading' | 'verifying' | 'done' | 'error';
type ImportTab = 'current' | 'review' | 'history';

interface ProgressItem {
  name: string;
  status: ProgressStatus;
  result?: ImportResult;
}

interface ImportRunItem {
  id: number;
  folder_name: string;
  pdf_name: string | null;
  outcome_status: ImportOutcomeStatus;
  reason_code: string | null;
  source_pdf_count: number;
  source_image_count: number;
  parsed_order_count: number;
  parsed_product_count: number;
  imported_product_count: number;
  assigned_image_count: number;
  unassigned_image_count: number;
  warning_json: string | null;
  error_message: string | null;
  existing_pdf_id: number | null;
  parser_version: string | null;
  created_at: string;
}

interface ImportRun {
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
  items: ImportRunItem[];
}

function groupFiles(fileList: FileList): ManualSourceGroup[] {
  const map = new Map<string, ManualSourceGroup>();

  for (const file of Array.from(fileList)) {
    const parts = file.webkitRelativePath.split('/');
    if (parts.length < 2) continue;
    const subfolder = parts[parts.length - 2];
    if (!map.has(subfolder)) map.set(subfolder, { source: 'manual', name: subfolder, pdf: null, images: [] });
    const group = map.get(subfolder)!;
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (ext === 'pdf') {
      if (!group.pdf) group.pdf = file;
    } else if (['jpg', 'jpeg', 'png', 'webp'].includes(ext)) {
      group.images.push(file);
    }
  }

  return Array.from(map.values()).filter((g) => g.pdf);
}

function outcomeLabel(status?: ImportOutcomeStatus) {
  switch (status) {
    case 'imported_new':
      return '完整导入';
    case 'duplicate_verified':
      return '已验证重复';
    case 'already_imported_skip':
      return '已导入跳过';
    case 'imported_with_warnings':
      return '完成但需检查';
    case 'duplicate_partial':
      return '重复资料不完整';
    case 'duplicate_conflict':
      return '资料冲突';
    case 'failed':
      return '失败';
    case 'skipped_invalid':
      return '无效跳过';
    default:
      return '处理完成';
  }
}

function outcomeTone(status?: ImportOutcomeStatus): 'default' | 'warn' | 'ok' | 'error' {
  if (status === 'imported_new') return 'ok';
  if (status === 'duplicate_verified' || status === 'already_imported_skip') return 'default';
  if (status === 'failed' || status === 'duplicate_conflict') return 'error';
  return 'warn';
}

function needsReview(status?: ImportOutcomeStatus) {
  return (
    status === 'imported_with_warnings' ||
    status === 'duplicate_partial' ||
    status === 'duplicate_conflict' ||
    status === 'failed' ||
    status === 'skipped_invalid'
  );
}

function parseWarningMessages(item: ImportRunItem): string[] {
  if (!item.warning_json) return [];
  try {
    const parsed = JSON.parse(item.warning_json) as { messages?: string[]; codes?: string[] };
    return parsed.messages?.length ? parsed.messages : parsed.codes ?? [];
  } catch {
    return [];
  }
}

export default function ImportPage() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [groups, setGroups] = useState<ImportSourceGroup[]>([]);
  const [progress, setProgress] = useState<ProgressItem[]>([]);
  const [importing, setImporting] = useState(false);
  const [sourceScan, setSourceScan] = useState<SystemOrderSourceScan | null>(null);
  const [sourceScanning, setSourceScanning] = useState(true);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ImportTab>('current');
  const [history, setHistory] = useState<ImportRun[]>([]);
  const [rechecking, setRechecking] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [showRepairConfirm, setShowRepairConfirm] = useState(false);
  const [recheckItems, setRecheckItems] = useState<
    Array<{
      documentId: number;
      folderName: string;
      repairability: string;
      canRepair: boolean;
      parsedOrderCount: number;
      parsedProductCount: number;
      parserVersion: string;
      dbProductCount: number;
      existingProductImageCount: number;
      sourceImageCount: number;
      safeMissingImageCount: number;
      ambiguousImageCount: number;
      warningMessages: string[];
      technicalMessages?: string[];
      plan: {
        missingProducts: unknown[];
        missingOrders: unknown[];
        missingIdentifiers: unknown[];
        blockedReasons: string[];
        conflicts: string[];
      };
    }>
  >([]);
  const [repairSummary, setRepairSummary] = useState<string | null>(null);

  const handleFolderSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;
    const grouped = groupFiles(files);
    setGroups(grouped);
    setProgress(grouped.map((g) => ({ name: g.name, status: 'pending' })));
    setActiveTab('current');
  };

  const loadHistory = useCallback(async () => {
    const res = await fetch('/api/import/runs');
    const parsed = await parseJsonResponse<{ runs: ImportRun[] }>(res);
    if (parsed.ok && parsed.data) setHistory(parsed.data.runs);
  }, []);

  const loadBoundSource = useCallback(async () => {
    setSourceScanning(true);
    setSourceError(null);
    try {
      const res = await fetch('/api/import/system-orders/source', { cache: 'no-store' });
      const parsed = await parseJsonResponse<SystemOrderSourceScan & { error?: string; details?: string }>(res);
      if (!res.ok || !parsed.ok || !parsed.data) {
        setSourceError(parsed.data?.details ?? parsed.data?.error ?? parsed.error ?? '系统订单来源扫描失败');
        return;
      }
      const scan = parsed.data;
      setSourceScan(scan);
      const boundGroups: BoundSourceGroup[] = scan.groups.map((group) => ({ source: 'bound', ...group }));
      setGroups(boundGroups);
      setProgress(boundGroups.map((group) => ({ name: group.name, status: 'pending' })));
      setActiveTab('current');
      if (!scan.exists) setSourceError('绑定的系统订单目录不存在。');
      else if (!scan.readable) setSourceError('绑定的系统订单目录无法读取。');
    } catch (error) {
      setSourceError(error instanceof Error ? error.message : String(error));
    } finally {
      setSourceScanning(false);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
    void loadBoundSource();
  }, [loadBoundSource, loadHistory]);

  const selectedFileCount = groups.reduce(
    (sum, group) => sum + (group.source === 'bound' ? group.fileCount : (group.pdf ? 1 : 0) + group.images.length),
    0,
  );

  const startImport = useCallback(async () => {
    if (groups.length === 0) return;
    setImporting(true);
    const runResponse = await fetch('/api/import/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ selectedFolderCount: groups.length, selectedFileCount }),
    });
    const runParsed = await parseJsonResponse<{ id: number }>(runResponse);
    const importRunId = runParsed.data?.id;
    if (!runResponse.ok || !runParsed.ok || !importRunId) {
      setSourceError(runParsed.error ?? '无法建立导入运行记录。');
      setImporting(false);
      return;
    }

    for (let i = 0; i < groups.length; i++) {
      const group = groups[i];
      setProgress((prev) => prev.map((p, idx) => (idx === i ? { ...p, status: 'uploading' } : p)));

      try {
        let res: Response;
        if (group.source === 'bound') {
          res = await fetch('/api/import/system-orders/subfolder', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              folderName: group.name,
              sourceRevision: group.sourceRevision,
              importRunId,
            }),
          });
        } else {
          const formData = new FormData();
          formData.append('subfolderName', group.name);
          formData.append('importRunId', String(importRunId));
          if (group.pdf) formData.append('pdf', group.pdf);
          for (const img of group.images) formData.append('images', img);
          res = await fetch('/api/import/subfolder', { method: 'POST', body: formData });
        }
        setProgress((prev) => prev.map((p, idx) => (idx === i ? { ...p, status: 'verifying' } : p)));
        const parsed = await parseJsonResponse<ImportResult & { error?: string; details?: string }>(res);
        if (!res.ok || !parsed.ok || !parsed.data) {
          const message = parsed.data?.details ?? parsed.data?.error ?? parsed.error ?? '导入失败';
          if (res.status === 409) setSourceError(message);
          setProgress((prev) =>
            prev.map((p, idx) =>
              idx === i
                ? {
                    ...p,
                    status: 'error',
                    result: {
                      subfolderName: group.name,
                      success: false,
                      error: message,
                    },
                  }
                : p,
            ),
          );
          continue;
        }

        const payload = parsed.data;
        const result: ImportResult = {
          subfolderName: group.name,
          success: payload.success ?? !payload.error,
          error: payload.error ?? payload.details,
          duplicatePdf: payload.duplicatePdf,
          outcomeStatus: payload.outcomeStatus,
          reasonCode: payload.reasonCode,
          orderCount: payload.orderCount,
          productCount: payload.productCount,
          imageMapped: payload.imageMapped,
          imageMissing: payload.imageMissing,
          imageNumericMapped: payload.imageNumericMapped,
          imageSingleNonNumericMapped: payload.imageSingleNonNumericMapped,
          imageUnmappedNonNumeric: payload.imageUnmappedNonNumeric,
          imageMultiCandidate: payload.imageMultiCandidate,
          warnings: payload.warnings,
          warningMessages: payload.warningMessages,
          skippedCompletedOrders: payload.skippedCompletedOrders,
          skippedOrderMessages: payload.skippedOrderMessages,
        };
        setProgress((prev) =>
          prev.map((p, idx) =>
            idx === i ? { ...p, status: result.success ? 'done' : 'error', result } : p,
          ),
        );
      } catch (err) {
        setProgress((prev) =>
          prev.map((p, idx) =>
            idx === i
              ? { ...p, status: 'error', result: { subfolderName: group.name, success: false, error: String(err) } }
              : p,
          ),
        );
      }
    }

    if (importRunId) {
      await fetch('/api/import/runs', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ runId: importRunId }),
      });
    }
    await loadHistory();
    setImporting(false);
  }, [groups, loadHistory, selectedFileCount]);

  const completedResults = progress.flatMap((item) => (item.result ? [item.result] : []));
  const summary = useMemo(() => {
    const alreadyImportedSkip = completedResults.filter(
      (result) => result.outcomeStatus === 'already_imported_skip',
    ).length;
    const newCount = completedResults.filter((result) => result.outcomeStatus === 'imported_new').length;
    const reviewCount = completedResults.filter((result) => {
      if (result.outcomeStatus === 'already_imported_skip' || result.outcomeStatus === 'duplicate_verified') {
        return false;
      }
      return needsReview(result.outcomeStatus) || !!result.warnings?.length;
    }).length;
    const onlySkipped =
      completedResults.length > 0 &&
      alreadyImportedSkip === completedResults.length &&
      newCount === 0;
    return {
      folders: groups.length,
      files: selectedFileCount,
      newCount,
      duplicateVerified: completedResults.filter((result) => result.outcomeStatus === 'duplicate_verified').length,
      alreadyImportedSkip,
      onlySkipped,
      reviewCount,
      failedCount: completedResults.filter((result) => result.outcomeStatus === 'failed').length,
      productCount: completedResults.reduce((sum, result) => sum + (result.productCount ?? 0), 0),
      imageCount: completedResults.reduce((sum, result) => sum + (result.imageMapped ?? 0), 0),
    };
  }, [completedResults, groups.length, selectedFileCount]);

  const visibleProgress =
    activeTab === 'review'
      ? progress.filter((item) => needsReview(item.result?.outcomeStatus) || item.result?.warnings?.length)
      : progress;

  const downloadCurrentCsv = () => {
    const rows = [
      ['文件夹', '订单数', '商品数', '图片数', '结果', '问题', '导入时间'],
      ...completedResults.map((result) => [
        result.subfolderName,
        String(result.orderCount ?? 0),
        String(result.productCount ?? 0),
        String(result.imageMapped ?? 0),
        outcomeLabel(result.outcomeStatus),
        [...(result.warningMessages ?? []), result.error ?? ''].filter(Boolean).join('；'),
        new Date().toLocaleString(),
      ]),
    ];
    const csv = rows.map((row) => row.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'import-report.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  const folderNamesForActions = useMemo(() => {
    if (groups.length > 0) return groups.map((group) => group.name);
    if (history[0]?.items?.length) return history[0].items.map((item) => item.folder_name);
    return [];
  }, [groups, history]);

  const runRecheckAll = useCallback(async () => {
    if (folderNamesForActions.length === 0) return;
    setRechecking(true);
    setRepairSummary(null);
    try {
      const res = await fetch('/api/import/recheck', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ folderNames: folderNamesForActions }),
      });
      const parsed = await parseJsonResponse<{
        items: typeof recheckItems;
        summary: {
          repairable: number;
          parserFixRequired: number;
          complete: number;
          manualReview: number;
        };
      }>(res);
      if (parsed.ok && parsed.data) {
        setRecheckItems(parsed.data.items);
        setRepairSummary(
          `重新核对完成：完整 ${parsed.data.summary.complete}，可修复 ${parsed.data.summary.repairable}，解析器问题 ${parsed.data.summary.parserFixRequired}，人工核实 ${parsed.data.summary.manualReview}`,
        );
      }
    } finally {
      setRechecking(false);
    }
  }, [folderNamesForActions]);

  const repairableItems = recheckItems.filter((item) => item.canRepair);
  const parserProblemItems = recheckItems.filter((item) => item.repairability === 'parser_fix_required');
  const sourceWarningItems = recheckItems.filter(
    (item) => item.repairability === 'not_needed' && item.warningMessages.length > 0,
  );

  const runRepair = useCallback(async () => {
    if (repairableItems.length === 0 || repairing) return;
    setRepairing(true);
    setShowRepairConfirm(false);
    try {
      const res = await fetch('/api/import/repair', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          documentIds: repairableItems.map((item) => item.documentId),
          confirmWrite: true,
          // The confirmation dialog is the explicit operator approval for this write.
          allowFormalWrite: true,
        }),
      });
      const parsed = await parseJsonResponse<{
        summary: {
          processed: number;
          repairedVerified: number;
          parserFixRequired: number;
          conflict: number;
          formalWriteBlocked: number;
          failed: number;
          addedProducts: number;
          addedImages: number;
        };
        results: Array<{
          folderName: string;
          finalStatus: string;
          status: string;
          productsAdded: number;
          imagesAdded: number;
          skippedReason?: string;
          error?: string;
        }>;
      }>(res);
      if (parsed.ok && parsed.data) {
        const s = parsed.data.summary;
        const details = parsed.data.results.map((result) => {
          if (result.status === 'repaired_verified') {
            return `${result.folderName} 已修复：新增${result.productsAdded}款商品、绑定${result.imagesAdded}张图片`;
          }
          if (result.skippedReason) return `${result.folderName} 未执行：${result.skippedReason}`;
          return `${result.folderName} 修复失败：${result.error ?? result.finalStatus}`;
        });
        await runRecheckAll();
        setRepairSummary(
          `${details.join('；')}。处理 ${s.processed}，已验证完整 ${s.repairedVerified}，正式写入阻断 ${s.formalWriteBlocked}，失败 ${s.failed}`,
        );
      }
    } finally {
      setRepairing(false);
    }
  }, [repairableItems, repairing, runRecheckAll]);

  return (
    <div className="jc-page">
      <PageHeader
        title="商品导入"
        subtitle="自动读取已发布的系统订单；只有点击开始导入才会写入资料"
        action={
          groups.length > 0 ? (
            <Btn onClick={startImport} loading={importing} loadingText="导入中…">
              {`开始导入 (${groups.length})`}
            </Btn>
          ) : null
        }
      />

      <Card className="jc-upload-card">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <div className="text-sm font-semibold text-[var(--text-primary)]">系统订单来源</div>
              <Badge tone={sourceScan?.exists && sourceScan.readable ? 'ok' : 'warn'}>✓ 已绑定</Badge>
            </div>
            <div className="mt-2 break-all font-mono text-xs text-[var(--text-secondary)]">
              {sourceScan?.rootPath ?? (sourceScanning ? '正在读取后端绑定路径…' : '绑定路径暂时不可用')}
            </div>
          </div>
          <Btn variant="secondary" onClick={loadBoundSource} loading={sourceScanning} loadingText="扫描中…" disabled={importing}>
            重新扫描
          </Btn>
        </div>

        <div className="mt-4 grid gap-2 text-xs text-[var(--text-muted)] sm:grid-cols-3">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2">
            发现 {sourceScan?.systemOrderFolderCount ?? 0} 个系统订单文件夹
          </div>
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2">
            可导入 {sourceScan?.groups.length ?? 0}
          </div>
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2">
            异常 {sourceScan?.invalidGroups.length ?? 0}
          </div>
        </div>

        {sourceError && (
          <div className="mt-3 rounded-lg border border-red-800/40 bg-red-950/30 px-3 py-2 text-xs text-red-300">
            {sourceError}
          </div>
        )}
        {sourceScan?.invalidGroups.length ? (
          <div className="mt-3 space-y-1 text-xs text-amber-300">
            {sourceScan.invalidGroups.map((group) => (
              <div key={group.name}>{group.name}：{group.message}</div>
            ))}
          </div>
        ) : null}

        <details className="mt-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3">
          <summary className="cursor-pointer text-sm font-medium text-[var(--text-secondary)]">
            手动选择其它文件夹（备用）
          </summary>
          <div className="mt-3">
            <input
              ref={inputRef}
              type="file"
              // @ts-expect-error webkitdirectory is non-standard
              webkitdirectory=""
              directory=""
              multiple
              onChange={handleFolderSelect}
              className="text-sm text-[var(--text-secondary)]"
            />
            <p className="mt-2 max-w-3xl text-xs leading-relaxed text-[var(--text-muted)]">
              每个子文件夹需包含一个 PDF 和图片。数字命名（1.jpg, 2.png）或多商品时按序号匹配；单商品单图也支持 O1CN 等非数字文件名。
            </p>
          </div>
        </details>
      </Card>

      {progress.length > 0 && (
        <Card className="mt-4">
          <div className="mb-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3">
            <div className="mb-2 text-sm font-semibold text-[var(--text-primary)]">
              {summary.onlySkipped
                ? '没有需要新增的订单。所选订单已经完成导入，不会重复创建商品。'
                : summary.failedCount > 0
                  ? `导入未完全成功，有 ${summary.failedCount} 个文件夹失败。`
                  : summary.reviewCount > 0
                    ? `导入已完成，但有 ${summary.reviewCount} 个文件夹需要检查。`
                    : completedResults.length === groups.length
                      ? '导入完成，所有资料已验证完整。'
                      : '导入准备中，完成后会显示验证摘要。'}
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs text-[var(--text-muted)] md:grid-cols-8">
              <div>选择文件夹：{summary.folders}</div>
              <div>选择文件：{summary.files}</div>
              <div>本次新增：{summary.newCount}</div>
              <div>已导入跳过：{summary.alreadyImportedSkip}</div>
              <div>已验证重复：{summary.duplicateVerified}</div>
              <div>需检查：{summary.reviewCount}</div>
              <div>失败：{summary.failedCount}</div>
              <div>商品/图片：{summary.productCount}/{summary.imageCount}</div>
            </div>
          </div>

          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-2">
              {[
                ['current', '本次结果'],
                ['review', '需检查'],
                ['history', '导入历史'],
              ].map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setActiveTab(value as ImportTab)}
                  className={`rounded-lg border px-3 py-1.5 text-xs ${
                    activeTab === value
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-muted)] text-[var(--text-primary)]'
                      : 'border-[var(--border-subtle)] text-[var(--text-muted)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {completedResults.length > 0 && (
              <Btn variant="secondary" onClick={downloadCurrentCsv}>
                下载报告
              </Btn>
            )}
          </div>

          {activeTab !== 'history' ? (
          <div className="space-y-2">
            {visibleProgress.map((item) => (
              <div key={item.name} className="flex items-start justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2">
                <div>
                  <div className="text-sm font-medium text-[var(--text-primary)]">{item.name}</div>
                  {item.result && (
                    <div className="mt-1 text-xs text-[var(--text-muted)]">
                      {item.result.success ? (
                        <>
                          {item.result.outcomeStatus === 'already_imported_skip' ? (
                            <>
                              已导入跳过 · 新增 0 单 / 0 商品
                              {(item.result.skippedOrderMessages?.length
                                ? item.result.skippedOrderMessages
                                : item.result.warningMessages?.length
                                  ? item.result.warningMessages
                                  : item.result.warnings
                              )?.length ? (
                                <div className="mt-0.5 text-[var(--text-secondary)]">
                                  {(item.result.skippedOrderMessages?.length
                                    ? item.result.skippedOrderMessages
                                    : item.result.warningMessages?.length
                                      ? item.result.warningMessages
                                      : item.result.warnings
                                  )!.join('；')}
                                </div>
                              ) : (
                                <div className="mt-0.5 text-[var(--text-secondary)]">
                                  所选订单已经完成导入，不会重复创建商品。
                                </div>
                              )}
                            </>
                          ) : (
                            <>
                              PDF {item.result.duplicatePdf ? '重复' : '导入'} · {item.result.orderCount ?? 0} 单 / {item.result.productCount ?? 0} 商品
                              {item.result.imageNumericMapped != null && item.result.imageNumericMapped > 0 && (
                                <> · 数字图 {item.result.imageNumericMapped}</>
                              )}
                              {item.result.imageSingleNonNumericMapped != null &&
                                item.result.imageSingleNonNumericMapped > 0 && (
                                  <> · 单商品图 {item.result.imageSingleNonNumericMapped}</>
                                )}
                              {item.result.imageMissing != null && item.result.imageMissing > 0 && (
                                <> · 缺图 {item.result.imageMissing}</>
                              )}
                              {item.result.imageUnmappedNonNumeric != null &&
                                item.result.imageUnmappedNonNumeric > 0 && (
                                  <> · 未映射 {item.result.imageUnmappedNonNumeric}</>
                                )}
                              {item.result.imageMultiCandidate != null && item.result.imageMultiCandidate > 0 && (
                                <> · 多图候选 {item.result.imageMultiCandidate}</>
                              )}
                              {item.result.skippedOrderMessages?.length ? (
                                <div className="mt-0.5 text-[var(--text-secondary)]">
                                  {item.result.skippedOrderMessages.join('；')}
                                </div>
                              ) : null}
                              {item.result.warnings?.length ? (
                                <div className="mt-0.5 text-amber-300">
                                  {(item.result.warningMessages?.length ? item.result.warningMessages : item.result.warnings).join('；')}
                                </div>
                              ) : null}
                            </>
                          )}
                        </>
                      ) : (
                        item.result.error
                      )}
                    </div>
                  )}
                </div>
                <Badge tone={item.status === 'error' ? 'error' : item.result ? outcomeTone(item.result.outcomeStatus) : item.status === 'uploading' || item.status === 'verifying' ? 'warn' : 'default'}>
                  {item.result
                    ? outcomeLabel(item.result.outcomeStatus)
                    : item.status === 'pending'
                      ? '等待处理'
                      : item.status === 'uploading'
                        ? '写入中'
                        : item.status === 'verifying'
                          ? '验证中'
                          : item.status === 'done'
                            ? '处理完成'
                            : '失败'}
                </Badge>
              </div>
            ))}
            {visibleProgress.length === 0 && (
              <div className="rounded-lg border border-dashed border-[var(--border-subtle)] py-8 text-center text-sm text-[var(--text-muted)]">
                暂无需要检查的项目。
              </div>
            )}
          </div>
          ) : (
            <div className="space-y-3">
              {history.map((run) => (
                <details key={run.id} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3">
                  <summary className="cursor-pointer text-sm font-medium text-[var(--text-primary)]">
                    {run.started_at} · 文件夹 {run.selected_folder_count} · 新增 {run.new_import_count} · 已验证重复 {run.duplicate_verified_count} · 需检查 {run.warning_count + run.partial_count} · 失败 {run.failed_count}
                  </summary>
                  <div className="mt-3 space-y-2">
                    {run.items.map((item) => (
                      <div key={item.id} className="rounded-md border border-[var(--border-subtle)] px-3 py-2 text-xs text-[var(--text-muted)]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-[var(--text-primary)]">{item.folder_name}</span>
                          <Badge tone={outcomeTone(item.outcome_status)}>{outcomeLabel(item.outcome_status)}</Badge>
                        </div>
                        <div className="mt-1">
                          PDF：{item.source_pdf_count} · 订单：{item.parsed_order_count} · 商品：{item.parsed_product_count} · DB商品：{item.imported_product_count} · 主图：{item.assigned_image_count}
                        </div>
                        <div className="mt-1">解析器：{item.parser_version || '未记录'}</div>
                        {parseWarningMessages(item).length > 0 && (
                          <div className="mt-1 text-amber-300">{parseWarningMessages(item).join('；')}</div>
                        )}
                        {item.error_message && <div className="mt-1 text-red-300">{item.error_message}</div>}
                      </div>
                    ))}
                  </div>
                </details>
              ))}
              {history.length === 0 && (
                <div className="rounded-lg border border-dashed border-[var(--border-subtle)] py-8 text-center text-sm text-[var(--text-muted)]">
                  暂无导入历史。
                </div>
              )}
            </div>
          )}
        </Card>
      )}

      <Card className="mt-4">
        <div className="mb-3 text-sm font-semibold text-[var(--text-primary)]">PDF 重新核对与修复</div>
        <p className="mb-3 text-xs text-[var(--text-muted)]">
          “重新核对全部”只读，不会写入数据库。“一键修复”会补齐明确缺少的订单／商品／Tracking／关系，并从已验证原始资产安全补绑缺失图片；正式资料默认阻断写入，需另行批准。
        </p>
        <div className="mb-3 flex flex-wrap gap-2">
          <Btn onClick={runRecheckAll} loading={rechecking} loadingText="重新核对中…" disabled={folderNamesForActions.length === 0}>
            重新核对全部
          </Btn>
          {repairableItems.length > 0 && (
            <Btn onClick={() => setShowRepairConfirm(true)} loading={repairing} loadingText="修复中…" variant="secondary">
              {`重新读取并一键修复（${repairableItems.length}项）`}
            </Btn>
          )}
        </div>
        {repairSummary && <div className="mb-3 text-sm text-[var(--text-secondary)]">{repairSummary}</div>}
        {recheckItems.length > 0 && (
          <div className="space-y-2 text-xs text-[var(--text-muted)]">
            {repairableItems.length > 0 && (
              <div className="rounded-lg border border-emerald-800/40 bg-emerald-950/30 px-3 py-2">
                发现 {repairableItems.length} 个 PDF 资料可以重新读取并修复
              </div>
            )}
            {parserProblemItems.length > 0 && (
              <div className="rounded-lg border border-amber-700/40 bg-amber-950/30 px-3 py-2">
                另有 {parserProblemItems.length} 个 PDF 当前解析器仍无法完整读取
              </div>
            )}
            {repairableItems.length === 0 && parserProblemItems.length === 0 && sourceWarningItems.length > 0 && (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2">
                没有缺失资料。仍有 {sourceWarningItems.length} 个 PDF 汇总警告需要核实。
              </div>
            )}
            {repairableItems.length === 0 && parserProblemItems.length === 0 && sourceWarningItems.length === 0 && (
              <div className="rounded-lg border border-emerald-800/40 bg-emerald-950/30 px-3 py-2">
                所有 PDF 商品与可安全补绑的图片资料已验证完整。
              </div>
            )}
            {recheckItems.map((item) => (
              <div key={item.documentId} className="rounded-md border border-[var(--border-subtle)] px-3 py-2">
                <div className="font-medium text-[var(--text-primary)]">{item.folderName}</div>
                <div>
                  解析订单 {item.parsedOrderCount} / 解析商品 {item.parsedProductCount} / DB商品 {item.dbProductCount} / 可补图片 {item.safeMissingImageCount} · {item.repairability}
                </div>
                {item.safeMissingImageCount > 0 && (
                  <div className="text-emerald-300">
                    商品{item.plan.missingProducts.length > 0 ? '与图片均可修复' : '已完整'}，可安全补绑图片{item.safeMissingImageCount}张
                  </div>
                )}
                {item.ambiguousImageCount > 0 && (
                  <div className="text-amber-300">有 {item.ambiguousImageCount} 张图片无法安全自动匹配</div>
                )}
                <div>本次核对解析器：{item.parserVersion}</div>
                {item.parsedProductCount > 0 &&
                  item.dbProductCount > item.parsedProductCount && (
                    <div className="text-amber-300">
                      商品读取不完整：PDF有{item.dbProductCount}项，当前读取{item.parsedProductCount}项（优先调查漏读，不删除数据库商品）
                    </div>
                  )}
                {item.parsedProductCount > 0 &&
                  item.dbProductCount === item.parsedProductCount &&
                  item.repairability === 'not_needed' &&
                  item.warningMessages.length === 0 && (
                    <div className="text-emerald-300">商品资料已完整</div>
                  )}
                {item.warningMessages.length > 0 && <div className="text-amber-300">{item.warningMessages.join('；')}</div>}
                {item.technicalMessages?.length ? (
                  <div className="text-[var(--text-muted)]">{item.technicalMessages.join('；')}</div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </Card>

      {showRepairConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-lg rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-4 shadow-xl">
            <div className="text-base font-semibold text-[var(--text-primary)]">
              准备重新读取并修复 {repairableItems.length} 个 PDF
            </div>
            <div className="mt-3 space-y-2 text-sm text-[var(--text-secondary)]">
              <div>系统将：</div>
              <ul className="list-disc space-y-1 pl-5">
                <li>从 PDF 资料库读取原始 PDF</li>
                <li>使用最新解析器重新提取订单和商品</li>
                <li>比较数据库现有资料</li>
                <li>补齐明确缺少的订单、商品、Tracking和关系</li>
                <li>重新扫描已验证原图，并只为无图商品补绑安全确定的图片</li>
                <li>修复后重新验证</li>
              </ul>
              <div>系统不会：删除已有资料、覆盖直播短名、覆盖当前数量、修改点货／商品编号、调用 DeepSeek、要求每件商品都有图片。</div>
              <div className="text-amber-300">确认后将写入正式资料；每份资料会在写入后重新读取验证，失败或跳过会逐份显示原因。</div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Btn variant="secondary" onClick={() => setShowRepairConfirm(false)}>
                取消
              </Btn>
              <Btn onClick={runRepair} loading={repairing} loadingText="修复中…">
                开始重新读取并修复
              </Btn>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
