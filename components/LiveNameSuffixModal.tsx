'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Image from 'next/image';
import ModalPortal from '@/components/ModalPortal';
import { Btn } from '@/components/ui';
import { getActionErrorMessage } from '@/lib/action-feedback';
import {
  composeLiveDisplayName,
  LiveNameSuffixValidationError,
  normalizeLiveNameSuffix,
} from '@/lib/live-display-name';
import { useToast } from '@/components/ToastProvider';

export interface LiveNameSuffixProduct {
  productId: number;
  shipmentId: number;
  shortName: string;
  originalName: string;
  liveNameSuffix: string;
  imageUrl: string | null;
}

export default function LiveNameSuffixModal({ product, onClose, onSaved }: {
  product: LiveNameSuffixProduct;
  onClose: () => void;
  onSaved: (result: { productId: number; liveNameSuffix: string; displayLiveName: string }) => void;
}) {
  const [savedValue, setSavedValue] = useState(product.liveNameSuffix ?? '');
  const [value, setValue] = useState(product.liveNameSuffix ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const dirty = value !== savedValue;
  const baseName = product.shortName.trim() || product.originalName;
  const preview = useMemo(() => {
    try { return composeLiveDisplayName(baseName, value); } catch { return baseName; }
  }, [baseName, value]);

  useEffect(() => {
    inputRef.current?.focus();
    let active = true;
    fetch(`/api/products/${product.productId}/live-name-suffix?shipmentId=${product.shipmentId}`)
      .then((response) => response.json())
      .then((data) => {
        if (!active || data.error || typeof data.liveNameSuffix !== 'string') return;
        setSavedValue(data.liveNameSuffix);
        setValue(data.liveNameSuffix);
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [product.productId, product.shipmentId]);

  const requestClose = () => {
    if (saving) return;
    if (dirty) { setConfirmDiscard(true); return; }
    onClose();
  };

  const save = async () => {
    let normalized: string;
    try { normalized = normalizeLiveNameSuffix(value); } catch (err) {
      const message = err instanceof LiveNameSuffixValidationError ? err.message : '直播名称补充格式错误';
      setError(message); toast.error(message); return;
    }
    setSaving(true); setError(null);
    try {
      const res = await fetch(`/api/products/${product.productId}/live-name-suffix`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shipmentId: product.shipmentId, liveNameSuffix: normalized }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) {
        const message = getActionErrorMessage(data.error ?? data, '直播名称补充保存失败');
        setError(message); toast.error(message); return;
      }
      onSaved(data);
      toast.success(normalized ? '直播名称补充已保存' : '直播名称补充已移除');
      onClose();
    } catch (err) {
      const message = getActionErrorMessage(err, '直播名称补充保存失败');
      setError(message); toast.error(message);
    } finally { setSaving(false); }
  };

  return (
    <ModalPortal open onClose={requestClose} zIndex={80}>
      <div className="jc-modal-panel w-[460px] max-w-[calc(100vw-32px)] p-5">
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-lg font-semibold text-[var(--text-primary)]">补充直播名称</h2>
          <button type="button" onClick={requestClose} className="rounded-lg px-2 py-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]" aria-label="关闭">✕</button>
        </div>
        <div className="mt-4 flex gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3">
          <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[var(--bg-sidebar)] text-xs text-[var(--text-muted)]">
            {product.imageUrl ? <Image src={product.imageUrl} alt="商品缩略图" width={56} height={56} className="h-full w-full object-cover" unoptimized /> : '暂无图片'}
          </div>
          <div className="min-w-0"><div className="text-sm font-medium text-[var(--text-primary)]">{baseName}</div>{savedValue && <div className="mt-1 text-xs text-[var(--text-secondary)]">当前：{composeLiveDisplayName(baseName, savedValue)}</div>}</div>
        </div>
        <label className="mt-4 block text-sm font-medium text-[var(--text-primary)]" htmlFor="live-name-suffix-input">直播名称补充</label>
        <input ref={inputRef} id="live-name-suffix-input" value={value} onChange={(event) => { setValue(event.target.value); setError(null); }} placeholder="例如：50个、200页、8个/套" className="mt-2 h-[42px] w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-disabled)] focus:border-[var(--accent-primary)] focus:outline-none" aria-describedby="live-name-suffix-help" />
        <p id="live-name-suffix-help" className="mt-2 text-xs text-[var(--text-secondary)]">这不是采购数量或已收数量。</p>
        <p className="mt-1 text-xs text-[var(--text-muted)]">保存后将用于此商品的所有页面及后续导出。</p>
        {error && <p className="mt-2 text-xs text-red-300">{error}</p>}
        <div className="mt-4 rounded-lg bg-[var(--bg-sidebar)] p-3"><div className="text-xs text-[var(--text-muted)]">最终名称预览</div><div className="mt-1 text-base font-semibold text-[var(--text-primary)]">{preview}</div></div>
        <div className="mt-5 flex justify-end gap-2"><Btn variant="ghost" onClick={requestClose} disabled={saving}>取消</Btn><Btn onClick={() => void save()} loading={saving} loadingText="保存中…">保存</Btn></div>
        {confirmDiscard && <div className="mt-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-hover)] p-3"><p className="text-sm text-[var(--text-primary)]">尚未保存直播名称补充，确定关闭吗？</p><div className="mt-3 flex justify-end gap-2"><Btn variant="ghost" onClick={() => setConfirmDiscard(false)}>继续编辑</Btn><Btn variant="secondary" onClick={onClose}>确定关闭</Btn></div></div>}
      </div>
    </ModalPortal>
  );
}
