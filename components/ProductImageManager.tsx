'use client';

import { useEffect, useRef, useState } from 'react';
import ProductImageCell, { cacheBust, type ProductImageState } from '@/components/ProductImageCell';
import { Btn } from '@/components/ui';
import { parseJsonResponse } from '@/lib/fetch-json-client';
import { PRODUCT_POOL_IMAGE_SIZE_PX } from '@/lib/product-pool-ui';

export default function ProductImageManager({
  productId,
  hasImage,
  imageUrl,
  onPreview,
  onImageChange,
  onFlash,
}: {
  productId: number;
  hasImage: boolean;
  imageUrl: string | null;
  onPreview: (url: string) => void;
  onImageChange: (info: ProductImageState) => void;
  onFlash?: (message: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingPreview, setPendingPreview] = useState<string | null>(null);
  const [confirmMode, setConfirmMode] = useState<'add' | 'replace' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [displayHasImage, setDisplayHasImage] = useState(hasImage);
  const [displayUrl, setDisplayUrl] = useState(imageUrl);

  useEffect(() => {
    setDisplayHasImage(hasImage);
    setDisplayUrl(imageUrl);
  }, [hasImage, imageUrl, productId]);

  const openFilePicker = (mode: 'add' | 'replace') => {
    setConfirmMode(mode);
    fileRef.current?.click();
  };

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPendingFile(file);
    setPendingPreview(URL.createObjectURL(file));
    e.target.value = '';
  };

  const cancelPending = () => {
    if (pendingPreview) URL.revokeObjectURL(pendingPreview);
    setPendingFile(null);
    setPendingPreview(null);
    setConfirmMode(null);
  };

  const confirmUpload = async () => {
    if (!pendingFile) return;
    setBusy(true);
    try {
      const formData = new FormData();
      formData.append('image', pendingFile);
      const res = await fetch(`/api/product-images/${productId}`, { method: 'POST', body: formData });
      const parsed = await parseJsonResponse<ProductImageState & { error?: string }>(res);
      if (!parsed.ok || !parsed.data) {
        throw new Error(parsed.error ?? '图片保存失败');
      }
      const info: ProductImageState = {
        productId,
        hasImage: parsed.data.hasImage,
        imageUrl: parsed.data.imageUrl ? cacheBust(parsed.data.imageUrl) : null,
      };
      setDisplayHasImage(info.hasImage);
      setDisplayUrl(info.imageUrl);
      onImageChange(info);
      onFlash?.('图片已保存');
      cancelPending();
    } catch (err) {
      onFlash?.(err instanceof Error ? err.message : '图片保存失败');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/product-images/${productId}`, { method: 'DELETE' });
      const parsed = await parseJsonResponse<ProductImageState & { error?: string }>(res);
      if (!parsed.ok || !parsed.data) {
        throw new Error(parsed.error ?? '图片删除失败');
      }
      const info: ProductImageState = { productId, hasImage: false, imageUrl: null };
      setDisplayHasImage(false);
      setDisplayUrl(null);
      onImageChange(info);
      onFlash?.('图片已删除');
      setConfirmDelete(false);
    } catch (err) {
      onFlash?.(err instanceof Error ? err.message : '图片删除失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-4">
      <div className="mb-3 text-sm font-medium text-[var(--text-primary)]">商品图片</div>
      <div className="flex flex-wrap items-start gap-4">
        <ProductImageCell
          productId={productId}
          hasImage={displayHasImage}
          imageUrl={displayUrl}
          size="lg"
          draggable={false}
          droppable={false}
          disabled={busy}
          onPreview={onPreview}
        />
        <div className="flex flex-col gap-2">
          {!displayHasImage ? (
            <Btn onClick={() => openFilePicker('add')} disabled={busy}>
              添加图片
            </Btn>
          ) : (
            <>
              <Btn onClick={() => openFilePicker('replace')} disabled={busy} variant="secondary">
                更换图片
              </Btn>
              <Btn onClick={handleDelete} disabled={busy} variant="danger">
                {confirmDelete ? '确认删除' : '删除图片'}
              </Btn>
              {confirmDelete && (
                <Btn onClick={() => setConfirmDelete(false)} disabled={busy} variant="ghost">
                  取消删除
                </Btn>
              )}
            </>
          )}
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={handleFile}
      />

      {pendingFile && pendingPreview && confirmMode && (
        <div className="mt-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-3">
          <div className="mb-2 text-xs text-[var(--text-secondary)]">
            {confirmMode === 'add' ? '确认添加图片' : '确认更换图片'}
          </div>
          <div className="flex flex-wrap items-start gap-4">
            {confirmMode === 'replace' && displayHasImage && displayUrl && (
              <div>
                <div className="mb-1 text-xs text-[var(--text-muted)]">当前</div>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={displayUrl}
                  alt=""
                  className="rounded-lg border border-[var(--border-default)] object-cover"
                  style={{ width: PRODUCT_POOL_IMAGE_SIZE_PX / 2, height: PRODUCT_POOL_IMAGE_SIZE_PX / 2 }}
                />
              </div>
            )}
            <div>
              <div className="mb-1 text-xs text-[var(--text-muted)]">新图片</div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={pendingPreview}
                alt=""
                className="rounded-lg border border-[var(--accent-primary)] object-cover"
                style={{ width: PRODUCT_POOL_IMAGE_SIZE_PX / 2, height: PRODUCT_POOL_IMAGE_SIZE_PX / 2 }}
              />
            </div>
          </div>
          <div className="mt-3 flex gap-2">
            <Btn onClick={confirmUpload} disabled={busy}>
              {busy ? '保存中...' : '确认保存'}
            </Btn>
            <Btn variant="secondary" onClick={cancelPending} disabled={busy}>
              取消
            </Btn>
          </div>
        </div>
      )}
    </div>
  );
}
