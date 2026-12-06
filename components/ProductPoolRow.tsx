'use client';

import { useEffect, useState } from 'react';
import { Btn } from '@/components/ui';
import ProductImageCell, { type ProductImageState } from '@/components/ProductImageCell';
import QuantityEditModal, { type QuantityEditSuccess } from '@/components/QuantityEditModal';
import SellingPriceEditor from '@/components/SellingPriceEditor';
import { parseJsonResponse } from '@/lib/fetch-json-client';
import {
  canSaveShortName,
  isShortNameDirty,
  parseShortNameSaveResponse,
  validateShortNameForSave,
} from '@/lib/product-pool-ui';
import { shouldShowConfirmedProductCodeSummary } from '@/lib/product-code-display';
import { getActionErrorMessage } from '@/lib/action-feedback';
import { useToast } from '@/components/ToastProvider';
import { formatProductFactDisplay } from '@/lib/product-fact-display';

export interface ProductPoolItem {
  id: number;
  originalName: string;
  originalColor: string;
  originalSpec: string;
  shortName: string;
  liveNameSuffix?: string;
  displayLiveName?: string;
  shortNameStatus: string;
  currentQuantity: number;
  referenceUnitCostMyr: number | null;
  sourceType?: string;
  sellingPriceMyr: number | null;
  hasImage: boolean;
  imageUrl: string | null;
  receivingProductCode?: string | null;
  receivingStatus?: string | null;
}

export default function ProductPoolRow({
  product,
  selected,
  onSelect,
  onPreview,
  onDetail,
  onShortNameSaved,
  onSellingPriceSaved,
  onImageChange,
  onFlash,
  onQuantityChanged,
  swapDisabled,
  readOnly = false,
  readOnlyHint,
}: {
  product: ProductPoolItem;
  selected?: boolean;
  onSelect?: (checked: boolean) => void;
  onPreview: (url: string) => void;
  onDetail: (id: number) => void;
  onShortNameSaved: (id: number, shortName: string) => void;
  onSellingPriceSaved?: (id: number, sellingPriceMyr: number | null) => void;
  onImageChange?: (updates: ProductImageState[]) => void;
  onFlash?: (message: string) => void;
  onQuantityChanged?: (productId: number, result: QuantityEditSuccess) => void;
  swapDisabled?: boolean;
  readOnly?: boolean;
  readOnlyHint?: string;
}) {
  const savedShortName = product.shortName ?? '';
  const [draft, setDraft] = useState(savedShortName);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);
  const [showQty, setShowQty] = useState(false);
  const toast = useToast();

  useEffect(() => {
    setDraft(savedShortName);
    setError(null);
  }, [product.id, savedShortName]);

  useEffect(() => {
    setSavedFlash(false);
  }, [product.id]);

  const dirty = isShortNameDirty(savedShortName, draft);
  const saveEnabled = !readOnly && canSaveShortName(savedShortName, draft, saving);

  const saveShortName = async () => {
    if (readOnly) {
      onFlash?.(readOnlyHint ?? '海运批次已完成，请先重新开启');
      toast.warning(readOnlyHint ?? '海运批次已完成，请先重新开启');
      return;
    }
    if (saving) return;
    const validationError = validateShortNameForSave(draft);
    if (validationError) {
      setError(validationError);
      toast.error(validationError);
      return;
    }
    if (!dirty) return;

    setSaving(true);
    setError(null);
    setSavedFlash(false);
    try {
      const res = await fetch(`/api/products/${product.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shortName: draft }),
      });
      const parsed = await parseJsonResponse(res);
      const result = parseShortNameSaveResponse(parsed, draft);
      if (!result.ok) {
        setError(result.error);
        toast.error(result.error);
        return;
      }
      onShortNameSaved(product.id, result.shortName);
      setDraft(result.shortName);
      setSavedFlash(true);
      toast.success('直播短名已保存');
      window.setTimeout(() => setSavedFlash(false), 2000);
    } catch (err) {
      const message = getActionErrorMessage(err, '短名保存失败');
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  const nameBlock = formatProductFactDisplay(product);
  const showProductCode = shouldShowConfirmedProductCodeSummary(
    product.receivingStatus,
    product.receivingProductCode,
  );

  return (
    <>
    <tr className="border-b border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]" data-testid={`product-row-${product.id}`} data-list-anchor={`product:${product.id}`}>
      <td className="px-3 py-3 align-middle">
        {!readOnly && (
          <input
            type="checkbox"
            checked={!!selected}
            onChange={(e) => onSelect?.(e.target.checked)}
            className="jc-checkbox"
            data-testid={`product-select-${product.id}`}
          />
        )}
      </td>
      <td className="w-28 px-4 py-3 align-middle">
        <ProductImageCell
          productId={product.id}
          hasImage={product.hasImage}
          imageUrl={product.imageUrl}
          size="lg"
          disabled={swapDisabled || readOnly}
          onPreview={onPreview}
          onImageChange={onImageChange}
          onFlash={onFlash}
        />
      </td>
      <td className="min-w-[260px] max-w-xl px-4 py-3 align-middle">
        <div
          className="jc-product-pool-original-name whitespace-normal break-words text-[var(--text-primary)]"
          data-testid={`product-original-name-${product.id}`}
        >
          {nameBlock.fullName}
        </div>
        {nameBlock.specification && (
          <div className="jc-product-pool-spec mt-1 whitespace-normal break-words text-[var(--text-secondary)]">
            <span data-testid={`product-spec-${product.id}`}>规格：{nameBlock.specification}</span>
          </div>
        )}
        {showProductCode && (
          <div
            className="jc-product-pool-spec jc-product-code-summary mt-1 text-[var(--text-secondary)]"
            data-testid={`product-code-summary-${product.id}`}
          >
            <span className="text-[var(--text-muted)]">商品编号：</span>
            <span className="text-[var(--text-secondary)]">{product.receivingProductCode?.trim()}</span>
          </div>
        )}
      </td>
      <td
        className="w-28 min-w-28 px-4 py-3 text-center align-middle font-mono text-[var(--text-primary)]"
        data-testid={`product-cost-${product.id}`}
      >
        {product.referenceUnitCostMyr != null ? `RM${product.referenceUnitCostMyr.toFixed(2)}` : '—'}
      </td>
      <td className="w-36 min-w-36 px-4 py-3 text-center align-middle">
        <SellingPriceEditor
          productId={product.id}
          sellingPriceMyr={product.sellingPriceMyr ?? null}
          compact
          onSaved={(id, value) => onSellingPriceSaved?.(id, value)}
        />
      </td>
      <td className="min-w-[280px] px-4 py-3 align-middle">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
          <textarea
            data-testid={`short-name-input-${product.id}`}
            value={draft}
            readOnly={readOnly}
            title={readOnly ? readOnlyHint : undefined}
            onChange={(e) => {
              if (readOnly) return;
              setDraft(e.target.value);
              setError(null);
              setSavedFlash(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) e.preventDefault();
            }}
            rows={2}
            className="jc-product-pool-short-name jc-product-pool-short-name-input min-h-[64px] w-full flex-1 resize-y rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-3 py-2 text-[var(--text-secondary)] placeholder:text-[var(--text-disabled)] focus:border-[var(--accent-primary)] focus:outline-none"
            placeholder="直播短名"
          />
          <div className="flex shrink-0 flex-col items-stretch gap-1 sm:w-20">
            <Btn
              data-testid={`short-name-save-${product.id}`}
              onClick={() => void saveShortName()}
              disabled={!saveEnabled}
              loading={saving}
              loadingText="保存中…"
              title={readOnly ? readOnlyHint : undefined}
              className={dirty && !saving && !readOnly ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)]' : ''}
            >
              保存
            </Btn>
            {dirty && !saving && !error && (
              <span className="text-center text-xs text-amber-300" data-testid={`short-name-unsaved-${product.id}`}>
                未保存
              </span>
            )}
            {savedFlash && (
              <span className="text-center text-xs text-emerald-300" data-testid={`short-name-saved-${product.id}`}>
                已保存
              </span>
            )}
            {error && (
              <span className="text-center text-xs text-red-300" data-testid={`short-name-error-${product.id}`}>
                {error}
              </span>
            )}
          </div>
        </div>
      </td>
      <td className="w-24 px-4 py-3 text-center align-middle text-[var(--text-primary)]">
        <div className="font-mono font-semibold">{product.currentQuantity}</div>
                {!readOnly && product.sourceType !== 'bundle' && (
          <button
            type="button"
            className="mt-1 rounded px-2 py-1 text-xs font-medium text-[var(--info)] hover:bg-[var(--bg-hover)]"
            onClick={() => setShowQty(true)}
          >
            修改
          </button>
        )}
      </td>
      <td className="w-28 px-4 py-3 text-center align-middle">
        <Btn variant="ghost" onClick={() => onDetail(product.id)}>
          查看详情
        </Btn>
      </td>
    </tr>
    {showQty && (
            <QuantityEditModal
        productId={product.id}
        currentQuantity={product.currentQuantity}
        sourceType={product.sourceType}
        currentUnitCostMyr={product.referenceUnitCostMyr}
        onClose={() => setShowQty(false)}
        onSuccess={(result) => {
          onQuantityChanged?.(product.id, result);
          onFlash?.(result.warning ?? '数量已更新');
        }}
      />
    )}
    </>
  );
}
