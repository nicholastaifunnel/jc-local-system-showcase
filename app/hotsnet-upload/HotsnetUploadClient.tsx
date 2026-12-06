'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Badge, Btn, Card, Empty, Loading, PageHeader, Select, StatCard } from '@/components/ui';

type ExportRun = {
  exportRunId: number;
  shipmentNo: string;
  exportedAt: string;
  itemCount: number;
  excelExists: boolean;
  zipExists: boolean;
  summaryExists: boolean;
  artifactReady: boolean;
};

type PreparedItem = {
  productCode: string;
  productName?: string;
  imagePath: string;
  status: string;
  preflightStatus?: 'READY' | 'MISSING_IMAGE' | 'IMAGE_OPTIMIZATION_DEFERRED' | 'INVALID_IMAGE' | 'BLOCKED';
  errorMessage: string;
};

type Preflight = {
  total: number;
  uploadable: number;
  missingImage: number;
  duplicateProductCode: number;
  invalidFormat: number;
  invalidProductCode: number;
  multipleImages: number;
  totalItems: number;
  readyItems: number;
  missingImageItems: number;
  invalidImageItems?: number;
  imageOptimizationDeferredItems?: number;
  blockedItems: number;
};

type Prepared = {
  prepareId: string;
  state: string;
  exportRunId: number;
  shipmentNo: string;
  exportedAt: string;
  preflight: Preflight;
  items: PreparedItem[];
  eligibleProductCodes?: string[];
  successfulProductCodesForPrepare?: string[];
  blockedProductCodesForPrepare?: string[];
  errorMessage?: string;
};

type ResultItem = {
  productCode: string;
  imagePath?: string;
  status: string;
  saveAttempted?: boolean;
  saveAttemptCount?: number;
  visualSimilarity?: number;
  afterImageUrl?: string;
  errorMessage?: string;
};

type RunView = {
  runId: string;
  prepareId: string;
  mode: string;
  effectiveState: string;
  processAlive: boolean;
  selectedProductCodes: string[];
  successfulProductCodesForPrepare?: string[];
  blockedProductCodesForPrepare?: string[];
  prepareHasSavedUnverified?: boolean;
  recordPath: string;
  startedAt?: string;
  updatedAt: string;
  errorMessage?: string;
  results?: {
    state?: string;
    startedAt?: string;
    updatedAt?: string;
    pauseReason?: string;
    items?: ResultItem[];
  };
};

type LargeJobBatch = {
  batchId: string;
  batchNumber: number;
  state: string;
  productCodes: string[];
  itemCount: number;
  runId: string;
  completedCount: number;
  successCount: number;
  failedCount: number;
  savedUnverifiedCount: number;
  skippedCount: number;
};

type LargeJobView = {
  largeJobId: string;
  prepareId: string;
  dryRunId?: string;
  schemaVersion?: number;
  validationMode?: string;
  exportRunId: number;
  effectiveState?: string;
  state: string;
  processAlive?: boolean;
  totalItems: number;
  childBatchCount: number;
  currentChildBatch: number;
  currentProductCode: string;
  completedCount: number;
  successCount: number;
  failedCount: number;
  savedUnverifiedCount: number;
  skippedCount: number;
  stopRequested: boolean;
  pauseReason: string;
  selectedProductCodes: string[];
  batchPlan: LargeJobBatch[];
  batches?: LargeJobBatch[];
  childRunIds: string[];
  items?: ResultItem[];
  recordPath?: string;
  startedAt?: string;
  updatedAt: string;
  frozenMaxItems?: number;
  frozenMaxChildBatches?: number;
  frozenChildBatchSize?: number;
  metrics?: {
    elapsedMs: number;
    averageItemMs: number;
    averageBatchMs: number;
    estimatedRemainingMs: number;
    totalNavigationTimeouts: number;
    totalCdnRetries: number;
    loginWaitCount: number;
    runtimeBytes: number;
    maxObservedPageCount: number;
  };
  manualAttentionCount?: number;
  manualAttentionJsonPath?: string;
  manualAttentionCsvPath?: string;
  itemFailurePolicy?: string;
};

type Health = {
  ready: boolean;
  dependenciesInstalled: boolean;
  chromiumAvailable: boolean;
  message: string;
  activeProcess?: { runId?: string; stale?: boolean } | null;
};

type VerificationView = {
  verificationId: string;
  state: string;
  safety?: { enteredEditPage?: boolean; setInputFilesCalled?: boolean; saveClicked?: boolean; productionWrite?: boolean };
  items?: Array<{ productCode: string; status: string; visualSimilarity?: number; errorMessage?: string }>;
};

class ApiRequestError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code = 'HOTSNET_API_ERROR') {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
  }
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    });
  } catch (cause) {
    throw new ApiRequestError(
      `网络请求失败：${cause instanceof Error ? cause.message : String(cause)}`,
      0,
      'NETWORK_ERROR',
    );
  }
  const raw = await response.text();
  let body: (T & { error?: string; code?: string; message?: string }) | null = null;
  if (raw.trim()) {
    try {
      body = JSON.parse(raw) as T & { error?: string; code?: string; message?: string };
    } catch {
      throw new ApiRequestError(
        `服务端返回了非 JSON 响应（HTTP ${response.status}）：${raw.slice(0, 180)}`,
        response.status,
        'INVALID_JSON',
      );
    }
  }
  if (!response.ok) {
    throw new ApiRequestError(
      body?.error || body?.message || `请求失败：HTTP ${response.status}`,
      response.status,
      body?.code || `HTTP_${response.status}`,
    );
  }
  if (!body) throw new ApiRequestError(`服务端返回空响应（HTTP ${response.status}）`, response.status, 'EMPTY_BODY');
  return body;
}

function formatApiError(cause: unknown): string {
  if (cause instanceof ApiRequestError) {
    return `[HTTP ${cause.status || '—'} / ${cause.code}] ${cause.message}`;
  }
  return cause instanceof Error ? cause.message : String(cause);
}

function preflightPassed(summary?: Preflight): boolean {
  return Boolean(
    summary &&
      (summary.readyItems ?? summary.uploadable) > 0 &&
      (summary.blockedItems ?? (
        summary.duplicateProductCode + summary.invalidFormat + summary.invalidProductCode + summary.multipleImages
      )) === 0,
  );
}

function preparedItemIsReady(item: PreparedItem): boolean {
  if (item.preflightStatus) return item.preflightStatus === 'READY';
  return Boolean(item.imagePath && !item.errorMessage);
}

function statusTone(status: string): 'default' | 'warn' | 'ok' | 'error' {
  if (status === 'SUCCESS' || status === 'MATCHED' || status === 'COMPLETED') return 'ok';
  if (status === 'FAILED' || status === 'FAILED_MANUAL' || status === 'BLOCKED' || status === 'FAILED_FATAL') {
    return 'error';
  }
  if (
    status === 'SAVED_UNVERIFIED' ||
    status === 'SKIPPED' ||
    status === 'COMPLETED_WITH_ATTENTION' ||
    status === 'DEFERRED_MISSING_IMAGE' ||
    status === 'DEFERRED_INVALID_IMAGE' ||
    status === 'DEFERRED_IMAGE_OPTIMIZATION'
  ) {
    return 'warn';
  }
  return 'default';
}

function itemProgressLabel(item?: ResultItem): string {
  if (!item || item.status === 'PENDING') return '正在检查商品';
  if (item.status === 'MATCHED') return '已找到，正在上传';
  if (item.status === 'UPLOADING') return item.saveAttempted ? '正在验证保存结果' : '正在上传';
  if (item.status === 'SUCCESS') return '成功';
  if (item.status === 'SAVED_UNVERIFIED') return '保存后无法确认，需要人工检查';
  if (item.status === 'SKIPPED') {
    if (/不唯一|多个|AMBIGUOUS/.test(item.errorMessage ?? '')) return '多个匹配，已跳过';
    if (/找不到|ZERO/.test(item.errorMessage ?? '')) return '未找到，已跳过';
    return '核对未通过，已跳过';
  }
  return item.status;
}

function formatDate(value?: string): string {
  if (!value) return '-';
  const date = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function chunkCodes(productCodes: string[], size = 10): string[][] {
  const batches: string[][] = [];
  for (let index = 0; index < productCodes.length; index += size) batches.push(productCodes.slice(index, index + size));
  return batches;
}

const LARGE_JOB_SELECTION_LIMIT = 200;
const RESULT_PAGE_SIZE = 25;

function formatDuration(milliseconds?: number): string {
  if (!milliseconds || milliseconds < 0) return '-';
  const seconds = Math.round(milliseconds / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return hours ? `${hours}时 ${minutes}分` : minutes ? `${minutes}分 ${remainder}秒` : `${remainder}秒`;
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes < 1) return '-';
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.ceil(bytes / 1024)} KB`;
}

export default function HotsnetUploadClient() {
  const searchParams = useSearchParams();
  const [health, setHealth] = useState<Health | null>(null);
  const [exportRuns, setExportRuns] = useState<ExportRun[]>([]);
  const [selectedExportRunId, setSelectedExportRunId] = useState('');
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [dryRunId, setDryRunId] = useState(searchParams.get('dryRunId') ?? '');
  const [runId, setRunId] = useState(searchParams.get('runId') ?? '');
  const [run, setRun] = useState<RunView | null>(null);
  const [dryRun, setDryRun] = useState<RunView | null>(null);
  const [verificationId, setVerificationId] = useState(searchParams.get('verificationId') ?? '');
  const [verification, setVerification] = useState<VerificationView | null>(null);
  const [largeJobId, setLargeJobId] = useState(searchParams.get('largeJobId') ?? '');
  const [largeJob, setLargeJob] = useState<LargeJobView | null>(null);
  const [selectedCodes, setSelectedCodes] = useState<string[]>([]);
  const [importConfirmed, setImportConfirmed] = useState(false);
  const [startStatusMessage, setStartStatusMessage] = useState('');
  const progressSectionRef = useRef<HTMLDivElement | null>(null);
  const startRequestInFlight = useRef(false);
  const safetyRefreshedForJob = useRef('');
  const [resultPage, setResultPage] = useState(1);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const prepareId = prepared?.prepareId ?? searchParams.get('prepareId') ?? '';

  const replaceQuery = useCallback((patch: Record<string, string>) => {
    const params = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(patch)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    const href = `/hotsnet-upload?${params.toString()}`;
    window.history.replaceState(window.history.state, '', href);
  }, []);

  const refreshHealth = useCallback(async () => {
    setHealth(await api<Health>('/api/hotsnet-uploader/health'));
  }, []);

  const refreshRun = useCallback(async (targetRunId: string) => {
    if (!targetRunId) return;
    const next = await api<RunView>(`/api/hotsnet-uploader/runs/${encodeURIComponent(targetRunId)}`);
    setRun(next);
    if (next.mode === 'upload' && next.selectedProductCodes?.length) {
      if (next.processAlive) {
        setSelectedCodes(next.selectedProductCodes);
      } else {
        const blocked = new Set(next.successfulProductCodesForPrepare ?? []);
        setSelectedCodes((current) => current.filter((code) => !blocked.has(code)));
      }
    }
  }, []);

  useEffect(() => {
    void Promise.all([
      api<{ exportRuns: ExportRun[] }>('/api/hotsnet-uploader/export-runs').then((data) => {
        setExportRuns(data.exportRuns);
        if (!selectedExportRunId && data.exportRuns.length) setSelectedExportRunId(String(data.exportRuns[0].exportRunId));
      }),
      refreshHealth(),
    ]).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)));
  }, [refreshHealth, selectedExportRunId]);

  useEffect(() => {
    const restoredPrepareId = searchParams.get('prepareId');
    if (!restoredPrepareId || prepared?.prepareId === restoredPrepareId) return;
    void api<Prepared>(`/api/hotsnet-uploader/prepares/${encodeURIComponent(restoredPrepareId)}`)
      .then((value) => {
        setPrepared(value);
        setSelectedExportRunId(String(value.exportRunId));
        setSelectedCodes((value.eligibleProductCodes ?? []).slice(0, LARGE_JOB_SELECTION_LIMIT));
      })
      .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)));
  }, [prepared?.prepareId, searchParams]);

  useEffect(() => {
    if (!runId) return;
    void refreshRun(runId).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)));
    const timer = window.setInterval(() => {
      void refreshRun(runId).catch(() => {});
      void refreshHealth().catch(() => {});
    }, 1200);
    return () => window.clearInterval(timer);
  }, [refreshHealth, refreshRun, runId]);

  useEffect(() => {
    if (!dryRunId) return;
    const refresh = () => api<RunView>(`/api/hotsnet-uploader/runs/${encodeURIComponent(dryRunId)}`).then(setDryRun);
    void refresh().catch(() => {});
    const timer = window.setInterval(() => void refresh().catch(() => {}), 1500);
    return () => window.clearInterval(timer);
  }, [dryRunId]);

  useEffect(() => {
    if (!verificationId) return;
    const refresh = () => api<VerificationView>(`/api/hotsnet-uploader/verifications/${encodeURIComponent(verificationId)}`).then(setVerification);
    void refresh().catch(() => {});
    const timer = window.setInterval(() => void refresh().catch(() => {}), 1500);
    return () => window.clearInterval(timer);
  }, [verificationId]);

  const refreshLargeJob = useCallback(async (targetLargeJobId: string) => {
    if (!targetLargeJobId) return;
    const next = await api<LargeJobView>(`/api/hotsnet-uploader/large-jobs/${encodeURIComponent(targetLargeJobId)}`);
    setLargeJob(next);
    if (next.selectedProductCodes?.length) {
      if (next.processAlive) setSelectedCodes(next.selectedProductCodes);
      else {
        const unsafe = new Set((next.items ?? []).filter((item) =>
          ['SUCCESS', 'MANUALLY_CONFIRMED_SUCCESS', 'SAVED_UNVERIFIED'].includes(item.status) ||
          item.saveAttempted === true).map((item) => item.productCode));
        setSelectedCodes((current) => current.filter((code) => !unsafe.has(code)));
      }
    }
    if (['COMPLETED', 'COMPLETED_WITH_ATTENTION', 'FAILED_FATAL', 'FAILED_BEFORE_WRITE'].includes(next.state) &&
        safetyRefreshedForJob.current !== next.largeJobId) {
      safetyRefreshedForJob.current = next.largeJobId;
      try {
        const latestPrepared = await api<Prepared>(`/api/hotsnet-uploader/prepares/${encodeURIComponent(next.prepareId)}`);
        setPrepared(latestPrepared);
        const eligible = new Set(latestPrepared.eligibleProductCodes ?? []);
        setSelectedCodes((current) => current.filter((code) => eligible.has(code)));
      } catch {
        safetyRefreshedForJob.current = '';
      }
    }
  }, []);

  useEffect(() => {
    if (!largeJobId) return;
    let cancelled = false;
    let timer = 0;
    let failures = 0;
    const poll = async () => {
      try {
        await Promise.all([refreshLargeJob(largeJobId), refreshHealth()]);
        failures = 0;
      } catch {
        failures = Math.min(failures + 1, 3);
      }
      if (!cancelled) {
        const base = document.visibilityState === 'hidden' ? 5000 : 1500;
        timer = window.setTimeout(poll, base * (failures + 1));
      }
    };
    void poll();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [largeJobId, refreshHealth, refreshLargeJob]);

  const resultItems = useMemo(
    () => largeJob?.items ?? run?.results?.items ?? [],
    [largeJob?.items, run?.results?.items],
  );
  const resultByCode = useMemo(
    () => new Map(resultItems.map((item) => [item.productCode, item])),
    [resultItems],
  );
  const counts = useMemo(() => {
    const values = { SUCCESS: 0, SAVED_UNVERIFIED: 0, FAILED: 0, FAILED_MANUAL: 0, SKIPPED: 0, MATCHED: 0 };
    for (const item of resultItems) {
      if (item.status === 'FAILED_MANUAL') values.FAILED_MANUAL += 1;
      else if (item.status in values) values[item.status as keyof typeof values] += 1;
    }
    return values;
  }, [resultItems]);
  const currentDone =
    largeJob?.completedCount ??
    resultItems.filter((item) =>
      ['SUCCESS', 'MATCHED', 'FAILED', 'FAILED_MANUAL', 'SKIPPED', 'SAVED_UNVERIFIED'].includes(item.status),
    ).length;
  const manualAttentionCount =
    largeJob?.manualAttentionCount ??
    counts.SAVED_UNVERIFIED + counts.FAILED_MANUAL;
  const hasUnsafeOnPrepare = run?.prepareHasSavedUnverified === true || dryRun?.prepareHasSavedUnverified === true ||
    Boolean(prepared?.blockedProductCodesForPrepare?.length);
  const successfulCodes = useMemo(
    () => new Set([
      ...(prepared?.successfulProductCodesForPrepare ?? []),
      ...(run?.successfulProductCodesForPrepare ?? []),
      ...(dryRun?.successfulProductCodesForPrepare ?? []),
      ...(largeJob?.items ?? []).filter((item) => ['SUCCESS', 'MANUALLY_CONFIRMED_SUCCESS'].includes(item.status)).map((item) => item.productCode),
    ]),
    [prepared?.successfulProductCodesForPrepare, dryRun?.successfulProductCodesForPrepare,
      run?.successfulProductCodesForPrepare, largeJob?.items],
  );
  const blockedCodes = useMemo(
    () => new Set([
      ...(prepared?.blockedProductCodesForPrepare ?? []),
      ...(run?.blockedProductCodesForPrepare ?? []),
      ...(dryRun?.blockedProductCodesForPrepare ?? []),
      ...(largeJob?.items ?? []).filter((item) => item.status === 'SAVED_UNVERIFIED' ||
        (item.saveAttempted === true && !['SUCCESS', 'MANUALLY_CONFIRMED_SUCCESS'].includes(item.status)))
        .map((item) => item.productCode),
    ]),
    [prepared?.blockedProductCodesForPrepare, dryRun?.blockedProductCodesForPrepare,
      run?.blockedProductCodesForPrepare, largeJob?.items],
  );
  const active = largeJob?.processAlive === true || run?.processAlive === true || Boolean(health?.activeProcess && health.activeProcess.stale !== true);
  const canResume = Boolean(runId && !active && run && [
    'STOPPED_SAFELY', 'PAUSED_AUTHENTICATION', 'PAUSED_FAILURE_LIMIT', 'PAUSED_UPLOAD_FAILURE',
    'PAUSED_UPLOAD_SAFETY_CHECK', 'FAILED_TO_START', 'INTERRUPTED',
  ].includes(run.effectiveState));
  const canRetryFailed = Boolean(
    runId && !active && resultItems.some((item) => item.status === 'FAILED' && item.saveAttempted !== true),
  );
  const canVerifyExisting = Boolean(
    !active && (largeJobId || (runId && run?.mode === 'upload')) && resultItems.some((item) => item.saveAttempted === true),
  );
  const canStartIntegrated =
    Boolean(prepared && preflightPassed(prepared.preflight)) &&
    selectedCodes.length >= 1 &&
    selectedCodes.length <= LARGE_JOB_SELECTION_LIMIT &&
    selectedCodes.every((code) => prepared?.eligibleProductCodes?.includes(code)) &&
    selectedCodes.every((code) => !successfulCodes.has(code)) &&
    selectedCodes.every((code) => !blockedCodes.has(code)) &&
    !active &&
    health?.ready === true &&
    importConfirmed &&
    busy !== 'upload';

  async function prepare() {
    setBusy('prepare');
    setError('');
    try {
      const value = await api<Prepared>('/api/hotsnet-uploader/prepare', {
        method: 'POST',
        body: JSON.stringify({ exportRunId: Number(selectedExportRunId) }),
      });
      setPrepared(value);
      setResultPage(1);
      setSelectedCodes((value.eligibleProductCodes ?? []).slice(0, LARGE_JOB_SELECTION_LIMIT));
      setImportConfirmed(false);
      setDryRunId('');
      setRunId('');
      setRun(null);
      setVerificationId('');
      setVerification(null);
      setLargeJobId('');
      setLargeJob(null);
      replaceQuery({ prepareId: value.prepareId, dryRunId: '', runId: '', largeJobId: '', verificationId: '' });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy('');
    }
  }

  async function startDry() {
    if (!prepared) return;
    setBusy('dry');
    setError('');
    try {
      const value = await api<{ runId: string }>('/api/hotsnet-uploader/dry-run/start', {
        method: 'POST',
        body: JSON.stringify({ prepareId: prepared.prepareId }),
      });
      setDryRunId(value.runId);
      setRunId(value.runId);
      replaceQuery({ prepareId: prepared.prepareId, dryRunId: value.runId, runId: value.runId });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy('');
    }
  }

  async function startIntegratedUpload() {
    if (!prepared || !canStartIntegrated || startRequestInFlight.current) return;
    startRequestInFlight.current = true;
    setBusy('upload');
    setError('');
    setStartStatusMessage('正在提交启动请求…');
    try {
      const value = await api<LargeJobView & { recoveredExisting?: boolean; message?: string }>(
        '/api/hotsnet-uploader/large-jobs/review-upload/start',
        {
          method: 'POST',
          body: JSON.stringify({
            prepareId: prepared.prepareId,
            productCodes: selectedCodes,
            importConfirmed: true,
            confirmUpload: 'UPLOAD',
          }),
        },
      );
      setLargeJobId(value.largeJobId);
      setLargeJob(value);
      setImportConfirmed(false);
      setStartStatusMessage(
        value.recoveredExisting
          ? '已恢复同一次审核并上传任务'
          : value.message || '审核并上传任务已建立，正在启动浏览器',
      );
      setDryRunId('');
      setRunId('');
      setRun(null);
      replaceQuery({ prepareId: prepared.prepareId, dryRunId: '', runId: '', largeJobId: value.largeJobId });
      window.setTimeout(() => {
        progressSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 50);
    } catch (cause) {
      const message = formatApiError(cause);
      setError(message);
      setStartStatusMessage('');
    } finally {
      setBusy('');
      startRequestInFlight.current = false;
    }
  }

  async function largeJobAction(action: 'stop' | 'resume' | 'retry-safe-failed' | 'verify-existing') {
    if (!largeJobId) return;
    setBusy(action);
    setError('');
    try {
      const response = await api<LargeJobView & { verificationId?: string }>(
        `/api/hotsnet-uploader/large-jobs/${encodeURIComponent(largeJobId)}/${action}`,
        { method: 'POST' },
      );
      if (action === 'verify-existing' && response.verificationId) {
        setVerificationId(response.verificationId);
        setVerification(null);
        replaceQuery({ prepareId, dryRunId, largeJobId, verificationId: response.verificationId });
      }
      await refreshLargeJob(largeJobId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy('');
    }
  }

  async function runAction(action: 'stop' | 'resume' | 'retry-failed' | 'verify-existing') {
    if (!runId) return;
    setBusy(action);
    setError('');
    try {
      const response = await api<{ verificationId?: string }>(`/api/hotsnet-uploader/runs/${encodeURIComponent(runId)}/${action}`, { method: 'POST' });
      if (action === 'verify-existing' && response.verificationId) {
        setVerificationId(response.verificationId);
        setVerification(null);
        replaceQuery({ prepareId, dryRunId, runId, verificationId: response.verificationId });
      }
      await refreshRun(runId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy('');
    }
  }

  function toggleCode(code: string) {
    const item = prepared?.items.find((candidate) => candidate.productCode === code);
    if (!item || !prepared?.eligibleProductCodes?.includes(code) || successfulCodes.has(code) ||
        blockedCodes.has(code) || largeJob?.processAlive) return;
    setSelectedCodes((current) => {
      if (current.includes(code)) return current.filter((item) => item !== code);
      if (current.length >= LARGE_JOB_SELECTION_LIMIT) {
        setError(`单个父任务最多选择 ${LARGE_JOB_SELECTION_LIMIT} 件商品；第 ${LARGE_JOB_SELECTION_LIMIT + 1} 件已拒绝。`);
        return current;
      }
      setError('');
      return [...current, code];
    });
  }

  const eligibleCodes = (prepared?.items ?? [])
    .filter(preparedItemIsReady)
    .map((item) => item.productCode)
    .filter((code) => prepared?.eligibleProductCodes?.includes(code) &&
      !successfulCodes.has(code) && !blockedCodes.has(code));
  const displayedBatchPlan = largeJob?.selectedProductCodes.join('|') === selectedCodes.join('|')
    ? largeJob.batchPlan.map((batch) => batch.productCodes)
    : chunkCodes(selectedCodes);
  const largeState = largeJob?.effectiveState ?? largeJob?.state ?? '';
  const jobFinishedWithAttention =
    largeState === 'COMPLETED_WITH_ATTENTION' ||
    (largeState === 'COMPLETED' && manualAttentionCount > 0);
  const bestEffortJob = largeJob?.itemFailurePolicy === 'best-effort-continue';
  const canResumeLarge = Boolean(
    largeJobId &&
      !active &&
      ['STOPPED', 'INTERRUPTED', 'PAUSED', 'WAITING_FOR_LOGIN', 'FAILED_BEFORE_WRITE', 'FAILED_FATAL'].includes(largeState) &&
      (bestEffortJob || !hasUnsafeOnPrepare),
  );
  const canRetryLarge = Boolean(
    largeJobId &&
      !active &&
      resultItems.some((item) => item.status === 'FAILED' && item.saveAttempted !== true),
  );
  const activeBatch = (largeJob?.batches ?? largeJob?.batchPlan ?? []).find(
    (batch) => batch.batchNumber === largeJob?.currentChildBatch,
  );
  const progressPercent = largeJob?.totalItems
    ? Math.round((largeJob.completedCount / largeJob.totalItems) * 100)
    : 0;
  const displayedPreparedItems = largeJob
    ? (prepared?.items ?? []).filter((item) => largeJob.selectedProductCodes.includes(item.productCode))
    : (prepared?.items ?? []);
  const resultPageCount = Math.max(1, Math.ceil(displayedPreparedItems.length / RESULT_PAGE_SIZE));
  const visiblePreparedItems = displayedPreparedItems.slice(
    (resultPage - 1) * RESULT_PAGE_SIZE,
    resultPage * RESULT_PAGE_SIZE,
  );

  function selectAllEligible() {
    setSelectedCodes(eligibleCodes.slice(0, LARGE_JOB_SELECTION_LIMIT));
    if (eligibleCodes.length > LARGE_JOB_SELECTION_LIMIT) {
      setError(`可上传商品有 ${eligibleCodes.length} 件；已按当前安全顺序选择前 ${LARGE_JOB_SELECTION_LIMIT} 件，其余未选择。`);
    } else setError('');
  }

  if (!health) return <Loading text="正在检查上传引擎..." />;

  return (
    <div className="jc-page" data-testid="hotsnet-upload-page">
      <PageHeader
        title="直播图片上传"
        subtitle="从已完成的正式 Export 准备固定图片队列，通过 Hotsnet 网页安全检查并上传主图。"
        action={<Badge tone={health.ready ? 'ok' : 'error'}>{health.ready ? '上传引擎已就绪' : '上传引擎未安装'}</Badge>}
      />

      {!health.ready && (
        <div className="mb-4 rounded-lg border border-red-800/60 bg-red-950/45 p-4 text-sm text-red-200">
          {health.message} 系统不会在页面中静默安装或请求管理员权限。
        </div>
      )}
      {error && (
        <div className="mb-4 break-words rounded-lg border border-red-800/60 bg-red-950/45 p-4 text-sm text-red-200" role="alert">
          {error}
        </div>
      )}

      <div className="space-y-4">
        <Card>
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <h2 className="jc-section-title">1. 选择正式 Export</h2>
              <p className="mt-1 text-xs text-[var(--text-muted)]">必须先把同一份 Live_Import.xlsx 导入直播系统。本页不会创建或执行 Formal Export。</p>
            </div>
          </div>
          <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_auto]">
            <Select
              value={selectedExportRunId}
              onChange={setSelectedExportRunId}
              aria-label="选择正式 Export"
              options={exportRuns.map((item) => ({
                value: String(item.exportRunId),
                label: `#${item.exportRunId} | ${item.shipmentNo} | ${formatDate(item.exportedAt)} | ${item.itemCount} 件 | Excel ${item.excelExists ? '有' : '缺'} | ZIP ${item.zipExists ? '有' : '缺'} | Summary ${item.summaryExists ? '有' : '缺'}`,
                disabled: !item.artifactReady,
              }))}
            />
            <Btn onClick={prepare} loading={busy === 'prepare'} disabled={!selectedExportRunId || active} data-testid="prepare-upload-data">
              准备上传资料
            </Btn>
          </div>
        </Card>

        <Card>
          <div className="mb-3">
            <h2 className="jc-section-title">2. 检查上传资料</h2>
            <p className="mt-1 break-all text-xs text-[var(--text-muted)]">{prepared ? `prepareId: ${prepared.prepareId}` : '选择 Export 后准备固定队列。'}</p>
          </div>
          {prepared ? (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8" data-testid="preflight-summary">
                <StatCard label="总商品" value={prepared.preflight.totalItems ?? prepared.preflight.total} />
                <StatCard label="可继续处理" value={prepared.preflight.readyItems ?? prepared.preflight.uploadable} accent />
                <StatCard label="缺图" value={prepared.preflight.missingImageItems ?? prepared.preflight.missingImage} />
                <StatCard
                  label="无效图片"
                  value={
                    prepared.preflight.invalidImageItems ??
                    prepared.preflight.imageOptimizationDeferredItems ??
                    0
                  }
                />
                <StatCard label="重复编号" value={prepared.preflight.duplicateProductCode} />
                <StatCard label="多张候选" value={prepared.preflight.multipleImages} />
                <StatCard label="格式错误" value={prepared.preflight.invalidFormat} />
                <StatCard label="空编号" value={prepared.preflight.invalidProductCode} />
              </div>
              {(prepared.preflight.blockedItems ?? 0) > 0 && (
                <div className="mt-3 rounded-lg border border-amber-700/50 bg-amber-950/35 p-3 text-sm text-amber-200 break-words">
                  Preflight 存在 {prepared.preflight.blockedItems} 件 BLOCKED 商品，审核并上传已锁定。
                </div>
              )}
              {(prepared.preflight.blockedItems ?? 0) === 0 &&
                (prepared.preflight.readyItems ?? prepared.preflight.uploadable) > 0 &&
                ((prepared.preflight.missingImageItems ?? prepared.preflight.missingImage) > 0 ||
                  (prepared.preflight.imageOptimizationDeferredItems ?? 0) > 0) && (
                <div className="mt-3 rounded-lg border border-amber-700/50 bg-amber-950/35 p-3 text-sm text-amber-100 break-words" data-testid="missing-image-nonblocking-message">
                  可继续处理 {prepared.preflight.readyItems ?? prepared.preflight.uploadable} 件
                  {(prepared.preflight.missingImageItems ?? prepared.preflight.missingImage) > 0
                    ? `，${prepared.preflight.missingImageItems ?? prepared.preflight.missingImage} 件待补图`
                    : ''}
                  {(prepared.preflight.invalidImageItems ??
                    prepared.preflight.imageOptimizationDeferredItems ??
                    0) > 0
                    ? `，${
                        prepared.preflight.invalidImageItems ??
                        prepared.preflight.imageOptimizationDeferredItems
                      } 件无效图片`
                    : ''}
                  。待补图与无效图片不会进入本次审核并上传。
                </div>
              )}
              {(prepared.preflight.blockedItems ?? 0) === 0 && (prepared.preflight.readyItems ?? prepared.preflight.uploadable) === 0 && (
                <div className="mt-3 rounded-lg border border-amber-700/50 bg-amber-950/35 p-3 text-sm text-amber-100 break-words" data-testid="no-ready-items-message">
                  没有可处理商品。请补图或处理无效图片后，通过新的 Formal Export 再处理。
                </div>
              )}
            </>
          ) : (
            <Empty text="尚未准备上传资料" />
          )}
        </Card>

        <Card>
          <div className="mb-3">
            <h2 className="jc-section-title">3. 审核并上传图片</h2>
            <p className="mt-1 text-xs text-[var(--text-muted)]">系统逐件查找商品；只有编号精确匹配、编辑页编号与主图入口核对通过后才立即上传。找不到、重复或编号不一致会跳过，不会保存。</p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">本次最多 200 件，内部每批最多 10 件且严格串行。已成功或保存状态不确定的商品不可再次选择。</p>
          </div>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
            <div className="min-w-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3">
              <div className="mb-2 flex items-center justify-between text-xs text-[var(--text-muted)]">
                <span>可上传 {eligibleCodes.length} 件，本次最多选择 200 件</span><span data-testid="large-job-selection-count">已选择 {selectedCodes.length} / 200</span>
              </div>
              <div className="mb-3 flex flex-wrap gap-2">
                <Btn variant="secondary" onClick={selectAllEligible} disabled={!eligibleCodes.length || active}>全选（最多 200 件）</Btn>
                <Btn variant="ghost" onClick={() => setSelectedCodes([])} disabled={!selectedCodes.length || active}>清除选择</Btn>
              </div>
              <div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto" data-testid="upload-code-selection">
                {(prepared?.items ?? []).filter(preparedItemIsReady).map((item) => {
                  const eligible = eligibleCodes.includes(item.productCode);
                  const alreadySuccessful = successfulCodes.has(item.productCode);
                  const unsafeSaved = blockedCodes.has(item.productCode);
                  const checked = selectedCodes.includes(item.productCode);
                  return (
                    <label key={item.productCode} className={`flex items-center gap-2 rounded-md border px-2 py-1 text-xs ${eligible ? 'border-[var(--border-default)] text-[var(--text-secondary)]' : 'border-[var(--border-subtle)] text-[var(--text-disabled)]'}`}>
                      <input
                        type="checkbox"
                        className="jc-checkbox"
                        checked={checked}
                        disabled={!eligible || alreadySuccessful || unsafeSaved || Boolean(largeJob?.processAlive)}
                        onChange={() => toggleCode(item.productCode)}
                      />
                      {item.productCode}{alreadySuccessful ? '（已成功）' : unsafeSaved ? '（禁止重试）' : ''}
                    </label>
                  );
                })}
              </div>
              {displayedBatchPlan.length > 0 && (
                <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3" data-testid="large-job-batch-plan">
                  {displayedBatchPlan.map((codes, index) => (
                    <details key={`${index}-${codes.join('-')}`} className="min-w-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 text-xs" data-testid="large-job-plan-batch">
                      <summary className="cursor-pointer font-semibold text-[var(--text-primary)]">第 {index + 1} 批（{codes.length} 件） · {codes[0]}–{codes.at(-1)}</summary>
                      <div className="mt-2 break-words font-mono text-[var(--text-muted)]">{codes.join(', ')}</div>
                    </details>
                  ))}
                </div>
              )}
            </div>
            <div className="space-y-3">
              <label className="flex items-start gap-2 text-sm text-[var(--text-secondary)]">
                <input type="checkbox" className="jc-checkbox mt-0.5" checked={importConfirmed} onChange={(event) => setImportConfirmed(event.target.checked)} />
                <span>我确认已将同一份 Live_Import.xlsx 导入直播系统</span>
              </label>
              <Btn onClick={() => void startIntegratedUpload()} loading={busy === 'upload'} loadingText="正在建立任务…" disabled={!canStartIntegrated} className="w-full" data-testid="start-integrated-upload">
                开始审核并上传（{selectedCodes.length} 件）
              </Btn>
              <p className="text-xs text-[var(--text-muted)]">单个安全子批次最多 10 件；本次大任务最多 200 件、最多 20 批。</p>
            </div>
          </div>
          <details className="mt-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 text-xs text-[var(--text-muted)]" data-testid="legacy-dry-run-tools">
            <summary className="cursor-pointer font-medium">高级诊断 / 历史 Dry Run</summary>
            <p className="mt-2">这项只读检查保留供历史任务诊断使用；标准审核并上传流程无需先运行。</p>
            <Btn
              variant="secondary"
              onClick={startDry}
              loading={busy === 'dry'}
              disabled={!prepared || !preflightPassed(prepared.preflight) || !health.ready || active}
              data-testid="start-dry-run"
              className="mt-2"
            >
              运行历史 Dry Run（{prepared?.preflight.readyItems ?? prepared?.preflight.uploadable ?? 0} 件）
            </Btn>
          </details>
          {(prepared?.items ?? []).some((item) => item.preflightStatus === 'MISSING_IMAGE' || item.status === 'DEFERRED_MISSING_IMAGE') && (
            <div className="mt-4 rounded-lg border border-amber-800/50 bg-amber-950/25 p-3" data-testid="deferred-missing-images">
              <h3 className="text-sm font-semibold text-amber-100">待补图</h3>
              <p className="mt-1 text-xs text-amber-200/80">以下商品已从本次审核并上传及所有子批次排除；补图后请建立新的 Formal Export。</p>
              <div className="mt-3 overflow-x-auto">
                <table className="min-w-full text-left text-xs">
                  <thead><tr><th>商品编号</th><th>商品名称</th><th>缺图原因</th></tr></thead>
                  <tbody>
                    {(prepared?.items ?? []).filter((item) => item.preflightStatus === 'MISSING_IMAGE' || item.status === 'DEFERRED_MISSING_IMAGE').map((item) => (
                      <tr key={`missing-${item.productCode}`}>
                        <td className="font-mono text-[var(--text-primary)]">{item.productCode}</td>
                        <td>{item.productName || '-'}</td>
                        <td className="max-w-xs whitespace-pre-wrap break-words">{item.errorMessage || '同一 Export artifact 中缺少商品图片'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {(prepared?.items ?? []).some(
            (item) =>
              item.preflightStatus === 'INVALID_IMAGE' ||
              item.preflightStatus === 'IMAGE_OPTIMIZATION_DEFERRED' ||
              item.status === 'DEFERRED_INVALID_IMAGE' ||
              item.status === 'DEFERRED_IMAGE_OPTIMIZATION',
          ) && (
            <div className="mt-4 rounded-lg border border-amber-800/50 bg-amber-950/25 p-3" data-testid="deferred-invalid-images">
              <h3 className="text-sm font-semibold text-amber-100">无效图片</h3>
              <p className="mt-1 text-xs text-amber-200/80">
                原始图片无效或无法解码，本次不会进入审核并上传。请更换有效图片后新建 Formal Export。
              </p>
              <div className="mt-3 overflow-x-auto">
                <table className="min-w-full text-left text-xs">
                  <thead><tr><th>商品编号</th><th>商品名称</th><th>原因</th></tr></thead>
                  <tbody>
                    {(prepared?.items ?? [])
                      .filter(
                        (item) =>
                          item.preflightStatus === 'INVALID_IMAGE' ||
                          item.preflightStatus === 'IMAGE_OPTIMIZATION_DEFERRED' ||
                          item.status === 'DEFERRED_INVALID_IMAGE' ||
                          item.status === 'DEFERRED_IMAGE_OPTIMIZATION',
                      )
                      .map((item) => (
                        <tr key={`invalid-${item.productCode}`}>
                          <td className="font-mono text-[var(--text-primary)]">{item.productCode}</td>
                          <td>{item.productName || '-'}</td>
                          <td className="max-w-xs whitespace-pre-wrap break-words">
                            {item.errorMessage || '原始图片无效或无法解码，本次不会进入审核并上传。'}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </Card>

        <div ref={progressSectionRef}>
        <Card>
          <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="jc-section-title">4. 进度和结果</h2>
              <p className="mt-1 break-all text-xs text-[var(--text-muted)]">
                {largeJobId ? `largeJobId: ${largeJobId}` : `runId: ${runId || '-'}`} | 状态: {largeJob ? largeState : run?.effectiveState ?? '-'} | 更新: {formatDate(largeJob?.updatedAt ?? run?.results?.updatedAt ?? run?.updatedAt)}
              </p>
              {startStatusMessage && (
                <p className="mt-1 text-sm text-emerald-200" data-testid="large-job-start-status">
                  {startStatusMessage}
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Btn variant="danger" onClick={() => largeJobId ? largeJobAction('stop') : runAction('stop')} disabled={!active} loading={busy === 'stop'}>安全停止</Btn>
              <Btn variant="secondary" onClick={() => largeJobId ? largeJobAction('resume') : runAction('resume')} disabled={largeJobId ? !canResumeLarge : !canResume} loading={busy === 'resume'}>恢复大任务</Btn>
              <Btn variant="secondary" onClick={() => largeJobId ? largeJobAction('retry-safe-failed') : runAction('retry-failed')} disabled={largeJobId ? !canRetryLarge : !canRetryFailed} loading={busy === 'retry-safe-failed' || busy === 'retry-failed'}>只重试安全 FAILED</Btn>
              <Btn variant="secondary" onClick={() => largeJobId ? largeJobAction('verify-existing') : runAction('verify-existing')} disabled={!canVerifyExisting} loading={busy === 'verify-existing'}>只读重新验证</Btn>
              <Btn variant="ghost" disabled={!(largeJob?.recordPath || run?.recordPath)} onClick={() => {
                const recordPath = largeJob?.recordPath || run?.recordPath;
                if (recordPath) void navigator.clipboard.writeText(recordPath);
              }}>复制父任务记录路径</Btn>
            </div>
          </div>
          {largeJob && (
            <div className="mb-3 space-y-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3" data-testid="large-job-summary">
              <div className="grid grid-cols-2 gap-3 text-xs md:grid-cols-4 xl:grid-cols-6">
                <div><span className="block text-[var(--text-muted)]">总进度</span><strong className="text-[var(--text-primary)]">{largeJob.completedCount} / {largeJob.totalItems}</strong></div>
                <div><span className="block text-[var(--text-muted)]">当前子批次</span><strong className="text-[var(--text-primary)]">{largeJob.currentChildBatch || 0} / {largeJob.childBatchCount}</strong></div>
                <div><span className="block text-[var(--text-muted)]">子批次进度</span><strong className="text-[var(--text-primary)]">{activeBatch?.completedCount ?? 0} / {activeBatch?.itemCount ?? 0}</strong></div>
                <div><span className="block text-[var(--text-muted)]">当前商品</span><strong className="break-all font-mono text-[var(--text-primary)]">{largeJob.currentProductCode || '-'}</strong></div>
                <div><span className="block text-[var(--text-muted)]">当前状态</span><strong className="text-[var(--text-primary)]">{largeJob.currentProductCode ? itemProgressLabel(resultByCode.get(largeJob.currentProductCode)) : '-'}</strong></div>
                <div><span className="block text-[var(--text-muted)]">开始时间</span><strong className="text-[var(--text-primary)]">{formatDate(largeJob.startedAt)}</strong></div>
                <div><span className="block text-[var(--text-muted)]">登录状态</span><strong className="text-[var(--text-primary)]">{largeState === 'WAITING_FOR_LOGIN' ? '等待登录' : largeJob.processAlive ? '会话活动中' : '无活动会话'}</strong></div>
                <div><span className="block text-[var(--text-muted)]">已运行时间</span><strong className="text-[var(--text-primary)]">{formatDuration(largeJob.metrics?.elapsedMs)}</strong></div>
                <div><span className="block text-[var(--text-muted)]">预计剩余</span><strong className="text-[var(--text-primary)]">{formatDuration(largeJob.metrics?.estimatedRemainingMs)}</strong></div>
                <div><span className="block text-[var(--text-muted)]">CDN 重试</span><strong className="text-[var(--text-primary)]">{largeJob.metrics?.totalCdnRetries ?? 0}</strong></div>
                <div><span className="block text-[var(--text-muted)]">登录等待</span><strong className="text-[var(--text-primary)]">{largeJob.metrics?.loginWaitCount ?? 0}</strong></div>
                <div><span className="block text-[var(--text-muted)]">最大页面数</span><strong className="text-[var(--text-primary)]">{largeJob.metrics?.maxObservedPageCount ?? '-'}</strong></div>
                <div><span className="block text-[var(--text-muted)]">运行资料</span><strong className="text-[var(--text-primary)]">{formatBytes(largeJob.metrics?.runtimeBytes)}</strong></div>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-[var(--border-subtle)]" role="progressbar" aria-label="大批量上传总进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPercent}>
                <div className="h-full bg-[var(--accent-primary)] transition-[width] duration-200" style={{ width: `${progressPercent}%` }} />
              </div>
              {(largeJob.batches ?? largeJob.batchPlan).length > 0 && (
                <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5" data-testid="large-job-batch-statuses">
                  {(largeJob.batches ?? largeJob.batchPlan).map((batch) => (
                    <div key={batch.batchId} className="min-w-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 text-xs">
                      <div className="flex items-center justify-between gap-2"><strong className="text-[var(--text-primary)]">第 {batch.batchNumber} 批</strong><Badge tone={statusTone(batch.state)}>{batch.state}</Badge></div>
                      <div className="mt-1 text-[var(--text-muted)]">{batch.completedCount} / {batch.itemCount}，SUCCESS {batch.successCount}</div>
                    </div>
                  ))}
                </div>
              )}
              {largeJob.pauseReason && <p className="break-words text-xs text-amber-200">暂停原因：{largeJob.pauseReason}</p>}
            </div>
          )}
          <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
            <StatCard label="已完成 / 总数" value={`${currentDone} / ${largeJob?.totalItems || resultItems.length || prepared?.items.length || 0}`} />
            <StatCard label="MATCHED" value={counts.MATCHED} />
            <StatCard label="SUCCESS" value={counts.SUCCESS} accent />
            <StatCard label="FAILED_MANUAL" value={counts.FAILED_MANUAL} />
            <StatCard label="SAVED_UNVERIFIED" value={counts.SAVED_UNVERIFIED} />
            <StatCard label="SKIPPED" value={counts.SKIPPED} />
            <StatCard label="需人工处理" value={manualAttentionCount} />
          </div>
          {active && manualAttentionCount > 0 && !jobFinishedWithAttention && (
            <div className="mb-3 rounded-lg border border-amber-700/50 bg-amber-950/35 p-3 text-sm text-amber-100 break-words" data-testid="manual-attention-running">
              已记录 {manualAttentionCount} 件需人工处理商品；任务继续执行中，不会因此整批暂停。
            </div>
          )}
          {jobFinishedWithAttention && (
            <div className="mb-3 rounded-lg border border-amber-700/50 bg-amber-950/35 p-3 text-sm text-amber-100 break-words" data-testid="completed-with-attention">
              本批次已全部执行完成。{manualAttentionCount} 件商品需要人工处理，其余商品无需重新上传。
              SAVED_UNVERIFIED 禁止自动重试；FAILED_MANUAL 请按清单手动上传。
              <div className="mt-2 flex flex-wrap gap-2">
                {largeJob?.manualAttentionCsvPath && (
                  <Btn
                    variant="secondary"
                    onClick={() => void navigator.clipboard.writeText(largeJob.manualAttentionCsvPath!)}
                    data-testid="copy-manual-attention-csv"
                  >
                    复制人工处理清单路径
                  </Btn>
                )}
                <Btn
                  variant="ghost"
                  onClick={() => {
                    const codes = resultItems
                      .filter((item) => item.status === 'SAVED_UNVERIFIED' || item.status === 'FAILED_MANUAL')
                      .map((item) => item.productCode)
                      .join(', ');
                    if (codes) void navigator.clipboard.writeText(codes);
                  }}
                  data-testid="copy-manual-attention-codes"
                >
                  复制人工处理商品编号
                </Btn>
              </div>
            </div>
          )}
          {hasUnsafeOnPrepare && !bestEffortJob && (
            <div className="mb-3 rounded-lg border border-amber-700/60 bg-amber-950/45 p-3 text-sm font-medium text-amber-200 break-words">
              检测到历史 SAVED_UNVERIFIED 证据。相关商品禁止自动重试，请先在 Hotsnet 人工检查。
            </div>
          )}
          {verificationId && (
            <div className="mb-3 break-words rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-3 text-sm text-[var(--text-secondary)]" data-testid="verification-summary">
              只读验证：<span className="font-mono">{verificationId}</span> · 状态 {verification?.state ?? 'VERIFYING'} · PASS {verification?.items?.filter((item) => item.status === 'PASS').length ?? 0} / {verification?.items?.length ?? 0}
              {verification?.safety && (
                <span> · 编辑页 {verification.safety.enteredEditPage ? '是' : '否'} · 选图 {verification.safety.setInputFilesCalled ? '是' : '否'} · 保存 {verification.safety.saveClicked ? '是' : '否'} · 生产写入 {verification.safety.productionWrite ? '是' : '否'}</span>
              )}
            </div>
          )}
          {prepared ? (
            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]" data-testid="hotsnet-result-pagination">
                <span>结果 {displayedPreparedItems.length} 件 · 每页 {RESULT_PAGE_SIZE} 件 · 第 {resultPage} / {resultPageCount} 页</span>
                <span className="flex gap-2">
                  <Btn variant="ghost" disabled={resultPage <= 1} onClick={() => setResultPage((pageNumber) => Math.max(1, pageNumber - 1))}>上一页</Btn>
                  <Btn variant="ghost" disabled={resultPage >= resultPageCount} onClick={() => setResultPage((pageNumber) => Math.min(resultPageCount, pageNumber + 1))}>下一页</Btn>
                </span>
              </div>
              <div className="jc-table-wrap jc-hotsnet-results-scroll max-w-full" data-testid="hotsnet-progress-table">
              <table className="jc-hotsnet-results-table min-w-[1050px]">
                <thead data-testid="hotsnet-results-header">
                  <tr><th>选择</th><th>商品编号</th><th>图片</th><th>状态</th><th>saveAttempted</th><th>保存次数</th><th>相似度</th><th>远端图片</th><th>失败原因</th><th>允许重试</th></tr>
                </thead>
                <tbody>
                  {visiblePreparedItems.map((item) => {
                    const result = resultByCode.get(item.productCode);
                    const status = result?.status ?? item.status;
                    const retryAllowed = status === 'FAILED' && result?.saveAttempted !== true;
                    return (
                      <tr key={item.productCode}>
                        <td><input type="checkbox" className="jc-checkbox" checked={selectedCodes.includes(item.productCode)} disabled={!prepared?.eligibleProductCodes?.includes(item.productCode) || successfulCodes.has(item.productCode) || blockedCodes.has(item.productCode) || Boolean(largeJob?.processAlive)} onChange={() => toggleCode(item.productCode)} aria-label={`选择 ${item.productCode}`} /></td>
                        <td className="font-mono text-[var(--text-primary)]">{item.productCode}</td>
                        <td className="max-w-[180px] truncate" title={item.imagePath}>{item.imagePath.split(/[\\/]/).pop()}</td>
                        <td><Badge tone={statusTone(status)}>{status}</Badge></td>
                        <td>{result?.saveAttempted === true ? 'true' : 'false'}</td>
                        <td>{result?.saveAttemptCount ?? 0}</td>
                        <td>{typeof result?.visualSimilarity === 'number' ? result.visualSimilarity.toFixed(3) : '-'}</td>
                        <td className="whitespace-nowrap">{result?.afterImageUrl ? <span className="inline-flex items-center gap-2"><a href={result.afterImageUrl} target="_blank" rel="noreferrer" className="text-[var(--info)] hover:underline">查看图片</a><button type="button" className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]" onClick={() => void navigator.clipboard.writeText(result.afterImageUrl || '')}>复制 URL</button></span> : '-'}</td>
                        <td className="max-w-[260px] text-red-300">
                          {(result?.errorMessage || item.errorMessage) ? (
                            <span className="block min-w-0" title={result?.errorMessage || item.errorMessage}>
                              <span className="jc-line-clamp-2 break-anywhere">{result?.errorMessage || item.errorMessage}</span>
                              <details className="mt-1 text-xs text-[var(--text-muted)]"><summary className="cursor-pointer">查看详情</summary><span className="mt-1 block break-anywhere text-red-300">{result?.errorMessage || item.errorMessage}</span></details>
                            </span>
                          ) : '-'}
                        </td>
                        <td>{retryAllowed ? '允许' : '禁止'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </div>
          ) : <Empty text="尚无运行资料" />}
        </Card>
        </div>
      </div>

    </div>
  );
}
