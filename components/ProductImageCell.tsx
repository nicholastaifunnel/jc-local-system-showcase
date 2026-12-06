'use client';

import { useCallback, useEffect, useState } from 'react';
import { parseJsonResponse } from '@/lib/fetch-json-client';
import { PRODUCT_POOL_IMAGE_SIZE_PX } from '@/lib/product-pool-ui';

export interface ProductImageState {
  productId: number;
  hasImage: boolean;
  imageUrl: string | null;
}

const DRAG_MIME = 'application/x-jc-product-id';

const SIZE_MAP = {
  sm: 32,
  md: 64,
  lg: PRODUCT_POOL_IMAGE_SIZE_PX,
} as const;

export function cacheBust(url: string): string {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}v=${Date.now()}`;
}

export default function ProductImageCell({
  productId,
  hasImage,
  imageUrl,
  size = 'lg',
  draggable = true,
  droppable = true,
  disabled = false,
  onPreview,
  previewLabel = '查看商品大图',
  onImageChange,
  onFlash,
}: {
  productId: number;
  hasImage: boolean;
  imageUrl: string | null;
  size?: keyof typeof SIZE_MAP;
  draggable?: boolean;
  droppable?: boolean;
  disabled?: boolean;
  onPreview?: (url: string) => void;
  previewLabel?: string;
  onImageChange?: (updates: ProductImageState[]) => void;
  onFlash?: (message: string) => void;
}) {
  const px = SIZE_MAP[size];
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dropHover, setDropHover] = useState(false);
  const [displayHasImage, setDisplayHasImage] = useState(hasImage);
  const [displayUrl, setDisplayUrl] = useState(imageUrl);

  useEffect(() => {
    setDisplayHasImage(hasImage);
    setDisplayUrl(imageUrl);
  }, [hasImage, imageUrl, productId]);

  const handleDragStart = (e: React.DragEvent) => {
    if (!displayHasImage || !draggable || disabled || busy) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.setData(DRAG_MIME, String(productId));
    e.dataTransfer.effectAllowed = 'move';
    setDragging(true);
  };

  const handleDragEnd = () => {
    setDragging(false);
    setDropHover(false);
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (!droppable || disabled || busy) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDropHover(true);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDropHover(false);
    if (!droppable || disabled || busy) return;

    const sourceId = parseInt(e.dataTransfer.getData(DRAG_MIME), 10);
    if (!Number.isFinite(sourceId) || sourceId === productId) return;

    const prevHasImage = displayHasImage;
    const prevUrl = displayUrl;

    setBusy(true);
    try {
      const res = await fetch('/api/product-images/swap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'swap_product_images',
          sourceProductId: sourceId,
          targetProductId: productId,
        }),
      });
      const parsed = await parseJsonResponse<{
        source: ProductImageState;
        target: ProductImageState;
        error?: string;
      }>(res);

      if (!parsed.ok || !parsed.data?.source || !parsed.data?.target) {
        throw new Error(parsed.error ?? parsed.data?.error ?? '图片交换失败');
      }

      const updates: ProductImageState[] = [
        {
          ...parsed.data.source,
          imageUrl: parsed.data.source.imageUrl ? cacheBust(parsed.data.source.imageUrl) : null,
        },
        {
          ...parsed.data.target,
          imageUrl: parsed.data.target.imageUrl ? cacheBust(parsed.data.target.imageUrl) : null,
        },
      ];

      const mine = updates.find((u) => u.productId === productId);
      if (mine) {
        setDisplayHasImage(mine.hasImage);
        setDisplayUrl(mine.imageUrl);
      }
      onImageChange?.(updates);
      onFlash?.('图片已交换');
    } catch (err) {
      setDisplayHasImage(prevHasImage);
      setDisplayUrl(prevUrl);
      onFlash?.(err instanceof Error ? err.message : '图片交换失败');
    } finally {
      setBusy(false);
    }
  };

  const boxClass = `relative flex shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-[var(--bg-input)] transition-all ${
    dropHover ? 'border-[var(--accent-primary)] ring-2 ring-[rgb(47_125_223_/_0.32)]' : 'border-[var(--border-default)]'
  } ${dragging ? 'opacity-50' : ''} ${busy ? 'pointer-events-none opacity-60' : ''}`;

  return (
    <div
      className={boxClass}
      style={{ width: px, height: px }}
      data-testid={displayHasImage ? `product-image-${productId}` : `product-image-placeholder-${productId}`}
      onDragOver={handleDragOver}
      onDragLeave={() => setDropHover(false)}
      onDrop={handleDrop}
    >
      {dropHover && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-[rgb(47_125_223_/_0.16)] text-[10px] leading-tight text-[var(--info)]">
          松开以交换图片
        </div>
      )}
      {displayHasImage && displayUrl ? (
        <button
          type="button"
          draggable={draggable && !disabled && !busy}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onClick={() => onPreview?.(displayUrl)}
          aria-label={onPreview ? previewLabel : undefined}
          className={`h-full w-full ${draggable && !disabled ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:ring-inset'}`}
          title={draggable && !disabled ? '拖动可与其他商品交换图片' : onPreview ? previewLabel : undefined}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={displayUrl}
            alt=""
            className="h-full w-full object-cover"
            draggable={false}
            onError={() => { setDisplayHasImage(false); setDisplayUrl(null); }}
          />
        </button>
      ) : (
        <div className="flex h-full w-full items-center justify-center border border-dashed border-[var(--border-default)] text-xs text-[var(--text-disabled)]">
          缺图
        </div>
      )}
    </div>
  );
}

export function useProductImageSync<T extends { hasImage: boolean; imageUrl: string | null }>(
  setItems: React.Dispatch<React.SetStateAction<T[]>>,
  getProductId: (item: T) => number = (item) => (item as T & { id: number }).id,
) {
  return useCallback(
    (updates: ProductImageState[]) => {
      setItems((prev) =>
        prev.map((item) => {
          const pid = getProductId(item);
          const u = updates.find((x) => x.productId === pid);
          return u ? { ...item, hasImage: u.hasImage, imageUrl: u.imageUrl } : item;
        }),
      );
    },
    [setItems, getProductId],
  );
}
