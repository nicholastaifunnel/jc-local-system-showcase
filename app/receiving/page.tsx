'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import ImageModal from '@/components/ImageModal';
import ProductDetailModal from '@/components/ProductDetailModal';
import BundleModal from '@/components/BundleModal';
import type { ProductPoolItem } from '@/components/ProductPoolRow';
import ProductImageCell, { useProductImageSync, type ProductImageState } from '@/components/ProductImageCell';
import ReceivingCodeInput from '@/components/ReceivingCodeInput';
import AddReceivingProductModal from '@/components/AddReceivingProductModal';
import LiveNameSuffixModal from '@/components/LiveNameSuffixModal';
import SellingPriceEditor from '@/components/SellingPriceEditor';
import {
  applySuggestedCodeToRecord,
  buildReceivingSavePayload,
  countReceivingByStatus,
  filterReceivingItems,
  formatShipmentLabel,
  formatShipmentOptionLabel,
  getReceivingBundleSelectionIssue,
  parseReceivedQuantityInput,
  RECEIVED_QUANTITY_ERROR_MESSAGE,
  reconcileReceivingEditsAfterAction,
  type ReceivingStatusFilter,
} from '@/lib/receiving-ui';
import { suggestNextCode } from '@/lib/product-code';
import { shouldShowConfirmedProductCodeSummary } from '@/lib/product-code-display';
import { getActionErrorMessage } from '@/lib/action-feedback';
import { PageHeader, Select, Btn, Input, Loading, Empty } from '@/components/ui';
import { useToast } from '@/components/ToastProvider';
import { composeLiveDisplayName, normalizeLiveNameSuffix } from '@/lib/live-display-name';
import { useListContextRestoration } from '@/hooks/use-list-context-restoration';

interface ReceivingItem {
  id: number;
  productId: number;
  defaultQuantity: number;
  receivedQuantity: number;
  productCode: string | null;
  status: string;
  isManuallyHidden: boolean;
  shortName: string;
  liveNameSuffix: string;
  displayLiveName: string;
  originalName: string;
  originalColor: string | null;
  originalSpec: string | null;
  sourceType: string;
  orderNumbers: string[];
  orderNumberLabel: string;
  primaryTracking: string | null;
  trackingValues: string[];
  shipmentNo: string;
  shipmentDisplayName: string | null;
  referenceUnitCostMyr: number | null;
  sellingPriceMyr: number | null;
  hasImage: boolean;
  imageUrl: string | null;
}

interface Shipment {
  id: number;
  shipment_no: string;
  display_name: string;
  workflowStatus?: string;
}

type WorkflowFilter = 'in_progress' | 'completed' | 'all';
interface PendingCodeEdit {
  id: number;
  oldCode: string;
  newCode: string;
}

interface SuggestedCodeDraft {
  shipmentId: string;
  recordId: number;
  suggestedCode: string;
  userOwned: boolean;
}

function buildEditsFromItems(items: ReceivingItem[]) {
  const initial: Record<number, { productCode: string; receivedQuantity: string }> = {};
  for (const item of items) {
    initial[item.id] = {
      productCode: item.productCode ?? '',
      receivedQuantity: String(item.receivedQuantity),
    };
  }
  return initial;
}

export default function ReceivingPage() {
  return <Suspense fallback={<div className="jc-page"><Loading /></div>}><ReceivingPageContent /></Suspense>;
}

function ReceivingPageContent() {
  const searchParams = useSearchParams();
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [shipmentId, setShipmentId] = useState(searchParams.get('shipmentId') ?? '');
  const initialWorkflow = searchParams.get('workflow');
  const [workflowFilter, setWorkflowFilter] = useState<WorkflowFilter>(initialWorkflow === 'completed' || initialWorkflow === 'all' ? initialWorkflow : 'in_progress');
  const [readOnly, setReadOnly] = useState(false);
  const [items, setItems] = useState<ReceivingItem[]>([]);
  const [suggestedCode, setSuggestedCode] = useState<string | null>(null);
  const [suggestedCodeDraft, setSuggestedCodeDraft] = useState<SuggestedCodeDraft | null>(null);
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<number, { productCode: string; receivedQuantity: string }>>({});
  const [quantityFilter, setQuantityFilter] = useState(searchParams.get('quantityFilter') ?? '');
  const [searchFilter, setSearchFilter] = useState(searchParams.get('q') ?? '');
  const initialStatus = searchParams.get('status');
  const [statusFilter, setStatusFilter] = useState<ReceivingStatusFilter>(
    initialStatus === 'confirmed' || initialStatus === 'all' || initialStatus === 'hidden'
      ? initialStatus
      : 'pending',
  );
  const [showAddProduct, setShowAddProduct] = useState(false);
  const [detailProductId, setDetailProductId] = useState<number | null>(null);
  const [codeEditId, setCodeEditId] = useState<number | null>(null);
  const [pendingCodeEdit, setPendingCodeEdit] = useState<PendingCodeEdit | null>(null);
  const [codeWarning, setCodeWarning] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [showBundle, setShowBundle] = useState(false);
  const [showHideConfirmation, setShowHideConfirmation] = useState(false);
  const [visibilitySaving, setVisibilitySaving] = useState(false);
  const [showRestockConfirmation, setShowRestockConfirmation] = useState(false);
  const [restockSaving, setRestockSaving] = useState(false);
  const [pendingFocusId, setPendingFocusId] = useState<number | null>(null);
  const [rowAction, setRowAction] = useState<Record<number, 'save' | 'confirm' | undefined>>({});
  const [liveNameModalItem, setLiveNameModalItem] = useState<ReceivingItem | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const [barBounds, setBarBounds] = useState<{ left: number; width: number } | null>(null);
  const completedWriteHint = '海运批次已完成，请先重新开启';
  const toast = useToast();
  const contextKey = `shipmentId=${shipmentId}&workflow=${workflowFilter}&status=${statusFilter}&q=${searchFilter.trim()}&quantityFilter=${quantityFilter.trim()}`;

  const updateUrl = useCallback((updates: Record<string, string | null>, replace = false) => {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(updates)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    const href = `${window.location.pathname}${params.size ? `?${params.toString()}` : ''}`;
    window.history[replace ? 'replaceState' : 'pushState'](null, '', href);
  }, [searchParams]);

  const handleImageChange = useProductImageSync(setItems, (item) => item.productId);

  const handleDetailImageChange = useCallback(
    (info: ProductImageState) => {
      handleImageChange([info]);
    },
    [handleImageChange],
  );

  const showFlash = useCallback(
    (msg: string, tone: 'success' | 'error' | 'info' | 'warning' = 'info') => {
      if (tone === 'success') toast.success(msg);
      else if (tone === 'error') toast.error(msg);
      else if (tone === 'warning') toast.warning(msg);
      else toast.info(msg);
    },
    [toast],
  );
  const codeInputRefs = useRef(new Map<number, HTMLInputElement>());

  const filters = useMemo(
    () => ({ quantity: quantityFilter, search: searchFilter, status: statusFilter }),
    [quantityFilter, searchFilter, statusFilter],
  );

  const filteredItems = useMemo(() => filterReceivingItems(items, filters), [items, filters]);
  const { captureListContext } = useListContextRestoration({
    route: '/receiving',
    contextKey,
    loaded: !loading && filteredItems.length > 0,
    itemSelector: '[data-list-anchor^="receiving:"]',
  });

  const selectedItems = useMemo(
    () => filteredItems.filter((item) => selected.has(item.id)),
    [filteredItems, selected],
  );

  const selectedPoolItems: ProductPoolItem[] = useMemo(
    () =>
      selectedItems
        .filter((item) => item.status !== 'confirmed' && !item.isManuallyHidden)
        .map((item) => ({
          id: item.productId,
          originalName: item.originalName,
          originalColor: item.originalColor ?? '',
          originalSpec: item.originalSpec ?? '',
          shortName: item.shortName,
          liveNameSuffix: item.liveNameSuffix,
          displayLiveName: item.displayLiveName,
          shortNameStatus: 'completed',
          currentQuantity: item.receivedQuantity,
          referenceUnitCostMyr: item.referenceUnitCostMyr,
          sellingPriceMyr: item.sellingPriceMyr ?? null,
          hasImage: item.hasImage,
          imageUrl: item.imageUrl,
        })),
    [selectedItems],
  );

  const bundleSelectionIssue = useMemo(
    () => getReceivingBundleSelectionIssue(selectedItems, selected.size),
    [selectedItems, selected.size],
  );

  const restockSelectionIssue = useMemo(() => {
    if (selectedItems.length !== selected.size) return '所选商品不在当前列表';
    if (selectedItems.some((item) => item.isManuallyHidden)) return '已隐藏商品不能转入补货';
    if (selectedItems.some((item) => item.status !== 'draft')) return '只有待点货商品可以转入补货';
    return null;
  }, [selectedItems, selected.size]);

  const statusCounts = useMemo(() => countReceivingByStatus(items), [items]);

  const confirmedCount = useMemo(() => items.filter((item) => item.status === 'confirmed').length, [items]);
  const selectedShipment = useMemo(
    () => shipments.find((shipment) => String(shipment.id) === shipmentId) ?? null,
    [shipments, shipmentId],
  );
  const detailReceivingItem = useMemo(
    () => items.find((item) => item.productId === detailProductId) ?? null,
    [detailProductId, items],
  );

  const suggestionLabel = useMemo(() => {
    if (suggestedCode) return suggestedCode;
    return null;
  }, [suggestedCode]);

  useEffect(() => {
    if (pendingFocusId == null) return;
    const id = pendingFocusId;
    setPendingFocusId(null);
    window.requestAnimationFrame(() => {
      const input = codeInputRefs.current.get(id);
      if (!input) return;
      input.focus();
      input.select();
    });
  }, [pendingFocusId]);

  useEffect(() => {
    fetch(`/api/shipments?workflowStatus=${workflowFilter}`)
      .then((r) => r.json())
      .then((d) => {
        const list = (d.items ?? []) as Shipment[];
        setShipments(list);
        setShipmentId((current) => list.some((shipment) => String(shipment.id) === current)
          ? current
          : list.length > 0 ? String(list[0].id) : '');
        setSelected(new Set());
        if (list.length === 0) {
          setItems([]);
          setReadOnly(false);
        }
      });
  }, [workflowFilter]);

  const hydrateFromResponse = useCallback(
    (
      d: {
        items?: ReceivingItem[];
        suggestedCode?: string | null;
        readOnly?: boolean;
        workflowStatus?: string;
      },
      actionRecordId?: number,
      keepSuggestedCode = false,
    ) => {
      const nextItems = d.items ?? [];
      const nextReadOnly = !!d.readOnly || d.workflowStatus === 'completed';
      setReadOnly(nextReadOnly);
      setItems(nextItems);
      setSelected((previous) => new Set([...previous].filter((id) =>
        !nextReadOnly && nextItems.some((item) => item.id === id),
      )));
      if (!keepSuggestedCode) setSuggestedCode(d.suggestedCode ?? null);
      setSuggestedCodeDraft((previous) =>
        previous && (previous.shipmentId !== shipmentId || previous.recordId === actionRecordId)
          ? null
          : previous,
      );
      setEdits((previous) =>
        actionRecordId === undefined
          ? buildEditsFromItems(nextItems)
          : reconcileReceivingEditsAfterAction(previous, nextItems, actionRecordId),
      );
      setPendingFocusId(null);

      if (
        !d.suggestedCode &&
        nextItems.some((item) => item.productCode && !suggestNextCode(item.productCode ?? ''))
      ) {
        setCodeWarning('无法从当前编号生成下一个编号，请手动输入');
      } else {
        setCodeWarning(null);
      }
    },
    [shipmentId],
  );

  const load = useCallback(() => {
    if (!shipmentId) return Promise.resolve();
    setLoading(true);
    return fetch(`/api/receiving?shipmentId=${shipmentId}`)
      .then((r) => r.json())
      .then((d) => {
        hydrateFromResponse(d);
      })
      .finally(() => setLoading(false));
  }, [shipmentId, hydrateFromResponse]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const nextWorkflow = searchParams.get('workflow');
    const parsedWorkflow: WorkflowFilter = nextWorkflow === 'completed' || nextWorkflow === 'all' ? nextWorkflow : 'in_progress';
    const nextStatus = searchParams.get('status');
    const parsedStatus: ReceivingStatusFilter =
      nextStatus === 'confirmed' || nextStatus === 'all' || nextStatus === 'hidden'
        ? nextStatus
        : 'pending';
    setWorkflowFilter((current) => current === parsedWorkflow ? current : parsedWorkflow);
    setShipmentId((current) => searchParams.get('shipmentId') ?? current);
    setStatusFilter((current) => current === parsedStatus ? current : parsedStatus);
    setSearchFilter((current) => current === (searchParams.get('q') ?? '') ? current : (searchParams.get('q') ?? ''));
    setQuantityFilter((current) => current === (searchParams.get('quantityFilter') ?? '') ? current : (searchParams.get('quantityFilter') ?? ''));
  }, [searchParams]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if ((searchParams.get('q') ?? '') !== searchFilter.trim()) updateUrl({ q: searchFilter.trim() || null }, true);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [searchFilter, searchParams, updateUrl]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if ((searchParams.get('quantityFilter') ?? '') !== quantityFilter.trim()) updateUrl({ quantityFilter: quantityFilter.trim() || null }, true);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [quantityFilter, searchParams, updateUrl]);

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

  const clearFilters = () => {
    setQuantityFilter('');
    setSearchFilter('');
    setStatusFilter('pending');
    setSelected(new Set());
    updateUrl({ quantityFilter: null, q: null, status: 'pending' });
    window.scrollTo({ top: 0 });
  };

  const refreshSuggestedCode = useCallback(async () => {
    if (!shipmentId) return;
    try {
      const response = await fetch(`/api/receiving?shipmentId=${shipmentId}`).then((r) => r.json());
      setSuggestedCode(response.suggestedCode ?? null);
    } catch {
      // The code editor stays usable when the optional suggestion cannot be refreshed.
    }
  }, [shipmentId]);

  const patchReceiving = async (id: number, confirm: boolean) => {
    if (readOnly) {
      showFlash(completedWriteHint, 'warning');
      return;
    }
    if (rowAction[id]) return;
    const edit = edits[id];
    const item = items.find((i) => i.id === id);
    if (!edit || !item) return;
    const receivedQuantity = parseReceivedQuantityInput(edit.receivedQuantity);
    if (receivedQuantity === null) {
      showFlash(RECEIVED_QUANTITY_ERROR_MESSAGE, 'error');
      return;
    }

    captureListContext();
    setRowAction((prev) => ({ ...prev, [id]: confirm ? 'confirm' : 'save' }));
    try {
      const res = await fetch(`/api/receiving/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildReceivingSavePayload(edit.productCode, receivedQuantity, confirm)),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) {
        showFlash(getActionErrorMessage(data.error ?? data, '点货保存失败'), 'error');
        void refreshSuggestedCode();
        return;
      }

      showFlash(confirm ? '商品已确认点货' : '点货资料已保存', 'success');

      const response = await fetch(`/api/receiving?shipmentId=${shipmentId}`).then((r) => r.json());
      hydrateFromResponse(response, id);
    } catch (err) {
      showFlash(getActionErrorMessage(err, '点货保存失败'), 'error');
    } finally {
      setRowAction((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  };

  const save = async (id: number, confirm = false) => {
    if (readOnly) {
      showFlash(completedWriteHint, 'warning');
      return;
    }
    if (rowAction[id]) return;
    const edit = edits[id];
    const item = items.find((i) => i.id === id);
    if (!edit || !item) return;

    const receivedQty = parseReceivedQuantityInput(edit.receivedQuantity);
    if (receivedQty === null) {
      showFlash(RECEIVED_QUANTITY_ERROR_MESSAGE, 'error');
      return;
    }
    await patchReceiving(id, confirm);
  };

  const startCodeEdit = (item: ReceivingItem) => {
    setCodeEditId(item.id);
    setEdits((previous) => ({
      ...previous,
      [item.id]: {
        productCode: item.productCode ?? '',
        receivedQuantity: previous[item.id]?.receivedQuantity ?? String(item.receivedQuantity),
      },
    }));
    setPendingFocusId(item.id);
  };

  const cancelCodeEdit = (item: ReceivingItem) => {
    setCodeEditId(null);
    setEdits((previous) => ({
      ...previous,
      [item.id]: { ...previous[item.id], productCode: item.productCode ?? '' },
    }));
  };

  const requestCodeEdit = (item: ReceivingItem) => {
    const newCode = (edits[item.id]?.productCode ?? '').trim();
    const oldCode = item.productCode?.trim() ?? '';
    if (!newCode) {
      showFlash('已完成商品不能清空编号，请输入新的商品编号。', 'error');
      return;
    }
    if (newCode === oldCode) {
      showFlash('商品编号没有变化', 'warning');
      return;
    }
    setPendingCodeEdit({ id: item.id, oldCode, newCode });
  };

  const confirmCodeEdit = async () => {
    const pending = pendingCodeEdit;
    if (!pending || rowAction[pending.id]) return;
    const item = items.find((row) => row.id === pending.id);
    if (!item) return;

    captureListContext();
    setRowAction((previous) => ({ ...previous, [pending.id]: 'save' }));
    try {
      const res = await fetch(`/api/receiving/${pending.id}/product-code`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shipmentId: Number(shipmentId),
          productId: item.productId,
          newCode: pending.newCode,
          expectedCurrentCode: pending.oldCode,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) {
        showFlash(getActionErrorMessage(data.error ?? data, '商品编号修改失败'), 'error');
        return;
      }
      setCodeEditId(null);
      setPendingCodeEdit(null);
      showFlash(data.message ?? '商品编号已修改', data.hasExportHistory ? 'warning' : 'success');
      const response = await fetch(`/api/receiving?shipmentId=${shipmentId}`).then((r) => r.json());
      // A completed-row correction is not a new-code allocation, so it must not move the
      // active suggestion shown for unfinished receiving rows.
      hydrateFromResponse(response, pending.id, true);
    } catch (err) {
      showFlash(getActionErrorMessage(err, '商品编号修改失败'), 'error');
    } finally {
      setRowAction((previous) => {
        const next = { ...previous };
        delete next[pending.id];
        return next;
      });
    }
  };

  const updateProductCode = (item: ReceivingItem, value: string) => {
    setEdits((prev) => ({ ...prev, [item.id]: { ...prev[item.id], productCode: value } }));
    setSuggestedCodeDraft((previous) =>
      previous && previous.shipmentId === shipmentId && previous.recordId === item.id &&
      !previous.userOwned && value !== previous.suggestedCode
        ? { ...previous, userOwned: true }
        : previous,
    );
  };

  const releaseClearedSuggestedDraft = (receivingRecordId: number, value: string) => {
    if (value.trim()) return;
    setSuggestedCodeDraft((previous) =>
      previous && previous.shipmentId === shipmentId && previous.recordId === receivingRecordId && previous.userOwned
        ? null
        : previous,
    );
  };

  const fillSuggested = (receivingRecordId: number) => {
    if (!suggestedCode) {
      showFlash('暂时无法取得建议编号，请手动输入', 'warning');
      return;
    }
    if (readOnly) {
      showFlash(completedWriteHint, 'warning');
      return;
    }
    const item = items.find((row) => row.id === receivingRecordId);
    if (!item || item.status === 'confirmed' || rowAction[receivingRecordId]) return;

    const nextCode = String(suggestedCode).trim();
    if (!nextCode) return;

    const currentValue = edits[receivingRecordId]?.productCode ?? item.productCode ?? '';
    if (currentValue.trim()) return;

    if (
      suggestedCodeDraft &&
      suggestedCodeDraft.shipmentId === shipmentId &&
      suggestedCodeDraft.recordId !== receivingRecordId &&
      suggestedCodeDraft.userOwned
    ) {
      showFlash('当前建议编号正在其他商品中编辑', 'warning');
      return;
    }

    setEdits((prev) => {
      const next = { ...prev };
      if (
        suggestedCodeDraft &&
        suggestedCodeDraft.shipmentId === shipmentId &&
        suggestedCodeDraft.recordId !== receivingRecordId &&
        !suggestedCodeDraft.userOwned &&
        next[suggestedCodeDraft.recordId]?.productCode === suggestedCodeDraft.suggestedCode
      ) {
        next[suggestedCodeDraft.recordId] = {
          ...next[suggestedCodeDraft.recordId],
          productCode: '',
        };
      }
      const baseline = prev[receivingRecordId] ?? {
        productCode: '',
        receivedQuantity: String(item.receivedQuantity),
      };
      next[receivingRecordId] = baseline;
      return applySuggestedCodeToRecord(
        next,
        receivingRecordId,
        nextCode,
      );
    });
    setSuggestedCodeDraft({ shipmentId, recordId: receivingRecordId, suggestedCode: nextCode, userOwned: false });
    setPendingFocusId(receivingRecordId);
    showFlash(`已填入建议编号 ${nextCode}`, 'info');
  };

  const applyVisibility = async (action: 'hide' | 'unhide') => {
    if (!shipmentId || selected.size === 0 || visibilitySaving || readOnly) return;
    setVisibilitySaving(true);
    try {
      const res = await fetch('/api/receiving/visibility', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shipmentId: Number(shipmentId),
          receivingIds: [...selected],
          action,
        }),
      });
      const data = await res.json().catch(() => ({})) as {
        error?: string;
        succeeded?: Array<{ receivingId: number }>;
        skipped?: Array<{ receivingId: number; reason: string }>;
        failed?: Array<{ receivingId: number; reason: string }>;
      };
      if (!res.ok || data.error) {
        showFlash(getActionErrorMessage(data.error ?? data, action === 'hide' ? '隐藏失败' : '解除隐藏失败'), 'error');
        return;
      }

      const succeeded = data.succeeded?.length ?? 0;
      const skipped = data.skipped?.length ?? 0;
      const failed = data.failed?.length ?? 0;
      if (failed > 0) {
        showFlash(`${action === 'hide' ? '隐藏' : '解除隐藏'}完成：成功 ${succeeded}，跳过 ${skipped}，失败 ${failed}`, 'warning');
      } else {
        showFlash(`${action === 'hide' ? '已隐藏' : '已解除隐藏'} ${succeeded} 件${skipped ? `，跳过 ${skipped} 件` : ''}`, 'success');
      }
      captureListContext();
      setSelected(new Set());
      await load();
      setSelected(new Set());
    } catch (err) {
      showFlash(getActionErrorMessage(err, action === 'hide' ? '隐藏失败' : '解除隐藏失败'), 'error');
    } finally {
      setVisibilitySaving(false);
      setShowHideConfirmation(false);
    }
  };

  const moveToRestock = async () => {
    if (!shipmentId || selected.size === 0 || restockSaving || readOnly || restockSelectionIssue) return;
    setRestockSaving(true);
    try {
      const res = await fetch('/api/restock/move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shipmentId: Number(shipmentId), receivingIds: [...selected] }),
      });
      const data = await res.json().catch(() => ({})) as {
        error?: string;
        succeeded?: Array<{ receivingId: number }>;
        skipped?: Array<{ reason: string }>;
        failed?: Array<{ reason: string }>;
      };
      if (!res.ok || data.error) {
        showFlash(getActionErrorMessage(data.error ?? data, '转入补货失败'), 'error');
        return;
      }
      const succeeded = data.succeeded?.length ?? 0;
      const skipped = data.skipped?.length ?? 0;
      const failed = data.failed?.length ?? 0;
      showFlash(
        `转入补货完成：成功 ${succeeded}，跳过 ${skipped}，失败 ${failed}`,
        failed > 0 ? 'warning' : 'success',
      );
      captureListContext();
      setSelected(new Set());
      await load();
    } catch (error) {
      showFlash(getActionErrorMessage(error, '转入补货失败'), 'error');
    } finally {
      setRestockSaving(false);
      setShowRestockConfirmation(false);
    }
  };

  const subtitleParts = [
    items.length > 0 ? `已确认 ${confirmedCount} / ${items.length}` : null,
    items.length > 0 ? `当前显示 ${filteredItems.length} / ${items.length}` : null,
  ].filter(Boolean);

  return (
    <div ref={pageRef} className="jc-page">
      <PageHeader title="点货" subtitle={subtitleParts.join(' · ') || undefined} />

      <div className="mb-3 flex flex-wrap items-end gap-3">
        <div>
          <div className="mb-1 text-xs font-medium text-[var(--text-muted)]">海运状态</div>
          <Select
            value={workflowFilter}
            onChange={(v) => { setWorkflowFilter(v as WorkflowFilter); setSelected(new Set()); updateUrl({ workflow: v, shipmentId: null }); window.scrollTo({ top: 0 }); }}
            aria-label="海运状态"
            data-testid="receiving-workflow-filter"
            options={[
              { value: 'in_progress', label: '未完成' },
              { value: 'completed', label: '已完成' },
              { value: 'all', label: '全部' },
            ]}
            className="min-w-[140px]"
          />
        </div>
        <div>
          <div className="mb-1 text-xs font-medium text-[var(--text-muted)]">海运批次</div>
          <Select
            value={shipmentId}
            onChange={(v) => { setShipmentId(v); setSelected(new Set()); setSuggestedCodeDraft(null); updateUrl({ shipmentId: v }); window.scrollTo({ top: 0 }); }}
            aria-label="海运批次"
            data-testid="receiving-shipment-select"
            options={shipments.map((s) => ({
              value: String(s.id),
              label: formatShipmentOptionLabel(s.shipment_no, s.display_name, s.workflowStatus),
            }))}
            className="min-w-[260px]"
            disabled={shipments.length === 0}
          />
        </div>
        <Btn
          variant="secondary"
          disabled={!shipmentId || readOnly}
          title={readOnly ? completedWriteHint : undefined}
          onClick={() => setShowAddProduct(true)}
          data-testid="add-receiving-product"
        >
          添加商品
        </Btn>
      </div>

      {readOnly && shipmentId && (
        <div
          className="mb-3 rounded-lg border border-emerald-800/40 bg-emerald-950/30 px-3 py-2 text-sm text-emerald-200"
          data-testid="receiving-readonly-banner"
        >
          这批海运已完成，数量与确认资料保持只读；已确认商品仍可单独修改商品编号。
        </div>
      )}

      {!loading && workflowFilter === 'in_progress' && shipments.length === 0 && (
        <div className="mb-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] px-4 py-6 text-center" data-testid="receiving-empty-in-progress">
          <p className="text-sm text-[var(--text-secondary)]">目前没有未完成海运批次。</p>
          <Btn
            variant="secondary"
            className="mt-3"
            onClick={() => setWorkflowFilter('completed')}
            data-testid="receiving-view-completed"
          >
            查看已完成海运
          </Btn>
        </div>
      )}

      {items.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-2" data-testid="receiving-status-tabs">
          {(
            [
              { key: 'pending' as const, label: '待点货', count: statusCounts.pending },
              { key: 'confirmed' as const, label: '已点货', count: statusCounts.confirmed },
              { key: 'all' as const, label: '所有商品', count: statusCounts.all },
              { key: 'hidden' as const, label: '已隐藏', count: statusCounts.hidden },
            ] as const
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              data-testid={`status-tab-${tab.key}`}
              onClick={() => { setStatusFilter(tab.key); setSelected(new Set()); updateUrl({ status: tab.key }); window.scrollTo({ top: 0 }); }}
              className={`h-9 rounded-lg border px-3 text-sm font-semibold transition-colors ${
                statusFilter === tab.key
                  ? 'border-[var(--accent-primary)] bg-[var(--bg-selected)] text-[var(--info)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              {tab.label} {tab.count}
            </button>
          ))}
        </div>
      )}

      <div className="mb-4 grid gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3 lg:grid-cols-[112px_minmax(360px,1fr)_auto_minmax(170px,auto)] lg:items-center">
        <Input
          value={quantityFilter}
          onChange={(value) => { setQuantityFilter(value); setSelected(new Set()); window.scrollTo({ top: 0 }); }}
          placeholder="数量"
          className="w-full"
        />
        <Input
          value={searchFilter}
          onChange={(value) => { setSearchFilter(value); setSelected(new Set()); window.scrollTo({ top: 0 }); }}
          placeholder="商品名字 / 直播短名 / 商品编号 / Tracking"
          className="w-full"
        />
        <Btn variant="ghost" onClick={clearFilters}>
          清除筛选
        </Btn>
        <span
          className="flex h-9 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 text-xs text-[var(--text-muted)]"
          data-testid="suggested-code-label"
        >
          下一建议编号：{suggestionLabel ?? (codeWarning ? '需手动输入' : '—')}
        </span>
      </div>

      {codeWarning && !suggestionLabel && (
        <p className="mb-3 text-xs text-amber-400" data-testid="code-warning">
          {codeWarning}
        </p>
      )}

      {selected.size > 0 && !readOnly && barBounds && (
        <div data-testid="receiving-bulk-action-bar" className="fixed bottom-3 z-30 flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-selected)] px-3 py-2 text-sm shadow-[var(--shadow-panel)]" style={{ left: barBounds.left, width: barBounds.width }}>
          <span className="font-medium text-[var(--text-primary)]">已选择 {selected.size} 件</span>
          <Btn
            variant="secondary"
            disabled={bundleSelectionIssue != null}
            onClick={() => setShowBundle(true)}
            title={bundleSelectionIssue ?? undefined}
          >
            合并为配套
          </Btn>
          {statusFilter === 'hidden' ? (
            <Btn
              variant="secondary"
              disabled={visibilitySaving}
              loading={visibilitySaving}
              loadingText="解除中…"
              onClick={() => void applyVisibility('unhide')}
            >
              解除隐藏
            </Btn>
          ) : (
            <Btn
              variant="secondary"
              disabled={visibilitySaving}
              onClick={() => setShowHideConfirmation(true)}
            >
              隐藏所选
            </Btn>
          )}
          <Btn
            variant="secondary"
            disabled={restockSaving || restockSelectionIssue != null}
            loading={restockSaving}
            loadingText="转入中…"
            title={restockSelectionIssue ?? undefined}
            onClick={() => setShowRestockConfirmation(true)}
            data-testid="move-to-restock"
          >
            转入补货
          </Btn>
          {bundleSelectionIssue && (
            <span className="text-xs text-[var(--text-muted)]" data-testid="receiving-bundle-disabled-reason">
              {bundleSelectionIssue}
            </span>
          )}
          {restockSelectionIssue && (
            <span className="text-xs text-[var(--text-muted)]" data-testid="restock-disabled-reason">
              {restockSelectionIssue}
            </span>
          )}
          <Btn variant="ghost" onClick={() => setSelected(new Set())}>
            取消选择
          </Btn>
        </div>
      )}

      <div className={selected.size > 0 && !readOnly ? 'pb-20' : undefined}>
      {loading ? (
        <Loading />
      ) : !shipmentId ? (
        null
      ) : items.length === 0 ? (
        <Empty text="该海运单暂无点货记录" />
      ) : filteredItems.length === 0 ? (
        <Empty
          text={
            statusFilter === 'pending' && items.length > 0 && statusCounts.pending === 0
              ? '当前批次待点货商品已全部完成'
              : statusFilter === 'hidden' && statusCounts.hidden === 0
                ? '当前批次暂无已隐藏商品'
                : '没有符合筛选条件的商品'
          }
        />
      ) : (
        <div data-testid="receiving-table" className="space-y-2">
            <p className="text-xs text-[var(--text-muted)]">修改实收数量不会改变单位本钱。</p>
            <div className="receiving-grid rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 py-2 text-xs font-semibold text-[var(--text-muted)]">
              <div />
              <div>图片</div>
              <div>商品资料</div>
              <div className="text-center">采购数量</div>
              <div className="text-center">已收数量</div>
              <div>商品编号</div>
              <div className="text-center">操作</div>
            </div>

            {filteredItems.map((item) => (
              <div
                key={item.id}
                className={`receiving-grid min-h-[118px] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-3 transition-colors hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] ${
                  item.status === 'confirmed' ? 'bg-emerald-950/10' : ''
                }`}
                data-testid={`receiving-row-${item.id}`}
                data-list-anchor={`receiving:${item.id}`}
              >
                <div className="flex items-center justify-center">
                  {!readOnly && (
                    <input
                      type="checkbox"
                      checked={selected.has(item.id)}
                      className="jc-checkbox"
                      onChange={(e) =>
                        setSelected((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(item.id);
                          else next.delete(item.id);
                          return next;
                        })
                      }
                    />
                  )}
                </div>
                <div className="flex h-[96px] items-center justify-center">
                  <ProductImageCell
                    productId={item.productId}
                    hasImage={item.hasImage}
                    imageUrl={item.imageUrl}
                    size="lg"
                    disabled={readOnly}
                    onPreview={setPreview}
                    onImageChange={handleImageChange}
                    onFlash={showFlash}
                  />
                </div>

                <div className="min-w-0 self-center">
                  <div className="flex min-w-0 items-start gap-2">
                    <div
                      className="jc-receiving-product-name min-w-0 flex-1 whitespace-normal break-words text-[var(--text-primary)]"
                      data-testid={`receiving-product-name-${item.id}`}
                    >
                      {(() => {
                        const baseName = item.shortName || item.originalName;
                        const finalName = composeLiveDisplayName(baseName, item.liveNameSuffix);
                        return finalName === baseName ? finalName : <>{baseName}<span className="whitespace-nowrap">（{normalizeLiveNameSuffix(item.liveNameSuffix)}）</span></>;
                      })()}
                    </div>
                    {!readOnly && (
                      <button
                        type="button"
                        onClick={() => setLiveNameModalItem(item)}
                        className="h-7 shrink-0 bg-transparent px-0 text-[13px] font-medium text-[var(--info)] hover:text-[var(--accent-primary-hover)]"
                        data-testid={`live-name-suffix-edit-${item.id}`}
                      >
                        {item.liveNameSuffix ? '修改' : '＋补充'}
                      </button>
                    )}
                  </div>
                  <div
                    className="jc-receiving-product-meta jc-receiving-order-number mt-1 text-[var(--text-secondary)]"
                    data-testid={`receiving-order-number-${item.id}`}
                  >
                    订单编号：{item.orderNumberLabel}
                  </div>
                  <div
                    className="jc-receiving-product-meta text-[var(--text-secondary)]"
                    data-testid={`receiving-shipment-${item.id}`}
                  >
                    海运批次：{formatShipmentLabel(item.shipmentNo, item.shipmentDisplayName)}
                  </div>
                  <div
                    className="jc-receiving-product-meta text-[var(--text-secondary)]"
                    data-testid={`receiving-cost-${item.id}`}
                  >
                    本钱/件：
                    {item.referenceUnitCostMyr != null
                      ? `RM${item.referenceUnitCostMyr.toFixed(2)}`
                      : '—'}
                  </div>
                  <div
                    className="jc-receiving-product-meta mt-1 text-[var(--text-secondary)]"
                    data-testid={`receiving-selling-price-${item.id}`}
                  >
                    <div className="mb-0.5 text-[var(--text-muted)]">卖价/件</div>
                    <SellingPriceEditor
                      productId={item.productId}
                      sellingPriceMyr={item.sellingPriceMyr ?? null}
                      onSaved={(productId, sellingPriceMyr) => {
                        setItems((prev) =>
                          prev.map((row) =>
                            row.productId === productId ? { ...row, sellingPriceMyr } : row,
                          ),
                        );
                      }}
                    />
                  </div>
                  {shouldShowConfirmedProductCodeSummary(item.status, item.productCode) && (
                    <div
                      className="jc-receiving-product-meta jc-product-code-summary text-[var(--text-secondary)]"
                      data-testid={`receiving-code-summary-${item.id}`}
                    >
                      <span className="text-[var(--text-muted)]">商品编号：</span>
                      <span>{item.productCode?.trim()}</span>
                    </div>
                  )}
                </div>

                <div className="text-center font-mono text-base font-semibold tabular-nums text-[var(--text-primary)]">
                  {item.defaultQuantity}
                </div>

                <div className="flex flex-col items-center gap-1">
                  <Input
                    type="number"
                    min="0"
                    step="any"
                    value={edits[item.id]?.receivedQuantity ?? ''}
                    onChange={(v) =>
                      setEdits((prev) => ({ ...prev, [item.id]: { ...prev[item.id], receivedQuantity: v } }))
                    }
                    className="mx-auto w-20 text-center"
                    disabled={readOnly || item.status === 'confirmed' || !!rowAction[item.id]}
                    title={readOnly ? completedWriteHint : RECEIVED_QUANTITY_ERROR_MESSAGE}
                    aria-describedby={`receiving-quantity-hint-${item.id}`}
                  />
                  <span id={`receiving-quantity-hint-${item.id}`} className="sr-only">
                    {RECEIVED_QUANTITY_ERROR_MESSAGE}
                  </span>
                </div>

                <div className="min-w-0">
                  {item.status === 'confirmed' ? (
                    codeEditId === item.id ? (
                      <div className="flex min-w-0 flex-col gap-2" data-testid={`completed-code-editor-${item.id}`}>
                        <ReceivingCodeInput
                          recordId={item.id}
                          value={edits[item.id]?.productCode ?? ''}
                          onChange={(v) => updateProductCode(item, v)}
                          inputRef={(el) => {
                            if (el) codeInputRefs.current.set(item.id, el);
                            else codeInputRefs.current.delete(item.id);
                          }}
                          readOnly={!!rowAction[item.id]}
                        />
                        <div className="flex flex-wrap gap-2">
                          <Btn variant="primary" onClick={() => requestCodeEdit(item)} className="shrink-0" disabled={!!rowAction[item.id]} loading={rowAction[item.id] === 'save'} loadingText="保存中…" data-testid={`receiving-code-save-${item.id}`}>保存</Btn>
                          <Btn variant="ghost" onClick={() => cancelCodeEdit(item)} className="shrink-0" disabled={!!rowAction[item.id]} data-testid={`receiving-code-cancel-${item.id}`}>取消</Btn>
                        </div>
                      </div>
                    ) : (
                      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2" data-testid={`completed-code-display-${item.id}`}>
                        <ReceivingCodeInput
                          recordId={item.id}
                          value={edits[item.id]?.productCode ?? ''}
                          onChange={(v) => updateProductCode(item, v)}
                          inputRef={(el) => {
                            if (el) codeInputRefs.current.set(item.id, el);
                            else codeInputRefs.current.delete(item.id);
                          }}
                          readOnly
                        />
                        <Btn variant="secondary" onClick={() => startCodeEdit(item)} className="shrink-0" disabled={!!rowAction[item.id]} data-testid={`receiving-code-edit-${item.id}`}>修改编号</Btn>
                      </div>
                    )
                  ) : (
                    <ReceivingCodeInput
                      recordId={item.id}
                      value={edits[item.id]?.productCode ?? ''}
                      onChange={(v) => updateProductCode(item, v)}
                      inputRef={(el) => {
                        if (el) codeInputRefs.current.set(item.id, el);
                        else codeInputRefs.current.delete(item.id);
                      }}
                      suggestedCode={suggestedCode}
                      onFillSuggested={fillSuggested}
                      onCodeFocus={fillSuggested}
                      onCodeBlur={releaseClearedSuggestedDraft}
                      readOnly={readOnly || !!rowAction[item.id]}
                    />
                  )}
                </div>

                <div className="flex min-w-0 items-center justify-center gap-2">
                  {item.status !== 'confirmed' && (
                    <>
                      <Btn variant="secondary" onClick={() => void save(item.id, false)} className="min-w-[88px]" disabled={readOnly || !!rowAction[item.id]} loading={rowAction[item.id] === 'save'} loadingText="保存中…" title={readOnly ? completedWriteHint : undefined} data-testid={`receiving-save-${item.id}`}>保存</Btn>
                      <Btn variant="primary" onClick={() => void save(item.id, true)} className="min-w-[88px]" disabled={readOnly || !!rowAction[item.id]} loading={rowAction[item.id] === 'confirm'} loadingText="确认中…" title={readOnly ? completedWriteHint : undefined} data-testid={`receiving-confirm-${item.id}`}>确认</Btn>
                    </>
                  )}
                  <Btn variant="ghost" onClick={() => setDetailProductId(item.productId)} className="min-w-[88px] shrink-0" data-testid={`receiving-details-${item.id}`}>查看详情</Btn>
                </div>
              </div>
            ))}
        </div>
      )}

      {preview && <ImageModal src={preview} onClose={() => setPreview(null)} />}

      {liveNameModalItem && shipmentId && (
        <LiveNameSuffixModal
          product={{
            productId: liveNameModalItem.productId,
            shipmentId: parseInt(shipmentId, 10),
            shortName: liveNameModalItem.shortName,
            originalName: liveNameModalItem.originalName,
            liveNameSuffix: liveNameModalItem.liveNameSuffix,
            imageUrl: liveNameModalItem.imageUrl,
          }}
          onClose={() => setLiveNameModalItem(null)}
          onSaved={({ productId, liveNameSuffix, displayLiveName }) => {
            setItems((previous) => previous.map((row) => (
              row.productId === productId ? { ...row, liveNameSuffix, displayLiveName } : row
            )));
          }}
        />
      )}

      {showHideConfirmation && selected.size > 0 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/72 p-4 backdrop-blur-[1px]">
          <div className="jc-modal-panel w-full max-w-md p-5" data-testid="receiving-hide-confirmation">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">隐藏所选商品</h2>
            <div className="mt-3 space-y-2 text-sm text-[var(--text-secondary)]">
              <p>已选择 {selected.size} 件商品。</p>
              <p>
                当前海运批次：{selectedShipment
                  ? formatShipmentLabel(selectedShipment.shipment_no, selectedShipment.display_name)
                  : shipmentId}
              </p>
              <p>只会隐藏当前批次中的商品，并排除当前批次未来的 Export Preview 与 Formal Export。</p>
              <p>不会删除商品、点货记录或海运关系，也不会影响任何历史 Export。</p>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Btn variant="ghost" disabled={visibilitySaving} onClick={() => setShowHideConfirmation(false)}>
                取消
              </Btn>
              <Btn
                variant="primary"
                loading={visibilitySaving}
                loadingText="隐藏中…"
                onClick={() => void applyVisibility('hide')}
              >
                确认隐藏
              </Btn>
            </div>
          </div>
        </div>
      )}
      {showRestockConfirmation && selected.size > 0 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/72 p-4 backdrop-blur-[1px]">
          <div className="jc-modal-panel w-full max-w-md p-5" data-testid="restock-move-confirmation">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">转入补货</h2>
            <div className="mt-3 space-y-2 text-sm text-[var(--text-secondary)]">
              <p>将所选 {selected.size} 件商品从当前点货列表转入全局待补货分类。</p>
              <p>当前海运批次：{selectedShipment
                ? formatShipmentLabel(selectedShipment.shipment_no, selectedShipment.display_name)
                : shipmentId}</p>
              <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2">
                {selectedItems.map((item) => (
                  <div key={item.id} className="flex justify-between gap-3">
                    <span className="truncate">{item.shortName || item.originalName}</span>
                    <span className="shrink-0">数量 {item.defaultQuantity}</span>
                  </div>
                ))}
              </div>
              <p>商品与来源点货记录不会删除；转入后会排除来源批次的完成统计和未来 Export。</p>
              <p>后续请到“补货”页面选择目标海运批次。</p>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Btn variant="ghost" disabled={restockSaving} onClick={() => setShowRestockConfirmation(false)}>取消</Btn>
              <Btn loading={restockSaving} loadingText="转入中…" onClick={() => void moveToRestock()}>确认转入</Btn>
            </div>
          </div>
        </div>
      )}
      </div>

      {pendingCodeEdit && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/72 p-4 backdrop-blur-[1px]">
          <div className="jc-modal-panel w-full max-w-md p-5">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">确认修改商品编号</h2>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">
              确认将商品编号从「{pendingCodeEdit.oldCode}」修改为「{pendingCodeEdit.newCode}」？
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Btn variant="ghost" onClick={() => setPendingCodeEdit(null)}>取消</Btn>
              <Btn variant="primary" onClick={() => void confirmCodeEdit()}>确认修改</Btn>
            </div>
          </div>
        </div>
      )}

      {detailProductId && (
        <ProductDetailModal
          productId={detailProductId}
          onClose={() => setDetailProductId(null)}
          onImageChange={handleDetailImageChange}
          onChanged={() => { captureListContext(); void load(); }}
          onSellingPriceSaved={(productId, sellingPriceMyr) => {
            setItems((prev) =>
              prev.map((row) => (row.productId === productId ? { ...row, sellingPriceMyr } : row)),
            );
          }}
          onManualProductDeleted={(deletedProductId) => {
            captureListContext();
            setItems((prev) => {
              const nextItems = prev.filter((row) => row.productId !== deletedProductId);
              setSelected((selectedIds) => new Set(
                [...selectedIds].filter((id) => nextItems.some((row) => row.id === id)),
              ));
              return nextItems;
            });
            showFlash('手动商品已删除', 'success');
          }}
          receivingRecordId={detailReceivingItem?.id}
          receivingStatus={detailReceivingItem?.status}
          allowReceivingUnconfirm={!readOnly}
          onReceivingUnconfirmed={async () => {
            captureListContext();
            setDetailProductId(null);
            setStatusFilter('pending');
            setSelected(new Set());
            updateUrl({ status: 'pending' });
            await load();
            showFlash('已取消点货，商品已回到待点货', 'success');
          }}
          shipmentId={parseInt(shipmentId, 10)}
          scope="shipment_scoped_transformation"
          allowManualReceivingDelete
        />
      )}
      {showAddProduct && shipmentId && !readOnly && (
        <AddReceivingProductModal
          shipmentId={parseInt(shipmentId, 10)}
          onClose={() => setShowAddProduct(false)}
          onSuccess={() => {
            showFlash('商品已添加', 'success');
            captureListContext();
            void load();
          }}
        />
      )}
      {showBundle && !readOnly && (
        <BundleModal
          products={selectedPoolItems}
          scope="shipment_scoped_transformation"
          shipmentId={parseInt(shipmentId, 10)}
          onClose={() => setShowBundle(false)}
          onSuccess={() => {
            showFlash('配套已建立，当前批次数量已更新', 'success');
            captureListContext();
            void load();
          }}
        />
      )}
    </div>
  );
}
