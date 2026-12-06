'use client';

import { useState } from 'react';
import ProductImageCell, { cacheBust, type ProductImageState } from '@/components/ProductImageCell';
import ProductImageManager from '@/components/ProductImageManager';
import { Btn } from '@/components/ui';
import { parseJsonResponse } from '@/lib/fetch-json-client';

export interface BundleImageCandidate {
  imageId: number;
  sourceProductId: number;
  sourceProductName: string;
  imageUrl: string;
  isCurrentBundleImage: boolean;
}

interface BundleImagePickerProps {
  bundleProductId: number;
  currentImage: { hasImage: boolean; imageUrl: string | null };
  candidates: BundleImageCandidate[];
  onPreview: (url: string) => void;
  onImageChange: (info: ProductImageState) => void;
  onFlash?: (message: string) => void;
  onCandidatesChange?: (payload: {
    currentImage: { hasImage: boolean; imageUrl: string | null };
    candidates: BundleImageCandidate[];
  }) => void;
}

export default function BundleImagePicker({
  bundleProductId,
  currentImage,
  candidates,
  onPreview,
  onImageChange,
  onFlash,
  onCandidatesChange,
}: BundleImagePickerProps) {
  const [busyId, setBusyId] = useState<number | null>(null);
  const [display, setDisplay] = useState(currentImage);

  const refreshFromApi = async () => {
    const res = await fetch(`/api/products/${bundleProductId}/bundle-images`);
    const parsed = await parseJsonResponse<{
      currentImage: { hasImage: boolean; imageUrl: string | null };
      candidates: BundleImageCandidate[];
      error?: string;
    }>(res);
    if (!parsed.ok || !parsed.data || parsed.data.error) return null;
    setDisplay(parsed.data.currentImage);
    onCandidatesChange?.({
      currentImage: parsed.data.currentImage,
      candidates: parsed.data.candidates,
    });
    onImageChange({
      productId: bundleProductId,
      hasImage: parsed.data.currentImage.hasImage,
      imageUrl: parsed.data.currentImage.imageUrl
        ? cacheBust(parsed.data.currentImage.imageUrl)
        : null,
    });
    return parsed.data;
  };

  const setFromCandidate = async (imageId: number) => {
    setBusyId(imageId);
    try {
      const res = await fetch(`/api/products/${bundleProductId}/bundle-images`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceImageId: imageId }),
      });
      const parsed = await parseJsonResponse<{ error?: string }>(res);
      if (!parsed.ok || !parsed.data || parsed.data.error) {
        onFlash?.(parsed.data?.error ?? parsed.error ?? '设置主图失败');
        return;
      }
      await refreshFromApi();
      onFlash?.('已设为主图');
    } finally {
      setBusyId(null);
    }
  };

  const removeMainImage = async () => {
    setBusyId(-1);
    try {
      const res = await fetch(`/api/products/${bundleProductId}/bundle-images`, { method: 'DELETE' });
      const parsed = await parseJsonResponse<{ error?: string }>(res);
      if (!parsed.ok || !parsed.data || parsed.data.error) {
        onFlash?.(parsed.data?.error ?? parsed.error ?? '删除主图失败');
        return;
      }
      await refreshFromApi();
      onFlash?.('已删除配套主图');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3">
      <div className="text-xs text-[var(--text-muted)]">商品图片</div>
      <div>
        <div className="mb-1 text-xs text-[var(--text-muted)]">当前主图</div>
        <ProductImageCell
          productId={bundleProductId}
          hasImage={display.hasImage}
          imageUrl={display.imageUrl}
          onPreview={onPreview}
          disabled
          draggable={false}
        />
        {display.hasImage && (
          <Btn
            type="button"
            variant="ghost"
            className="mt-2 px-2 py-1 text-xs"
            disabled={busyId !== null}
            onClick={removeMainImage}
          >
            删除当前配套主图
          </Btn>
        )}
      </div>

      {candidates.length > 0 && (
        <div>
          <div className="mb-2 text-xs text-[var(--text-muted)]">可选择图片（来自组成商品）</div>
          <div className="flex flex-wrap gap-3">
            {candidates.map((c) => (
              <div key={c.imageId} className="flex flex-col items-center gap-1">
                <button
                  type="button"
                  className={`overflow-hidden rounded-lg border ${
                    c.isCurrentBundleImage ? 'border-[var(--accent-primary)]' : 'border-[var(--border-default)]'
                  }`}
                  onClick={() => onPreview(c.imageUrl)}
                >
                  <img src={c.imageUrl} alt={c.sourceProductName} className="h-20 w-20 object-cover" />
                </button>
                <span className="max-w-[5rem] truncate text-[10px] text-[var(--text-muted)]">{c.sourceProductName}</span>
                <Btn
                  type="button"
                  variant="secondary"
                  className="px-2 py-0.5 text-[10px]"
                  disabled={busyId !== null || c.isCurrentBundleImage}
                  onClick={() => setFromCandidate(c.imageId)}
                >
                  {c.isCurrentBundleImage ? '当前主图' : busyId === c.imageId ? '设置中...' : '设为主图'}
                </Btn>
              </div>
            ))}
          </div>
        </div>
      )}

      <div>
        <div className="mb-1 text-xs text-[var(--text-muted)]">上传新图片</div>
        <ProductImageManager
          productId={bundleProductId}
          hasImage={display.hasImage}
          imageUrl={display.imageUrl}
          onPreview={onPreview}
          onImageChange={(info) => {
            setDisplay({ hasImage: info.hasImage, imageUrl: info.imageUrl });
            onImageChange(info);
            void refreshFromApi();
          }}
          onFlash={onFlash}
        />
      </div>
    </div>
  );
}

/** Radio group for BundleModal create-time image selection */
export function BundleCreateImageSelector({
  products,
  selectedProductId,
  onChange,
}: {
  products: Array<{ id: number; shortName: string; originalName: string; hasImage: boolean }>;
  selectedProductId: number | null;
  onChange: (productId: number | null) => void;
}) {
  const withImages = products.filter((p) => p.hasImage);
  if (withImages.length === 0) return null;

  return (
    <div className="space-y-2">
      <div className="text-xs text-[var(--text-muted)]">配套主图（可选）</div>
      <label className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
        <input
          type="radio"
          name="bundle-image"
          checked={selectedProductId === null}
          onChange={() => onChange(null)}
        />
        暂时不设置
      </label>
      {withImages.map((p) => (
        <label key={p.id} className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
          <input
            type="radio"
            name="bundle-image"
            checked={selectedProductId === p.id}
            onChange={() => onChange(p.id)}
          />
          使用「{p.shortName || p.originalName}」图片
        </label>
      ))}
    </div>
  );
}
