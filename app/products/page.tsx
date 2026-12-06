'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import ImageModal from '@/components/ImageModal';
import ProductDetailModal from '@/components/ProductDetailModal';
import ProductPoolRow, { type ProductPoolItem } from '@/components/ProductPoolRow';
import BundleModal from '@/components/BundleModal';
import { useProductImageSync } from '@/components/ProductImageCell';
import type { ProductImageState } from '@/components/ProductImageCell';
import { PageHeader, Card, Select, Input, Loading, Empty, Btn } from '@/components/ui';
import { formatShipmentOptionLabel } from '@/lib/receiving-ui';
import { useToast } from '@/components/ToastProvider';
import { useListContextRestoration } from '@/hooks/use-list-context-restoration';
import { buildProductsListContextKey } from '@/lib/list-context-restoration';
import type { QuantityEditSuccess } from '@/components/QuantityEditModal';

type WorkflowFilter = 'in_progress' | 'completed' | 'all';

interface ShipmentOption {
  id: number;
  shipment_no: string;
  display_name: string;
  workflowStatus?: string;
}

export default function ProductsPage() {
  return <Suspense fallback={<div className="jc-page"><Loading /></div>}><ProductsPageContent /></Suspense>;
}

function ProductsPageContent() {
  const searchParams = useSearchParams();
  const initialFilter = searchParams.get('tab');
  const [filter, setFilter] = useState(['pool', 'in_shipment', 'all'].includes(initialFilter ?? '') ? initialFilter! : 'pool');
  const [shipmentId, setShipmentId] = useState(searchParams.get('shipmentId') ?? '');
  const initialWorkflow = searchParams.get('workflow');
  const [workflowFilter, setWorkflowFilter] = useState<WorkflowFilter>(
    initialWorkflow === 'completed' || initialWorkflow === 'all' ? initialWorkflow : 'in_progress',
  );
  const [search, setSearch] = useState(searchParams.get('q') ?? '');
  const [shipments, setShipments] = useState<ShipmentOption[]>([]);
  const [items, setItems] = useState<ProductPoolItem[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<number | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [showBundle, setShowBundle] = useState(false);
  const [listRevision, setListRevision] = useState(0);
  const pageRef = useRef<HTMLDivElement>(null);
  const [barBounds, setBarBounds] = useState<{ left: number; width: number } | null>(null);
  const toast = useToast();

  const handleImageChange = useProductImageSync(setItems);
  const completedWriteHint = '海运批次已完成，请先重新开启';
  const contextKey = buildProductsListContextKey({
    filter,
    shipmentId,
    workflowFilter,
    search,
  });
  const { captureListContext } = useListContextRestoration({
    route: '/products',
    contextKey,
    loaded: !loading || items.length > 0,
    itemSelector: '[data-list-anchor^="product:"]',
    listRevision,
  });

  const updateUrl = useCallback((updates: Record<string, string | null>, replace = false) => {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(updates)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    const href = `${window.location.pathname}${params.size ? `?${params.toString()}` : ''}`;
    window.history[replace ? 'replaceState' : 'pushState'](null, '', href);
  }, [searchParams]);

  const selectedShipment = useMemo(
    () => shipments.find((s) => String(s.id) === shipmentId) ?? null,
    [shipments, shipmentId],
  );
  const shipmentReadOnly =
    filter === 'in_shipment' && !!shipmentId && selectedShipment?.workflowStatus === 'completed';

  const showFlash = useCallback(
    (msg: string) => {
      const isError =
        msg.includes('失败') ||
        msg.includes('请先') ||
        msg.includes('不能') ||
        msg.includes('无效') ||
        msg.includes('错误');
      if (isError) toast.error(msg);
      else toast.success(msg);
      setFlash(msg);
      window.setTimeout(() => setFlash(null), 2500);
    },
    [toast],
  );

  useEffect(() => {
    if (filter !== 'in_shipment') return;
    fetch(`/api/shipments?workflowStatus=${workflowFilter}`)
      .then((r) => r.json())
      .then((d) => {
        const list = (d.items ?? []) as ShipmentOption[];
        setShipments(list);
        setShipmentId((current) => list.some((shipment) => String(shipment.id) === current)
          ? current
          : list.length > 0 ? String(list[0].id) : '');
        setSelected(new Set());
      });
  }, [filter, workflowFilter]);

  const loadSeqRef = useRef(0);

  const load = useCallback((options?: { soft?: boolean; preferredAnchorId?: string | null }) => {
    const soft = options?.soft === true;
    const seq = ++loadSeqRef.current;
    if (!soft) setLoading(true);
    else if (options?.preferredAnchorId) captureListContext(`product:${options.preferredAnchorId}`);
    else captureListContext();

    const params = new URLSearchParams({ filter });
    if (search.trim()) params.set('search', search.trim());
    if (filter === 'in_shipment') {
      if (!shipmentId) {
        setItems([]);
        setSelected(new Set());
        setLoading(false);
        return;
      }
      params.set('shipmentId', shipmentId);
    }
    fetch(`/api/products?${params}`)
      .then((r) => r.json())
      .then((d) => {
        if (loadSeqRef.current !== seq) return;
        const nextItems = d.items ?? [];
        setItems(nextItems);
        setSelected((previous) => new Set([...previous].filter((id) => nextItems.some((item: ProductPoolItem) => item.id === id))));
        if (soft) setListRevision((value) => value + 1);
      })
      .catch(() => {
        if (loadSeqRef.current !== seq) return;
        if (!soft) setItems([]);
      })
      .finally(() => {
        if (loadSeqRef.current === seq) setLoading(false);
      });
  }, [captureListContext, filter, shipmentId, search]);

  useEffect(() => {
    load();
    // Intentionally depend on list query inputs only; soft reloads call load() directly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, shipmentId, search]);

  useEffect(() => {
    const tab = searchParams.get('tab');
    const nextFilter = ['pool', 'in_shipment', 'all'].includes(tab ?? '') ? tab! : 'pool';
    const nextWorkflow = searchParams.get('workflow');
    const parsedWorkflow: WorkflowFilter = nextWorkflow === 'completed' || nextWorkflow === 'all' ? nextWorkflow : 'in_progress';
    setFilter((current) => current === nextFilter ? current : nextFilter);
    setWorkflowFilter((current) => current === parsedWorkflow ? current : parsedWorkflow);
    setShipmentId((current) => searchParams.get('shipmentId') ?? (nextFilter === 'in_shipment' ? current : ''));
    setSearch((current) => current === (searchParams.get('q') ?? '') ? current : (searchParams.get('q') ?? ''));
  }, [searchParams]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if ((searchParams.get('q') ?? '') !== search.trim()) updateUrl({ q: search.trim() || null }, true);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [search, searchParams, updateUrl]);

  useEffect(() => {
    if (selected.size === 0) return;
    const measure = () => {
      const rect = pageRef.current?.getBoundingClientRect();
      if (rect) setBarBounds({ left: rect.left, width: rect.width });
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (pageRef.current) observer.observe(pageRef.current);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, [selected.size]);

  const handleShortNameSaved = (id: number, shortName: string) => {
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, shortName, shortNameStatus: 'completed' } : item)),
    );
  };

  const handleSellingPriceSaved = (id: number, sellingPriceMyr: number | null) => {
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, sellingPriceMyr } : item)),
    );
  };

  const handleQuantityChanged = (productId: number, result: QuantityEditSuccess) => {
    setItems((prev) =>
      prev.map((item) =>
        item.id === productId
          ? {
              ...item,
              currentQuantity: result.afterQuantity,
              referenceUnitCostMyr: result.afterUnitCostMyr,
            }
          : item,
      ),
    );
  };

  const handleDetailImageChange = (info: ProductImageState) => {
    handleImageChange([info]);
  };

  const toggleSelect = (id: number, checked: boolean) => {
    if (shipmentReadOnly) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const selectedProducts = useMemo(
    () => items.filter((p) => selected.has(p.id)),
    [items, selected],
  );

  const filterTabs = [
    { value: 'pool', label: '商品池商品' },
    { value: 'in_shipment', label: '已入海运 / 点货' },
    { value: 'all', label: '全部商品' },
  ];

  const switchMainFilter = (value: string) => {
    setFilter(value);
    setSelected(new Set());
    setShowBundle(false);
    if (value === 'in_shipment') {
      setWorkflowFilter('in_progress');
      updateUrl({ tab: value, workflow: 'in_progress', shipmentId: null });
    } else {
      setShipmentId('');
      updateUrl({ tab: value, workflow: null, shipmentId: null });
    }
    window.scrollTo({ top: 0 });
  };

  return (
    <div ref={pageRef} className="jc-page">
      <PageHeader
        title="商品池"
        subtitle={flash ? flash : `共 ${items.length} 件`}
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] p-1">
          {filterTabs.map((tab) => (
            <button
              key={tab.value}
              type="button"
              onClick={() => switchMainFilter(tab.value)}
              className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
                filter === tab.value
                  ? 'bg-[var(--bg-selected)] font-medium text-[var(--info)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <Input
          value={search}
          onChange={(value) => { setSearch(value); setSelected(new Set()); window.scrollTo({ top: 0 }); }}
          placeholder="搜索商品名称"
          aria-label="搜索商品名称"
          data-testid="product-pool-search"
          className="w-56"
        />

        {filter === 'in_shipment' && (
          <>
            <Select
              value={workflowFilter}
              onChange={(v) => { setWorkflowFilter(v as WorkflowFilter); setSelected(new Set()); updateUrl({ workflow: v, shipmentId: null }); window.scrollTo({ top: 0 }); }}
              aria-label="海运状态"
              data-testid="products-workflow-filter"
              options={[
                { value: 'in_progress', label: '未完成' },
                { value: 'completed', label: '已完成' },
                { value: 'all', label: '全部' },
              ]}
              className="min-w-36"
            />
            <Select
              value={shipmentId}
              onChange={(v) => {
                setShipmentId(v);
                setSelected(new Set());
                updateUrl({ shipmentId: v });
                window.scrollTo({ top: 0 });
              }}
              aria-label="海运批次筛选"
              data-testid="products-shipment-select"
              options={shipments.map((s) => ({
                value: String(s.id),
                label: formatShipmentOptionLabel(s.shipment_no, s.display_name, s.workflowStatus),
              }))}
              className="min-w-48"
              disabled={shipments.length === 0}
            />
          </>
        )}
      </div>

      {shipmentReadOnly && (
        <div
          className="mb-3 rounded-lg border border-emerald-800/40 bg-emerald-950/30 px-3 py-2 text-sm text-emerald-200"
          data-testid="products-readonly-banner"
        >
          当前查看的是已完成海运批次，商品资料为只读。如需修改，请先到海运页面重新开启。
        </div>
      )}

      {filter === 'in_shipment' && workflowFilter === 'in_progress' && shipments.length === 0 && !loading && (
        <div
          className="mb-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] px-4 py-6 text-center"
          data-testid="products-empty-in-progress"
        >
          <p className="text-sm text-[var(--text-secondary)]">目前没有未完成海运批次。</p>
          <Btn
            variant="secondary"
            className="mt-3"
            onClick={() => setWorkflowFilter('completed')}
            data-testid="products-view-completed"
          >
            查看已完成海运
          </Btn>
        </div>
      )}

      {selected.size > 0 && !shipmentReadOnly && barBounds && (
        <div data-testid="product-bulk-action-bar" className="fixed bottom-3 z-30 flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-selected)] px-3 py-2 text-sm shadow-[var(--shadow-panel)]" style={{ left: barBounds.left, width: barBounds.width }}>
          <span className="font-medium text-[var(--text-primary)]">已选择 {selected.size} 件</span>
          <Btn
            variant="secondary"
            disabled={selected.size < 2}
            onClick={() => setShowBundle(true)}
            data-testid="merge-bundle-btn"
          >
            合并为配套
          </Btn>
          <Btn variant="ghost" onClick={() => setSelected(new Set())}>
            取消选择
          </Btn>
        </div>
      )}

      <div className={selected.size > 0 && !shipmentReadOnly ? 'pb-20' : undefined}>
      {loading ? (
        <Loading />
      ) : filter === 'in_shipment' && !shipmentId ? (
        null
      ) : items.length === 0 ? (
        <Empty text={search.trim() ? '没有找到符合条件的商品' : '暂无商品'} />
      ) : (
        <Card className="overflow-hidden p-0">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1240px]" data-testid="product-pool-table">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-left text-xs text-[var(--text-muted)]">
                  <th className="w-10 px-3 py-3" />
                  <th className="w-28 px-4 py-3 font-medium">图片</th>
                  <th className="px-4 py-3 font-medium">商品名字</th>
                  <th className="w-28 min-w-28 px-4 py-3 text-center font-medium">本钱/件</th>
                  <th className="w-36 min-w-36 px-4 py-3 text-center font-medium">卖价/件</th>
                  <th className="min-w-[280px] px-4 py-3 font-medium">直播短名</th>
                  <th className="w-24 px-4 py-3 text-center font-medium">数量</th>
                  <th className="w-28 px-4 py-3 text-center font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((p) => (
                  <ProductPoolRow
                    key={p.id}
                    product={p}
                    selected={selected.has(p.id)}
                    onSelect={(checked) => toggleSelect(p.id, checked)}
                    onPreview={setPreview}
                    onDetail={setDetailId}
                    onShortNameSaved={handleShortNameSaved}
                    onSellingPriceSaved={handleSellingPriceSaved}
                    onImageChange={handleImageChange}
                    onFlash={showFlash}
                    onQuantityChanged={handleQuantityChanged}
                    swapDisabled={shipmentReadOnly}
                    readOnly={shipmentReadOnly}
                    readOnlyHint={completedWriteHint}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      </div>

      {preview && <ImageModal src={preview} onClose={() => setPreview(null)} />}
      {detailId != null && (
        <ProductDetailModal
          productId={detailId}
          onClose={() => setDetailId(null)}
          onImageChange={handleDetailImageChange}
          onChanged={() => load({ soft: true, preferredAnchorId: `product:${detailId}` })}
          onSellingPriceSaved={handleSellingPriceSaved}
          onQuantitySaved={handleQuantityChanged}
          shipmentId={filter === 'in_shipment' && shipmentId ? parseInt(shipmentId, 10) : undefined}
          scope={
            filter === 'in_shipment' && shipmentId
              ? 'shipment_scoped_transformation'
              : 'global_product_transformation'
          }
        />
      )}
      {showBundle && !shipmentReadOnly && (
        <BundleModal
          products={selectedProducts}
          onClose={() => setShowBundle(false)}
          onSuccess={() => {
            showFlash('配套已建立');
            load({ soft: true });
          }}
          shipmentId={filter === 'in_shipment' && shipmentId ? parseInt(shipmentId, 10) : undefined}
          scope={
            filter === 'in_shipment' && shipmentId
              ? 'shipment_scoped_transformation'
              : 'global_product_transformation'
          }
        />
      )}
    </div>
  );
}
