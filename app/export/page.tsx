'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { PageHeader, Card, Btn, Badge, Select, Input, Loading, Empty } from '@/components/ui';
import { formatShipmentOptionLabel } from '@/lib/receiving-ui';
import { getActionErrorMessage } from '@/lib/action-feedback';
import { useToast } from '@/components/ToastProvider';

type ExportMode = 'pdf' | 'product-excel';

interface Shipment {
  id: number;
  shipment_no: string;
  display_name: string;
  workflowStatus?: string;
}

interface ExportPreview {
  eligibleCount: number;
  withImageCount: number;
  missingImageCount: number;
  missingSellingPriceCount: number;
  missingSellingPriceCodes: string[];
  duplicateCodes: string[];
  items: Array<{
    productCode: string;
    shortName: string;
    quantity: number;
    unitCostMyr: number;
    sellingPriceMyr: number | null;
    imagePath: string | null;
  }>;
}

interface ImageOptimizationSummary {
  policyVersion: string;
  totalItems: number;
  readyItems: number;
  readyOptimizedItems?: number;
  readyOriginalFallbackItems?: number;
  missingImageItems: number;
  invalidImageItems?: number;
  imageOptimizationDeferredItems?: number;
  largeImageWarnings?: number;
  originalTotalBytes: number;
  readyOriginalTotalBytes?: number;
  exportTotalBytes: number;
  bytesSaved: number;
  reductionPercent: number;
  fallbackOriginalTotalBytes?: number;
}

interface ExportResult {
  itemCount: number;
  excelDownloadUrl: string;
  zipDownloadUrl: string;
  exportDirRelative: string;
  imageOptimization?: ImageOptimizationSummary | null;
}

function formatExportBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '-';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

interface ProductExcelOrder {
  orderId: number;
  orderDate: string;
  orderTime: string | null;
  orderedAt: string;
  orderNo: string;
  productCount: number;
  trackingCount: number;
  totalQuantity: number;
  missingShortNameCount: number;
}

export default function ExportPage() {
  return <Suspense fallback={<div className="jc-page"><Loading /></div>}><ExportPageContent /></Suspense>;
}

function ExportPageContent() {
  const searchParams = useSearchParams();
  const [mode, setMode] = useState<ExportMode>(searchParams.get('mode') === 'product-excel' ? 'product-excel' : 'pdf');

  const changeMode = (next: ExportMode) => {
    const params = new URLSearchParams(window.location.search);
    if (next === 'product-excel') params.set('mode', next);
    else params.delete('mode');
    window.history.pushState(null, '', `${window.location.pathname}${params.size ? `?${params}` : ''}`);
    setMode(next);
  };

  const modeTabs = (
    <div className="mb-4 flex flex-wrap gap-2" data-testid="export-mode-tabs">
      <button type="button" onClick={() => changeMode('pdf')} data-testid="export-mode-pdf"
        className={'h-9 rounded-lg border px-3 text-sm font-semibold ' + (mode === 'pdf' ? 'border-[var(--accent-primary)] bg-[var(--bg-selected)] text-[var(--info)]' : 'border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]')}>
        PDF导出
      </button>
      <button type="button" onClick={() => changeMode('product-excel')} data-testid="export-mode-product-excel"
        className={'h-9 rounded-lg border px-3 text-sm font-semibold ' + (mode === 'product-excel' ? 'border-[var(--accent-primary)] bg-[var(--bg-selected)] text-[var(--info)]' : 'border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]')}>
        产品资料Excel
      </button>
    </div>
  );

  return mode === 'pdf'
    ? <PdfExportPanel modeTabs={modeTabs} />
    : <ProductExcelPanel initialOrderDate={searchParams.get('orderDate') ?? ''} modeTabs={modeTabs} />;
}

function PdfExportPanel({ modeTabs }: { modeTabs: ReactNode }) {
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [shipmentId, setShipmentId] = useState('');
  const [preview, setPreview] = useState<ExportPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportStage, setExportStage] = useState<string | null>(null);
  const [openingFolder, setOpeningFolder] = useState(false);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  useEffect(() => {
    fetch('/api/shipments?workflowStatus=all')
      .then((r) => r.json())
      .then((d) => {
        const list = d.items ?? [];
        setShipments(list);
        if (list.length > 0) setShipmentId(String(list[0].id));
      });
  }, []);

  useEffect(() => {
    if (!shipmentId) return;
    setLoading(true);
    setResult(null);
    setError(null);
    fetch(`/api/export/preview?shipmentId=${shipmentId}`)
      .then((r) => r.json())
      .then(setPreview)
      .finally(() => setLoading(false));
  }, [shipmentId]);

  const runExport = async () => {
    if (exporting) return;
    setExporting(true);
    setExportStage('正在生成 Excel…');
    setError(null);
    try {
      const res = await fetch('/api/export/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shipmentId: parseInt(shipmentId, 10) }),
      });
      setExportStage('正在整理图片并打包 ZIP…');
      const data = await res.json();
      if (data.error) {
        const msg = getActionErrorMessage(data.error, '导出失败');
        setError(msg);
        toast.error(msg);
      } else {
        setResult(data);
        toast.success(`导出完成：${data.itemCount} 件商品，Excel / ZIP 已可下载`);
      }
    } catch (err) {
      const msg = getActionErrorMessage(err, '导出失败');
      setError(msg);
      toast.error(msg);
    } finally {
      setExporting(false);
      setExportStage(null);
    }
  };

  const openFolder = async () => {
    if (!result?.exportDirRelative || openingFolder) return;
    setOpeningFolder(true);
    try {
      const res = await fetch('/api/export/open-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ exportDir: result.exportDirRelative }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) {
        toast.error(getActionErrorMessage(data.error, '无法打开导出文件夹'));
      } else {
        toast.success('导出文件夹已打开');
      }
    } catch (err) {
      toast.error(getActionErrorMessage(err, '无法打开导出文件夹'));
    } finally {
      setOpeningFolder(false);
    }
  };

  return (
    <div className="jc-page">
      <PageHeader
        title="导出"
        subtitle={exportStage ?? '导出已确认点货商品为 Live 导入包'}
        action={
          preview && preview.eligibleCount > 0 && preview.duplicateCodes.length === 0 ? (
            <Btn onClick={() => void runExport()} loading={exporting} loadingText="正在生成…">
              执行导出
            </Btn>
          ) : null
        }
      />
      {modeTabs}
      <div className="mb-4">
        <Select
          value={shipmentId}
          onChange={setShipmentId}
          className="min-w-72"
          aria-label="海运批次"
          data-testid="export-shipment-select"
          options={shipments.map((s) => ({
            value: String(s.id),
            label: formatShipmentOptionLabel(s.shipment_no, s.display_name, s.workflowStatus),
          }))}
        />
      </div>

      {error && (
        <Card className="mb-4 border-red-800/50 bg-red-950/20">
          <div className="text-sm text-red-300">{error}</div>
        </Card>
      )}

      {result && (
        <Card className="mb-4 border-emerald-800/50" data-testid="export-success-card">
          <div className="text-sm font-medium text-emerald-300">导出成功，共 {result.itemCount} 件商品</div>
          {result.imageOptimization ? (
            <div className="mt-3 space-y-1 text-sm text-[var(--text-secondary)]" data-testid="export-image-optimization-summary">
              <div className="font-medium text-[var(--text-primary)]">图片优化</div>
              <div>优化成功：{result.imageOptimization.readyOptimizedItems ?? result.imageOptimization.readyItems}</div>
              <div>使用原图：{result.imageOptimization.readyOriginalFallbackItems ?? 0}</div>
              <div>缺图待补：{result.imageOptimization.missingImageItems}</div>
              <div>
                无效图片：
                {result.imageOptimization.invalidImageItems ??
                  result.imageOptimization.imageOptimizationDeferredItems ??
                  0}
              </div>
              <div>可上传：{result.imageOptimization.readyItems}</div>
              <div>大图片提醒：{result.imageOptimization.largeImageWarnings ?? 0}</div>
              {(result.imageOptimization.readyOriginalFallbackItems ?? 0) > 0 && (
                <div className="text-amber-200" data-testid="export-original-fallback-message">
                  {result.imageOptimization.readyOriginalFallbackItems}{' '}
                  张图片未能进一步压缩，已安全使用原图，不影响导出或上传。
                </div>
              )}
              <div>
                READY 原始总大小：
                {formatExportBytes(
                  result.imageOptimization.readyOriginalTotalBytes ??
                    result.imageOptimization.originalTotalBytes,
                )}
              </div>
              <div>Export 总大小：{formatExportBytes(result.imageOptimization.exportTotalBytes)}</div>
              <div>
                实际压缩节省：{formatExportBytes(result.imageOptimization.bytesSaved)}（
                {result.imageOptimization.reductionPercent.toFixed(1)}%）
              </div>
              <div>Policy：{result.imageOptimization.policyVersion}</div>
            </div>
          ) : (
            <div className="mt-3 text-sm text-[var(--text-muted)]" data-testid="export-image-optimization-legacy">
              Legacy Export：未记录图片优化资料。
            </div>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <a
              href={result.excelDownloadUrl}
              className="inline-block"
              onClick={() => toast.info('Excel 下载已开始')}
            >
              <Btn variant="secondary">下载 Excel</Btn>
            </a>
            <a
              href={result.zipDownloadUrl}
              className="inline-block"
              onClick={() => toast.info('ZIP 下载已开始')}
            >
              <Btn variant="secondary">下载 ZIP</Btn>
            </a>
            <Btn variant="ghost" onClick={() => void openFolder()} loading={openingFolder} loadingText="打开中…">
              打开 Export 文件夹
            </Btn>
          </div>
        </Card>
      )}

      {loading ? (
        <Loading />
      ) : !preview || preview.eligibleCount === 0 ? (
        <Empty text="没有可导出的已确认商品" />
      ) : (
        <>
          <div className="mb-4 grid gap-3 md:grid-cols-3">
            <Card>
              <div className="text-xs text-[var(--text-muted)]">可导出</div>
              <div className="text-xl font-semibold text-[var(--info)]">{preview.eligibleCount}</div>
            </Card>
            <Card>
              <div className="text-xs text-[var(--text-muted)]">有图片</div>
              <div className="text-xl font-semibold text-[var(--text-primary)]">{preview.withImageCount}</div>
            </Card>
            <Card>
              <div className="text-xs text-[var(--text-muted)]">缺图片</div>
              <div className="text-xl font-semibold text-amber-300">{preview.missingImageCount}</div>
            </Card>
          </div>

          {preview.duplicateCodes.length > 0 && (
            <Card className="mb-4 border-amber-700/40 bg-amber-950/20">
              <div className="text-sm text-amber-200">存在重复商品编号，请先修正后再导出</div>
              <div className="mt-2 flex flex-wrap gap-2">
                {preview.duplicateCodes.map((code) => (
                  <Badge key={code} tone="warn">
                    {code}
                  </Badge>
                ))}
              </div>
            </Card>
          )}

          {preview.missingSellingPriceCount > 0 ? (
            <div data-testid="export-missing-selling-price">
              <Card className="mb-4 border-amber-700/40 bg-amber-950/20">
                <div className="text-sm text-amber-200">
                  还有{preview.missingSellingPriceCount}件商品未填写卖价，导出的卖价栏将留空。
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {preview.missingSellingPriceCodes.map((code) => (
                    <Badge key={code} tone="warn">
                      {code}
                    </Badge>
                  ))}
                </div>
              </Card>
            </div>
          ) : (
            <div data-testid="export-selling-price-complete">
              <Card className="mb-4 border-emerald-800/40 bg-emerald-950/10">
                <div className="text-sm text-emerald-300">卖价已填写完整</div>
              </Card>
            </div>
          )}

          <Card className="overflow-x-auto p-0">
            <table>
              <thead>
                <tr>
                  <th>商品编号</th>
                  <th>直播名称</th>
                  <th>数量</th>
                  <th>本钱价</th>
                  <th>卖价</th>
                  <th>图片</th>
                </tr>
              </thead>
              <tbody>
                {preview.items.map((item) => (
                  <tr
                    key={item.productCode}
                    data-testid={`export-preview-row-${item.productCode}`}
                    className={item.sellingPriceMyr == null ? 'bg-amber-950/10' : undefined}
                  >
                    <td className="font-mono">{item.productCode}</td>
                    <td>{item.shortName}</td>
                    <td>{item.quantity}</td>
                    <td className="font-mono">{item.unitCostMyr.toFixed(2)}</td>
                    <td className="font-mono" data-testid={`export-selling-price-${item.productCode}`}>
                      {item.sellingPriceMyr == null ? '未填写' : item.sellingPriceMyr.toFixed(2)}
                    </td>
                    <td>{item.imagePath ? '有' : '无'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}
    </div>
  );
}

interface GoogleSheetsStatus {
  oauthConfigured: boolean;
  oauthTokenStored?: boolean;
  authMode?: 'service_account' | 'oauth' | 'fake' | 'none';
  connected: boolean;
  fakeMode?: boolean;
  serviceAccountImported?: boolean;
  serviceAccountActive?: boolean;
  credentialStatus?: 'not_imported' | 'imported' | 'verified' | 'invalid';
  connectionStatus?: 'untested' | 'connected' | 'permission_denied' | 'viewer_only' | 'worksheet_missing' | 'header_mismatch' | 'test_failed' | 'credential_invalid';
  serviceAccountEmail?: string | null;
  serviceAccountProjectId?: string | null;
  connectedEmail: string | null;
  spreadsheetId: string | null;
  spreadsheetTitle: string | null;
  spreadsheetUrl: string | null;
  visibleSheet: string;
  managementNote?: string;
}

interface GoogleSheetsPreviewItem {
  orderId: number;
  orderNo: string;
  orderDate: string;
  orderTime: string | null;
  orderedAt: string;
  status:
    | 'NEW'
    | 'SKIPPED_EXISTING'
    | 'CHANGED_REVIEW_REQUIRED'
    | 'MISSING_VISIBLE_REUPLOAD'
    | 'LOG_REPAIR'
    | 'PARTIAL_REVIEW_REQUIRED'
    | 'AMBIGUOUS_NEEDS_REVIEW'
    | 'PRE_CUTOFF_EXCLUDED';
  changedFields?: string[];
  estimatedRows: number;
}

interface GoogleSheetsPreview {
  previewId: string;
  planFingerprint: string;
  spreadsheetId: string;
  spreadsheetTitle: string;
  visibleSheet: string;
  selectedCount: number;
  estimatedDataRows: number;
  newCount: number;
  skippedCount: number;
  changedCount: number;
  missingVisibleCount?: number;
  logRepairCount?: number;
  partialCount?: number;
  ambiguousCount?: number;
  items: GoogleSheetsPreviewItem[];
}

interface GoogleSheetsSyncResult {
  status: string;
  uploadedOrders: number;
  uploadedRows: number;
  updatedOrders: number;
  updatedRows: number;
  skippedOrders: number;
  changedNotUpdated: number;
  missingRestoredOrders?: number;
  missingRestoredRows?: number;
  logRepairedOrders?: number;
  ambiguousOrders?: number;
  failedOrders: number;
  writeUnverified: boolean;
  message: string;
}

interface RecentSevenDayPreview {
  range: {
    start: string;
    endInclusive: string;
    endExclusive: string;
    timeZone: 'Asia/Kuala_Lumpur';
  };
  spreadsheetTitle: string;
  visibleSheet: string;
  eligibleOrders: number;
  existingOrders: number;
  pendingOrders: number;
  pendingRows: number;
  lastEffectiveSheetDate: string | null;
  hasExistingBusinessRows: boolean;
  pendingDateLabels: number;
  pendingDateSeparators: number;
  pendingAppendRows: number;
  pendingDates: string[];
  planFingerprint: string;
  items: Array<{
    orderId: number;
    orderNo: string;
    orderDate: string;
    orderTime: string | null;
    productRows: number;
    displayedDate: string;
    includesDateSeparator: boolean;
    status: 'SHEET_ORDER_EXISTS_SKIP_ENTIRE_ORDER' | 'READY_TO_INSERT';
  }>;
}

interface RecentSevenDayUploadResult {
  status: string;
  range: RecentSevenDayPreview['range'];
  eligibleOrders: number;
  skippedOrders: number;
  uploadedOrders: number;
  uploadedRows: number;
  failedOrUnconfirmedOrders: number;
  eligibleOrderNos: string[];
  skippedOrderNos: string[];
  uploadedOrderNos: string[];
  failedOrderNos: string[];
  confirmedByReadbackOrderNos: string[];
  failureStage: 'READ_BASELINE' | 'WRITE_REQUEST' | 'POST_WRITE_READBACK' | 'STRICT_LAYOUT_VALIDATION' | 'SNAPSHOT_MISMATCH' | null;
  failureCode: string | null;
  failureHttpStatus: number | null;
  diagnostics: Array<{
    orderNo: string | null;
    failureStage: 'READ_BASELINE' | 'WRITE_REQUEST' | 'POST_WRITE_READBACK' | 'STRICT_LAYOUT_VALIDATION' | 'SNAPSHOT_MISMATCH';
    code: string;
    httpStatus: number | null;
    confirmedByReadback: boolean;
  }>;
  message: string;
}

const RECENT_FAILURE_STAGE_LABELS: Record<
  Exclude<RecentSevenDayUploadResult['failureStage'], null>,
  string
> = {
  READ_BASELINE: '读取上传基线失败',
  WRITE_REQUEST: 'Google 写入请求失败',
  POST_WRITE_READBACK: '写入后读取失败',
  STRICT_LAYOUT_VALIDATION: 'Sheet 严格布局不一致',
  SNAPSHOT_MISMATCH: '业务 snapshot 不一致',
};

interface RecentSevenDayJob {
  jobId: string;
  state: 'RUNNING' | 'COMPLETED' | 'FAILED';
  progress: {
    current: number;
    total: number;
    orderNo: string | null;
    quotaBackoff: {
      stage: 'READ_BASELINE' | 'POST_WRITE_READBACK';
      retry: number;
      maxRetries: number;
      delayMs: number;
    } | null;
  };
  result: RecentSevenDayUploadResult | null;
  error: string | null;
}

function ProductExcelPanel({ initialOrderDate, modeTabs }: { initialOrderDate: string; modeTabs: ReactNode }) {
  const [orderDate, setOrderDate] = useState(initialOrderDate);
  const [orders, setOrders] = useState<ProductExcelOrder[] | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [sheetsStatus, setSheetsStatus] = useState<GoogleSheetsStatus | null>(null);
  const [sheetUrlInput, setSheetUrlInput] = useState('');
  const [sheetsBusy, setSheetsBusy] = useState<string | null>(null);
  const [sheetsError, setSheetsError] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [preview, setPreview] = useState<GoogleSheetsPreview | null>(null);
  const [confirmationRequestId, setConfirmationRequestId] = useState<string | null>(null);
  const [updateOrderIds, setUpdateOrderIds] = useState<Set<number>>(new Set());
  const [syncResult, setSyncResult] = useState<GoogleSheetsSyncResult | null>(null);
  const [recentPreviewOpen, setRecentPreviewOpen] = useState(false);
  const [recentPreview, setRecentPreview] = useState<RecentSevenDayPreview | null>(null);
  const [recentProgress, setRecentProgress] = useState<RecentSevenDayJob['progress']>({
    current: 0,
    total: 0,
    orderNo: null,
    quotaBackoff: null,
  });
  const [recentResult, setRecentResult] = useState<RecentSevenDayUploadResult | null>(null);
  const serviceAccountFileRef = useRef<HTMLInputElement>(null);
  const recentPreservedSelectionRef = useRef<Set<number>>(new Set());
  const toast = useToast();
  const toastRef = useRef(toast);

  useEffect(() => {
    toastRef.current = toast;
  }, [toast]);

  const invalidatePreviewScope = useCallback(() => {
    setPreview(null);
    setPreviewOpen(false);
    setConfirmationRequestId(null);
    setSyncResult(null);
    setUpdateOrderIds(new Set());
  }, []);

  const updateOrderDateUrl = useCallback((date: string) => {
    const params = new URLSearchParams(window.location.search);
    params.set('mode', 'product-excel');
    if (date) params.set('orderDate', date); else params.delete('orderDate');
    window.history.pushState(null, '', `${window.location.pathname}?${params}`);
  }, []);

  const loadSheetsStatus = useCallback(async () => {
    try {
      const response = await fetch('/api/google-sheets/status');
      const data = await response.json().catch(() => ({})) as GoogleSheetsStatus & { error?: string; data?: GoogleSheetsStatus };
      const status = (data as { data?: GoogleSheetsStatus }).data ?? data;
      if (!response.ok || (data as { error?: string }).error) return;
      setSheetsStatus(status);
      if (status.spreadsheetUrl) setSheetUrlInput(status.spreadsheetUrl);
    } catch {
      // Google Sheets is optional; Excel must keep working.
    }
  }, []);

  const loadOrders = useCallback(async (date: string) => {
    if (!date) return;
    setLoading(true);
    setSelected(new Set());
    try {
      const response = await fetch(`/api/export/order-products/orders?orderDate=${encodeURIComponent(date)}`);
      const data = await response.json().catch(() => ({})) as { items?: ProductExcelOrder[]; error?: string };
      if (!response.ok || data.error) throw new Error(data.error ?? '查询订单失败');
      setOrders(data.items ?? []);
    } catch (error) {
      setOrders(null);
      toastRef.current.error(getActionErrorMessage(error, '查询订单失败'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialOrderDate) void loadOrders(initialOrderDate);
  }, [initialOrderDate, loadOrders]);

  useEffect(() => {
    void loadSheetsStatus();
  }, [loadSheetsStatus]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === 'jc-google-sheets-oauth') void loadSheetsStatus();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [loadSheetsStatus]);

  const visibleIds = useMemo(() => (orders ?? []).map((order) => order.orderId), [orders]);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
  const canUploadSheets = !!sheetsStatus?.connected
    && !!sheetsStatus.spreadsheetId
    && selected.size > 0
    && !sheetsBusy;
  const recentConnectionTested = sheetsStatus?.serviceAccountActive
    ? sheetsStatus.connectionStatus === 'connected'
    : !!sheetsStatus?.spreadsheetTitle;
  const canUploadRecentSevenDays = !!sheetsStatus?.connected
    && recentConnectionTested
    && !!sheetsStatus.spreadsheetId
    && !sheetsBusy;

  const changeDate = (next: string) => {
    setOrderDate(next);
    setOrders(null);
    setSelected(new Set());
    invalidatePreviewScope();
    updateOrderDateUrl(next);
  };

  const download = async () => {
    if (!orderDate || selected.size === 0 || downloading) return;
    setDownloading(true);
    try {
      const response = await fetch('/api/export/order-products/excel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderDate, orderIds: [...selected] }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(data.error ?? '导出产品资料 Excel 失败');
      }
      const blob = await response.blob();
      const href = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = href;
      link.download = `产品资料_${orderDate}_${selected.size}个订单.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(href);
      setSelected(new Set());
      toast.success('产品资料 Excel 下载已开始');
    } catch (error) {
      toast.error(getActionErrorMessage(error, '导出产品资料 Excel 失败'));
    } finally {
      setDownloading(false);
    }
  };

  const connectGoogle = async () => {
    setSheetsBusy('connect');
    setSheetsError(null);
    try {
      const response = await fetch('/api/google-sheets/oauth/start', { method: 'POST' });
      const data = await response.json().catch(() => ({})) as { authorizationUrl?: string; error?: string; data?: { authorizationUrl?: string } };
      const url = data.data?.authorizationUrl ?? data.authorizationUrl;
      if (!response.ok || data.error || !url) throw new Error(data.error ?? '无法开始 Google 授权');
      window.open(url, 'jc-google-oauth', 'width=520,height=720');
      toast.success('已打开 Google 授权页面');
    } catch (error) {
      setSheetsError(getActionErrorMessage(error, '连接 Google 失败'));
    } finally {
      setSheetsBusy(null);
    }
  };

  const importServiceAccount = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setSheetsBusy('service-account');
    setSheetsError(null);
    try {
      const formData = new FormData();
      formData.append('credential', file, file.name);
      const response = await fetch('/api/google-sheets/service-account', {
        method: 'POST',
        body: formData,
      });
      const data = await response.json().catch(() => ({})) as { error?: string; message?: string };
      if (!response.ok || data.error) throw new Error(data.error ?? '导入服务账号凭证失败');
      await loadSheetsStatus();
      toast.success(data.message ?? '服务账号凭证已导入');
      invalidatePreviewScope();
    } catch (error) {
      setSheetsError(getActionErrorMessage(error, '导入服务账号凭证失败'));
      await loadSheetsStatus();
    } finally {
      setSheetsBusy(null);
    }
  };

  const saveSheetLink = async () => {
    setSheetsBusy('save-link');
    setSheetsError(null);
    try {
      const response = await fetch('/api/google-sheets/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spreadsheetUrl: sheetUrlInput }),
      });
      const data = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok || data.error) throw new Error(data.error ?? '保存链接失败');
      await loadSheetsStatus();
      toast.success('目标 Google Sheet 已保存');
      invalidatePreviewScope();
    } catch (error) {
      setSheetsError(getActionErrorMessage(error, '保存链接失败'));
    } finally {
      setSheetsBusy(null);
    }
  };

  const testConnection = async () => {
    setSheetsBusy('test');
    setSheetsError(null);
    try {
      const response = await fetch('/api/google-sheets/test-connection', { method: 'POST' });
      const data = await response.json().catch(() => ({})) as { error?: string; message?: string; data?: { message?: string } };
      if (!response.ok || data.error) throw new Error(data.error ?? '测试连接失败');
      toast.success(data.data?.message ?? data.message ?? '连接正常');
      await loadSheetsStatus();
    } catch (error) {
      setSheetsError(getActionErrorMessage(error, '测试连接失败'));
    } finally {
      setSheetsBusy(null);
    }
  };

  const disconnectGoogle = async () => {
    setSheetsBusy('disconnect');
    setSheetsError(null);
    try {
      const response = await fetch('/api/google-sheets/disconnect', { method: 'POST' });
      const data = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok || data.error) throw new Error(data.error ?? '断开失败');
      await loadSheetsStatus();
      toast.success('已断开 Google 账号');
      invalidatePreviewScope();
    } catch (error) {
      setSheetsError(getActionErrorMessage(error, '断开失败'));
    } finally {
      setSheetsBusy(null);
    }
  };

  const openPreview = async () => {
    if (!canUploadSheets || !orderDate) return;
    setSheetsBusy('preview');
    setSheetsError(null);
    setSyncResult(null);
    setConfirmationRequestId(null);
    try {
      const response = await fetch('/api/google-sheets/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderDate, orderIds: [...selected] }),
      });
      const data = await response.json().catch(() => ({})) as { error?: string; data?: GoogleSheetsPreview } & GoogleSheetsPreview;
      const payload = data.data ?? data;
      if (!response.ok || data.error) throw new Error(data.error ?? '预览失败');
      if (!payload.previewId || !payload.planFingerprint) {
        throw new Error('预览响应缺少计划标识，请重试');
      }
      setPreview(payload);
      setUpdateOrderIds(new Set());
      setConfirmationRequestId(null);
      setPreviewOpen(true);
    } catch (error) {
      setSheetsError(getActionErrorMessage(error, '预览失败'));
    } finally {
      setSheetsBusy(null);
    }
  };

  const confirmSync = async () => {
    if (!preview || !orderDate || sheetsBusy === 'sync') return;
    if (!preview.previewId || !preview.planFingerprint) {
      setSheetsError('预览已失效，请重新预览');
      return;
    }
    setSheetsBusy('sync');
    setSheetsError(null);
    const activeConfirmationId = confirmationRequestId ?? (
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `confirm-${Date.now()}-${Math.random().toString(16).slice(2)}`
    );
    if (!confirmationRequestId) setConfirmationRequestId(activeConfirmationId);
    try {
      const response = await fetch('/api/google-sheets/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderDate,
          orderIds: [...selected],
          updateOrderIds: [...updateOrderIds],
          previewId: preview.previewId,
          planFingerprint: preview.planFingerprint,
          confirmationRequestId: activeConfirmationId,
        }),
      });
      const data = await response.json().catch(() => ({})) as { error?: string; data?: GoogleSheetsSyncResult } & GoogleSheetsSyncResult;
      const payload = data.data ?? data;
      if (!response.ok || data.error) throw new Error(data.error ?? '同步失败');
      setSyncResult(payload);
      toast.success(payload.message || '同步完成');
    } catch (error) {
      setSheetsError(getActionErrorMessage(error, '同步失败'));
    } finally {
      setSheetsBusy(null);
    }
  };

  const openRecentSevenDayPreview = async () => {
    if (!canUploadRecentSevenDays) return;
    recentPreservedSelectionRef.current = new Set(selected);
    setSheetsBusy('recent-preview');
    setSheetsError(null);
    setRecentResult(null);
    setRecentProgress({ current: 0, total: 0, orderNo: null, quotaBackoff: null });
    try {
      const response = await fetch('/api/google-sheets/recent-seven-days/preview', { method: 'POST' });
      const data = await response.json().catch(() => ({})) as RecentSevenDayPreview & { error?: string };
      if (!response.ok || data.error) throw new Error(data.error ?? '最近 7 天预览失败');
      setRecentPreview(data);
      setRecentPreviewOpen(true);
    } catch (error) {
      setSheetsError(getActionErrorMessage(error, '最近 7 天预览失败'));
    } finally {
      setSelected(new Set(recentPreservedSelectionRef.current));
      setSheetsBusy(null);
    }
  };

  const confirmRecentSevenDayUpload = async () => {
    if (!recentPreview || recentPreview.pendingOrders === 0 || sheetsBusy) return;
    setSheetsBusy('recent-upload');
    setSheetsError(null);
    setRecentResult(null);
    try {
      const startResponse = await fetch('/api/google-sheets/recent-seven-days/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planFingerprint: recentPreview.planFingerprint }),
      });
      const started = await startResponse.json().catch(() => ({})) as RecentSevenDayJob & { error?: string };
      if (!startResponse.ok || started.error || !started.jobId) {
        throw new Error(started.error ?? '无法开始最近 7 天上传');
      }
      let job = started;
      while (job.state === 'RUNNING') {
        setRecentProgress(job.progress);
        await new Promise((resolve) => window.setTimeout(resolve, 350));
        const statusResponse = await fetch(
          `/api/google-sheets/recent-seven-days/status?jobId=${encodeURIComponent(job.jobId)}`,
          { cache: 'no-store' },
        );
        const status = await statusResponse.json().catch(() => ({})) as RecentSevenDayJob & { error?: string };
        if (!statusResponse.ok || status.error) throw new Error(status.error ?? '读取上传进度失败');
        job = status;
      }
      setRecentProgress(job.progress);
      if (job.state === 'FAILED' || !job.result) {
        throw new Error(job.error ?? '最近 7 天上传失败');
      }
      setRecentResult(job.result);
      if (job.result.failedOrUnconfirmedOrders > 0) toast.warning(job.result.message);
      else toast.success(job.result.message);
    } catch (error) {
      setSheetsError(getActionErrorMessage(error, '最近 7 天上传失败'));
    } finally {
      setSelected(new Set(recentPreservedSelectionRef.current));
      setSheetsBusy(null);
    }
  };

  return (
    <div className="jc-page">
      <PageHeader title="导出" subtitle="按真实下单日期选择订单并导出产品资料" />
      {modeTabs}
      <Card className="mb-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="min-w-[190px] flex-1 text-sm text-[var(--text-secondary)]">下单日期
            <Input type="date" value={orderDate} onChange={changeDate} className="mt-1" data-testid="product-excel-order-date" />
          </label>
          <Btn onClick={() => { invalidatePreviewScope(); void loadOrders(orderDate); }} disabled={!orderDate || loading} loading={loading} loadingText="查询中…" data-testid="product-excel-query">查询订单</Btn>
          {orders && <span className="pb-2 text-sm text-[var(--text-muted)]">当前显示 {orders.length} 个订单｜排序：下单时间从旧到新</span>}
        </div>
      </Card>

      <Card className="mb-4">
        <div data-testid="google-sheets-settings">
        <div className="mb-2 text-sm font-semibold text-[var(--text-primary)]">Google Sheets 设置</div>
          <div className="space-y-3 text-sm text-[var(--text-secondary)]">
            <div className="grid gap-2 sm:grid-cols-2">
              <div data-testid="google-sheets-auth-mode">
                Google Sheets 连接方式：{sheetsStatus?.serviceAccountActive
                  ? '服务账号'
                  : sheetsStatus?.authMode === 'oauth' || sheetsStatus?.authMode === 'fake'
                    ? '旧 OAuth（备用）'
                    : sheetsStatus?.serviceAccountImported
                      ? '服务账号（等待测试）'
                      : '尚未连接'}
              </div>
              <div data-testid="google-sheets-credential-state">
                凭证状态：{sheetsStatus?.credentialStatus === 'verified'
                  ? '已验证'
                  : sheetsStatus?.credentialStatus === 'imported'
                    ? '已导入，尚未测试'
                    : sheetsStatus?.credentialStatus === 'invalid'
                      ? '无效'
                      : '未导入'}
              </div>
              <div className="min-w-0 break-all" data-testid="google-sheets-service-account-email">
                服务账号：{sheetsStatus?.serviceAccountEmail ?? '未导入'}
              </div>
              <div data-testid="google-sheets-connection-detail">
                连接状态：{sheetsStatus?.connectionStatus === 'connected'
                  ? '已连接'
                  : sheetsStatus?.connectionStatus === 'permission_denied'
                    ? '权限不足'
                    : sheetsStatus?.connectionStatus === 'viewer_only'
                      ? '只有查看权限'
                      : sheetsStatus?.connectionStatus === 'worksheet_missing'
                        ? '分页缺失'
                        : sheetsStatus?.connectionStatus === 'header_mismatch'
                          ? '标题不一致'
                          : sheetsStatus?.connectionStatus === 'test_failed'
                            ? '测试未通过'
                        : sheetsStatus?.connectionStatus === 'credential_invalid'
                          ? '凭证失效'
                          : '未测试'}
              </div>
            </div>
            <div data-testid="google-sheets-connection-state">
              Google：{sheetsStatus?.connected ? `已连接${sheetsStatus.connectedEmail ? `（${sheetsStatus.connectedEmail}）` : ''}` : '未连接'}
            </div>
            <div>目标分页：{sheetsStatus?.visibleSheet || 'JC产品资料'}</div>
            {sheetsStatus?.spreadsheetTitle && <div data-testid="google-sheets-title">Spreadsheet：{sheetsStatus.spreadsheetTitle}</div>}
            <label className="block">Google Sheets link
              <Input value={sheetUrlInput} onChange={setSheetUrlInput} className="mt-1" data-testid="google-sheets-url-input" placeholder="https://docs.google.com/spreadsheets/d/..." />
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                ref={serviceAccountFileRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(event) => void importServiceAccount(event)}
                data-testid="google-sheets-service-account-file"
              />
              <Btn
                onClick={() => serviceAccountFileRef.current?.click()}
                loading={sheetsBusy === 'service-account'}
                data-testid="google-sheets-import-service-account"
              >
                {sheetsStatus?.serviceAccountImported ? '更换凭证' : '导入服务账号凭证'}
              </Btn>
              {!sheetsStatus?.connected && !sheetsStatus?.serviceAccountImported && sheetsStatus?.oauthConfigured && (
                <Btn variant="secondary" onClick={() => void connectGoogle()} loading={sheetsBusy === 'connect'} data-testid="google-sheets-connect">使用旧 OAuth</Btn>
              )}
              {sheetsStatus?.connected && (
                <Btn variant="ghost" onClick={() => void disconnectGoogle()} loading={sheetsBusy === 'disconnect'} data-testid="google-sheets-disconnect">断开连接</Btn>
              )}
              <Btn variant="secondary" onClick={() => void saveSheetLink()} disabled={!sheetsStatus?.connected && !sheetsStatus?.serviceAccountImported} loading={sheetsBusy === 'save-link'} data-testid="google-sheets-save-link">保存表格链接</Btn>
              <Btn variant="secondary" onClick={() => void testConnection()} disabled={(!sheetsStatus?.connected && !sheetsStatus?.serviceAccountImported) || !sheetsStatus?.spreadsheetId} loading={sheetsBusy === 'test'} data-testid="google-sheets-test">测试连接</Btn>
            </div>
            <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] p-3">
              <div className="mb-2 font-medium text-[var(--text-primary)]">PDF 产品资料快速上传</div>
              <p className="mb-3 text-xs text-[var(--text-muted)]">
                上传最近 7 个 Malaysia 日历日内，已由现有 PDF 导入流程成功读取并会显示在本页面的产品资料；不是上传 PDF 附件。
              </p>
              <Btn
                onClick={() => void openRecentSevenDayPreview()}
                disabled={!canUploadRecentSevenDays}
                loading={sheetsBusy === 'recent-preview'}
                loadingText="正在检查…"
                data-testid="google-sheets-recent-seven-days"
              >
                上传最近 7 天 PDF 资料
              </Btn>
              {!canUploadRecentSevenDays && (
                <span className="ml-2 text-xs text-[var(--warning)]">请先完成 Google Sheets 连接测试。</span>
              )}
            </div>
            <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 text-xs text-[var(--text-muted)]">
              建议使用 Service Account 建立长期连接。请把目标 Google Sheet 分享给上方服务账号邮箱并设为“编辑者”。凭证验证成功后，请自行删除 Downloads 中的原始 JSON。
              {!sheetsStatus?.serviceAccountImported && !sheetsStatus?.connected && (
                <span className="mt-1 block text-[var(--warning)]">旧 OAuth 已失效时，请导入 Google Service Account 凭证，不需要反复登录 Google。</span>
              )}
            </div>
            {sheetsStatus?.managementNote && <div className="text-xs text-[var(--text-muted)]">{sheetsStatus.managementNote}</div>}
          </div>
        {sheetsError && <div className="mt-2 text-sm text-red-300" data-testid="google-sheets-error">{sheetsError}</div>}
        </div>
      </Card>

      {loading ? <Loading /> : orders == null ? <Empty text={orderDate ? '点击查询订单以查看订单' : '请选择下单日期以查看订单'} /> : orders.length === 0 ? <Empty text="该日期没有订单" /> : <>
        <label className="mb-2 flex items-center gap-2 text-sm text-[var(--text-muted)]"><input type="checkbox" className="jc-checkbox" checked={allVisibleSelected} onChange={() => { invalidatePreviewScope(); setSelected(allVisibleSelected ? new Set() : new Set(visibleIds)); }} data-testid="product-excel-select-visible" />选择当前筛选结果</label>
        <Card className="overflow-x-auto p-0" data-testid="product-excel-order-table"><table className="min-w-full"><thead><tr><th>选择</th><th>下单日期／时间</th><th>订单单号</th><th className="text-right">商品数量</th><th className="text-right">Tracking数量</th><th className="text-right">总采购数量</th></tr></thead><tbody>{orders.map((order) => <tr key={order.orderId} data-testid={`product-excel-order-${order.orderId}`}><td><input type="checkbox" className="jc-checkbox" aria-label={`选择订单 ${order.orderNo}`} checked={selected.has(order.orderId)} onChange={() => { invalidatePreviewScope(); setSelected((current) => { const next = new Set(current); if (next.has(order.orderId)) next.delete(order.orderId); else next.add(order.orderId); return next; }); }} /></td><td className="whitespace-nowrap font-mono"><span className="block">{order.orderDate}</span><span className="block text-xs text-[var(--text-muted)]" data-testid={`product-excel-order-time-${order.orderId}`}>{order.orderTime ?? '时间缺失'}</span></td><td className="max-w-72 break-all font-mono">{order.orderNo}</td><td className="text-right tabular-nums">{order.productCount}</td><td className="text-right tabular-nums">{order.trackingCount}</td><td className="text-right tabular-nums">{order.totalQuantity}</td></tr>)}</tbody></table></Card>
      </>}
      {selected.size > 0 && <div className="fixed bottom-3 left-4 right-4 z-30 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-selected)] px-3 py-2 text-sm shadow-[var(--shadow-panel)] md:left-[248px]" data-testid="product-excel-bulk-action-bar"><span className="font-medium text-[var(--text-primary)]">已选择 {selected.size} 个订单</span><div className="flex gap-2"><Btn variant="secondary" onClick={() => void download()} loading={downloading} loadingText="生成中…" data-testid="product-excel-download">导出所选 Excel</Btn><Btn onClick={() => void openPreview()} disabled={!canUploadSheets} loading={sheetsBusy === 'preview'} loadingText="预览中…" data-testid="google-sheets-upload">上传到 Google Sheets</Btn><Btn variant="ghost" onClick={() => { invalidatePreviewScope(); setSelected(new Set()); }}>取消选择</Btn></div></div>}

      {previewOpen && preview && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4" data-testid="google-sheets-preview-modal">
          <Card className="max-h-[90vh] w-full max-w-2xl overflow-y-auto">
            <div className="mb-3 text-base font-semibold text-[var(--text-primary)]">确认上传到 Google Sheets</div>
            <div className="space-y-1 text-sm text-[var(--text-secondary)]" data-testid="google-sheets-preview-summary">
              <div>选中订单：{preview.selectedCount}</div>
              <div>预计资料行：{preview.estimatedDataRows}</div>
              <div>新订单：{preview.newCount}</div>
              <div>目标表缺失，准备补回：{preview.missingVisibleCount ?? 0}</div>
              <div>资料改变：{preview.changedCount}</div>
              <div>已存在跳过：{preview.skippedCount}</div>
              <div>早于 2026-08-15 可见历史边界：{preview.items.filter((item) => item.status === 'PRE_CUTOFF_EXCLUDED').length}</div>
              <div>同步记录待修复：{preview.logRepairCount ?? 0}</div>
              <div>需检查：{preview.ambiguousCount ?? 0}</div>
              <div>目标文件：{preview.spreadsheetTitle}</div>
              <div>目标分页：{preview.visibleSheet}</div>
            </div>
            <div className="mt-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] p-3" data-testid="google-sheets-preview-order">
              <div className="mb-2 text-sm font-medium text-[var(--text-primary)]">本次订单顺序（旧 → 新）</div>
              <ol className="space-y-1 text-xs text-[var(--text-secondary)]">
                {preview.items.map((item) => (
                  <li key={item.orderId} className="flex flex-wrap gap-x-2">
                    <span className="font-mono">{item.orderDate} {item.orderTime ?? '时间缺失'}</span>
                    <span className="break-all font-mono">{item.orderNo}</span>
                  </li>
                ))}
              </ol>
            </div>
            {preview.items.filter((item) => (
              item.status === 'CHANGED_REVIEW_REQUIRED' || item.status === 'PARTIAL_REVIEW_REQUIRED'
            )).length > 0 && (
              <div className="mt-3 space-y-2" data-testid="google-sheets-changed-list">
                <div className="text-sm font-medium text-[var(--warning)]">以下订单资料有变化或不完整（默认不更新）：</div>
                {preview.items.filter((item) => (
                  item.status === 'CHANGED_REVIEW_REQUIRED' || item.status === 'PARTIAL_REVIEW_REQUIRED'
                )).map((item) => (
                  <label key={item.orderId} className="flex items-start gap-2 text-sm text-[var(--text-secondary)]">
                    <input
                      type="checkbox"
                      className="jc-checkbox mt-0.5"
                      data-testid={`google-sheets-update-${item.orderId}`}
                      checked={updateOrderIds.has(item.orderId)}
                      onChange={() => {
                        setConfirmationRequestId(null);
                        setSyncResult(null);
                        setUpdateOrderIds((current) => {
                          const next = new Set(current);
                          if (next.has(item.orderId)) next.delete(item.orderId);
                          else next.add(item.orderId);
                          return next;
                        });
                      }}
                    />
                    <span>
                      {item.orderNo}
                      {item.changedFields?.length ? `（变化：${item.changedFields.join('、')}）` : ''}
                      <span className="block text-xs text-[var(--text-muted)]">
                        {item.status === 'PARTIAL_REVIEW_REQUIRED'
                          ? '资料不完整，勾选后安全替换该订单区块'
                          : '更新 Google Sheets 中的现有订单'}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            )}
            {preview.items.some((item) => item.status === 'AMBIGUOUS_NEEDS_REVIEW') && (
              <div className="mt-3 text-sm text-[var(--warning)]" data-testid="google-sheets-ambiguous-list">
                部分订单在可见表中出现重复区块，已标记需检查，不会自动写入。
              </div>
            )}
            {syncResult && (
              <div className="mt-3 rounded-lg border border-[var(--border-default)] p-3 text-sm" data-testid="google-sheets-sync-result">
                <div>新增成功：{syncResult.uploadedOrders} 个订单 / {syncResult.uploadedRows} 行</div>
                <div>缺失资料补回成功：{syncResult.missingRestoredOrders ?? 0} 个订单 / {syncResult.missingRestoredRows ?? 0} 行</div>
                <div>更新成功：{syncResult.updatedOrders} 个订单 / {syncResult.updatedRows} 行</div>
                <div>已存在跳过：{syncResult.skippedOrders} 个订单</div>
                <div>同步记录已修复：{syncResult.logRepairedOrders ?? 0} 个订单</div>
                <div>资料改变未更新：{syncResult.changedNotUpdated} 个订单</div>
                <div>需检查：{syncResult.ambiguousOrders ?? 0}</div>
                <div>失败：{syncResult.failedOrders}</div>
                <div>写入后无法确认：{syncResult.writeUnverified ? 1 : 0}</div>
                <div className="mt-1 text-[var(--text-muted)]">{syncResult.message}</div>
              </div>
            )}
            {sheetsError && <div className="mt-2 text-sm text-red-300">{sheetsError}</div>}
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <Btn variant="ghost" onClick={() => {
                setPreviewOpen(false);
                setSyncResult(null);
                setConfirmationRequestId(null);
                setPreview(null);
                setUpdateOrderIds(new Set());
              }} disabled={sheetsBusy === 'sync'}>关闭</Btn>
              {!syncResult && (
                <Btn onClick={() => void confirmSync()} loading={sheetsBusy === 'sync'} loadingText="正在上传…" data-testid="google-sheets-confirm-sync">确认上传</Btn>
              )}
            </div>
          </Card>
        </div>
      )}

      {recentPreviewOpen && recentPreview && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-3" data-testid="google-sheets-recent-modal">
          <Card className="max-h-[92vh] w-full max-w-2xl overflow-y-auto">
            <div className="mb-3 text-base font-semibold text-[var(--text-primary)]">确认上传最近 7 天 PDF 产品资料</div>
            <div className="space-y-1 text-sm text-[var(--text-secondary)]" data-testid="google-sheets-recent-summary">
              <div>Malaysia 日期范围：{recentPreview.range.start} 至 {recentPreview.range.endInclusive}</div>
              <div>符合当前页面资格的 PDF 订单：{recentPreview.eligibleOrders}</div>
              <div>Google Sheet 已存在，整单跳过：{recentPreview.existingOrders}</div>
              <div>准备新增订单：{recentPreview.pendingOrders}</div>
              <div>准备新增产品资料行：{recentPreview.pendingRows}</div>
              <div>当前 Sheet 最后有效日期：{recentPreview.lastEffectiveSheetDate ?? '无历史日期'}</div>
              <div>本次涉及日期：{recentPreview.pendingDates.length}</div>
              <div>本次会写入日期标签：{recentPreview.pendingDateLabels}</div>
              <div>本次会写入日期分隔空白行：{recentPreview.pendingDateSeparators}</div>
              <div>本次总插入行数：{recentPreview.pendingAppendRows}</div>
              <div>目标文件：{recentPreview.spreadsheetTitle}</div>
              <div>目标分页：{recentPreview.visibleSheet}</div>
              <div>新增顺序：本批按下单时间旧到新，逐单插入正确日期组；不会重排 Google Sheet 历史资料。</div>
            </div>
            {recentPreview.pendingOrders === 0 && !recentResult && (
              <div className="mt-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 text-sm text-[var(--text-secondary)]">
                最近 7 天符合条件的订单均已存在于 Google Sheet，无需上传。
              </div>
            )}
            {sheetsBusy === 'recent-upload' && (
              <div className="mt-3 rounded-lg border border-[var(--border-default)] p-3 text-sm" data-testid="google-sheets-recent-progress">
                正在上传：{recentProgress.current} / {recentProgress.total}
                {recentProgress.orderNo && <span className="ml-2 break-all font-mono">{recentProgress.orderNo}</span>}
                {recentProgress.quotaBackoff && (
                  <div className="mt-2 text-[var(--warning)]" data-testid="google-sheets-recent-quota-backoff">
                    Google Sheets API 配额暂时繁忙，正在等待重新确认…
                    {' '}阶段：{recentProgress.quotaBackoff.stage}
                    {' · '}重试 {recentProgress.quotaBackoff.retry} / {recentProgress.quotaBackoff.maxRetries}
                  </div>
                )}
              </div>
            )}
            {recentResult && (
              <div className="mt-3 rounded-lg border border-[var(--border-default)] p-3 text-sm" data-testid="google-sheets-recent-result">
                <div>最近 7 天日期范围：{recentResult.range.start} 至 {recentResult.range.endInclusive}</div>
                <div>符合当前页面资格的 PDF 订单：{recentResult.eligibleOrders}</div>
                <div>Google Sheet 已存在，整单跳过：{recentResult.skippedOrders}</div>
                <div>本次成功新增订单：{recentResult.uploadedOrders}</div>
                <div>本次新增产品资料行：{recentResult.uploadedRows}</div>
                <div>失败或未确认订单：{recentResult.failedOrUnconfirmedOrders}</div>
                <div className="mt-1 text-[var(--text-muted)]">{recentResult.message}</div>
                {recentResult.failureStage && recentResult.failureCode && (
                  <div className="mt-2 text-[var(--warning)]" data-testid="google-sheets-recent-failure-stage">
                    失败阶段：{RECENT_FAILURE_STAGE_LABELS[recentResult.failureStage]}
                    {' · '}{recentResult.failureCode}
                    {recentResult.failureHttpStatus != null && ` · HTTP ${recentResult.failureHttpStatus}`}
                  </div>
                )}
                {recentResult.diagnostics.some((entry) => entry.confirmedByReadback) && (
                  <details className="mt-2">
                    <summary>查看已由回读确认的写入响应异常</summary>
                    <div className="mt-1 space-y-1 font-mono text-xs">
                      {recentResult.diagnostics.filter((entry) => entry.confirmedByReadback).map((entry) => (
                        <div key={`${entry.orderNo}-${entry.code}`}>
                          {entry.orderNo ?? '最终验证'} · {entry.code}
                          {entry.httpStatus != null && ` · HTTP ${entry.httpStatus}`}
                          {' · 已由完整回读确认，不会重试'}
                        </div>
                      ))}
                    </div>
                  </details>
                )}
                {recentResult.skippedOrderNos.length > 0 && (
                  <details className="mt-2">
                    <summary>查看已存在并整单跳过的订单</summary>
                    <div className="mt-1 space-y-1 font-mono text-xs">
                      {recentResult.skippedOrderNos.map((orderNo) => (
                        <div key={orderNo}>{orderNo} — Google Sheet 已存在该订单编号，已整单跳过。</div>
                      ))}
                    </div>
                  </details>
                )}
                {recentResult.uploadedOrderNos.length > 0 && (
                  <details className="mt-2">
                    <summary>查看本次新增订单</summary>
                    <div className="mt-1 space-y-1 font-mono text-xs">
                      {recentResult.uploadedOrderNos.map((orderNo) => <div key={orderNo}>{orderNo}</div>)}
                    </div>
                  </details>
                )}
                {recentResult.failedOrderNos.length > 0 && (
                  <details className="mt-2" open>
                    <summary>查看失败或未确认订单</summary>
                    <div className="mt-1 space-y-1 font-mono text-xs text-[var(--warning)]">
                      {recentResult.failedOrderNos.map((orderNo) => <div key={orderNo}>{orderNo}</div>)}
                    </div>
                  </details>
                )}
              </div>
            )}
            {sheetsError && <div className="mt-2 text-sm text-red-300">{sheetsError}</div>}
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <Btn
                variant="ghost"
                onClick={() => {
                  setRecentPreviewOpen(false);
                  setRecentPreview(null);
                  setRecentResult(null);
                  setRecentProgress({ current: 0, total: 0, orderNo: null, quotaBackoff: null });
                }}
                disabled={sheetsBusy === 'recent-upload'}
              >
                关闭
              </Btn>
              {!recentResult && recentPreview.pendingOrders > 0 && (
                <Btn
                  onClick={() => void confirmRecentSevenDayUpload()}
                  loading={sheetsBusy === 'recent-upload'}
                  loadingText="正在上传…"
                  data-testid="google-sheets-recent-confirm"
                >
                  确认上传
                </Btn>
              )}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
