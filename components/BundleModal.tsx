'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import ModalPortal from '@/components/ModalPortal';
import ProductImageCell from '@/components/ProductImageCell';
import { Btn, Input } from '@/components/ui';
import { BundleCreateImageSelector } from '@/components/BundleImagePicker';
import type { ProductPoolItem } from '@/components/ProductPoolRow';
import { calculateMaxBundleQuantity } from '@/lib/bundle-quantity';

interface BundleModalProps {
  products: ProductPoolItem[];
  onClose: () => void;
  onSuccess: () => void;
  scope?: 'global_product_transformation' | 'shipment_scoped_transformation';
  shipmentId?: number;
}

export default function BundleModal({
  products,
  onClose,
  onSuccess,
  scope = 'global_product_transformation',
  shipmentId,
}: BundleModalProps) {
  const [bundleName, setBundleName] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedImageProductId, setSelectedImageProductId] = useState<number | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const requestId = useRef(crypto.randomUUID());

  const maxBundleQuantity = useMemo(
    () => calculateMaxBundleQuantity(products.map((p) => ({ availableQuantity: p.currentQuantity, unitsPerBundle: 1 }))),
    [products],
  );
  const quantitiesMatch = useMemo(
    () => products.length > 0 && products.every((p) => p.currentQuantity === products[0].currentQuantity),
    [products],
  );

  useEffect(() => {
    setSelectedImageProductId(null);
  }, [products, maxBundleQuantity]);

  const submit = async () => {
    setSaving(true);
    setError(null);
    const url = scope === 'shipment_scoped_transformation' ? '/api/receiving/transform' : '/api/products/bundle';
    const qty = maxBundleQuantity;
    const body =
      scope === 'shipment_scoped_transformation'
        ? {
            action: 'bundle',
            shipmentId,
            shortName: bundleName,
            bundleQuantity: qty,
            notes: notes || undefined,
            components: products.map((p) => ({
              productId: p.id,
              quantityPerBundle: 1,
            })),
            selectedSourceProductId: selectedImageProductId,
            requestId: requestId.current,
          }
        : {
            shortName: bundleName,
            bundleQuantity: qty,
            notes: notes || undefined,
            components: products.map((p) => ({
              productId: p.id,
              quantityPerBundle: 1,
            })),
            selectedSourceProductId: selectedImageProductId,
            scope,
            requestId: requestId.current,
          };

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    setSaving(false);
    if (data.error) {
      setError(data.error);
      return;
    }
    onSuccess();
    onClose();
  };

  return (
    <>
      <ModalPortal open zIndex={70} onClose={onClose}>
        <div className="jc-modal-panel max-h-[90vh] w-full max-w-lg overflow-y-auto p-5">
          <h2 className="text-lg font-semibold text-[var(--text-primary)]">合并为配套</h2>
          <div className="mt-3 space-y-3 text-sm">
            <div>
              <div className="mb-1 text-xs text-[var(--text-muted)]">配套名称</div>
              <Input value={bundleName} onChange={setBundleName} placeholder="可暂时为空" />
              <p className="mt-1 text-xs text-[var(--text-muted)]">配套名称将同时作为商品名称与直播短名。</p>
            </div>
            {maxBundleQuantity <= 0 ? (
              <p className="rounded-lg border border-red-800/50 bg-red-950/30 px-3 py-2 text-xs text-red-300">
                所选商品数量不足，无法组成配套。
              </p>
            ) : quantitiesMatch ? (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2">
                <div className="font-medium text-[var(--text-primary)]">可组成 {maxBundleQuantity} 套</div>
                <p className="mt-1 text-xs text-[var(--text-muted)]">每套使用所选商品各 1 个</p>
              </div>
            ) : (
              <p className="rounded-lg border border-amber-700/50 bg-amber-950/20 px-3 py-2 text-xs text-amber-300">
                所选商品数量不一致，无法全部做成配套。
              </p>
            )}
            <div>
              <div className="mb-1 text-xs text-[var(--text-muted)]">备注（可选）</div>
              <Input value={notes} onChange={setNotes} />
            </div>
            <BundleCreateImageSelector
              products={products}
              selectedProductId={selectedImageProductId}
              onChange={setSelectedImageProductId}
            />
            <div className="space-y-2">
              <div className="text-xs text-[var(--text-muted)]">组成商品</div>
              {products.map((p) => (
                <div key={p.id} className="flex gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3">
                  <ProductImageCell
                    productId={p.id}
                    hasImage={p.hasImage}
                    imageUrl={p.imageUrl}
                    onPreview={setPreview}
                    disabled
                    draggable={false}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="whitespace-normal break-words font-medium text-[var(--text-primary)]">{p.originalName}</div>
                    {p.originalSpec?.trim() && (
                      <div className="mt-0.5 whitespace-normal break-words text-xs text-[var(--text-secondary)]">规格：{p.originalSpec}</div>
                    )}
                    <div className="text-xs text-[var(--text-secondary)]">直播短名：{p.shortName || '—'}</div>
                    <div className="text-xs text-[var(--text-muted)]">当前数量 {p.currentQuantity}</div>
                    <div className="mt-2 text-xs text-[var(--text-muted)]">每套使用 1 个</div>
                  </div>
                </div>
              ))}
            </div>
            {error && <p className="text-xs text-red-300">{error}</p>}
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <Btn type="button" variant="ghost" onClick={onClose}>
              取消
            </Btn>
            <Btn type="button" onClick={submit} loading={saving} loadingText="保存中…" disabled={products.length < 2 || maxBundleQuantity <= 0 || !quantitiesMatch}>
              建立配套
            </Btn>
          </div>
        </div>
      </ModalPortal>
      {preview && (
        <ModalPortal open zIndex={90} onClose={() => setPreview(null)}>
          <img src={preview} alt="预览" className="max-h-[85vh] max-w-full rounded-lg border border-[var(--border-default)]" />
        </ModalPortal>
      )}
    </>
  );
}
