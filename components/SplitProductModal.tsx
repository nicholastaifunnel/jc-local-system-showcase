'use client';

import { useState } from 'react';
import ModalPortal from '@/components/ModalPortal';
import { Btn, Input } from '@/components/ui';

interface SplitProductModalProps {
  productId: number;
  productName: string;
  currentQuantity: number;
  onClose: () => void;
  onSuccess: () => void;
  scope?: 'global_product_transformation' | 'shipment_scoped_transformation';
  shipmentId?: number;
}

export default function SplitProductModal({
  productId,
  productName,
  currentQuantity,
  onClose,
  onSuccess,
  scope = 'global_product_transformation',
  shipmentId,
}: SplitProductModalProps) {
  const [count, setCount] = useState('2');
  const [children, setChildren] = useState<Array<{ shortName: string; quantity: string }>>([
    { shortName: '', quantity: '' },
    { shortName: '', quantity: '' },
  ]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const updateCount = (raw: string) => {
    setCount(raw);
    const n = Math.max(2, parseInt(raw, 10) || 2);
    setChildren((prev) => {
      const next = [...prev];
      while (next.length < n) next.push({ shortName: '', quantity: '' });
      return next.slice(0, n);
    });
  };

  const totalQty = children.reduce((s, c) => s + (parseFloat(c.quantity) || 0), 0);
  const qtyMismatch = totalQty !== currentQuantity;

  const submit = async () => {
    if (qtyMismatch) return;
    setSaving(true);
    setError(null);
    const url = scope === 'shipment_scoped_transformation' ? '/api/receiving/transform' : '/api/products/split';
    const payload = {
      parentProductId: productId,
      children: children.map((c) => ({
        shortName: c.shortName.trim() || productName,
        quantity: parseFloat(c.quantity) || 0,
      })),
      scope,
      shipmentId,
      ...(scope === 'shipment_scoped_transformation' ? { action: 'split' } : {}),
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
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
    <ModalPortal open zIndex={70} onClose={onClose}>
      <div className="jc-modal-panel max-h-[90vh] w-full max-w-lg overflow-y-auto p-5">
        <div className="flex items-start justify-between gap-2">
          <h2 className="text-lg font-semibold text-[var(--text-primary)]">拆分商品</h2>
          <button
            type="button"
            className="rounded px-2 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          {productName} · 当前数量 {currentQuantity}
        </p>
        <div className="mt-3 space-y-3">
          <div>
            <div className="mb-1 text-xs text-[var(--text-muted)]">拆分成几个商品</div>
            <Input value={count} onChange={updateCount} className="w-20" />
          </div>
          {children.map((child, idx) => (
            <div key={idx} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 text-sm">
              <div className="mb-2 text-xs text-[var(--text-muted)]">子商品 {idx + 1}</div>
              <Input
                value={child.shortName}
                onChange={(v) =>
                  setChildren((prev) => prev.map((c, i) => (i === idx ? { ...c, shortName: v } : c)))
                }
                placeholder="名称（同时作为直播短名）"
              />
              <div className="mt-2">
                <Input
                  value={child.quantity}
                  onChange={(v) =>
                    setChildren((prev) => prev.map((c, i) => (i === idx ? { ...c, quantity: v } : c)))
                  }
                  placeholder="数量"
                  className="w-24"
                />
              </div>
            </div>
          ))}
          {qtyMismatch && (
            <p className="text-xs text-amber-400">
              拆分数量合计必须等于原商品全部数量{currentQuantity}。
            </p>
          )}
          {error && <p className="text-xs text-red-300">{error}</p>}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Btn type="button" variant="ghost" onClick={onClose}>
            取消
          </Btn>
          <Btn type="button" onClick={submit} loading={saving} loadingText="拆分中…" disabled={qtyMismatch}>
            确认拆分
          </Btn>
        </div>
      </div>
    </ModalPortal>
  );
}
