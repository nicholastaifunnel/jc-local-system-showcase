'use client';

import { useEffect, useState } from 'react';
import { Btn } from '@/components/ui';
import { parseJsonResponse } from '@/lib/fetch-json-client';
import { getActionErrorMessage } from '@/lib/action-feedback';
import {
  formatSellingPriceDisplay,
  parseSellingPriceInput,
} from '@/lib/selling-price';
import { useToast } from '@/components/ToastProvider';

export default function SellingPriceEditor({
  productId,
  sellingPriceMyr,
  onSaved,
  compact = false,
  disabled = false,
  disabledHint,
}: {
  productId: number;
  sellingPriceMyr: number | null;
  onSaved: (productId: number, sellingPriceMyr: number | null) => void;
  compact?: boolean;
  disabled?: boolean;
  disabledHint?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(
    sellingPriceMyr != null ? sellingPriceMyr.toFixed(2) : '',
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);
  const toast = useToast();

  useEffect(() => {
    if (!editing) {
      setDraft(sellingPriceMyr != null ? sellingPriceMyr.toFixed(2) : '');
      setError(null);
    }
  }, [productId, sellingPriceMyr, editing]);

  useEffect(() => {
    setSavedFlash(false);
  }, [productId]);

  const beginEdit = () => {
    if (disabled) {
      toast.warning(disabledHint ?? '当前不可编辑卖价');
      return;
    }
    setDraft(sellingPriceMyr != null ? sellingPriceMyr.toFixed(2) : '');
    setError(null);
    setEditing(true);
  };

  const cancel = () => {
    setDraft(sellingPriceMyr != null ? sellingPriceMyr.toFixed(2) : '');
    setError(null);
    setEditing(false);
  };

  const persist = async (next: number | null) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    setSavedFlash(false);
    try {
      const res = await fetch(`/api/products/${productId}/selling-price`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sellingPriceMyr: next }),
      });
      const parsed = await parseJsonResponse<{
        sellingPriceMyr?: number | null;
        error?: string;
      }>(res);
      if (!parsed.ok || !res.ok || parsed.data?.error) {
        const message = parsed.error || parsed.data?.error || '卖价保存失败';
        setError(message);
        toast.error(message);
        return;
      }
      const data = parsed.data!;
      const saved =
        data.sellingPriceMyr === null || data.sellingPriceMyr === undefined
          ? null
          : Number(data.sellingPriceMyr);
      onSaved(productId, saved);
      setEditing(false);
      setSavedFlash(true);
      toast.success(saved === null ? '卖价已清空' : '卖价已保存');
      window.setTimeout(() => setSavedFlash(false), 2000);
    } catch (err) {
      const message = getActionErrorMessage(err, '卖价保存失败');
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    if (disabled) {
      toast.warning(disabledHint ?? '当前不可编辑卖价');
      return;
    }
    const parsed = parseSellingPriceInput(draft);
    if (!parsed.ok) {
      setError(parsed.error);
      toast.error(parsed.error);
      return;
    }
    await persist(parsed.value);
  };

  const clear = async () => {
    if (disabled) {
      toast.warning(disabledHint ?? '当前不可编辑卖价');
      return;
    }
    await persist(null);
  };

  if (!editing) {
    return (
      <div
        className={compact ? 'flex flex-col items-center gap-1' : 'flex flex-wrap items-center gap-2'}
        data-testid={`selling-price-view-${productId}`}
      >
        <span
          className="font-mono text-[var(--text-primary)]"
          data-testid={`selling-price-value-${productId}`}
        >
          {formatSellingPriceDisplay(sellingPriceMyr)}
        </span>
        <button
          type="button"
          className="rounded px-2 py-1 text-xs font-medium text-[var(--info)] hover:bg-[var(--bg-hover)]"
          data-testid={`selling-price-edit-${productId}`}
          title={disabled ? disabledHint : undefined}
          onClick={beginEdit}
        >
          {sellingPriceMyr == null ? '填写' : '修改'}
        </button>
        {savedFlash && (
          <span className="text-xs text-emerald-300" data-testid={`selling-price-saved-${productId}`}>
            已保存
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      className={compact ? 'flex flex-col items-stretch gap-1' : 'flex flex-col gap-1'}
      data-testid={`selling-price-editor-${productId}`}
    >
      <input
        type="text"
        inputMode="decimal"
        data-testid={`selling-price-input-${productId}`}
        value={draft}
        disabled={saving || disabled}
        onChange={(e) => {
          setDraft(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void save();
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            cancel();
          }
        }}
        className="w-full min-w-[5.5rem] rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-center font-mono text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
        placeholder="卖价 MYR"
      />
      <div className="flex flex-wrap justify-center gap-1">
        <Btn
          data-testid={`selling-price-save-${productId}`}
          onClick={() => void save()}
          disabled={saving || disabled}
          loading={saving}
          loadingText="保存中…"
          className="!h-7 !px-2 !text-xs"
        >
          保存
        </Btn>
        <Btn
          variant="ghost"
          data-testid={`selling-price-cancel-${productId}`}
          onClick={cancel}
          disabled={saving}
          className="!h-7 !px-2 !text-xs"
        >
          取消
        </Btn>
        <Btn
          variant="ghost"
          data-testid={`selling-price-clear-${productId}`}
          onClick={() => void clear()}
          disabled={saving || disabled}
          className="!h-7 !px-2 !text-xs"
        >
          清空
        </Btn>
      </div>
      {error && (
        <span className="text-center text-xs text-red-300" data-testid={`selling-price-error-${productId}`}>
          {error}
        </span>
      )}
    </div>
  );
}
