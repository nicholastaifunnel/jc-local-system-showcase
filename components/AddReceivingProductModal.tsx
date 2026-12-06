'use client';

import { useRef, useState } from 'react';
import ModalPortal from '@/components/ModalPortal';
import { Btn, Input } from '@/components/ui';
import { parseJsonResponse } from '@/lib/fetch-json-client';

interface AddReceivingProductModalProps {
  shipmentId: number;
  onClose: () => void;
  onSuccess: () => void;
}

type PriceMode = 'unit' | 'total';

export default function AddReceivingProductModal({
  shipmentId,
  onClose,
  onSuccess,
}: AddReceivingProductModalProps) {
  const [shortName, setShortName] = useState('');
  const [quantity, setQuantity] = useState('');
  const [priceMode, setPriceMode] = useState<PriceMode>('unit');
  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const submit = async () => {
    setSaving(true);
    setError(null);

    const qty = parseFloat(quantity);
    const amt = parseFloat(amount);
    if (!shortName.trim()) {
      setError('直播短名不能为空');
      setSaving(false);
      return;
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      setError('数量必须大于 0');
      setSaving(false);
      return;
    }
    if (!Number.isFinite(amt) || amt < 0) {
      setError('金额无效');
      setSaving(false);
      return;
    }

    const formData = new FormData();
    formData.append('shipmentId', String(shipmentId));
    formData.append('shortName', shortName.trim());
    formData.append('quantity', String(qty));
    formData.append('priceMode', priceMode);
    formData.append('amount', String(amt));
    if (notes.trim()) formData.append('notes', notes.trim());
    if (imageFile) formData.append('image', imageFile);

    const res = await fetch('/api/receiving/add', { method: 'POST', body: formData });
    const parsed = await parseJsonResponse<{ error?: string }>(res);
    setSaving(false);

    if (!parsed.ok || !parsed.data || parsed.data.error) {
      setError(parsed.data?.error ?? parsed.error ?? '添加失败');
      return;
    }

    onSuccess();
    onClose();
  };

  return (
    <ModalPortal open zIndex={70} onClose={onClose}>
      <div className="jc-modal-panel w-full max-w-md p-5">
        <h2 className="text-lg font-semibold text-[var(--text-primary)]">添加点货商品</h2>
        <div className="mt-3 space-y-3 text-sm">
          <div>
            <div className="mb-1 text-xs text-[var(--text-muted)]">直播短名（必填）</div>
            <Input value={shortName} onChange={setShortName} placeholder="与商品名称保持一致" />
          </div>
          <div>
            <div className="mb-1 text-xs text-[var(--text-muted)]">数量（必填）</div>
            <Input value={quantity} onChange={setQuantity} className="w-24" placeholder="正数" />
          </div>
          <div>
            <div className="mb-1 text-xs text-[var(--text-muted)]">价格模式</div>
            <div className="flex gap-4 text-[var(--text-secondary)]">
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  checked={priceMode === 'unit'}
                  onChange={() => setPriceMode('unit')}
                />
                单价
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  checked={priceMode === 'total'}
                  onChange={() => setPriceMode('total')}
                />
                总价
              </label>
            </div>
          </div>
          <div>
            <div className="mb-1 text-xs text-[var(--text-muted)]">
              {priceMode === 'unit' ? '单价 (MYR)' : '总价 (MYR)'}
            </div>
            <Input value={amount} onChange={setAmount} className="w-32" />
          </div>
          <div>
            <div className="mb-1 text-xs text-[var(--text-muted)]">图片（可选）</div>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => setImageFile(e.target.files?.[0] ?? null)}
            />
            <div className="flex items-center gap-2">
              <Btn type="button" variant="ghost" onClick={() => fileRef.current?.click()}>
                选择图片
              </Btn>
              <span className="truncate text-xs text-[var(--text-muted)]">{imageFile?.name ?? '未选择'}</span>
            </div>
          </div>
          <div>
            <div className="mb-1 text-xs text-[var(--text-muted)]">备注（可选）</div>
            <Input value={notes} onChange={setNotes} />
          </div>
          {error && <p className="text-xs text-red-300">{error}</p>}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Btn type="button" variant="ghost" onClick={onClose}>
            取消
          </Btn>
          <Btn type="button" onClick={submit} loading={saving} loadingText="添加中…">
            添加商品
          </Btn>
        </div>
      </div>
    </ModalPortal>
  );
}
