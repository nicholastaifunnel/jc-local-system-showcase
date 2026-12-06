import { formatShipmentOptionLabel } from './receiving-ui';

export interface RestockFilterableItem {
  shortName: string;
  originalName: string;
  orderNumber: string;
  sourceShipmentNo: string;
  sourceShipmentName: string;
  productCode: string | null;
  productId: number;
  receivingId: number;
}

export function filterRestockItems<T extends RestockFilterableItem>(items: T[], query: string): T[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return items;
  return items.filter((item) => [
    item.shortName,
    item.originalName,
    item.orderNumber,
    item.sourceShipmentNo,
    item.sourceShipmentName,
    item.productCode ?? '',
    String(item.productId),
    String(item.receivingId),
  ].some((value) => value.toLowerCase().includes(normalized)));
}

export function countRestockStatuses(items: Array<{ restockStatus: string }>) {
  return {
    pending: items.filter((item) => item.restockStatus === 'pending').length,
    refunded: items.filter((item) => item.restockStatus === 'refunded').length,
  };
}

export function formatRestockTargetShipmentLabel(shipment: {
  shipment_no: string;
  display_name: string;
  workflowStatus?: string;
  tracking_count: number;
  imported_at: string;
}) {
  return `${formatShipmentOptionLabel(shipment.shipment_no, shipment.display_name, shipment.workflowStatus)} · ${shipment.tracking_count} tracking · ${shipment.imported_at}`;
}

export function summarizeRestockResult(result: {
  succeeded?: unknown[];
  skipped?: unknown[];
  failed?: unknown[];
}) {
  return {
    succeeded: result.succeeded?.length ?? 0,
    skipped: result.skipped?.length ?? 0,
    failed: result.failed?.length ?? 0,
  };
}
