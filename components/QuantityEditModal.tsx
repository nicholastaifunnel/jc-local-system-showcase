'use client';

import { useEffect, useState } from 'react';
import { Btn, Input } from '@/components/ui';
import ModalPortal from '@/components/ModalPortal';

type CostMode = 'keep_unit_cost' | 'spread_by_quantity';

export interface QuantityEditSuccess {
  afterQuantity: number;
  afterUnitCostMyr: number | null;
  warning?: string;
}

interface QuantityEditModalProps {
  productId: number;
  currentQuantity: number;
  sourceType?: string | null;
  currentUnitCostMyr?: number | null;
  onClose: () => void;
  onSuccess: (result: QuantityEditSuccess) => void;
}

function formatCostMyr(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? '—' : value.toFixed(2);
}

function isSpreadBlocked(sourceType?: string | null, currentUnitCostMyr?: number | null): boolean {
  if (sourceType === 'bundle' || sourceType === 'manual_receiving') return true;
  if (currentUnitCostMyr == null || !Number.isFinite(currentUnitCostMyr) || currentUnitCostMyr <= 0) return true;
  return false;
}

function spreadBlockReason(sourceType?: string | null, currentUnitCostMyr?: number | null): string {
  if (sourceType === 'bundle') {
    return '配套商品请使用「保持原单位本钱」，不能按新数量摊分本钱。';
  }
  if (sourceType === 'manual_receiving') {
    return '手动添加的商品请使用「保持原单位本钱」，不能按新数量摊分本钱。';
  }
  if (currentUnitCostMyr == null || !Number.isFinite(currentUnitCostMyr) || currentUnitCostMyr <= 0) {
    return '当前本钱为 0 或未填写，不能按新数量摊分本钱。请改用「保持原单位本钱」。';
  }
  return '';
}

export default function QuantityEditModal({
  productId,
  currentQuantity,
  sourceType,
  currentUnitCostMyr,
  onClose,
  onSuccess,
}: QuantityEditModalProps) {
  const [newQuantity, setNewQuantity] = useState(String(currentQuantity));
  const [costMode, setCostMode] = useState<CostMode>('keep_unit_cost');
  const [preview, setPreview] = useState<{
    beforeUnitCostMyr: number | null;
    afterUnitCostMyr: number | null;
    referenceTotalMyr: number | null;
    confirmedReceivingWarning: boolean;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const spreadBlocked = isSpreadBlocked(sourceType, currentUnitCostMyr);
  const blockedReason = spreadBlockReason(sourceType, currentUnitCostMyr);

  useEffect(() => {
    if (spreadBlocked && costMode === 'spread_by_quantity') {
      setCostMode('keep_unit_cost');
    }
  }, [spreadBlocked, costMode]);

  useEffect(() => {
    const qty = parseFloat(newQuantity);
    if (!Number.isFinite(qty)) return;
    const mode = spreadBlocked ? 'keep_unit_cost' : costMode;
    fetch(`/api/products/${productId}/quantity?newQuantity=${qty}&costMode=${mode}`)
      .then((r) => r.json())
      .then((d) => {
        if (!d.error) setPreview(d);
      });
  }, [productId, newQuantity, costMode, spreadBlocked]);

  const submit = async () => {
    setSaving(true);
    setError(null);
    const mode = spreadBlocked ? 'keep_unit_cost' : costMode;
    const res = await fetch(`/api/products/${productId}/quantity`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        newQuantity: parseFloat(newQuantity),
        costMode: mode,
      }),
    });
    const data = await res.json();
    setSaving(false);
    if (data.error) {
      setError(data.error);
      return;
    }
    const rawCost = data.afterUnitCostMyr;
    onSuccess({
      afterQuantity: Number(data.afterQuantity),
      afterUnitCostMyr:
        rawCost === null || rawCost === undefined || !Number.isFinite(Number(rawCost))
          ? null
          : Number(rawCost),
      warning: data.confirmedReceivingWarning
        ? '商品数量已更新，但已确认点货记录保持不变。'
        : undefined,
    });
    onClose();
  };

  const qtyChanged = parseFloat(newQuantity) !== currentQuantity;

  return (
    <ModalPortal open zIndex={70} onClose={onClose}>
      <div className="jc-modal-panel w-full max-w-md p-5">
        <h2 className="text-lg font-semibold text-[var(--text-primary)]">修改数量</h2>
        <div className="mt-3 space-y-3 text-sm">
          <DetailRow label="当前数量" value={String(currentQuantity)} />
          <div>
            <div className="mb-1 text-xs text-[var(--text-muted)]">新数量</div>
            <Input value={newQuantity} onChange={setNewQuantity} className="w-24" />
          </div>
          {qtyChanged && (
            <div className="space-y-2">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  checked={costMode === 'keep_unit_cost'}
                  onChange={() => setCostMode('keep_unit_cost')}
                />
                <span>保持原单位本钱</span>
              </label>
              <label className={`flex items-center gap-2 ${spreadBlocked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}>
                <input
                  type="radio"
                  checked={costMode === 'spread_by_quantity'}
                  disabled={spreadBlocked}
                  onChange={() => {
                    if (!spreadBlocked) setCostMode('spread_by_quantity');
                  }}
                />
                <span>按新数量摊分本钱</span>
              </label>
              {spreadBlocked && <p className="text-xs text-amber-300">{blockedReason}</p>}
            </div>
          )}
          {preview && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 text-xs text-[var(--text-secondary)]">
              <div>修改前MYR单位：{formatCostMyr(preview.beforeUnitCostMyr)}</div>
              <div>修改后MYR单位：{formatCostMyr(preview.afterUnitCostMyr)}</div>
              <div>参考总价：{preview.referenceTotalMyr == null ? '—' : `RM${preview.referenceTotalMyr.toFixed(2)}`}</div>
            </div>
          )}
          {error && <p className="text-xs text-red-300">{error}</p>}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Btn variant="ghost" onClick={onClose}>
            取消
          </Btn>
          <Btn onClick={submit} loading={saving} loadingText="保存中…">
            保存
          </Btn>
        </div>
      </div>
    </ModalPortal>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[5rem_1fr] gap-2">
      <div className="text-[var(--text-muted)]">{label}</div>
      <div className="text-[var(--text-secondary)]">{value}</div>
    </div>
  );
}