'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import ImageModal from '@/components/ImageModal';
import ModalPortal from '@/components/ModalPortal';
import ProductImageCell from '@/components/ProductImageCell';
import BundleImagePicker, { type BundleImageCandidate } from '@/components/BundleImagePicker';
import ProductImageManager from '@/components/ProductImageManager';
import SplitProductModal from '@/components/SplitProductModal';
import QuantityEditModal, { type QuantityEditSuccess } from '@/components/QuantityEditModal';
import SellingPriceEditor from '@/components/SellingPriceEditor';
import TransformationCancelDialog from '@/components/TransformationCancelDialog';
import type { ProductImageState } from '@/components/ProductImageCell';
import { Btn, Loading, Select } from '@/components/ui';
import { composeLiveDisplayName } from '@/lib/live-display-name';

export interface BundleComponentDetail {
  id: number;
  shortName: string;
  originalName: string;
  quantityPerBundle: number;
  totalConsumed: number;
  hasImage: boolean;
  imageUrl: string | null;
}

interface DetailShipment {
  id: number; shipmentNo: string; displayName: string;
  workflowStatus?: string; relationshipSource?: string;
  canManualRemove?: boolean; manualRemoveBlockReason?: string | null;
  removalPreservesRelation?: boolean;
}

export interface ProductDetail {
  id: number;
  orderNo: string | null;
  sourceOrderNumbers: string[];
  originalName: string;
  originalColor: string;
  originalSpec: string;
  shortName: string;
  liveNameSuffix: string;
  displayLiveName: string;
  shortNameStatus: string;
  shortNameError: string | null;
  currentQuantity: number;
  originalQuantity: number;
  originalUnitPriceRmb: number;
  originalLineTotalRmb: number;
  referenceUnitCostMyr: number | null;
  sellingPriceMyr: number | null;
  sourceType: string;
  sourceLabel: string | null;
  notes: string | null;
  sourceFilename: string | null;
  sourceSubfolder: string | null;
  referenceTotalMyr: number | null;
  identifiers: Array<{ type: string; original: string; normalized: string }>;
  sourceLogistics: Array<{ carrier: string; waybill: string; logisticsNumber: string; sectionIndex: number }>;
  shipments: DetailShipment[];
  manualShipmentAssignment?: { canAssign: boolean; assignBlockReason: string | null };
  splitChildren: Array<{ id: number; shortName: string; quantity: number }>;
  splitParent: { id: number; shortName: string; originalName: string } | null;
  bundleComponents: BundleComponentDetail[];
  hasImage: boolean;
  imageUrl: string | null;
  bundleImageCandidates: {
    currentImage: { hasImage: boolean; imageUrl: string | null };
    candidates: BundleImageCandidate[];
  } | null;
  transformation: {
    transformationId: number;
    transformationType: 'bundle' | 'split';
    scope: string;
    shipmentId: number | null;
    canCancel: boolean;
    cancelBlockReason: string | null;
    childProductIds: number[];
    parentProductId: number | null;
    bundleProductId: number | null;
    splitSiblings: Array<{ id: number; shortName: string; quantity: number }>;
    affectedShipmentCount: number;
  } | null;
  manualDeletionEligibility?: {
    eligible: boolean;
    reasonCode: string | null;
    reasonMessage: string | null;
  } | null;
}

export default function ProductDetailModal({
  productId,
  onClose,
  onImageChange,
  onChanged,
  onSellingPriceSaved,
  onQuantitySaved,
  onManualProductDeleted,
  onReceivingUnconfirmed,
  shipmentId,
  scope,
  allowManualReceivingDelete = false,
  receivingRecordId,
  receivingStatus,
  allowReceivingUnconfirm = false,
}: {
  productId: number;
  onClose: () => void;
  onImageChange?: (info: ProductImageState) => void;
  onChanged?: () => void;
  onSellingPriceSaved?: (id: number, sellingPriceMyr: number | null) => void;
  onQuantitySaved?: (id: number, result: QuantityEditSuccess) => void;
  onManualProductDeleted?: (productId: number) => void;
  onReceivingUnconfirmed?: (receivingRecordId: number) => void | Promise<void>;
  shipmentId?: number;
  scope?: 'global_product_transformation' | 'shipment_scoped_transformation';
  /** Only the receiving page may enable the delete entry; Product Pool must leave this false. */
  allowManualReceivingDelete?: boolean;
  /** Explicit Receiving context; Product Pool must not supply these props. */
  receivingRecordId?: number;
  receivingStatus?: string;
  allowReceivingUnconfirm?: boolean;
}) {
  const [detail, setDetail] = useState<ProductDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [showSplit, setShowSplit] = useState(false);
  const [showQty, setShowQty] = useState(false);
  const [showCancel, setShowCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [showUnconfirmConfirmation, setShowUnconfirmConfirmation] = useState(false);
  const [unconfirming, setUnconfirming] = useState(false);
  const [unconfirmError, setUnconfirmError] = useState<string | null>(null);
  const [assignmentOptions, setAssignmentOptions] = useState<DetailShipment[]>([]);
  const [assignmentOptionsLoading, setAssignmentOptionsLoading] = useState(false);
  const [assignmentOptionsError, setAssignmentOptionsError] = useState<string | null>(null);
  const [optionsRevision, setOptionsRevision] = useState(0);
  const [selectedShipment, setSelectedShipment] = useState('');
  const [assignmentConfirmation, setAssignmentConfirmation] = useState<{ mode: 'assign' | 'remove'; shipment: DetailShipment } | null>(null);
  const [assignmentBusy, setAssignmentBusy] = useState(false);
  const [assignmentError, setAssignmentError] = useState<string | null>(null);
  const assignmentLock = useRef(false);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    const qs =
      allowManualReceivingDelete && shipmentId != null && Number.isFinite(shipmentId)
        ? `?shipmentId=${shipmentId}`
        : '';
    try {
      const response = await fetch(`/api/products/${productId}${qs}`);
      const data = await response.json();
      if (!response.ok || data.error) throw new Error('无法加载商品详情');
      setDetail(data as ProductDetail);
      return true;
    } catch {
      setDetail(null);
      return false;
    } finally { setLoading(false); }
  }, [productId, shipmentId, allowManualReceivingDelete]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    setSelectedShipment('');
    setAssignmentOptions([]);
    setAssignmentOptionsError(null);
    if (!detail?.manualShipmentAssignment?.canAssign) {
      setAssignmentOptionsLoading(false);
      return;
    }
    const controller = new AbortController();
    setAssignmentOptionsLoading(true);
    fetch(`/api/products/${productId}/shipment-assignment`, { signal: controller.signal })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || '无法加载海运批次');
        if (controller.signal.aborted) return;
        setAssignmentOptions(data.items);
        if (!data.canAssign) setDetail(prev => prev ? { ...prev, shipments: data.shipments,
          manualShipmentAssignment: { canAssign: false, assignBlockReason: data.assignBlockReason } } : prev);
      })
      .catch(error => {
        if (!controller.signal.aborted) setAssignmentOptionsError(error instanceof Error ? error.message : '无法加载海运批次');
      })
      .finally(() => { if (!controller.signal.aborted) setAssignmentOptionsLoading(false); });
    return () => controller.abort();
  }, [productId, detail?.manualShipmentAssignment?.canAssign, optionsRevision]);

  const handleShipmentAssignment = async () => {
    if (!assignmentConfirmation || assignmentLock.current) return;
    assignmentLock.current = true;
    setAssignmentBusy(true);
    setAssignmentError(null);
    try {
      const response = await fetch(`/api/products/${productId}/shipment-assignment`, {
        method: assignmentConfirmation.mode === 'assign' ? 'POST' : 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shipmentId: assignmentConfirmation.shipment.id }),
      });
      const data = await response.json();
      if (!response.ok) {
        setAssignmentError(data.error || '海运批次操作失败，请重试。');
        if (response.status === 409 || response.status === 404) {
          setAssignmentConfirmation(null);
          await loadDetail();
          setOptionsRevision(value => value + 1);
        }
        return;
      }
      setAssignmentConfirmation(null);
      setSelectedShipment('');
      const refreshed = await loadDetail();
      const message = data.status === 'MANUAL_PROVENANCE_REMOVED_RELATION_PRESERVED'
        ? '已移除人工加入标记；已有真实物流匹配，海运关联已保留。'
        : data.status === 'REMOVED' ? '已移出海运批次。'
          : data.status === 'ALREADY_LINKED' ? '该商品已在此海运批次中。' : '已加入海运批次，可前往点货。';
      showFlash(message);
      if (!refreshed) setAssignmentError('操作已成功，但详情刷新失败，请关闭后重新打开。');
      onChanged?.();
    } catch {
      setAssignmentError('网络连接失败，请重试或刷新详情确认操作结果。');
    } finally {
      assignmentLock.current = false;
      setAssignmentBusy(false);
    }
  };

  const handleImageChange = (info: ProductImageState) => {
    setDetail((prev) =>
      prev ? { ...prev, hasImage: info.hasImage, imageUrl: info.imageUrl } : prev,
    );
    onImageChange?.(info);
  };

  const showFlash = (msg: string) => {
    setFlash(msg);
    window.setTimeout(() => setFlash(null), 2500);
  };

  const canSplit =
    detail &&
    detail.sourceType !== 'split_parent' &&
    detail.sourceType !== 'bundle' &&
    detail.splitChildren.length === 0 &&
    !detail.splitParent;

  const isBundle = detail?.sourceType === 'bundle';
  const isManualReceiving = detail?.sourceType === 'manual_receiving';
  const isSplitChild = detail?.sourceType === 'split_child';
  const canDeleteManualReceivingProduct =
    allowManualReceivingDelete &&
    shipmentId != null &&
    Number.isFinite(shipmentId) &&
    detail?.manualDeletionEligibility?.eligible === true;
  const canUnconfirmReceiving =
    allowReceivingUnconfirm &&
    receivingStatus === 'confirmed' &&
    receivingRecordId != null &&
    Number.isInteger(receivingRecordId) &&
    receivingRecordId > 0;

  const cancelMessage = () => {
    if (!detail?.transformation) return '';
    if (detail.transformation.transformationType === 'bundle') {
      return '取消配套后，配套商品将隐藏，所有原组成商品及数量会恢复。确认继续吗？';
    }
    const parentName =
      detail.splitParent?.shortName || detail.splitParent?.originalName || '父商品';
    const childCount = detail.transformation.splitSiblings.length || detail.transformation.childProductIds.length;
    const batchCount = detail.transformation.affectedShipmentCount;
    return `取消拆分会同时移除本拆分组中的全部 ${childCount} 个子商品，并恢复原父商品「${parentName}」。受影响海运批次：${batchCount}。确认继续吗？`;
  };

  const handleCancelTransformation = async () => {
    if (!detail) return;
    setCancelling(true);
    const res = await fetch('/api/products/transformations/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productId: detail.id,
        scope: scope ?? detail.transformation?.scope,
        shipmentId,
      }),
    });
    const data = await res.json();
    setCancelling(false);
    if (data.error) {
      showFlash(data.error);
      return;
    }
    showFlash(detail.transformation?.transformationType === 'bundle' ? '配套已取消' : '拆分已取消');
    setShowCancel(false);
    onChanged?.();
    onClose();
  };

  const handleConfirmDeleteManual = async () => {
    if (!detail || !shipmentId || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await fetch('/api/receiving/manual-product/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productId: detail.id, shipmentId }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        setDeleteError(data.error || '删除失败');
        return;
      }
      setShowDeleteConfirm(false);
      onManualProductDeleted?.(detail.id);
      onChanged?.();
      onClose();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : '删除失败');
    } finally {
      setDeleting(false);
    }
  };

  const handleUnconfirmReceiving = async () => {
    if (!canUnconfirmReceiving || receivingRecordId == null || unconfirming) return;
    setUnconfirming(true);
    setUnconfirmError(null);
    try {
      const response = await fetch(`/api/receiving/${receivingRecordId}/unconfirm`, {
        method: 'POST',
      });
      const payload = (await response.json().catch(() => null)) as
        | { error?: string; message?: string }
        | null;
      if (!response.ok || payload?.error) {
        setUnconfirmError(payload?.error || '取消点货失败');
        return;
      }
      setShowUnconfirmConfirmation(false);
      await onReceivingUnconfirmed?.(receivingRecordId);
      onClose();
    } catch {
      setUnconfirmError('取消点货失败');
    } finally {
      setUnconfirming(false);
    }
  };

  return (
    <>
      <ModalPortal open zIndex={50} onClose={() => { if (!assignmentLock.current) onClose(); }}
        closeOnEsc={!assignmentConfirmation && !assignmentBusy}>
        <div className="jc-modal-panel flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden">
          <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
            <div>
              <h2 className="text-lg font-semibold text-[var(--text-primary)]">
                {isBundle ? '配套详情' : '商品详情'}
              </h2>
              {flash && <p className="mt-1 text-xs text-emerald-300">{flash}</p>}
              {assignmentError && <p role="alert" data-testid="shipment-assignment-error" className="mt-1 text-xs text-red-300">{assignmentError}</p>}
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={assignmentBusy}
              aria-label="关闭商品详情"
              className="rounded-lg px-2 py-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              ✕
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4">
            {loading ? (
              <Loading />
            ) : !detail ? (
              <p className="text-sm text-red-400">无法加载商品详情</p>
            ) : (
              <div className="space-y-4 text-sm">
                {!isBundle && (
                  <div className="flex flex-wrap gap-2">
                    <Btn type="button" variant="secondary" onClick={() => setShowQty(true)}>
                      修改数量
                    </Btn>
                    {canSplit && (
                      <Btn type="button" variant="secondary" onClick={() => setShowSplit(true)}>
                        拆分商品
                      </Btn>
                    )}
                    {canUnconfirmReceiving && (
                      <Btn
                        type="button"
                        variant="secondary"
                        disabled={unconfirming}
                        data-testid="receiving-unconfirm"
                        onClick={() => {
                          setUnconfirmError(null);
                          setShowUnconfirmConfirmation(true);
                        }}
                      >
                        取消点货
                      </Btn>
                    )}
                  </div>
                )}

                {isBundle && detail.bundleImageCandidates ? (
                  <BundleImagePicker
                    bundleProductId={detail.id}
                    currentImage={detail.bundleImageCandidates.currentImage}
                    candidates={detail.bundleImageCandidates.candidates}
                    onPreview={setPreview}
                    onImageChange={handleImageChange}
                    onFlash={showFlash}
                    onCandidatesChange={(payload) =>
                      setDetail((prev) =>
                        prev
                          ? {
                              ...prev,
                              hasImage: payload.currentImage.hasImage,
                              imageUrl: payload.currentImage.imageUrl,
                              bundleImageCandidates: payload,
                            }
                          : prev,
                      )
                    }
                  />
                ) : (
                  <ProductImageManager
                    productId={detail.id}
                    hasImage={detail.hasImage}
                    imageUrl={detail.imageUrl}
                    onPreview={setPreview}
                    onImageChange={handleImageChange}
                    onFlash={showFlash}
                  />
                )}

                <DetailRow label="商品名字" value={detail.originalName} />
                <DetailRow
                  label="直播名称"
                  value={detail.displayLiveName || composeLiveDisplayName(detail.shortName || detail.originalName, detail.liveNameSuffix)}
                />
                <DetailRow label="当前数量" value={String(detail.currentQuantity)} />
                {!isBundle && (
                  <DetailRow label="规格" value={detail.originalSpec || '—'} />
                )}
                {isManualReceiving && (
                  <DetailRow label="来源" value={detail.sourceLabel ?? '点货手动添加'} />
                )}
                <DetailRow label="订单号" value={detail.orderNo || '无'} />
                {detail.sourceOrderNumbers.length > 1 && (
                  <DetailRow label="来源订单编号" value={detail.sourceOrderNumbers.join('、')} />
                )}
                <DetailRow
                  label="PDF 来源"
                  value={
                    detail.sourceFilename
                      ? `${detail.sourceSubfolder ?? ''} / ${detail.sourceFilename}`
                      : '无'
                  }
                />
                {!isBundle && (
                  <>
                    <DetailRow label="原始数量" value={String(detail.originalQuantity)} />
                    <DetailRow label="人民币单价" value={detail.originalUnitPriceRmb?.toFixed(2) ?? '—'} />
                    <DetailRow label="人民币行金额" value={detail.originalLineTotalRmb?.toFixed(2) ?? '—'} />
                  </>
                )}
                <DetailRow
                  label="本钱/件 (MYR)"
                  value={detail.referenceUnitCostMyr != null ? detail.referenceUnitCostMyr.toFixed(2) : '—'}
                />
                <div>
                  <div className="mb-1 text-xs text-slate-500">卖价/件 (MYR)</div>
                  <SellingPriceEditor
                    productId={detail.id}
                    sellingPriceMyr={detail.sellingPriceMyr ?? null}
                    onSaved={(id, sellingPriceMyr) => {
                      setDetail((prev) => (prev ? { ...prev, sellingPriceMyr } : prev));
                      onSellingPriceSaved?.(id, sellingPriceMyr);
                    }}
                  />
                </div>
                {detail.referenceTotalMyr != null && (
                  <DetailRow label="参考总价 (MYR)" value={detail.referenceTotalMyr.toFixed(2)} />
                )}

                {detail.sourceLogistics.length > 0 ? (
                  <div>
                    <div className="mb-1 text-xs text-slate-500">本商品原始物流</div>
                    <ul className="space-y-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3">
                      {detail.sourceLogistics.map((logistics) => (
                        <li key={logistics.sectionIndex} className="text-[var(--text-secondary)]">
                          {logistics.carrier && <><span className="text-[var(--text-muted)]">物流公司：</span>{logistics.carrier} </>}
                          {logistics.waybill && <><span className="text-[var(--text-muted)]">运单编号：</span>{logistics.waybill} </>}
                          {logistics.logisticsNumber && <><span className="text-[var(--text-muted)]">物流编号：</span>{logistics.logisticsNumber}</>}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <DetailRow label="本商品原始物流" value="无（PDF 未提供物流资料）" />
                )}

                <section className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3" data-testid="manual-shipment-assignment">
                  <h3 className="font-medium text-[var(--text-primary)]">手动加入海运批次</h3>
                  <p className="text-xs text-[var(--text-muted)]">只加入当前这件商品。同订单的其他商品不会一起加入。</p>
                  {detail.manualShipmentAssignment?.canAssign ? (
                    <>
                      <Select aria-label="选择海运批次" data-testid="manual-shipment-selector" className="w-full"
                        value={selectedShipment} onChange={setSelectedShipment} placeholder="选择海运批次"
                        disabled={assignmentOptionsLoading || assignmentBusy || !assignmentOptions.length}
                        options={assignmentOptions.map(s => ({ value: String(s.id), label: shipmentLabel(s) }))} />
                      {assignmentOptionsLoading && <p className="text-xs text-[var(--text-muted)]">正在加载海运批次…</p>}
                      {!assignmentOptionsLoading && !assignmentOptionsError && assignmentOptions.length === 0 &&
                        <p className="text-xs text-amber-300">暂无进行中的海运批次。</p>}
                      {assignmentOptionsError && <p className="text-xs text-red-300">{assignmentOptionsError}
                        <button type="button" className="ml-2 underline" onClick={() => setOptionsRevision(value => value + 1)}>重试</button>
                      </p>}
                      <Btn data-testid="manual-shipment-add" disabled={!selectedShipment || assignmentBusy || assignmentOptionsLoading || !!assignmentOptionsError}
                        onClick={() => {
                          const shipment = assignmentOptions.find(s => String(s.id) === selectedShipment);
                          if (shipment) { setAssignmentError(null); setAssignmentConfirmation({ mode: 'assign', shipment }); }
                        }}>加入批次</Btn>
                    </>
                  ) : <p className="text-xs text-amber-300" data-testid="manual-shipment-blocked">
                    {detail.manualShipmentAssignment?.assignBlockReason || '当前商品暂不能手动加入，请刷新详情检查。'}
                  </p>}
                </section>

                {isBundle && detail.bundleComponents.length > 0 && (
                  <div>
                    <div className="mb-2 text-xs text-slate-500">配套组成</div>
                    <div className="space-y-2">
                      {detail.bundleComponents.map((c) => (
                        <div key={c.id} className="flex gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3">
                          <ProductImageCell
                            productId={c.id}
                            hasImage={c.hasImage}
                            imageUrl={c.imageUrl}
                            onPreview={setPreview}
                            disabled
                            draggable={false}
                          />
                          <div>
                            <div className="font-medium text-[var(--text-primary)]">{c.originalName}</div>
                            <div className="text-xs text-[var(--text-secondary)]">{c.shortName}</div>
                            <div className="text-xs text-[var(--text-muted)]">
                              每套 {c.quantityPerBundle} · 总消耗 {c.totalConsumed}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {detail.splitParent && (
                  <DetailRow
                    label="来源父商品"
                    value={`${detail.splitParent.shortName || detail.splitParent.originalName} (#${detail.splitParent.id})`}
                  />
                )}

                {isSplitChild && detail.transformation && detail.transformation.splitSiblings.length > 0 && (
                  <div>
                    <div className="mb-1 text-xs text-slate-500">拆分组（兄弟子商品）</div>
                    <ul className="space-y-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 text-[var(--text-secondary)]">
                      {detail.transformation.splitSiblings.map((c) => (
                        <li key={c.id}>
                          {c.shortName} × {c.quantity}
                          {c.id === detail.id ? '（当前）' : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {detail.splitChildren.length > 0 && (
                  <div>
                    <div className="mb-1 text-xs text-slate-500">拆分子商品</div>
                    <ul className="space-y-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 text-[var(--text-secondary)]">
                      {detail.splitChildren.map((c) => (
                        <li key={c.id}>
                          {c.shortName} × {c.quantity}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {detail.shipments.length > 0 ? (
                  <div>
                    <div className="mb-1 text-xs text-slate-500">关联海运批次</div>
                    <ul className="space-y-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 text-[var(--text-secondary)]">
                      {detail.shipments.map((s) => (
                        <li key={s.id} className="space-y-1 py-1" data-testid={`product-shipment-relation-${s.id}`}>
                          <div>{shipmentLabel(s)}{s.workflowStatus === 'completed' ? '（已完成）' : ''}</div>
                          <div className="text-xs text-[var(--text-muted)]">{shipmentSourceLabel(s.relationshipSource)}</div>
                          {s.relationshipSource === 'manual_product_assignment' && <>
                            <Btn variant="secondary" data-testid={`manual-shipment-remove-${s.id}`}
                              disabled={assignmentBusy || !s.canManualRemove}
                              onClick={() => { setAssignmentError(null); setAssignmentConfirmation({ mode: 'remove', shipment: s }); }}>移出批次</Btn>
                            {!s.canManualRemove && <p className="text-xs text-amber-300">{s.manualRemoveBlockReason || '当前状态不能安全移出。'}</p>}
                            {s.canManualRemove && s.removalPreservesRelation && <p className="text-xs text-[var(--text-muted)]">已有真实物流匹配，移出时只撤销人工加入标记，批次关联会保留。</p>}
                          </>}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : <DetailRow label="关联海运批次" value="尚未进入海运批次" />}

                {detail.notes && <DetailRow label="备注" value={detail.notes} />}

                {detail.transformation?.canCancel && (
                  <div className="border-t border-[var(--border-subtle)] pt-4">
                    <Btn type="button" variant="danger" onClick={() => setShowCancel(true)}>
                      {detail.transformation.transformationType === 'bundle' ? '取消配套' : '取消拆分'}
                    </Btn>
                  </div>
                )}
                {detail.transformation && !detail.transformation.canCancel && detail.transformation.cancelBlockReason && (
                  <p className="text-xs text-amber-400">{detail.transformation.cancelBlockReason}</p>
                )}

                {canDeleteManualReceivingProduct && (
                  <div className="border-t border-[var(--border-subtle)] pt-4" data-testid="manual-product-danger-zone">
                    <div className="mb-2 text-xs text-[var(--text-muted)]">危险操作</div>
                    <Btn
                      type="button"
                      variant="danger"
                      data-testid="delete-manual-receiving-product"
                      onClick={() => {
                        setDeleteError(null);
                        setShowDeleteConfirm(true);
                      }}
                    >
                      删除商品
                    </Btn>
                  </div>
                )}
                {allowManualReceivingDelete &&
                  isManualReceiving &&
                  detail.manualDeletionEligibility &&
                  !detail.manualDeletionEligibility.eligible && (
                    <p className="text-xs text-amber-400" data-testid="manual-product-delete-blocked-hint">
                      该手动商品已进入后续流程，不能删除。
                    </p>
                  )}
              </div>
            )}
          </div>
        </div>
      </ModalPortal>

      {preview && <ImageModal src={preview} onClose={() => setPreview(null)} />}
      {showSplit && detail && (
        <SplitProductModal
          productId={detail.id}
          productName={detail.shortName || detail.originalName}
          currentQuantity={detail.currentQuantity}
          scope={scope ?? 'global_product_transformation'}
          shipmentId={shipmentId}
          onClose={() => setShowSplit(false)}
          onSuccess={() => {
            showFlash('拆分完成');
            onChanged?.();
            onClose();
          }}
        />
      )}
      {showQty && detail && (
                <QuantityEditModal
          productId={detail.id}
          currentQuantity={detail.currentQuantity}
          sourceType={detail.sourceType}
          currentUnitCostMyr={detail.referenceUnitCostMyr}
          onClose={() => setShowQty(false)}
          onSuccess={(result) => {
            showFlash(result.warning ?? '数量已更新');
            setDetail((prev) =>
              prev
                ? {
                    ...prev,
                    currentQuantity: result.afterQuantity,
                    referenceUnitCostMyr: result.afterUnitCostMyr,
                  }
                : prev,
            );
            onQuantitySaved?.(detail.id, result);
          }}
        />
      )}
      {showCancel && detail?.transformation && (
        <ModalPortal open zIndex={80} onClose={() => setShowCancel(false)}>
          <TransformationCancelDialog
            title={detail.transformation.transformationType === 'bundle' ? '取消配套' : '取消拆分'}
            message={cancelMessage()}
            confirmLabel={detail.transformation.transformationType === 'bundle' ? '确认取消配套' : '确认取消拆分'}
            onConfirm={handleCancelTransformation}
            onClose={() => setShowCancel(false)}
            loading={cancelling}
            blocked={!detail.transformation.canCancel}
            blockReason={detail.transformation.cancelBlockReason}
          />
        </ModalPortal>
      )}
      {assignmentConfirmation && detail && (
        <ModalPortal open zIndex={80} onClose={() => { if (!assignmentLock.current) setAssignmentConfirmation(null); }}
          closeOnBackdrop={!assignmentBusy} closeOnEsc={!assignmentBusy}>
          <div className="jc-modal-panel w-full max-w-md space-y-3 p-5" role="dialog" aria-modal="true"
            aria-labelledby="shipment-assignment-confirm-title" data-testid="shipment-assignment-confirmation">
            <h2 id="shipment-assignment-confirm-title" className="font-semibold text-[var(--text-primary)]">
              {assignmentConfirmation.mode === 'assign' ? '确认加入海运批次' : '确认移出海运批次'}
            </h2>
            <div className="space-y-2 text-sm text-[var(--text-secondary)]">
              <p>商品：{detail.shortName || detail.originalName}</p>
              <p>数量：{detail.currentQuantity}</p>
              <p>海运批次：{shipmentLabel(assignmentConfirmation.shipment)}</p>
              <p>{assignmentConfirmation.mode === 'assign' ? '只加入当前商品，不会加入同订单的其他商品。'
                : assignmentConfirmation.shipment.removalPreservesRelation
                  ? '已有真实物流匹配，只撤销人工加入标记，海运关联和点货记录会保留。'
                  : '将移除此商品的人工批次关联和未处理点货记录，商品资料会保留。'}</p>
              {assignmentError && <p role="alert" className="text-red-300">{assignmentError}</p>}
            </div>
            <div className="flex justify-end gap-2">
              <Btn variant="ghost" autoFocus disabled={assignmentBusy} data-testid="shipment-assignment-cancel"
                onClick={() => setAssignmentConfirmation(null)}>取消</Btn>
              <Btn disabled={assignmentBusy} loading={assignmentBusy} loadingText="处理中…" data-testid="shipment-assignment-confirm"
                onClick={() => void handleShipmentAssignment()}>{assignmentConfirmation.mode === 'assign' ? '确认加入' : '确认移出'}</Btn>
            </div>
          </div>
        </ModalPortal>
      )}
      {showDeleteConfirm && detail && (
        <ModalPortal
          open
          zIndex={80}
          onClose={() => {
            if (!deleting) setShowDeleteConfirm(false);
          }}
        >
          <div
            className="jc-modal-panel w-full max-w-md p-5"
            data-testid="delete-manual-receiving-confirm"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-manual-product-title"
          >
            <h2 id="delete-manual-product-title" className="text-base font-semibold text-[var(--text-primary)]">
              删除手动添加商品
            </h2>
            <div className="mt-3 space-y-2 text-sm text-[var(--text-secondary)]">
              <p>确定删除这个手动添加的商品吗？</p>
              <p data-testid="delete-manual-confirm-name">
                商品：{detail.originalName || detail.shortName}
              </p>
              {detail.originalSpec?.trim() ? (
                <p className="whitespace-normal break-words" data-testid="delete-manual-confirm-spec">
                  规格：{detail.originalSpec}
                </p>
              ) : null}
              <p data-testid="delete-manual-confirm-qty">数量：{detail.currentQuantity}</p>
              <p className="text-amber-300">删除后无法恢复。</p>
              {deleteError && (
                <p className="text-red-300" data-testid="delete-manual-error">
                  {deleteError}
                </p>
              )}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Btn
                type="button"
                variant="ghost"
                autoFocus
                disabled={deleting}
                data-testid="delete-manual-cancel"
                onClick={() => setShowDeleteConfirm(false)}
              >
                取消
              </Btn>
              <Btn
                type="button"
                variant="danger"
                disabled={deleting}
                loading={deleting}
                loadingText="删除中…"
                data-testid="delete-manual-confirm"
                onClick={() => void handleConfirmDeleteManual()}
              >
                确认删除
              </Btn>
            </div>
          </div>
        </ModalPortal>
      )}
      {showUnconfirmConfirmation && canUnconfirmReceiving && (
        <ModalPortal
          open
          zIndex={80}
          onClose={() => {
            if (!unconfirming) setShowUnconfirmConfirmation(false);
          }}
        >
          <div
            className="jc-modal-panel w-full max-w-md p-5"
            data-testid="receiving-unconfirm-confirmation"
            role="dialog"
            aria-modal="true"
            aria-labelledby="receiving-unconfirm-title"
          >
            <h2 id="receiving-unconfirm-title" className="text-base font-semibold text-[var(--text-primary)]">
              取消点货？
            </h2>
            <div className="mt-3 space-y-2 text-sm text-[var(--text-secondary)]">
              <p>取消后，这件商品会重新回到「待点货」。</p>
              <p>
                已填写的商品编号、已收数量、图片、售价和其他商品资料都会保留，
                你可以重新检查或修改后再次点货。
              </p>
              {unconfirmError && (
                <p className="text-red-300" data-testid="receiving-unconfirm-error">
                  {unconfirmError}
                </p>
              )}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Btn
                type="button"
                variant="ghost"
                disabled={unconfirming}
                onClick={() => setShowUnconfirmConfirmation(false)}
              >
                取消
              </Btn>
              <Btn
                type="button"
                variant="secondary"
                disabled={unconfirming}
                loading={unconfirming}
                loadingText="取消中…"
                data-testid="receiving-unconfirm-confirm"
                onClick={() => void handleUnconfirmReceiving()}
              >
                确认取消点货
              </Btn>
            </div>
          </div>
        </ModalPortal>
      )}
    </>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
      <div className="grid grid-cols-[7rem_1fr] gap-2 border-b border-[var(--border-subtle)] pb-2">
      <div className="text-[var(--text-muted)]">{label}</div>
      <div className="break-words text-[var(--text-secondary)]">{value}</div>
    </div>
  );
}

function shipmentLabel(shipment: DetailShipment): string {
  return shipment.displayName ? `${shipment.shipmentNo} | ${shipment.displayName}` : shipment.shipmentNo;
}

function shipmentSourceLabel(source?: string): string {
  switch (source) {
    case 'manual_product_assignment': return '人工加入';
    case 'automatic': return '物流自动匹配';
    case 'source_document_automatic': return 'PDF 物流匹配';
    case 'source_document_manual': return '整份 PDF 手动拉入';
    case 'manual_order_pull': return '整单手动拉入';
    case 'restock': return '补货关联';
    default: return '既有关联（来源待核实）';
  }
}
