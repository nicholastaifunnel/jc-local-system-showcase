import { suggestNextCode } from '@/lib/product-code';

export const RECEIVING_IMAGE_SIZE_PX = 96;

export const RECEIVED_QUANTITY_ERROR_MESSAGE = '实收数量必须是大于或等于 0 的有效数字';

export function isValidReceivedQuantity(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function parseReceivedQuantityInput(value: string): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value);
  return isValidReceivedQuantity(parsed) ? parsed : null;
}

export function buildReceivingSavePayload(
  productCode: string,
  receivedQuantity: number,
  confirm: boolean,
): { productCode: string; receivedQuantity: number; status: 'draft' | 'confirmed' } {
  return {
    productCode,
    receivedQuantity,
    status: confirm ? 'confirmed' : 'draft',
  };
}

export interface ReceivingFilterableItem {
  id: number;
  defaultQuantity: number;
  receivedQuantity: number;
  productCode: string | null;
  status: string;
  isManuallyHidden?: boolean;
  shortName: string;
  liveNameSuffix?: string;
  displayLiveName?: string;
  originalName: string;
  originalColor: string | null;
  originalSpec: string | null;
  primaryTracking: string | null;
  trackingValues: string[];
  orderNumbers?: string[];
  orderNumberLabel?: string;
}

export type ReceivingStatusFilter = 'pending' | 'confirmed' | 'all' | 'hidden';

export interface ReceivingFilters {
  quantity: string;
  search: string;
  status: ReceivingStatusFilter;
}

export function matchesReceivingStatus(
  item: { status: string; isManuallyHidden?: boolean },
  statusFilter: ReceivingStatusFilter,
): boolean {
  if (statusFilter === 'hidden') return item.isManuallyHidden === true;
  if (item.isManuallyHidden === true) return false;
  if (statusFilter === 'pending') return item.status !== 'confirmed';
  if (statusFilter === 'confirmed') return item.status === 'confirmed';
  return true;
}

export function countReceivingByStatus<T extends { status: string; isManuallyHidden?: boolean }>(
  items: T[],
): { pending: number; confirmed: number; all: number; hidden: number } {
  const visible = items.filter((item) => item.isManuallyHidden !== true);
  const confirmed = visible.filter((i) => i.status === 'confirmed').length;
  return {
    pending: visible.length - confirmed,
    confirmed,
    all: visible.length,
    hidden: items.length - visible.length,
  };
}

export function getReceivingBundleSelectionIssue(
  selectedItems: Array<{ status: string; isManuallyHidden?: boolean }>,
  selectedCount: number,
): string | null {
  if (selectedItems.length !== selectedCount) return '部分所选商品已不在当前列表，请重新选择';
  if (selectedItems.some((item) => item.isManuallyHidden === true)) return '已隐藏商品不能建立配套，请先解除隐藏';
  if (selectedItems.some((item) => item.status === 'confirmed')) return '已点货商品不能建立配套';
  if (selectedCount < 2) return '至少选择两件未点货商品才能建立配套';
  return null;
}

export function matchesReceivingSearch(item: ReceivingFilterableItem, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;

  const haystack = [
    item.shortName,
    item.liveNameSuffix ?? '',
    item.displayLiveName ?? '',
    item.originalName,
    item.originalColor ?? '',
    item.originalSpec ?? '',
    item.productCode ?? '',
    ...(item.orderNumbers ?? []),
    ...item.trackingValues,
  ]
    .join(' ')
    .toLowerCase();

  return haystack.includes(q);
}

export function matchesReceivingQuantity(item: ReceivingFilterableItem, quantityFilter: string): boolean {
  const raw = quantityFilter.trim();
  if (!raw) return true;

  const target = parseFloat(raw);
  if (!Number.isFinite(target)) return true;

  return item.receivedQuantity === target || item.defaultQuantity === target;
}

export function filterReceivingItems<T extends ReceivingFilterableItem>(
  items: T[],
  filters: ReceivingFilters,
): T[] {
  return items.filter(
    (item) =>
      matchesReceivingStatus(item, filters.status) &&
      matchesReceivingQuantity(item, filters.quantity) &&
      matchesReceivingSearch(item, filters.search),
  );
}

export type ReceivingCodeEdit = { productCode: string; receivedQuantity?: string };

/**
 * Apply a suggested product code to exactly one receiving record by stable id.
 * Does not mutate `edits`. Returns the same reference when the target is missing.
 */
export function applySuggestedCodeToRecord<T extends ReceivingCodeEdit>(
  edits: Record<number, T>,
  targetReceivingRecordId: number,
  suggestedCode: string,
): Record<number, T> {
  const trimmed = suggestedCode.trim();
  if (!trimmed) return edits;

  const current = edits[targetReceivingRecordId];
  if (!current) return edits;

  return {
    ...edits,
    [targetReceivingRecordId]: {
      ...current,
      productCode: trimmed,
    },
  };
}

export function reconcileReceivingEditsAfterAction<
  T extends { id: number; productCode: string | null; receivedQuantity: number },
>(
  previous: Record<number, { productCode: string; receivedQuantity: string }>,
  refreshedItems: T[],
  actionRecordId: number,
): Record<number, { productCode: string; receivedQuantity: string }> {
  const next: Record<number, { productCode: string; receivedQuantity: string }> = {};

  for (const item of refreshedItems) {
    if (item.id !== actionRecordId && previous[item.id]) {
      next[item.id] = previous[item.id];
      continue;
    }

    next[item.id] = {
      productCode: item.productCode ?? '',
      receivedQuantity: String(item.receivedQuantity),
    };
  }

  return next;
}

export function advanceAfterSavedCode(savedCode: string, usedCodes: string[]): string | null {
  const trimmed = savedCode.trim();
  if (!trimmed) return null;

  const usedSet = new Set(usedCodes.map((c) => c.trim()).filter(Boolean));
  let candidate = suggestNextCode(trimmed);
  while (candidate && usedSet.has(candidate)) {
    candidate = suggestNextCode(candidate);
  }
  return candidate;
}

export function maskTracking(tracking: string | null | undefined): string {
  if (!tracking) return '';
  const value = tracking.trim();
  if (value.length <= 8) return value;
  return `${value.slice(0, 4)}${'*'.repeat(Math.min(value.length - 8, 12))}${value.slice(-4)}`;
}

export function formatShipmentLabel(shipmentNo: string, displayName: string | null | undefined): string {
  if (displayName?.trim()) return `${shipmentNo}｜${displayName.trim()}`;
  return shipmentNo;
}

export function formatShipmentOptionLabel(
  shipmentNo: string,
  displayName: string | null | undefined,
  workflowStatus?: string | null,
): string {
  const base = formatShipmentLabel(shipmentNo, displayName);
  if (workflowStatus === 'completed') return `${base}｜已完成`;
  return base;
}
