import { isExportImageReady } from '@/lib/export-image-optimization';
import type { PreparedManifestItem, PreflightSummary } from './types';

type LegacyPreflightSummary = Omit<
  PreflightSummary,
  | 'totalItems'
  | 'readyItems'
  | 'missingImageItems'
  | 'blockedItems'
  | 'imageOptimizationDeferredItems'
  | 'invalidImageItems'
> &
  Partial<
    Pick<
      PreflightSummary,
      | 'totalItems'
      | 'readyItems'
      | 'missingImageItems'
      | 'blockedItems'
      | 'imageOptimizationDeferredItems'
      | 'invalidImageItems'
    >
  >;

export type PreparedPreflightStatus =
  | 'READY'
  | 'MISSING_IMAGE'
  | 'IMAGE_OPTIMIZATION_DEFERRED'
  | 'INVALID_IMAGE'
  | 'BLOCKED';

export function normalizePreflightSummary(summary: LegacyPreflightSummary): PreflightSummary {
  const totalItems = summary.totalItems ?? summary.total;
  const readyItems = summary.readyItems ?? summary.uploadable;
  const missingImageItems = summary.missingImageItems ?? summary.missingImage;
  const invalidImageItems =
    summary.invalidImageItems ?? summary.imageOptimizationDeferredItems ?? 0;
  const imageOptimizationDeferredItems = summary.imageOptimizationDeferredItems ?? invalidImageItems;
  const blockedItems =
    summary.blockedItems ??
    Math.max(0, totalItems - readyItems - missingImageItems - invalidImageItems);
  return {
    ...summary,
    totalItems,
    readyItems,
    missingImageItems,
    invalidImageItems,
    imageOptimizationDeferredItems,
    blockedItems,
  };
}

export function preflightAllowsProcessing(summary: PreflightSummary): boolean {
  const current = normalizePreflightSummary(summary);
  return current.blockedItems === 0 && current.readyItems > 0;
}

export function preparedItemPreflightStatus(item: PreparedManifestItem): PreparedPreflightStatus {
  if (item.preflightStatus === 'INVALID_IMAGE') return 'INVALID_IMAGE';
  if (item.preflightStatus === 'IMAGE_OPTIMIZATION_DEFERRED') {
    // Legacy Export #15/#16 deferred optimization — keep excluding from upload.
    return 'IMAGE_OPTIMIZATION_DEFERRED';
  }
  if (item.preflightStatus) return item.preflightStatus;
  if (item.status === 'DEFERRED_INVALID_IMAGE') return 'INVALID_IMAGE';
  if (item.status === 'DEFERRED_IMAGE_OPTIMIZATION') return 'IMAGE_OPTIMIZATION_DEFERRED';
  if (item.status === 'DEFERRED_MISSING_IMAGE') return 'MISSING_IMAGE';
  if (item.imagePath && !item.errorMessage) return 'READY';
  if (!item.imagePath && /缺少|缺图|不存在/.test(item.errorMessage)) return 'MISSING_IMAGE';
  if (!item.imagePath && /无效|无法解码|损坏|不支持的图片格式/.test(item.errorMessage)) {
    return 'INVALID_IMAGE';
  }
  return 'BLOCKED';
}

export function readyItemsForPrepare(items: PreparedManifestItem[]): PreparedManifestItem[] {
  return items.filter((item) => preparedItemPreflightStatus(item) === 'READY');
}

export function deferredMissingItemsForPrepare(items: PreparedManifestItem[]): PreparedManifestItem[] {
  return items.filter((item) => preparedItemPreflightStatus(item) === 'MISSING_IMAGE');
}

export function deferredImageOptimizationItemsForPrepare(
  items: PreparedManifestItem[],
): PreparedManifestItem[] {
  return items.filter((item) => {
    const status = preparedItemPreflightStatus(item);
    return status === 'IMAGE_OPTIMIZATION_DEFERRED' || status === 'INVALID_IMAGE';
  });
}

export function buildPreflightSummaryFromItems(items: PreparedManifestItem[]): PreflightSummary {
  const readyItems = items.filter((item) => preparedItemPreflightStatus(item) === 'READY').length;
  const missingImageItems = items.filter(
    (item) => preparedItemPreflightStatus(item) === 'MISSING_IMAGE',
  ).length;
  const invalidImageItems = items.filter((item) => {
    const status = preparedItemPreflightStatus(item);
    return status === 'INVALID_IMAGE' || status === 'IMAGE_OPTIMIZATION_DEFERRED';
  }).length;
  const blockedItems = items.filter((item) => preparedItemPreflightStatus(item) === 'BLOCKED').length;
  return normalizePreflightSummary({
    total: items.length,
    uploadable: readyItems,
    missingImage: missingImageItems,
    duplicateProductCode: items.filter((item) => /重复/.test(item.errorMessage)).length,
    invalidFormat: items.filter((item) => /格式/.test(item.errorMessage)).length,
    invalidProductCode: items.filter((item) => /编号/.test(item.errorMessage)).length,
    multipleImages: items.filter((item) => /多张候选/.test(item.errorMessage)).length,
    totalItems: items.length,
    readyItems,
    missingImageItems,
    invalidImageItems,
    imageOptimizationDeferredItems: invalidImageItems,
    blockedItems,
  });
}

export function exportManifestStatusIsReady(status: string | null | undefined): boolean {
  return isExportImageReady(status);
}
