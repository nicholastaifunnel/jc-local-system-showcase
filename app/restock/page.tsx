'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import ImageModal from '@/components/ImageModal';
import ProductImageCell from '@/components/ProductImageCell';
import { useToast } from '@/components/ToastProvider';
import { Btn, Empty, Input, Loading, PageHeader, Select } from '@/components/ui';
import { useListContextRestoration } from '@/hooks/use-list-context-restoration';
import { getActionErrorMessage } from '@/lib/action-feedback';
import {
  filterRestockItems,
  formatRestockTargetShipmentLabel,
  summarizeRestockResult,
} from '@/lib/restock-ui';

type RestockTab = 'pending' | 'refunded';

interface RestockItem {
  linkId: number;
  sourceShipmentId: number;
  sourceShipmentNo: string;
  sourceShipmentName: string;
  receivingId: number;
  productId: number;
  shortName: string;
  originalName: string;
  originalSpec: string;
  orderNumber: string;
  quantity: number;
  receivedQuantity: number;
  referenceUnitCostMyr: number | null;
  productCode: string | null;
  receivingStatus: string;
  restockStatus: RestockTab | 'transferred';
  hasImage: boolean;
  imageUrl: string | null;
}

interface RestockImagePreview {
  linkId: number;
  src: string;
  alt: string;
}

interface Shipment {
  id: number;
  shipment_no: string;
  display_name: string;
  workflowStatus: string;
  imported_at: string;
  tracking_count: number;
}

interface ActionItem {
  linkId: number;
  productId: number | null;
  shortName: string | null;
  reason: string;
  targetReceivingId?: number;
}

interface TransferResult {
  succeeded: ActionItem[];
  skipped: ActionItem[];
  failed: ActionItem[];
  targetShipmentId: number;
  targetShipmentLabel: string | null;
}

export default function RestockPage() {
  return <Suspense fallback={<div className="jc-page"><Loading /></div>}><RestockPageContent /></Suspense>;
}

function RestockPageContent() {
  const searchParams = useSearchParams();
  const initialStatus = searchParams.get('status');
  const [status, setStatus] = useState<RestockTab>(initialStatus === 'refunded' ? 'refunded' : 'pending');
  const [query, setQuery] = useState(searchParams.get('q') ?? '');
  const [items, setItems] = useState<RestockItem[]>([]);
  const [counts, setCounts] = useState({ pending: 0, refunded: 0 });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<RestockImagePreview | null>(null);
  const [showTransfer, setShowTransfer] = useState(false);
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [targetShipmentId, setTargetShipmentId] = useState('');
  const [preflight, setPreflight] = useState<TransferResult | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const [barBounds, setBarBounds] = useState<{ left: number; width: number } | null>(null);
  const toast = useToast();
  const contextKey = `status=${status}&q=${query.trim()}`;

  const updateUrl = useCallback((updates: Record<string, string | null>) => {
    const params = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(updates)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    window.history.pushState(null, '', `${window.location.pathname}${params.size ? `?${params}` : ''}`);
  }, []);

  const flash = useCallback((message: string, tone: 'success' | 'error' | 'warning' | 'info') => {
    if (tone === 'success') toast.success(message);
    else if (tone === 'error') toast.error(message);
    else if (tone === 'warning') toast.warning(message);
    else toast.info(message);
  }, [toast]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`/api/restock?status=${status}`);
      const data = await response.json().catch(() => ({})) as {
        error?: string;
        items?: RestockItem[];
        counts?: { pending: number; refunded: number };
      };
      if (!response.ok || data.error) throw new Error(data.error ?? '读取补货列表失败');
      setItems(data.items ?? []);
      setCounts(data.counts ?? { pending: 0, refunded: 0 });
      setSelected((current) => new Set([...current].filter((id) => data.items?.some((item) => item.linkId === id))));
    } catch (error) {
      flash(getActionErrorMessage(error, '读取补货列表失败'), 'error');
    } finally {
      setLoading(false);
    }
  }, [flash, status]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!showTransfer) return;
    fetch('/api/shipments?workflowStatus=in_progress')
      .then((response) => response.json())
      .then((data) => {
        const list = (data.items ?? []) as Shipment[];
        setShipments(list);
        setTargetShipmentId((current) => list.some((shipment) => String(shipment.id) === current)
          ? current
          : list[0] ? String(list[0].id) : '');
      })
      .catch((error) => flash(getActionErrorMessage(error, '读取目标海运失败'), 'error'));
  }, [flash, showTransfer]);

  useEffect(() => {
    const node = pageRef.current;
    if (!node) return;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      setBarBounds({ left: rect.left, width: rect.width });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, []);

  const filteredItems = useMemo(() => filterRestockItems(items, query), [items, query]);

  useEffect(() => {
    if (preview && !filteredItems.some((item) => item.linkId === preview.linkId)) setPreview(null);
  }, [filteredItems, preview]);

  const visibleIds = useMemo(() => filteredItems.map((item) => item.linkId), [filteredItems]);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
  const { captureListContext } = useListContextRestoration({
    route: '/restock',
    contextKey,
    loaded: !loading && filteredItems.length > 0,
    itemSelector: '[data-list-anchor^="restock:"]',
  });

  const changeStatus = (next: RestockTab) => {
    captureListContext();
    setPreview(null);
    setStatus(next);
    setSelected(new Set());
    setPreflight(null);
    updateUrl({ status: next });
    window.scrollTo({ top: 0 });
  };

  const applyStatusAction = async (action: 'refund' | 'cancel_refund') => {
    if (selected.size === 0 || saving) return;
    setSaving(true);
    try {
      const response = await fetch('/api/restock/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ linkIds: [...selected], action }),
      });
      const data = await response.json().catch(() => ({})) as {
        error?: string; succeeded?: ActionItem[]; skipped?: ActionItem[]; failed?: ActionItem[];
      };
      if (!response.ok || data.error) throw new Error(data.error ?? '补货操作失败');
      const summary = summarizeRestockResult(data);
      flash(`${action === 'refund' ? '退款' : '取消退款'}完成：成功 ${summary.succeeded}，跳过 ${summary.skipped}，失败 ${summary.failed}`,
        summary.failed > 0 ? 'warning' : 'success');
      captureListContext();
      setSelected(new Set());
      await load();
    } catch (error) {
      flash(getActionErrorMessage(error, '补货操作失败'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const runPreflight = async () => {
    if (!targetShipmentId || selected.size === 0 || saving) return;
    setSaving(true);
    setPreflight(null);
    try {
      const response = await fetch('/api/restock/transfer/preflight', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ linkIds: [...selected], targetShipmentId: Number(targetShipmentId) }),
      });
      const data = await response.json().catch(() => ({})) as TransferResult & { error?: string };
      if (!response.ok || data.error) throw new Error(data.error ?? '带入预检失败');
      setPreflight(data);
    } catch (error) {
      flash(getActionErrorMessage(error, '带入预检失败'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const applyTransfer = async () => {
    if (!targetShipmentId || !preflight || preflight.succeeded.length === 0 || saving) return;
    setSaving(true);
    try {
      const response = await fetch('/api/restock/transfer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ linkIds: [...selected], targetShipmentId: Number(targetShipmentId) }),
      });
      const data = await response.json().catch(() => ({})) as TransferResult & { error?: string };
      if (!response.ok || data.error) throw new Error(data.error ?? '带入目标海运失败');
      flash(`带入完成：成功 ${data.succeeded.length}，跳过 ${data.skipped.length}，失败 ${data.failed.length}`,
        data.failed.length > 0 ? 'warning' : 'success');
      captureListContext();
      setShowTransfer(false);
      setPreflight(null);
      setSelected(new Set());
      await load();
    } catch (error) {
      flash(getActionErrorMessage(error, '带入目标海运失败'), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div ref={pageRef} className="jc-page">
      <PageHeader title="补货" subtitle="管理从点货转入的待补货与退款商品" />

      <div className="mb-3 flex flex-wrap gap-2" data-testid="restock-status-tabs">
        <button type="button" onClick={() => changeStatus('pending')} data-testid="restock-tab-pending"
          className={`h-9 rounded-lg border px-3 text-sm font-semibold ${status === 'pending' ? 'border-[var(--accent-primary)] bg-[var(--bg-selected)] text-[var(--info)]' : 'border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]'}`}>
          待处理 {counts.pending}
        </button>
        <button type="button" onClick={() => changeStatus('refunded')} data-testid="restock-tab-refunded"
          className={`h-9 rounded-lg border px-3 text-sm font-semibold ${status === 'refunded' ? 'border-[var(--accent-primary)] bg-[var(--bg-selected)] text-[var(--info)]' : 'border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]'}`}>
          已退款 {counts.refunded}
        </button>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3">
        <Input value={query} onChange={(value) => { setQuery(value); setSelected(new Set()); updateUrl({ q: value.trim() || null }); }}
          placeholder="商品名 / 订单号 / 来源海运 / 商品ID / Receiving ID" className="min-w-[280px] flex-1" data-testid="restock-search" />
        <Btn variant="ghost" onClick={() => { setQuery(''); setSelected(new Set()); updateUrl({ q: null }); }}>清除筛选</Btn>
        <span className="text-xs text-[var(--text-muted)]">当前显示 {filteredItems.length} / {items.length}</span>
      </div>

      {selected.size > 0 && barBounds && (
        <div className="fixed bottom-3 z-30 flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-selected)] px-3 py-2 text-sm shadow-[var(--shadow-panel)]"
          style={{ left: barBounds.left, width: barBounds.width }} data-testid="restock-bulk-action-bar">
          <span className="font-medium text-[var(--text-primary)]">已选择 {selected.size} 件</span>
          {status === 'pending' ? <>
            <Btn variant="secondary" disabled={saving} onClick={() => { setPreflight(null); setShowTransfer(true); }} data-testid="restock-open-transfer">带入海运批次</Btn>
            <Btn variant="secondary" disabled={saving} loading={saving} onClick={() => void applyStatusAction('refund')}>退款完成</Btn>
          </> : (
            <Btn variant="secondary" disabled={saving} loading={saving} onClick={() => void applyStatusAction('cancel_refund')}>取消退款</Btn>
          )}
          <Btn variant="ghost" onClick={() => setSelected(new Set())}>取消选择</Btn>
        </div>
      )}

      <div className={selected.size > 0 ? 'pb-20' : undefined}>
        {loading ? <Loading /> : filteredItems.length === 0 ? (
          <Empty text={status === 'pending' ? '暂无待处理补货商品' : '暂无已退款商品'} />
        ) : <>
          <label className="mb-2 flex items-center gap-2 text-sm text-[var(--text-muted)]">
            <input type="checkbox" className="jc-checkbox" checked={allVisibleSelected} onChange={() => setSelected(allVisibleSelected ? new Set() : new Set(visibleIds))} />
            选择当前筛选结果
          </label>
          <div className="space-y-2" data-testid="restock-table">
            <div className="restock-grid restock-table-header rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 py-2 text-xs font-semibold text-[var(--text-muted)]" data-testid="restock-table-header">
              <div />
              <div>图片</div>
              <div>商品资料</div>
              <div className="text-center">完整数量</div>
              <div className="text-center">已收数量</div>
              <div className="text-center">商品编号</div>
              <div className="text-center">补货状态</div>
            </div>
            {filteredItems.map((item) => (
              <article key={item.linkId} data-list-anchor={`restock:${item.linkId}`} data-testid={`restock-row-${item.linkId}`}
                className={`restock-grid min-h-[118px] rounded-lg border px-3 py-3 transition-colors hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] ${selected.has(item.linkId) ? 'border-[var(--accent-primary)] bg-[var(--bg-selected)]' : 'border-[var(--border-subtle)] bg-[var(--bg-panel)]'}`}>
                <div className="restock-checkbox-cell flex items-center justify-center">
                  <input type="checkbox" className="jc-checkbox" aria-label={`选择 ${item.shortName || item.originalName}`} checked={selected.has(item.linkId)}
                    onChange={() => setSelected((current) => { const next = new Set(current); if (next.has(item.linkId)) next.delete(item.linkId); else next.add(item.linkId); return next; })} />
                </div>
                <div className="restock-image-cell flex h-[96px] items-center justify-center" data-testid={`restock-image-cell-${item.linkId}`}>
                  <ProductImageCell
                    productId={item.productId}
                    hasImage={item.hasImage}
                    imageUrl={item.imageUrl}
                    size="lg"
                    draggable={false}
                    droppable={false}
                    disabled
                    previewLabel={`查看「${item.shortName || item.originalName}」大图`}
                    onPreview={(src) => setPreview({
                      linkId: item.linkId,
                      src,
                      alt: `${item.shortName || item.originalName} 大图`,
                    })}
                  />
                </div>
                <div className="restock-product-cell min-w-0 self-center" data-testid={`restock-product-info-${item.linkId}`}>
                  <div className="jc-receiving-product-name whitespace-normal break-words text-[var(--text-primary)]" data-testid={`restock-product-name-${item.linkId}`}>
                    {item.shortName || item.originalName}
                  </div>
                  <div className="mt-1 whitespace-normal break-words text-xs text-[var(--text-muted)]" data-testid={`restock-original-name-${item.linkId}`}>
                    商品全名：{item.originalName}
                  </div>
                  {item.originalSpec?.trim() && (
                    <div className="mt-0.5 whitespace-normal break-words text-xs text-[var(--text-secondary)]" data-testid={`restock-product-spec-${item.linkId}`}>
                      规格：{item.originalSpec}
                    </div>
                  )}
                  <div className="mt-1 flex min-w-0 flex-wrap gap-x-3 text-xs leading-5 text-[var(--text-secondary)]">
                    <span className="min-w-0 break-words">订单：{item.orderNumber || '—'}</span>
                    <span className="shrink-0">Product ID：{item.productId}</span>
                    <span className="shrink-0">Receiving ID：{item.receivingId}</span>
                  </div>
                  <div className="flex min-w-0 flex-wrap gap-x-3 text-xs leading-5 text-[var(--text-secondary)]">
                    <span className="min-w-0 break-words" title={`${item.sourceShipmentNo} ${item.sourceShipmentName}`}>来源：{item.sourceShipmentName || item.sourceShipmentNo}</span>
                    <span className="shrink-0">参考成本：{item.referenceUnitCostMyr == null ? '—' : `RM${item.referenceUnitCostMyr.toFixed(2)}`}</span>
                  </div>
                </div>
                <div className="restock-quantity-cell text-center font-mono text-base font-semibold tabular-nums text-[var(--text-primary)]" data-testid={`restock-quantity-${item.linkId}`}>
                  {item.quantity}
                </div>
                <div className="restock-received-cell text-center font-mono text-base font-semibold tabular-nums text-[var(--text-primary)]" data-testid={`restock-received-${item.linkId}`}>
                  {item.receivedQuantity}
                </div>
                <div className="restock-code-cell min-w-0 text-center" data-testid={`restock-code-${item.linkId}`}>
                  <div className={`break-words font-mono text-sm font-semibold tabular-nums ${item.productCode ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'}`}>
                    {item.productCode || '—'}
                  </div>
                  <div className="mt-1 text-xs text-[var(--text-muted)]">{item.receivingStatus === 'confirmed' ? '已点货' : '待点货'}</div>
                </div>
                <div className="restock-status-cell flex items-center justify-center" data-testid={`restock-status-${item.linkId}`}>
                  <span className={`inline-flex min-w-[68px] items-center justify-center rounded-md border px-2 py-1 text-xs font-medium ${item.restockStatus === 'pending' ? 'border-amber-800/50 bg-amber-950/25 text-amber-200' : 'border-slate-600/60 bg-slate-800/45 text-slate-300'}`}>
                    {item.restockStatus === 'pending' ? '待处理' : '已退款'}
                  </span>
                </div>
              </article>
            ))}
          </div>
        </>}
      </div>

      {preview && <ImageModal src={preview.src} alt={preview.alt} onClose={() => setPreview(null)} />}

      {showTransfer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/72 p-4 backdrop-blur-[1px]">
          <div className="jc-modal-panel max-h-[90vh] w-full max-w-2xl overflow-y-auto p-5" data-testid="restock-transfer-modal">
            <h2 className="text-lg font-semibold text-[var(--text-primary)]">带入指定海运</h2>
            <p className="mt-1 text-sm text-[var(--text-muted)]">明确选择一个未完成海运批次；系统不会自动匹配目标。</p>
            <div className="mt-4">
              <div className="mb-1 text-xs font-medium text-[var(--text-muted)]">目标海运批次</div>
              <Select value={targetShipmentId} onChange={(value) => { setTargetShipmentId(value); setPreflight(null); }}
                options={shipments.map((shipment) => ({
                  value: String(shipment.id),
                  label: formatRestockTargetShipmentLabel(shipment),
                }))}
                placeholder="请选择目标海运" className="w-full" data-testid="restock-target-shipment" />
            </div>
            {preflight && (
              <div className="mt-4 space-y-3 text-sm" data-testid="restock-preflight-result">
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3">
                  可带入 {preflight.succeeded.length} 件 · 跳过 {preflight.skipped.length} 件 · 失败 {preflight.failed.length} 件
                </div>
                {[...preflight.skipped, ...preflight.failed].length > 0 && (
                  <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-amber-800/40 bg-amber-950/20 p-3 text-amber-200">
                    {[...preflight.skipped, ...preflight.failed].map((item) => <div key={`${item.linkId}-${item.reason}`}>{item.shortName || `Link ${item.linkId}`}：{item.reason}</div>)}
                  </div>
                )}
              </div>
            )}
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <Btn variant="ghost" disabled={saving} onClick={() => { setShowTransfer(false); setPreflight(null); }}>取消</Btn>
              <Btn variant="secondary" loading={saving && !preflight} disabled={!targetShipmentId || saving} onClick={() => void runPreflight()}>执行预检</Btn>
              <Btn loading={saving && !!preflight} disabled={!preflight || preflight.succeeded.length === 0 || saving} onClick={() => void applyTransfer()} data-testid="restock-confirm-transfer">确认带入</Btn>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
